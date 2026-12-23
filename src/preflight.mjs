// Run by the operator in their own Terminal before the night: every check runs, and anything unknown is a FAIL.

import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import * as nodeFs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { loadManifest } from "./manifest.mjs";
import { canConfine, confine, runProcess, scrubbedEnv, secretDirs } from "./process.mjs";
import { confinedTirion, tirionSupportDir } from "./tirion.mjs";
import { nodeBinFor } from "./toolchain.mjs";
import { parcelEnv } from "./workcopy.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const ACCOUNT = "safwaankira";
const REPO = `${ACCOUNT}/night-customs`;
const SONAR = "https://sonarcloud.io/api";
const PROJECT = `${ACCOUNT}_night-customs`;
const WRITERS = new Set(["WRITE", "MAINTAIN", "ADMIN"]);
const MIN_FREE_BYTES = 9 * 1024 ** 3;
const MIN_BATTERY_PERCENT = 80;
const TIMEOUT_MS = 60_000;
// Either the status leads the line, or it is the first word after the provider's name.
// The mark between name and ok differs with the terminal's encoding, so any run without letters or digits counts.
const AUTH_OK = [/^\s*ok\b.*\banthropic\b/i, /^\s*anthropic\b[^\p{L}\p{N}]+ok\b/iu];
const AUTH_STATUS = ["auth", "status"];

// Only a refusal by the sandbox counts as blocked: a missing file or an offline machine proves nothing.
const PROBE = `import { readFileSync } from "node:fs";
import { connect } from "node:net";

const [secret, dotEnv, own, host, port] = process.argv.slice(2);
const refusal = (error) => (["EPERM", "EACCES"].includes(error.code) ? "blocked" : String(error.code));
function read(path) {
  try {
    readFileSync(path);
    return "ok";
  } catch (error) {
    return refusal(error);
  }
}
const network = await new Promise((resolve) => {
  const socket = connect({ host, port: Number(port) });
  const done = (result) => {
    socket.destroy();
    resolve(result);
  };
  socket.setTimeout(3000, () => done("timeout"));
  socket.on("connect", () => done("ok"));
  socket.on("error", (error) => done(refusal(error)));
});
console.log(JSON.stringify({ secret: read(secret), dotEnv: read(dotEnv), network, own: read(own) }));
`;

// What the confined Inspector must be able to write, and what it still must not see.
const WRITE_PROBE = `import { closeSync, constants, openSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// The targets are one argument: the launch appends flags of its own after ours.
const [inFolder, inRuntime, inHome, sibling, targets] = process.argv.slice(2);
function write(path) {
  try {
    writeFileSync(path, "preflight\\n", { flag: "wx" });
    renameSync(path, path + ".moved");
    rmSync(path + ".moved");
    return "ok";
  } catch (error) {
    return String(error.code);
  }
}
function list(path) {
  try {
    readdirSync(path);
    return "ok";
  } catch (error) {
    return ["EPERM", "EACCES"].includes(error.code) ? "blocked" : String(error.code);
  }
}
function chain(path) {
  const found = [path];
  for (let current = path; current !== dirname(current); current = dirname(current)) found.unshift(dirname(current));
  return found;
}
// Tirion opens each folder on the way, so a stat is not proof enough.
function refused() {
  for (const path of new Set(JSON.parse(targets).flatMap(chain))) {
    try {
      closeSync(openSync(path, constants.O_RDONLY | constants.O_DIRECTORY));
    } catch (error) {
      return path + " (" + error.code + ")";
    }
  }
  return "ok";
}
console.log(JSON.stringify({
  open: refused(), folder: write(inFolder), runtime: write(inRuntime), home: write(inHome), sibling: sibling ? list(sibling) : "none",
}));
`;

const writeProbes = (sibling) => [
  ["open", "ok", "opening every folder on the way"],
  ["folder", "ok", "writing in the inspection folder"],
  ["runtime", "ok", "writing in Application Support/Tirion/runtime"],
  ["home", "ok", "writing in ~/.tirion"],
  ["sibling", sibling ? "blocked" : "none", "listing a sibling folder inside Application Support"],
];

const PROBES = [
  ["secret", "blocked", "reading a secret in a hidden home"],
  ["dotEnv", "blocked", "reading an env file outside the copy"],
  ["network", "blocked", "opening a network connection"],
  ["own", "ok", "reading a file in its own copy"],
];

const pass = (name, detail) => ({ name, ok: true, detail });
const fail = (name, detail) => ({ name, ok: false, detail });
const warn = (name, detail) => ({ name, ok: true, warn: true, detail });
const succeeded = (result) => result?.code === 0 && !result.timedOut;

async function run(deps, command, args, options) {
  const result = await deps.exec(command, args, { cwd: deps.rootDir, timeoutMs: TIMEOUT_MS, ...options });
  // Colour codes would sit between the words the checks look for.
  return { ...result, stdout: stripVTControlCharacters(result.stdout ?? "") };
}

const holdsAwake = (line) => line.includes("(caffeinate)") && line.includes("PreventUserIdleSystemSleep");

/** What still stops a night on battery. */
async function batteryGaps(deps, battery) {
  const gaps = [];
  const percent = Number.parseInt(/\b(\d{1,3})%/.exec(battery)?.[1] ?? "", 10);
  if (!(percent > MIN_BATTERY_PERCENT)) gaps.push(`a charge above ${MIN_BATTERY_PERCENT}%`);
  const assertions = await run(deps, "pmset", ["-g", "assertions"]);
  if (!succeeded(assertions) || !assertions.stdout.split("\n").some(holdsAwake)) {
    gaps.push("caffeinate holding PreventUserIdleSystemSleep (run `caffeinate -i`)");
  }
  return gaps;
}

export async function checkPower(deps) {
  const result = await run(deps, "pmset", ["-g", "batt"]);
  if (succeeded(result) && result.stdout.includes("AC Power")) return pass("power", "on AC power");
  if (!succeeded(result) || !result.stdout.includes("Battery Power")) {
    return fail("power", "plug in the charger (`pmset -g batt` does not say AC Power)");
  }
  const gaps = await batteryGaps(deps, result.stdout);
  if (gaps.length > 0) return fail("power", `plug in the charger; on battery this is missing: ${gaps.join("; ")}`);
  return warn("power", "on battery, held awake by caffeinate: the shift will not survive a closed lid or an empty battery");
}

async function freeBytes(deps) {
  let stats;
  try {
    stats = await deps.fs.statfs(join(deps.rootDir, "runs"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    // runs/ is made by the first shift, on the same volume as the checkout.
    stats = await deps.fs.statfs(deps.rootDir);
  }
  return stats.bavail * stats.bsize;
}

export async function checkDisk(deps) {
  const bytes = await freeBytes(deps);
  const detail = `${(bytes / 1024 ** 3).toFixed(1)} GB free`;
  if (bytes >= MIN_FREE_BYTES) return pass("disk", detail);
  return fail("disk", `free some space: ${detail}, at least 9 GB is needed`);
}

export async function checkNode(deps) {
  const [major, minor] = String(deps.nodeVersion).split(".").map((part) => Number.parseInt(part, 10));
  if (!(major > 22 || (major === 22 && minor >= 18))) return fail("node", `run with Node 22.18 or later, this is ${deps.nodeVersion}`);
  const found = deps.nodeBinFor("24");
  if (!found.ok) return fail("node", `install Node 24 with \`nvm install 24\`: ${found.reason}`);
  return pass("node", `running ${deps.nodeVersion}, Node ${found.version} found for parcels`);
}

/** Whether a finished `tirion auth status` reports the anthropic key as ok. */
export function anthropicOk(result) {
  return succeeded(result) && result.stdout.split("\n").some((line) => AUTH_OK.some((shape) => shape.test(line)));
}

export async function checkTirion(deps) {
  const result = await run(deps, "tirion", AUTH_STATUS, { env: { ...deps.env, DO_NOT_TRACK: "1" } });
  // The rest of the line may describe the key, so it is never printed.
  if (anthropicOk(result)) return pass("tirion", "ok");
  return fail("tirion", "sign in to the anthropic provider, then make sure `tirion auth status` says ok");
}

async function inTempDir(deps, work) {
  const dir = await deps.fs.realpath(await deps.fs.mkdtemp(join(deps.tmpDir, "nc-preflight-")));
  try {
    return await work(dir);
  } finally {
    await deps.fs.rm(dir, { recursive: true, force: true });
  }
}

async function plantProbe(deps, dir) {
  const [copy, home, outside] = ["copy", "home", "outside"].map((name) => join(dir, name));
  for (const path of [copy, home, outside]) await deps.fs.mkdir(path);
  const files = { secret: join(home, "secret.txt"), dotEnv: join(outside, ".env"), own: join(copy, "own.txt") };
  for (const path of Object.values(files)) await deps.fs.writeFile(path, "made up for preflight\n");
  const script = join(copy, "probe.mjs");
  await deps.fs.writeFile(script, PROBE);
  return { copy, home, script, files };
}

/** A failed check for a probe report that is not what was expected, otherwise null. */
function judgeProbe(name, result, expected) {
  let seen;
  try {
    seen = JSON.parse(result.stdout);
  } catch {
    return fail(name, `do not start the night: the probe did not report (exit ${result.code})`);
  }
  const wrong = expected.filter(([key, wanted]) => seen?.[key] !== wanted).map(([key, , what]) => `${what} gave ${seen?.[key]}`);
  if (wrong.length > 0) return fail(name, `do not start the night: ${wrong.join("; ")}`);
  if (!succeeded(result)) return fail(name, `do not start the night: the probe ended with exit ${result.code}`);
  return null;
}

// Resolved out here: the confined probe has no network, DNS included.
async function probeAddress(deps) {
  try {
    return (await deps.lookup(deps.probeTarget.host))?.address ?? null;
  } catch {
    return null;
  }
}

const NOT_CONFINED = "run this in your own Terminal: the macOS sandbox is not available here";

export async function checkSandbox(deps) {
  if (!deps.canConfine()) return fail("sandbox", NOT_CONFINED);
  return inTempDir(deps, async (dir) => {
    const { copy, home, script, files } = await plantProbe(deps, dir);
    const address = await probeAddress(deps);
    if (!address) return fail("sandbox", "offline, so the block could not be proven");
    const args = [script, files.secret, files.dotEnv, files.own, address, String(deps.probeTarget.port)];
    const wrapped = deps.confine(deps.execPath, args, { readWrite: [copy], denyRead: [home] });
    if (!wrapped.confined) return fail("sandbox", NOT_CONFINED);
    const result = await run(deps, wrapped.command, wrapped.args, { cwd: copy, env: scrubbedEnv(home) });
    return judgeProbe("sandbox", result, PROBES) ?? pass("sandbox", "secrets, env files and network are blocked, the copy is readable");
  });
}

async function isFolder(deps, path) {
  try {
    return (await deps.fs.stat(path)).isDirectory();
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

async function canList(deps, path) {
  try {
    await deps.fs.readdir(path);
    return true;
  } catch {
    // A folder macOS itself keeps shut would prove nothing about our profile.
    return false;
  }
}

/** Picked out here, where Application Support can be read. Empty when there is none to try. */
async function siblingFolder(deps, support) {
  const entries = await deps.fs.readdir(support, { withFileTypes: true });
  const names = entries.filter((entry) => entry.isDirectory() && entry.name !== "Tirion").map((entry) => entry.name);
  for (const name of names.toSorted((a, b) => a.localeCompare(b))) {
    if (await canList(deps, join(support, name))) return join(support, name);
  }
  return "";
}

/** A failed check unless the Inspector's own profile really lets it write, otherwise null. */
async function proveWrites(deps, name, dir) {
  const home = deps.env.HOME;
  const runtime = join(tirionSupportDir(home), "runtime");
  const own = join(home, ".tirion");
  if (!(await isFolder(deps, runtime))) {
    return fail(name, "the folder Application Support/Tirion/runtime is missing: run tirion once, then try again");
  }
  if (!(await isFolder(deps, own))) return fail(name, "the folder ~/.tirion is missing: run tirion once, then try again");
  const leases = join(runtime, "file-mutation-leases-v1");
  const deepest = (await isFolder(deps, leases)) ? leases : runtime;
  const sibling = await siblingFolder(deps, join(home, "Library/Application Support"));
  const script = join(dir, "write-probe.mjs");
  await deps.fs.writeFile(script, WRITE_PROBE);
  const unique = `nc-preflight-${randomUUID()}`;
  const planted = [join(runtime, unique), join(own, unique)];
  const targets = [await deps.fs.realpath(deepest), await deps.fs.realpath(own), dir];
  const args = [script, join(dir, unique), ...planted, sibling, JSON.stringify(targets)];
  const wrapped = confinedTirion({ binary: deps.execPath, args, dir, home, confine: deps.confine });
  if (!wrapped.confined) return fail(name, NOT_CONFINED);
  try {
    const result = await run(deps, wrapped.command, wrapped.args, { cwd: dir, env: wrapped.env });
    return judgeProbe(name, result, writeProbes(sibling));
  } finally {
    // The probe removes its own files; this covers one that was killed halfway.
    for (const path of planted.flatMap((file) => [file, `${file}.moved`])) await deps.fs.rm(path, { force: true });
  }
}

/** The inspector's own confinement must still let Tirion reach its sign-in and write. */
export async function checkInspectorSandbox(deps) {
  const name = "inspector sandbox";
  if (!deps.canConfine()) return fail(name, NOT_CONFINED);
  return inTempDir(deps, async (dir) => {
    // `auth status` calls no model, so the run-only flags added for the inspector are cut off again.
    const statusOnly = (binary, args, options) => deps.confine(binary, args.slice(0, AUTH_STATUS.length), options);
    const wrapped = confinedTirion({ args: AUTH_STATUS, dir, home: deps.env.HOME, confine: statusOnly });
    if (!wrapped.confined) return fail(name, NOT_CONFINED);
    const result = await run(deps, wrapped.command, wrapped.args, { cwd: dir, env: wrapped.env });
    if (!anthropicOk(result)) return fail(name, "do not start the night: the confined tirion does not see the anthropic key as ok");
    return (await proveWrites(deps, name, dir)) ?? pass(name, "confined, the anthropic key is ok, and it can write where it must");
  });
}

/** Returns what to do about this tool, or its version. */
async function tryTool(deps, { command, install, hint }, { dir, home, cacheDir, binDir }) {
  // Package managers run as the install step does (Corepack may download them), node as the test step does.
  const readWrite = install ? [dir, home, cacheDir] : [dir, home];
  const wrapped = deps.confine(command, ["--version"], { readWrite, denyRead: deps.secretDirs(), network: install });
  if (!wrapped.confined) return { problem: NOT_CONFINED };
  const result = await run(deps, wrapped.command, wrapped.args, { cwd: dir, env: parcelEnv({ home, binDir, cacheDir }) });
  const version = result.stdout.trim().split("\n").at(-1);
  if (succeeded(result) && version) return { version };
  return { problem: hint };
}

export async function checkTools(deps) {
  const name = "sandboxed tools";
  if (!deps.canConfine()) return fail(name, NOT_CONFINED);
  const found = deps.nodeBinFor("24");
  if (!found.ok) return fail(name, `install Node 24 with \`nvm install 24\`: ${found.reason}`);
  const tools = [
    { label: "node", command: join(found.binDir, "node"), install: false, hint: "node does not run confined: reinstall Node 24" },
    { label: "yarn", command: "yarn", install: true, hint: "install yarn: run `corepack enable` under Node 24" },
    { label: "pnpm", command: "pnpm", install: true, hint: "install pnpm: run `corepack enable` under Node 24" },
  ];
  return inTempDir(deps, async (temp) => {
    const paths = { dir: join(temp, "copy"), home: join(temp, "home"), cacheDir: join(deps.rootDir, "work", "cache"), binDir: found.binDir };
    for (const path of [paths.dir, paths.home, paths.cacheDir]) await deps.fs.mkdir(path, { recursive: true });
    const results = [];
    for (const tool of tools) results.push({ label: tool.label, ...await tryTool(deps, tool, paths) });
    const problems = results.flatMap(({ problem }) => (problem ? [problem] : []));
    if (problems.length > 0) return fail(name, [...new Set(problems)].join("; "));
    return pass(name, results.map(({ label, version }) => `${label} ${version}`).join(", "));
  });
}

export async function checkAccount(deps) {
  const name = "gh account";
  const user = await run(deps, "gh", ["api", "user", "--jq", ".login"]);
  if (!succeeded(user) || user.stdout.trim() !== ACCOUNT) return fail(name, `run \`gh auth switch -u ${ACCOUNT}\``);
  const view = await run(deps, "gh", ["repo", "view", REPO, "--json", "viewerPermission"]);
  const permission = succeeded(view) ? JSON.parse(view.stdout).viewerPermission : undefined;
  if (!WRITERS.has(permission)) return fail(name, `give ${ACCOUNT} write access to ${REPO}`);
  return pass(name, `${ACCOUNT} has ${permission} on ${REPO}`);
}

export async function checkPushed(deps) {
  const head = await run(deps, "git", ["rev-parse", "HEAD"]);
  const remote = await run(deps, "git", ["ls-remote", "origin", "refs/heads/main"]);
  const status = await run(deps, "git", ["status", "--porcelain", "--", "src", "data"]);
  if (![head, remote, status].every(succeeded)) return fail("pushed", "git could not be read: check the checkout and the origin remote");
  if (status.stdout.trim() !== "") return fail("pushed", "commit and push the changes in src/ and data/");
  const sha = head.stdout.trim();
  if (sha === "" || remote.stdout.split(/\s/)[0] !== sha) return fail("pushed", "push this commit: `git push origin HEAD:main`");
  return pass("pushed", `origin main is at ${sha.slice(0, 12)}`);
}

export async function checkManifest(deps) {
  const { parcels, rejected } = await deps.loadManifest(join(deps.rootDir, "data", "manifest.json"));
  const refused = rejected.map(({ id, reason }) => `${id}: ${reason}`).join("; ");
  if (rejected.length > 0) return fail("manifest", `fix the rejected entries: ${refused}`);
  if (parcels.length === 0) return fail("manifest", "data/manifest.json holds no parcels");
  const runners = JSON.parse(await deps.fs.readFile(join(deps.rootDir, "data", "runners.json"), "utf8"));
  const missing = [...new Set(parcels.map(({ repo }) => repo))].filter((repo) => !Object.hasOwn(runners ?? {}, repo));
  if (missing.length > 0) return fail("manifest", `add a runner to data/runners.json for ${missing.join(", ")}`);
  return pass("manifest", `${parcels.length} parcels, every repo has a runner`);
}

const fetchSonar = (deps, path) => deps.fetch(`${SONAR}/${path}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });

export async function checkSonar(deps) {
  const component = await fetchSonar(deps, `components/show?component=${PROJECT}`);
  if (component.status !== 200) return fail("sonar", `import ${REPO} into SonarQube Cloud (HTTP ${component.status})`);
  const response = await fetchSonar(deps, `project_analyses/search?project=${PROJECT}`);
  const analyses = response.status === 200 ? (await response.json()).analyses : undefined;
  if (!Array.isArray(analyses) || analyses.length === 0) return fail("sonar", "push main and wait for the first analysis");
  return pass("sonar", "the project exists and has been analysed");
}

const CHECKS = [
  ["power", checkPower],
  ["disk", checkDisk],
  ["node", checkNode],
  ["tirion", checkTirion],
  ["sandbox", checkSandbox],
  ["inspector sandbox", checkInspectorSandbox],
  ["sandboxed tools", checkTools],
  ["gh account", checkAccount],
  ["pushed", checkPushed],
  ["manifest", checkManifest],
  ["sonar", checkSonar],
];

function defaults() {
  return {
    rootDir: resolve(ROOT), tmpDir: tmpdir(), env: process.env, execPath: process.execPath, nodeVersion: process.versions.node,
    exec: runProcess, fetch: globalThis.fetch, fs: nodeFs, confine, canConfine, secretDirs, nodeBinFor, loadManifest,
    lookup, probeTarget: { host: "registry.npmjs.org", port: 443 }, log: console.log,
  };
}

function label(result) {
  if (!result.ok) return "FAIL";
  return result.warn ? "WARN" : "PASS";
}

export async function main(overrides = {}) {
  const deps = { ...defaults(), ...overrides };
  let failed = false;
  for (const [name, check] of CHECKS) {
    let result;
    try {
      result = await check(deps);
    } catch (error) {
      // Only the tirion check handles a secret, and it never throws one: exec resolves for every outcome.
      result = fail(name, `the check could not run: ${error.message}`);
    }
    failed ||= !result.ok;
    deps.log(`${label(result)}  ${result.name}: ${result.detail.replaceAll("\n", " ")}`);
  }
  return failed ? 1 : 0;
}

if (import.meta.main ?? process.argv[1] === resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = await main();
}
