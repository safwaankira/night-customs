import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { canConfine, confine, profileFor, runProcess, scrubbedEnv, secretDirs } from "../src/process.mjs";

const node = process.execPath;
let root;
before(async () => {
  root = await mkdtemp(join(tmpdir(), "nc-process-"));
});
after(() => rm(root, { recursive: true, force: true }));

test("scrubbedEnv leaks nothing outside the allowlist", async () => {
  const planted = { GITHUB_TOKEN: "t", ANTHROPIC_API_KEY: "k", NODE_OPTIONS: "--trace-warnings", NODE_TEST_CONTEXT: "child" };
  const saved = Object.fromEntries(Object.keys(planted).map((key) => [key, process.env[key]]));
  Object.assign(process.env, planted);
  try {
    const env = scrubbedEnv("/h", { EXTRA: "1" });
    const allowed = ["PATH", "LANG", "TMPDIR", "HOME", "CI", "npm_config_ignore_scripts", "npm_config_audit", "npm_config_fund", "EXTRA"];
    assert.deepEqual(Object.keys(env).filter((key) => !allowed.includes(key)), []);
    assert.equal(env.HOME, "/h");
    assert.equal(env.npm_config_ignore_scripts, "true");
    const child = await runProcess(node, ["-p", "JSON.stringify(Object.keys(process.env))"], { env });
    for (const key of Object.keys(planted)) assert.ok(!JSON.parse(child.stdout).includes(key), key);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("runProcess reports exit codes, stdin and capped output without throwing", async () => {
  const echo = await runProcess(node, ["-e", "process.stdin.pipe(process.stdout); process.stderr.write('e'); process.exitCode = 3"], { stdin: "hello" });
  assert.deepEqual([echo.code, echo.stdout, echo.stderr, echo.timedOut], [3, "hello", "e", false]);
  const big = await runProcess(node, ["-e", "process.stdout.write('x'.repeat(5000))"], { maxOutput: 100 });
  assert.equal(big.stdout.length, 100);
});

test("runProcess reports spawn errors as code null", async () => {
  const missing = await runProcess(join(root, "no-such-program"), []);
  assert.equal(missing.code, null);
  assert.match(missing.stderr, /ENOENT/);
  const invalid = await runProcess("", []);
  assert.equal(invalid.code, null);
  assert.notEqual(invalid.stderr, "");
});

test("a timeout kills the whole process group", async () => {
  const script = "const c = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' }); console.log(c.pid); setInterval(() => {}, 1000)";
  const result = await runProcess(node, ["-e", script], { timeoutMs: 1500 });
  assert.equal(result.timedOut, true);
  assert.equal(result.signal, "SIGKILL");
  const grandchild = Number.parseInt(result.stdout, 10);
  const gone = await runProcess("ps", ["-o", "stat=", "-p", String(grandchild)]);
  assert.match(gone.stdout.trim(), /^(Z.*)?$/);
});

test("confine leaves the command alone when unavailable", () => {
  assert.deepEqual(confine("a", ["b"], { available: false }), { command: "a", args: ["b"], confined: false });
});

test("confine builds an escaped profile over real paths", async () => {
  const work = join(root, 'wo"rk');
  await mkdir(work);
  const wrapped = confine("node", ["x"], { readWrite: [work], denyRead: [root], available: true });
  const [flag, profile, ...rest] = wrapped.args;
  assert.equal(wrapped.command, "/usr/bin/sandbox-exec");
  assert.equal(flag, "-p");
  assert.deepEqual(rest, ["node", "x"]);
  assert.ok(profile.includes("(deny network*)"));
  assert.ok(profile.includes(String.raw`wo\"rk`));
  assert.ok(profile.includes(`(deny file-read* (subpath "${await realpath(root)}"))`));
  const open = confine("node", [], { available: true, network: true }).args[1];
  assert.ok(!open.includes("network") && !open.includes("file-read-metadata"));
  assert.ok(open.includes(String.raw`(deny file-read* (regex #"/\.env(\.[^/]*)?$"))`));
  assert.ok(open.includes('(deny file-read* (subpath "/Library/Keychains"))'));
});

test("profileFor puts every deny before what it opens again", async () => {
  const [hidden, ro, rw] = ["h", "h/ro", "h/rw"].map((name) => join(root, "order", name));
  await mkdir(ro, { recursive: true });
  await mkdir(rw);
  const text = profileFor({ readWrite: [rw], readOnly: [ro], denyRead: [hidden], writeFiles: [join(rw, "out.json")] });
  const lastDeny = text.lastIndexOf("(deny file-read*");
  assert.ok(text.indexOf("(allow file-read") > lastDeny);
  assert.ok(text.includes(`(require-any (subpath "${await realpath(ro)}"))`));
  assert.ok(text.includes(`(allow file-read* (subpath "${await realpath(rw)}"))`));
  assert.match(text, /\(allow file-write\* .*out\\\.json\[\^\/\]\*\$"\)\)/);
  const writes = text.split("\n").find((line) => line.startsWith("(allow file-write*"));
  assert.ok(!writes.includes(`/h/ro"`));
});

test("openParents opens each ancestor by name only, and changes nothing when unused", async () => {
  const support = join(await realpath(root), "parents", "support");
  for (const name of ["mine", "other"]) await mkdir(join(support, name), { recursive: true });
  const options = { readWrite: [join(support, "mine")], denyRead: [support] };
  const plain = profileFor(options);
  assert.equal(profileFor({ ...options, openParents: [] }), plain);
  const added = profileFor({ ...options, openParents: [join(support, "mine")] }).slice(plain.length);
  assert.ok(added.startsWith("\n(allow file-read* (literal "));
  assert.ok(added.includes(`(literal "${support}")`) && added.includes('(literal "/")'));
  assert.ok(!added.includes("subpath") && !added.includes("other") && !added.includes(`${support}/`));
});

test("secretDirs lists only what exists", async () => {
  await writeFile(join(root, ".netrc"), "x");
  assert.deepEqual(secretDirs(root), [join(root, ".netrc")]);
  const home = join(root, "full-home");
  const names = [
    ".ssh", ".aws", ".gnupg", ".config", ".netrc", ".npmrc", ".git-credentials", ".docker", ".tirion", ".claude", ".claude.json",
    ".codex", ".gemini", ".grok", ".kube", ".azure", ".cargo/credentials.toml", ".zsh_history", ".bash_history", ".zshrc",
    ".zprofile", "Library/Keychains", "Library/Application Support", "Library/Cookies", "Library/Safari", "Library/Containers",
    "Library/Group Containers", "Library/Messages", "Library/Mail", "Documents", "Desktop", "Downloads",
  ];
  for (const name of names) await mkdir(join(home, name), { recursive: true });
  assert.deepEqual(secretDirs(home).sort(), names.map((name) => join(home, name)).sort());
});

test("a working sandbox hides secrets and .env files and cuts the network", { skip: !canConfine() && "sandbox-exec unavailable here" }, async () => {
  const home = await mkdtemp(join(root, "home-"));
  const copy = await mkdtemp(join(root, "copy-"));
  await mkdir(join(home, ".ssh"));
  await writeFile(join(home, ".ssh", "id"), "s");
  await writeFile(join(home, ".env"), "s");
  await writeFile(join(copy, "file"), "f");
  const server = createServer((socket) => socket.end());
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const paths = [join(home, ".ssh", "id"), join(home, ".env"), join(copy, "file")];
    const script = `const fs = require('node:fs'); for (const p of ${JSON.stringify(paths)}) { try { fs.readFileSync(p); console.log('open'); } catch { console.log('shut'); } } const s = require('node:net').connect(${server.address().port}, '127.0.0.1'); s.on('connect', () => { console.log('open'); s.destroy(); }); s.on('error', () => console.log('shut'));`;
    const wrapped = confine(node, ["-e", script], { readWrite: [copy], denyRead: secretDirs(home) });
    const result = await runProcess(wrapped.command, wrapped.args, { cwd: copy, env: scrubbedEnv(copy), timeoutMs: 20_000 });
    assert.equal(result.stdout, "shut\nshut\nopen\nshut\n", result.stderr);
  } finally {
    server.close();
  }
});

test("a working sandbox blocks outside writes and hidden reads", { skip: !canConfine() && "sandbox-exec unavailable here" }, async () => {
  // /private/var/folders is writable by design, so the probe target sits in the checkout.
  const outside = await mkdtemp(join(process.cwd(), ".nc-outside-"));
  const work = await mkdtemp(join(root, "work-"));
  try {
    await writeFile(join(outside, "secret"), "s");
    const script = `const fs = require('node:fs'); fs.writeFileSync('ok', '1'); for (const f of [() => fs.readFileSync(${JSON.stringify(join(outside, "secret"))}), () => fs.writeFileSync(${JSON.stringify(join(outside, "w"))}, '1')]) { try { f(); console.log('open'); } catch { console.log('shut'); } }`;
    const wrapped = confine(node, ["-e", script], { readWrite: [work], denyRead: [outside] });
    const result = await runProcess(wrapped.command, wrapped.args, { cwd: work, env: scrubbedEnv(work) });
    assert.equal(result.stdout, "shut\nshut\n", result.stderr);
    assert.equal(await readFile(join(work, "ok"), "utf8"), "1");
  } finally {
    await rm(outside, { recursive: true, force: true });
  }
});
