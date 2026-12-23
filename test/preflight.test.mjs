import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import {
  anthropicOk, checkAccount, checkDisk, checkInspectorSandbox, checkManifest, checkNode, checkPower, checkPushed,
  checkSandbox, checkSonar, checkTirion, checkTools, main,
} from "../src/preflight.mjs";
import { runProcess } from "../src/process.mjs";

const SHA = "a".repeat(40);
const GIB = 1024 ** 3;
let root;
before(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "nc-preflight-test-"));
  await fs.mkdir(join(root, "data"));
  await fs.writeFile(join(root, "data", "runners.json"), JSON.stringify({ "o/a": {} }));
  await fs.mkdir(join(root, "home", "Library", "Application Support", "Tirion", "runtime"), { recursive: true });
  await fs.mkdir(join(root, "home", "Library", "Application Support", "Other"));
  await fs.mkdir(join(root, "home", ".tirion"));
});
after(() => fs.rm(root, { recursive: true, force: true }));

const said = (stdout, code = 0) => ({ code, stdout, stderr: "", timedOut: false });
const BLOCKED = { secret: "blocked", dotEnv: "blocked", network: "blocked", own: "ok" };

function answer(command, args) {
  if (command === "pmset") return said("Now drawing from 'AC Power'\n");
  if (command === "tirion") return said("anthropic: ok (key ending zzzz)\nopenai: missing\n");
  if (command === "gh") return said(args[0] === "api" ? "safwaankira\n" : '{"viewerPermission":"ADMIN"}');
  if (command === "git") {
    if (args[0] === "status") return said("");
    return said(args[0] === "rev-parse" ? `${SHA}\n` : `${SHA}\trefs/heads/main\n`);
  }
  if (args[0] === "--version") return said("v24.1.0\n");
  if (args[0]?.endsWith("write-probe.mjs")) return said(JSON.stringify(WROTE));
  return said(JSON.stringify(BLOCKED));
}

const WROTE = { open: "ok", folder: "ok", runtime: "ok", home: "ok", sibling: "blocked" };

const response = (status, body) => ({ status, json: async () => body });

function fakes(extra = {}) {
  return {
    rootDir: root,
    tmpDir: root,
    env: { HOME: join(root, "home") },
    lookup: async () => ({ address: "192.0.2.1" }),
    execPath: "/node",
    nodeVersion: "22.18.0",
    exec: async (command, args) => (command === "wrapped" ? answer(args[0], args.slice(1)) : answer(command, args)),
    fetch: async () => response(200, { analyses: [{}] }),
    fs: { ...fs, statfs: async () => ({ bavail: 20 * GIB, bsize: 1 }) },
    canConfine: () => true,
    confine: (command, args) => ({ command: "wrapped", args: [command, ...args], confined: true }),
    secretDirs: () => [],
    nodeBinFor: () => ({ ok: true, binDir: "/n24/bin", version: "24.1.0" }),
    loadManifest: async () => ({ parcels: [{ repo: "o/a" }], rejected: [] }),
    probeTarget: { host: "registry.npmjs.org", port: 443 },
    ...extra,
  };
}

const execSaying = (result) => fakes({ exec: async () => result });

async function assertFails(check, deps, pattern) {
  const result = await check(deps);
  assert.equal(result.ok, false, result.detail);
  assert.match(result.detail, pattern);
}

test("all checks pass with good answers, one line each, and nothing of the key line shows", async () => {
  const lines = [];
  assert.equal(await main({ ...fakes(), log: (line) => lines.push(line) }), 0);
  assert.equal(lines.length, 11);
  for (const line of lines) assert.match(line, /^PASS {2}[a-z ]+: [^\n]+$/);
  assert.ok(lines.includes("PASS  tirion: ok"));
  assert.doesNotMatch(lines.join("\n"), /zzzz/);
});

test("every check runs even when all of them break", async () => {
  const lines = [];
  const broken = () => {
    throw new Error("boom\nsecond line");
  };
  const deps = fakes({ exec: broken, fetch: broken, loadManifest: broken, canConfine: broken, nodeBinFor: broken, fs: { statfs: broken } });
  assert.equal(await main({ ...deps, log: (line) => lines.push(line) }), 1);
  assert.equal(lines.length, 11);
  for (const line of lines) assert.match(line, /^FAIL {2}[a-z ]+: the check could not run: boom second line$/);
});

test("power needs AC", async () => {
  assert.equal((await checkPower(fakes())).ok, true);
  await assertFails(checkPower, execSaying(said("Now drawing from 'Battery Power'")), /charger/);
  await assertFails(checkPower, execSaying(said("AC Power", 1)), /charger/);
});

test("disk needs 9 GB, measured at the checkout before runs/ exists", async () => {
  const asked = [];
  const statfs = async (path) => {
    asked.push(path);
    if (path.endsWith("runs")) throw Object.assign(new Error("none"), { code: "ENOENT" });
    return { bavail: 9 * GIB, bsize: 1 };
  };
  assert.equal((await checkDisk(fakes({ fs: { statfs } }))).ok, true);
  assert.deepEqual(asked, [join(root, "runs"), root]);
  await assertFails(checkDisk, fakes({ fs: { statfs: async () => ({ bavail: GIB, bsize: 1 }) } }), /9 GB is needed/);
  const denied = async () => {
    throw Object.assign(new Error("denied"), { code: "EACCES" });
  };
  await assert.rejects(checkDisk(fakes({ fs: { statfs: denied } })), /denied/);
});

test("node needs 22.18 and an installed Node 24", async () => {
  for (const nodeVersion of ["22.18.0", "24.0.0"]) assert.equal((await checkNode(fakes({ nodeVersion }))).ok, true);
  for (const nodeVersion of ["22.17.9", "20.19.0", "nonsense"]) await assertFails(checkNode, fakes({ nodeVersion }), /22\.18/);
  await assertFails(checkNode, fakes({ nodeBinFor: () => ({ ok: false, reason: "not installed" }) }), /nvm install 24/);
});

test("tirion needs an anthropic line that says ok, asked with tracking off", async () => {
  let env;
  const exec = async (command, args, options) => {
    env = options.env;
    return said("ok  anthropic  key");
  };
  assert.equal((await checkTirion(fakes({ exec }))).ok, true);
  assert.deepEqual(env, { HOME: join(root, "home"), DO_NOT_TRACK: "1" });
  for (const output of ["anthropic: missing, not ok", "openai: ok", "anthropic: expired\nopenai: ok"]) {
    await assertFails(checkTirion, execSaying(said(output)), /sign in/);
  }
  await assertFails(checkTirion, execSaying(said("anthropic: ok", 1)), /sign in/);
});

test("the auth line may mark ok with a plus, and nothing else passes", () => {
  assert.equal(anthropicOk(said("anthropic              + ok (key ending zzzz)\n")), true);
  assert.equal(anthropicOk(said("anthropic              \u2713  ok (key ending zzzz)\n")), true);
  for (const line of ["anthropic - missing", "anthropic x not ok", "anthropic not ok", "anthropic \u2717 expired"]) {
    assert.equal(anthropicOk(said(line)), false, line);
  }
  assert.equal(anthropicOk(said("anthropic + ok", 1)), false);
});

test("the inspector sandbox runs auth status confined and needs an ok key", async () => {
  const calls = [];
  const confine = (command, args, options) => {
    calls.push({ command, args, options });
    return { command: "wrapped", args: [command, ...args], confined: true };
  };
  assert.equal((await checkInspectorSandbox(fakes({ confine }))).ok, true);
  assert.deepEqual([calls[0].command, calls[0].args], ["tirion", ["auth", "status"]]);
  assert.equal(calls[0].options.network, true);
  await assertFails(checkInspectorSandbox, execSaying(said("anthropic - missing")), /does not see the anthropic key/);
  await assertFails(checkInspectorSandbox, fakes({ canConfine: () => false }), /own Terminal/);
  const open = (command, args) => ({ command, args, confined: false });
  await assertFails(checkInspectorSandbox, fakes({ confine: open }), /own Terminal/);
});

test("colour codes do not hide an ok key", async () => {
  const coloured = execSaying(said("anthropic   \u001b[32m+\u001b[0m ok\n"));
  assert.equal((await checkTirion(coloured)).ok, true);
});

test("the inspector sandbox proves real writes under the inspector's own profile", async () => {
  const calls = [];
  const confine = (command, args, options) => {
    calls.push({ command, options });
    return { command: "wrapped", args: [command, ...args], confined: true };
  };
  assert.equal((await checkInspectorSandbox(fakes({ confine }))).ok, true);
  assert.deepEqual(calls.map((call) => call.command), ["tirion", "/node"]);
  assert.deepEqual(calls[1].options, calls[0].options);
  assert.ok(calls[1].options.readWrite.includes(join(root, "home", "Library", "Application Support", "Tirion")));

  const reporting = (change) => fakes({
    exec: async (command, args) => (args[1]?.endsWith("write-probe.mjs")
      ? said(JSON.stringify({ ...WROTE, ...change }))
      : said("anthropic: ok")),
  });
  await assertFails(checkInspectorSandbox, reporting({ folder: "EPERM" }), /inspection folder gave EPERM/);
  await assertFails(checkInspectorSandbox, reporting({ runtime: "EPERM" }), /Tirion\/runtime gave EPERM/);
  await assertFails(checkInspectorSandbox, reporting({ sibling: "ok" }), /sibling folder inside Application Support gave ok/);
  await assertFails(checkInspectorSandbox, reporting({ open: "/x (EPERM)" }), /on the way gave \/x \(EPERM\)/);
  await assertFails(checkInspectorSandbox, reporting({ home: "EPERM" }), /~\/\.tirion gave EPERM/);
  await assertFails(checkInspectorSandbox, fakes({ env: { HOME: join(root, "nobody") } }), /Tirion\/runtime is missing/);
  const once = (command, args) => ({ command: "wrapped", args: [command, ...args], confined: command === "tirion" });
  await assertFails(checkInspectorSandbox, fakes({ confine: once }), /own Terminal/);
});

test("the write probe really writes, cleans up and reports an open folder", async () => {
  const confine = (command, args) => ({ command, args, confined: true });
  const exec = async (command, args, options) => (command === "tirion" ? said("anthropic: ok") : runProcess(command, args, options));
  const deps = fakes({ execPath: process.execPath, confine, exec });
  const result = await checkInspectorSandbox(deps);
  // Unconfined, so only the listing is wrong: both writes worked.
  assert.equal(result.detail, "do not start the night: listing a sibling folder inside Application Support gave ok");
  assert.deepEqual(await fs.readdir(join(root, "home", "Library", "Application Support", "Tirion", "runtime")), []);
  assert.deepEqual(await fs.readdir(join(root, "home", ".tirion")), []);
});

test("without an address the network block cannot be proven", async () => {
  const lookups = [async () => ({}), async () => { throw new Error("ENOTFOUND"); }];
  for (const lookup of lookups) await assertFails(checkSandbox, fakes({ lookup }), /offline, so the block could not be proven/);
});

test("on battery: WARN only with a high charge and caffeinate, and WARN does not fail the run", async () => {
  const awake = "   pid 7(caffeinate): [0x1] 00:01:00 PreventUserIdleSystemSleep named: \"caffeinate\"\n";
  const battery = (percent, assertions) => async (command, args) => {
    if (command !== "pmset") return fakes().exec(command, args);
    if (args[1] === "assertions") return said(assertions);
    return said(`Now drawing from 'Battery Power'\n -InternalBattery-0\t${percent}%; discharging;\n`);
  };
  const lines = [];
  assert.equal(await main({ ...fakes({ exec: battery(81, awake) }), log: (line) => lines.push(line) }), 0);
  assert.match(lines[0], /^WARN {2}power: .*will not survive a closed lid or an empty battery/);
  await assertFails(checkPower, fakes({ exec: battery(80, awake) }), /above 80%/);
  await assertFails(checkPower, fakes({ exec: battery(90, "PreventUserIdleSystemSleep 1\n") }), /caffeinate/);
});

test("the sandbox passes only when three probes are refused and the copy is readable", async () => {
  assert.equal((await checkSandbox(fakes())).ok, true);
  for (const change of [{ secret: "ok" }, { dotEnv: "ENOENT" }, { network: "timeout" }, { own: "blocked" }]) {
    await assertFails(checkSandbox, execSaying(said(JSON.stringify({ ...BLOCKED, ...change }))), /do not start/);
  }
  await assertFails(checkSandbox, execSaying(said("", 71)), /did not report/);
  await assertFails(checkSandbox, execSaying(said("null")), /do not start/);
  await assertFails(checkSandbox, execSaying(said(JSON.stringify(BLOCKED), 1)), /exit 1/);
  await assertFails(checkSandbox, fakes({ canConfine: () => false }), /own Terminal/);
  await assertFails(checkSandbox, fakes({ confine: (command, args) => ({ command, args, confined: false }) }), /own Terminal/);
});

test("the sandbox probe is confined over made-up files and reports what really happens", async () => {
  let options;
  let output;
  const confine = (command, args, given) => {
    options = given;
    return { command, args, confined: true };
  };
  // Unconfined and aimed at a closed local port: every read works, so the check must fail.
  const exec = async (command, args, given) => {
    output = await runProcess(command, args, given);
    return output;
  };
  const lookup = async () => ({ address: "127.0.0.1" });
  const deps = fakes({ execPath: process.execPath, confine, exec, lookup, probeTarget: { host: "registry.npmjs.org", port: 1 } });
  await assertFails(checkSandbox, deps, /do not start/);
  assert.deepEqual(JSON.parse(output.stdout), { secret: "ok", dotEnv: "ok", network: "ECONNREFUSED", own: "ok" });
  assert.equal(options.denyRead.length, 1);
  assert.ok(options.denyRead[0].startsWith(await fs.realpath(root)));
  assert.equal(options.network, undefined);
  assert.deepEqual((await fs.readdir(root)).filter((name) => name.startsWith("nc-preflight-")), []);
});

test("tools run confined, the package managers as the install step does", async () => {
  const calls = [];
  const confine = (command, args, options) => {
    calls.push({ command, options });
    return { command: "wrapped", args: [command, ...args], confined: true };
  };
  const result = await checkTools(fakes({ confine }));
  assert.deepEqual(result, { name: "sandboxed tools", ok: true, detail: "node v24.1.0, yarn v24.1.0, pnpm v24.1.0" });
  assert.deepEqual(calls.map((call) => call.command), ["/n24/bin/node", "yarn", "pnpm"]);
  assert.deepEqual(calls.map((call) => call.options.network), [false, true, true]);
  assert.deepEqual(calls.map((call) => call.options.readWrite.length), [2, 3, 3]);
});

test("a missing tool says what to install", async () => {
  const exec = async (command, args) => (args[0] === "/n24/bin/node" ? said("v24.1.0") : said("", 71));
  await assertFails(checkTools, fakes({ exec }), /install yarn.*corepack enable.*install pnpm/);
  await assertFails(checkTools, fakes({ exec: async () => said("") }), /reinstall Node 24/);
  await assertFails(checkTools, fakes({ canConfine: () => false }), /own Terminal/);
  await assertFails(checkTools, fakes({ confine: (command, args) => ({ command, args, confined: false }) }), /own Terminal/);
  await assertFails(checkTools, fakes({ nodeBinFor: () => ({ ok: false, reason: "none" }) }), /nvm install 24/);
});

test("gh must be the right account with write access", async () => {
  assert.equal((await checkAccount(fakes())).ok, true);
  await assertFails(checkAccount, execSaying(said("someone-else")), /gh auth switch -u safwaankira/);
  for (const view of [said('{"viewerPermission":"READ"}'), said("", 1)]) {
    const exec = async (command, args) => (args[0] === "api" ? said("safwaankira") : view);
    await assertFails(checkAccount, fakes({ exec }), /write access/);
  }
});

test("HEAD must be on origin main with src/ and data/ committed", async () => {
  assert.equal((await checkPushed(fakes())).ok, true);
  const git = (changes) => fakes({ exec: async (command, args) => changes[args[0]] ?? answer(command, args) });
  await assertFails(checkPushed, git({ status: said(" M src/a.mjs\n") }), /commit and push/);
  await assertFails(checkPushed, git({ "ls-remote": said(`${"b".repeat(40)}\trefs/heads/main`) }), /git push/);
  await assertFails(checkPushed, git({ "ls-remote": said("") }), /git push/);
  await assertFails(checkPushed, git({ "rev-parse": said("", 128) }), /could not be read/);
});

test("the manifest must load whole and every repo needs a runner", async () => {
  assert.equal((await checkManifest(fakes())).ok, true);
  const loading = (parcels, rejected = []) => fakes({ loadManifest: async () => ({ parcels, rejected }) });
  await assertFails(checkManifest, loading([], [{ id: "x", reason: "bad" }]), /x: bad/);
  await assertFails(checkManifest, loading([]), /no parcels/);
  await assertFails(checkManifest, loading([{ repo: "o/b" }, { repo: "toString" }]), /for o\/b, toString/);
  await assert.rejects(checkManifest({ ...loading([{ repo: "o/a" }]), rootDir: join(root, "nope") }), /ENOENT/);
});

test("sonar needs the project and one analysis", async () => {
  const urls = [];
  const good = async (url) => {
    urls.push(url);
    return response(200, { analyses: [{}] });
  };
  assert.equal((await checkSonar(fakes({ fetch: good }))).ok, true);
  assert.deepEqual(urls, [
    "https://sonarcloud.io/api/components/show?component=safwaankira_night-customs",
    "https://sonarcloud.io/api/project_analyses/search?project=safwaankira_night-customs",
  ]);
  await assertFails(checkSonar, fakes({ fetch: async () => response(404, {}) }), /HTTP 404/);
  for (const second of [response(200, { analyses: [] }), response(200, {}), response(500, {})]) {
    const fetch = async (url) => (url.includes("components") ? response(200, {}) : second);
    await assertFails(checkSonar, fakes({ fetch }), /push main and wait for the first analysis/);
  }
});
