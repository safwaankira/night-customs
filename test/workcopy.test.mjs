import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { runProcess } from "../src/process.mjs";
import { pinCommonjs, unpackParcel as unpackWithDefaults } from "../src/workcopy.mjs";

const passing = "import { test } from 'node:test';\nimport assert from 'node:assert';\nimport { v } from './v.mjs';\ntest('v', () => assert.ok(v > 0));\n";
let root;
let fixture;

// Every call gets a temp cache, so no test can touch the real one under work/.
// The sandbox is reported present so that the results do not depend on the machine.
const unpackParcel = (target, work, options) =>
  unpackWithDefaults(target, work, { cacheDir: join(root, "cache"), canConfine: () => true, ...options });

async function tree(name, files) {
  const dir = join(root, name);
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(dir, path, ".."), { recursive: true });
    await writeFile(join(dir, path), text);
  }
  return dir;
}

before(async () => {
  root = await mkdtemp(join(tmpdir(), "nc-workcopy-"));
  const base = await tree("base-src", { "v.mjs": "export const v = 1;\n", "v.test.mjs": passing });
  const overlay = await tree("overlay-src", { "v.mjs": "export const v = 2;\n" });
  fixture = { base, overlay };
});
after(() => rm(root, { recursive: true, force: true }));

const parcel = (extra = {}) => ({ id: "p", fixture, testCommand: ["node", "--test"], ...extra });

test("a fixture parcel is copied, diffed and tested, replacing a half-made copy", async () => {
  const work = join(root, "w1");
  await tree("w1", { "base/stale.txt": "old" });
  const result = await unpackParcel(parcel(), work);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.reason, null);
  assert.ok(result.base.ok && result.head.ok);
  assert.ok(!existsSync(join(work, "base", "stale.txt")));
  assert.equal(await readFile(join(result.headDir, "v.mjs"), "utf8"), "export const v = 2;\n");
  assert.match(result.diff, /a\/base\/v\.mjs b\/head\/v\.mjs/);
  assert.ok(!result.diff.includes(root));
});

test("a failing head is recorded, not fatal; no overlay means an empty diff", async () => {
  const overlay = await tree("bad-overlay", { "v.mjs": "export const v = 0;\n" });
  const bad = await unpackParcel(parcel({ fixture: { base: fixture.base, overlay } }), join(root, "w2"));
  assert.equal(bad.ok, true);
  assert.equal(bad.head.ok, false);
  assert.equal(bad.head.step, "test");
  const same = await unpackParcel(parcel({ fixture: { base: fixture.base, overlay: null }, testCommand: "node --test" }), join(root, "w3"));
  assert.equal(same.ok, true);
  assert.equal(same.diff, "");
});

test("an after copy whose install or build fails is not opened", async () => {
  const base = await tree("gate-base", {
    "v.mjs": "export const v = 1;\n",
    "v.test.mjs": passing,
    "check.mjs": "import { existsSync } from 'node:fs';\nprocess.exitCode = existsSync('broken.flag') ? 1 : 0;\n",
  });
  const overlay = await tree("gate-overlay", { "broken.flag": "x" });
  const gated = { id: "g", fixture: { base, overlay }, testCommand: ["node", "--test"] };
  const build = await unpackParcel({ ...gated, buildCommand: ["node", "check.mjs"] }, join(root, "g1"));
  assert.deepEqual([build.ok, build.reason], [false, "could not open the parcel: build step of the after copy ended with exit 1"]);
  assert.deepEqual(build.failure, { side: "after", step: "build", code: 1, timedOut: false, tail: "" });
  const install = await unpackParcel({ ...gated, installCommand: ["node", "check.mjs"] }, join(root, "g2"));
  assert.deepEqual([install.ok, install.reason], [false, "could not open the parcel: install step of the after copy ended with exit 1"]);
  assert.equal(install.failure.side, "after");
  const clean = await unpackParcel({ ...gated, fixture: { base, overlay: null }, buildCommand: ["node", "check.mjs"] }, join(root, "g3"));
  assert.equal(clean.ok, true, JSON.stringify(clean));
});

test("a base that does not pass is not opened", async () => {
  const result = await unpackParcel(parcel({ buildCommand: ["node", "-e", "process.exit(1)"] }), join(root, "w4"));
  const reason = "could not open the parcel: build step of the before copy ended with exit 1";
  assert.deepEqual([result.ok, result.reason, result.base.step, result.head], [false, reason, "build", null]);
  assert.deepEqual(result.failure, { side: "before", step: "build", code: 1, timedOut: false, tail: "" });
});

test("a failure carries the scrubbed end of what the step said, and a timeout is named", async () => {
  const said = async () => ({ code: null, timedOut: true, stdout: "at /Users/alice/x", stderr: "", durationMs: 1 });
  const result = await unpackParcel(parcel(), join(root, "w4b"), { run: async (command, args, options) => (
    args[0] === "diff" ? runProcess(command, args, options) : said()
  ) });
  assert.equal(result.reason, "could not open the parcel: test step of the before copy timed out");
  assert.equal(result.failure.tail, "at ~/x");
});

test("missing or malformed commands are refused", async () => {
  for (const extra of [{ testCommand: undefined }, { testCommand: [] }, { installCommand: 7 }, { buildCommand: "  " }, { buildCommand: " \n " }]) {
    const result = await unpackParcel(parcel(extra), join(root, "w5"));
    assert.deepEqual([result.ok, result.reason], [false, "could not open the parcel"], JSON.stringify(extra));
  }
});

test("a missing fixture fails closed", async () => {
  const result = await unpackParcel(parcel({ fixture: { base: join(root, "nope"), overlay: null } }), join(root, "w6"));
  assert.equal(result.ok, false);
  assert.match(result.error, /ENOENT/);
});

test("an oversized diff is refused, and node_modules is left out of it", async () => {
  const big = await tree("big-overlay", { "big.txt": "line\n".repeat(50_000) });
  const result = await unpackParcel(parcel({ fixture: { base: fixture.base, overlay: big } }), join(root, "w7"));
  assert.deepEqual([result.ok, result.reason], [false, "parcel too big to inspect"]);
  assert.ok(Buffer.byteLength(result.diff) <= 200 * 1024);
});

function fakeRun(calls, { fail } = {}) {
  return async (command, args, options) => {
    calls.push({ command, args, options });
    const ok = { code: 0, signal: null, timedOut: false, stdout: "", stderr: "", durationMs: 1 };
    if (args.includes(fail)) return { ...ok, code: 128, stderr: "boom" };
    if (args[0] === "diff") return runProcess(command, args, options);
    if (args.includes("checkout")) await writeFile(join(options.cwd, "node_file"), options.cwd.endsWith("base") ? "a\n" : "b\n");
    if (args.includes("checkout")) await mkdir(join(options.cwd, "node_modules"), { recursive: true });
    if (args.includes("checkout")) await writeFile(join(options.cwd, "node_modules", "m"), options.cwd);
    return ok;
  };
}

const real = { id: "r", repo: "octo/cat.js", baseSha: "a".repeat(40), headSha: "B".repeat(40), testCommand: ["npm", "test"] };

test("a real parcel fetches exact shas and installs with scripts off", async () => {
  const calls = [];
  const installCommand = "npm ci --ignore-scripts=false";
  const result = await unpackParcel({ ...real, installCommand }, join(root, "w8"), { run: fakeRun(calls) });
  assert.equal(result.ok, true, result.error);
  assert.ok(!existsSync(join(result.baseDir, ".git")));
  assert.ok(result.diff.includes("node_file"));
  assert.ok(!result.diff.includes("node_modules"));
  const fetches = calls.filter((call) => call.args.includes("fetch"));
  assert.deepEqual(fetches.map((call) => call.args.slice(-2)), [
    ["https://github.com/octo/cat.js.git", real.baseSha],
    ["https://github.com/octo/cat.js.git", real.headSha],
  ]);
  assert.equal(fetches[0].options.env.GIT_TERMINAL_PROMPT, "0");
  assert.ok(fetches[0].args.includes("credential.helper="));
  const install = calls.find((call) => call.args.includes("ci"));
  assert.equal(install.args.at(-1), "--ignore-scripts");
  assert.ok(!install.args.includes("--ignore-scripts=false"));
  assert.equal(install.options.env.npm_config_ignore_scripts, "true");
  assert.equal(install.options.timeoutMs, 900_000);
});

// Passes commands through unwrapped and keeps what each step asked the sandbox for.
function fakeConfine(asked) {
  return (command, args, options) => {
    asked.push(options);
    return { command, args, confined: true };
  };
}

const CACHE_FOLDERS = {
  COREPACK_HOME: "corepack",
  npm_config_cache: "npm",
  YARN_GLOBAL_FOLDER: "yarn",
  YARN_CACHE_FOLDER: "yarn",
  npm_config_store_dir: "pnpm",
  pnpm_config_store_dir: "pnpm",
};

test("all steps share the download caches, but only install may write them", async () => {
  const calls = [];
  const asked = [];
  const cacheDir = join(root, "shared", "cache");
  const commands = { installCommand: "npm ci", buildCommand: "npm run build" };
  const options = { run: fakeRun(calls), confine: fakeConfine(asked), cacheDir };
  const result = await unpackParcel({ ...real, ...commands }, join(root, "c1"), options);
  assert.equal(result.ok, true, result.error);
  assert.ok(existsSync(cacheDir));
  const steps = calls.filter((call) => call.command === "npm");
  assert.equal(steps.length, 6);
  assert.equal(asked.length, 6);
  for (const [index, step] of steps.entries()) {
    const install = step.args[0] === "ci";
    for (const [name, folder] of Object.entries(CACHE_FOLDERS)) assert.equal(step.options.env[name], join(cacheDir, folder), name);
    assert.equal(step.options.env.HOME, join(root, "c1", "home"));
    assert.equal(step.options.timeoutMs, install ? 900_000 : 300_000);
    assert.equal(asked[index].network, install);
    const writable = [step.options.cwd, step.options.env.HOME];
    assert.deepEqual(asked[index].readWrite, install ? [...writable, cacheDir] : writable);
  }
});

test("a fixture parcel creates the cache only when it has an install step", async () => {
  const cacheDir = join(root, "unused-cache");
  const calls = [];
  const asked = [];
  const options = { run: fakeRun(calls), confine: fakeConfine(asked), cacheDir };
  const without = await unpackParcel(parcel(), join(root, "c2"), options);
  assert.equal(without.ok, true, without.error);
  assert.ok(!existsSync(cacheDir));
  const tests = calls.filter((call) => call.command === "node");
  assert.equal(tests.length, 2);
  for (const call of tests) {
    for (const name of Object.keys(CACHE_FOLDERS)) assert.equal(call.options.env[name], undefined, name);
  }
  assert.ok(asked.every((request) => request.readWrite.length === 2));
  const withInstall = await unpackParcel(parcel({ installCommand: "npm ci" }), join(root, "c3"), options);
  assert.equal(withInstall.ok, true, withInstall.error);
  assert.ok(existsSync(cacheDir));
});

test("a cache folder that cannot be made holds the parcel before anything runs", async () => {
  const calls = [];
  const cacheDir = join(fixture.base, "v.mjs", "cache");
  const result = await unpackParcel(real, join(root, "c4"), { run: fakeRun(calls), cacheDir });
  assert.deepEqual([result.ok, result.reason, calls.length], [false, "could not open the parcel", 0]);
  assert.match(result.error, /ENOTDIR/);
});

test("a yarn install gets no appended --ignore-scripts, which Yarn 2+ refuses, and keeps scripts off by env", async () => {
  const calls = [];
  const installCommand = "yarn install --immutable --mode=skip-build --no-ignore-scripts";
  const result = await unpackParcel({ ...real, testCommand: ["yarn", "test"], installCommand }, join(root, "s9"), { run: fakeRun(calls) });
  assert.equal(result.ok, true, result.error);
  const install = calls.find((call) => call.args.includes("--immutable"));
  assert.equal(install.args.at(-1), "--mode=skip-build");
  assert.ok(!install.args.includes("--ignore-scripts"));
  assert.ok(!install.args.includes("--no-ignore-scripts"));
  assert.equal(install.options.env.YARN_ENABLE_SCRIPTS, "false");
});

test("bad repo names, bad shas and git failures are not opened", async () => {
  const bad = [{ repo: "a/b/c" }, { repo: "../x" }, { repo: "-o x/y" }, { baseSha: "main" }, { headSha: undefined }];
  for (const extra of bad) {
    const calls = [];
    const result = await unpackParcel({ ...real, ...extra }, join(root, "w9"), { run: fakeRun(calls) });
    assert.equal(result.ok, false, JSON.stringify(extra));
    assert.equal(calls.length, 0);
  }
  for (const [fail, side] of [["fetch", "before"], [real.headSha, "after"], ["diff", "after"]]) {
    const result = await unpackParcel(real, join(root, "w10"), { run: fakeRun([], { fail }) });
    const step = fail === "diff" ? "diff" : "fetch";
    const reason = `could not open the parcel: ${step} step of the ${side} copy ended with exit 128`;
    assert.deepEqual([result.ok, result.reason], [false, reason]);
    assert.deepEqual(result.failure, { side, step, code: 128, timedOut: false, tail: "boom" });
    assert.match(result.error, /boom/);
  }
});

test("a string with shell characters runs through the shell, an array never does", async () => {
  const testCommand = "printf 'x' > made.txt && node --test";
  const result = await unpackParcel(parcel({ testCommand }), join(root, "s1"));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(await readFile(join(result.headDir, "made.txt"), "utf8"), "x");
  const literal = await unpackParcel(parcel({ testCommand: ["node", "-e", "0", "&& exit 1"] }), join(root, "s2"));
  assert.equal(literal.ok, true, JSON.stringify(literal));
  const failing = await unpackParcel(parcel({ testCommand: "false && node --test" }), join(root, "s3"));
  assert.deepEqual([failing.ok, failing.base.code], [false, 1]);
});

test("a shell install keeps scripts off by env, and one that turns them on is refused", async () => {
  const calls = [];
  const installCommand = "npm run prepare-workspace && npm ci";
  const result = await unpackParcel({ ...real, installCommand }, join(root, "s4"), { run: fakeRun(calls) });
  assert.equal(result.ok, true, result.error);
  const install = calls.find((call) => call.args.includes(installCommand));
  assert.deepEqual(install.args.slice(-2), ["-c", installCommand]);
  assert.equal(install.options.env.npm_config_ignore_scripts, "true");
  assert.equal(install.options.env.pnpm_config_ignore_scripts, "true");
  assert.equal(install.options.env.YARN_ENABLE_SCRIPTS, "false");
  const refused = [
    "npm ci --no-ignore-scripts && true",
    "npm ci --ignore-scripts=false; true",
    "npm_config_ignore_scripts=false npm ci && true",
    "YARN_ENABLE_SCRIPTS=true yarn install && true",
  ];
  for (const command of refused) {
    const none = [];
    const held = await unpackParcel({ ...real, installCommand: command }, join(root, "s5"), { run: fakeRun(none) });
    assert.deepEqual([held.ok, held.reason, none.length], [false, "could not open the parcel", 0], command);
  }
});

test("the parcel's Node comes first on PATH for every step", async () => {
  const binDir = join(await tree("fake-node", { "bin/node": "#!/bin/sh\necho fake-node\n" }), "bin");
  await chmod(join(binDir, "node"), 0o755);
  const asked = [];
  const resolveNode = (version) => {
    asked.push(version);
    return { binDir, version: "22.0.0", ok: true, reason: null };
  };
  const extra = { nodeVersion: "22", buildCommand: "node && true", testCommand: "node --test" };
  const result = await unpackParcel(parcel(extra), join(root, "s6"), { resolveNode });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.match(result.head.stdout, /fake-node/);
  assert.equal(result.nodeBin, join(binDir, "node"));
  assert.deepEqual(asked, ["22"]);
});

test("a real parcel is not even fetched without the OS sandbox; a fixture still runs", async () => {
  const calls = [];
  const options = { run: fakeRun(calls), canConfine: () => false };
  const held = await unpackParcel(real, join(root, "n1"), options);
  assert.deepEqual([held.ok, held.reason, calls.length], [false, "the OS sandbox is not available, so third-party code was not run", 0]);
  assert.equal(held.cacheDir, null);
  const allowed = await unpackParcel(real, join(root, "n2"), { ...options, requireConfinement: false });
  assert.equal(allowed.ok, true, allowed.error);
  assert.equal(allowed.cacheDir, join(root, "cache"));
  const own = await unpackParcel(parcel(), join(root, "n3"), { canConfine: () => false });
  assert.equal(own.ok, true, own.error);
  assert.equal(typeof own.confined, "boolean");
});

test("a Node that is not installed holds the parcel before anything runs", async () => {
  const calls = [];
  const result = await unpackParcel({ ...real, nodeVersion: "3" }, join(root, "s7"), { run: fakeRun(calls) });
  assert.deepEqual([result.ok, result.reason, result.nodeBin, calls.length], [false, "needs Node 3, which is not installed", null, 0]);
});

// The diff runs for real; `install` stands in for the package manager and `seen` looks at each test step.
function installRun({ install = async () => {}, seen = async () => {}, code = 0 } = {}) {
  return async (command, args, options) => {
    if (args[0] === "diff") return runProcess(command, args, options);
    const installing = args[0] === "ci";
    await (installing ? install : seen)(options.cwd);
    return { code: installing ? code : 0, signal: null, timedOut: false, stdout: "", stderr: "", durationMs: 1 };
  };
}

const unpackInstalled = (work, run) =>
  unpackParcel(parcel({ installCommand: "npm ci" }), join(root, work), { run, confine: fakeConfine([]) });

test("an install that makes no node_modules leaves an empty one in both copies before the tests", async () => {
  const found = [];
  const seen = async (dir) => found.push(await readdir(join(dir, "node_modules")));
  const result = await unpackInstalled("m1", installRun({ seen }));
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(found, [[], []]);
});

test("an existing node_modules is untouched, and a failed install makes none", async () => {
  const install = async (dir) => {
    await mkdir(join(dir, "node_modules"));
    await writeFile(join(dir, "node_modules", "m"), "kept");
  };
  const kept = await unpackInstalled("m2", installRun({ install }));
  for (const dir of [kept.baseDir, kept.headDir]) assert.equal(await readFile(join(dir, "node_modules", "m"), "utf8"), "kept");
  const failed = await unpackInstalled("m3", installRun({ code: 1 }));
  assert.equal(failed.ok, false);
  assert.ok(!existsSync(join(failed.baseDir, "node_modules")));
});

test("a link or a file named node_modules is left alone and nothing is made outside the copy", async () => {
  const outside = await tree("outside", { "here/keep": "x" });
  const makers = [
    (path) => symlink(join(outside, "here"), path),
    (path) => symlink(join(outside, "absent"), path),
    (path) => writeFile(path, "file"),
  ];
  for (const [index, make] of makers.entries()) {
    const result = await unpackInstalled(`m4-${index}`, installRun({ install: (dir) => make(join(dir, "node_modules")) }));
    assert.equal(result.ok, true, result.error);
  }
  assert.deepEqual(await readdir(outside), ["here"]);
  assert.deepEqual(await readdir(join(outside, "here")), ["keep"]);
});

test("the cache folder is pinned to CommonJS before any step, replacing a different package.json", async () => {
  const cacheDir = join(root, "pin", "cache");
  await tree("pin", { "cache/package.json": '{"type":"module"}\n' });
  const seen = [];
  const run = async (command, args, options) => {
    if (args.includes("ci")) seen.push(JSON.parse(await readFile(join(cacheDir, "package.json"), "utf8")));
    return fakeRun([])(command, args, options);
  };
  const result = await unpackParcel(parcel({ installCommand: "npm ci" }), join(root, "pin", "w"), { run, confine: fakeConfine([]), cacheDir });
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(seen, [{ type: "commonjs" }, { type: "commonjs" }]);
  await assert.rejects(pinCommonjs(join(root, "absent-cache")), /ENOENT/);
});

test("a CommonJS file in the pinned cache runs, though a parent folder says module", async () => {
  const parent = await tree("esm-parent", {
    "package.json": '{"type":"module"}\n',
    "cache/yarn/bin/yarn.js": "const util = require('node:util');\nprocess.stdout.write(util.format('ok'));\n",
  });
  const cacheDir = join(parent, "cache");
  const script = join(cacheDir, "yarn", "bin", "yarn.js");
  const runScript = () => runProcess(process.execPath, [script], { cwd: cacheDir, env: process.env, timeoutMs: 20_000 });
  assert.notEqual((await runScript()).code, 0, "without the pin the module type breaks it");
  await pinCommonjs(cacheDir);
  const ran = await runScript();
  assert.deepEqual([ran.code, ran.stdout], [0, "ok"]);
});
