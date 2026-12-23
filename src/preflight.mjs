// Run by the operator in their own Terminal before the night: every check runs, and anything unknown is a FAIL.

import * as nodeFs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadManifest } from "./manifest.mjs";
import { canConfine, confine, runProcess, scrubbedEnv, secretDirs } from "./process.mjs";
import { confinedTirion } from "./tirion.mjs";
import { nodeBinFor } from "./toolchain.mjs";
import { parcelEnv } from "./workcopy.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const ACCOUNT = "safwaankira";
const REPO = `${ACCOUNT}/night-customs`;
const SONAR = "https://sonarcloud.io/api";
const PROJECT = `${ACCOUNT}_night-customs`;
const WRITERS = new Set(["WRITE", "MAINTAIN", "ADMIN"]);
const MIN_FREE_BYTES = 12 * 1024 ** 3;
const TIMEOUT_MS = 60_000;
// Either the status leads the line, or it is the first word after the provider's name.
const AUTH_OK = [/^\s*ok\b.*\banthropic\b/i, /^\s*anthropic\b[\s:=|+-]+ok\b/i];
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

const PROBES = [
  ["secret", "blocked", "reading a secret in a hidden home"],
  ["dotEnv", "blocked", "reading an env file outside the copy"],
  ["network", "blocked", "opening a network connection"],
  ["own", "ok", "reading a file in its own copy"],
];

const pass = (name, detail) => ({ name, ok: true, detail });
const fail = (name, detail) => ({ name, ok: false, detail });
const succeeded = (result) => result?.code === 0 && !result.timedOut;
const run = (deps, command, args, options = {}) => deps.exec(command, args, { cwd: deps.rootDir, timeoutMs: TIMEOUT_MS, ...options });

export async function checkPower(deps) {
  const result = await run(deps, "pmset", ["-g", "batt"]);
  if (succeeded(result) && result.stdout.includes("AC Power")) return pass("power", "on AC power");
  return fail("power", "plug in the charger (`pmset -g batt` does not say AC Power)");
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
  return fail("disk", `free some space: ${detail}, at least 12 GB is needed`);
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

function judgeProbe(result) {
  let seen;
  try {
    seen = JSON.parse(result.stdout);
  } catch {
    return fail("sandbox", `do not start the night: the probe did not report (exit ${result.code})`);
  }
  const wrong = PROBES.filter(([key, wanted]) => seen?.[key] !== wanted).map(([key, , what]) => `${what} gave ${seen?.[key]}`);
  if (wrong.length > 0) return fail("sandbox", `do not start the night: ${wrong.join("; ")}`);
  if (!succeeded(result)) return fail("sandbox", `do not start the night: the probe ended with exit ${result.code}`);
  return pass("sandbox", "secrets, env files and network are blocked, the copy is readable");
}

const NOT_CONFINED = "run this in your own Terminal: the macOS sandbox is not available here";

export async function checkSandbox(deps) {
  if (!deps.canConfine()) return fail("sandbox", NOT_CONFINED);
  return inTempDir(deps, async (dir) => {
    const { copy, home, script, files } = await plantProbe(deps, dir);
    const { host, port } = deps.probeTarget;
    const args = [script, files.secret, files.dotEnv, files.own, host, String(port)];
    const wrapped = deps.confine(deps.execPath, args, { readWrite: [copy], denyRead: [home] });
    if (!wrapped.confined) return fail("sandbox", NOT_CONFINED);
    return judgeProbe(await run(deps, wrapped.command, wrapped.args, { cwd: copy, env: scrubbedEnv(home) }));
  });
}

/** The inspector's own confinement must still let Tirion reach its sign-in. */
export async function checkInspectorSandbox(deps) {
  const name = "inspector sandbox";
  if (!deps.canConfine()) return fail(name, NOT_CONFINED);
  return inTempDir(deps, async (dir) => {
    // `auth status` calls no model, so the run-only flags added for the inspector are cut off again.
    const statusOnly = (binary, args, options) => deps.confine(binary, args.slice(0, AUTH_STATUS.length), options);
    const wrapped = confinedTirion({ args: AUTH_STATUS, dir, home: deps.env.HOME, confine: statusOnly });
    if (!wrapped.confined) return fail(name, NOT_CONFINED);
    const result = await run(deps, wrapped.command, wrapped.args, { cwd: dir, env: wrapped.env });
    if (anthropicOk(result)) return pass(name, "confined, and the anthropic key is ok");
    return fail(name, "do not start the night: the confined tirion does not see the anthropic key as ok");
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
    probeTarget: { host: "1.1.1.1", port: 443 }, log: console.log,
  };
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
    deps.log(`${result.ok ? "PASS" : "FAIL"}  ${result.name}: ${result.detail.replaceAll("\n", " ")}`);
  }
  return failed ? 1 : 0;
}

if (import.meta.main ?? process.argv[1] === resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = await main();
}
