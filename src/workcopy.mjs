import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, delimiter, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { canConfine as sandboxAvailable, confine as sandbox, runProcess, scrubbedEnv, secretDirs } from "./process.mjs";
import { outputTail, scrub } from "./scrub.mjs";
import { nodeBinFor } from "./toolchain.mjs";

const STEP_TIMEOUT_MS = 5 * 60 * 1000;
// A first download of a real project's dependencies can far outlast a build or a test run.
const INSTALL_TIMEOUT_MS = 15 * 60 * 1000;
const DEFAULT_CACHE_DIR = fileURLToPath(new URL("../work/cache", import.meta.url));
const DIFF_CAP = 200 * 1024;
// Room to drop node_modules sections before the real cap is applied.
const RAW_DIFF_CAP = 5 * 1024 * 1024;
const OUTPUT_KEPT = 4000;
// The capture keeps the start of a stream, so it must be roomy for the end of a long log to be in it.
const STEP_MAX_OUTPUT = 5 * 1024 * 1024;
const SHELL_CHARS = /[;&|<>`$()\\'"*?{}[\]\n\r]/;
// Text that would switch install scripts back on; a shell line cannot be rewritten safely, so it is refused.
const SCRIPTS_BACK_ON = /--no-ignore-scripts|ignore[-_]scripts[= ]["']?false|enable_?scripts[= ]["']?true/i;
const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn"]);
const UNOPENED = "could not open the parcel";
const UNCONFINED = "the OS sandbox is not available, so third-party code was not run";

/** Returns an argv array, or null when the command is missing or malformed. */
function parseCommand(command) {
  if (typeof command === "string") {
    const words = command.split(/\s+/).filter(Boolean);
    if (words.length === 0) return null;
    // A shell is acceptable only because the operator writes the manifest, never the PR, and the step stays confined.
    return SHELL_CHARS.test(command) ? ["/bin/sh", "-c", command] : words;
  }
  const valid = Array.isArray(command) && command.length > 0 && command.every((word) => typeof word === "string" && word !== "");
  return valid ? [...command] : null;
}

function withoutScripts(argv) {
  const manager = basename(argv[0]) === "corepack" ? argv[1] : basename(argv[0]);
  if (!PACKAGE_MANAGERS.has(manager)) return argv;
  const kept = argv.filter((word, index) => {
    const override = word === "--no-ignore-scripts" || word.startsWith("--ignore-scripts=");
    const value = argv[index - 1] === "--ignore-scripts" && (word === "false" || word === "true");
    return !override && !value && word !== "--ignore-scripts";
  });
  // Yarn 2+ rejects --ignore-scripts as a syntax error; its scripts are already off through YARN_ENABLE_SCRIPTS.
  if (manager === "yarn") return kept;
  return [...kept, "--ignore-scripts"];
}

function planSteps(parcel) {
  const steps = [];
  for (const name of ["install", "build", "test"]) {
    const raw = parcel[`${name}Command`];
    if (raw === undefined || raw === null) continue;
    const argv = parseCommand(raw);
    if (!argv) return null;
    const shellInstall = name === "install" && typeof raw === "string" && SHELL_CHARS.test(raw);
    if (shellInstall && SCRIPTS_BACK_ON.test(raw)) return null;
    steps.push({ name, argv: name === "install" ? withoutScripts(argv) : argv });
  }
  return steps.some((step) => step.name === "test") ? steps : null;
}

function gitEnv(home) {
  return scrubbedEnv(home, { GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" });
}

async function copyFixture(fixture, { baseDir, headDir }) {
  const filter = (source) => ![".git", "node_modules"].includes(basename(source));
  const options = { recursive: true, filter, verbatimSymlinks: true };
  await cp(resolve(fixture.base), baseDir, options);
  await cp(resolve(fixture.base), headDir, options);
  if (fixture.overlay) await cp(resolve(fixture.overlay), headDir, { ...options, force: true });
}

function failureOf(side, step, { code, timedOut, tail }) {
  return { side, step, code, timedOut, tail };
}

function reasonFor({ side, step, code, timedOut }) {
  const exit = code === null ? "did not run" : `ended with exit ${code}`;
  return `${UNOPENED}: ${step} step of the ${side} copy ${timedOut ? "timed out" : exit}`;
}

function gitTrouble(side, step, result) {
  const error = new Error(`git ${step} failed: ${result.stderr.trim()}`);
  error.failure = failureOf(side, step, { ...result, tail: outputTail(result) });
  return error;
}

async function checkout({ url, sha, side, dir, home }, run) {
  await mkdir(dir, { recursive: true });
  const commands = [
    ["init", "--quiet"],
    ["-c", "credential.helper=", "fetch", "--quiet", "--depth", "1", "--no-tags", url, sha],
    ["-c", "advice.detachedHead=false", "checkout", "--quiet", "FETCH_HEAD"],
  ];
  for (const args of commands) {
    const result = await run("git", args, { cwd: dir, env: gitEnv(home), timeoutMs: STEP_TIMEOUT_MS });
    if (result.code !== 0) throw gitTrouble(side, "fetch", result);
  }
  await rm(join(dir, ".git"), { recursive: true, force: true });
}

async function fetchReal(parcel, { baseDir, headDir, home }, run) {
  const { repo, baseSha, headSha } = parcel;
  const [owner, name, ...rest] = String(repo).split("/");
  const safe = (part) => /^[\w.-]+$/.test(part ?? "") && !/^\.+$/.test(part);
  if (rest.length > 0 || !safe(owner) || !safe(name)) throw new Error("repo is not owner/name");
  if (![baseSha, headSha].every((sha) => /^[0-9a-f]{40}$/i.test(sha ?? ""))) throw new Error("sha is not 40 hex characters");
  const url = `https://github.com/${owner}/${name}.git`;
  await checkout({ url, sha: baseSha, side: "before", dir: baseDir, home }, run);
  await checkout({ url, sha: headSha, side: "after", dir: headDir, home }, run);
}

/** Taken before install so dependencies and build output never show up as the PR's changes. */
async function diffCopies(workDir, home, run) {
  const args = ["diff", "--no-index", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--", "base", "head"];
  const result = await run("git", args, { cwd: workDir, env: gitEnv(home), timeoutMs: STEP_TIMEOUT_MS, maxOutput: RAW_DIFF_CAP + 1 });
  if (result.code !== 0 && result.code !== 1) throw gitTrouble("after", "diff", result);
  const diff = result.stdout
    .split(/^(?=diff --git )/m)
    .filter((section) => !section.split("\n", 1)[0].includes("/node_modules/"))
    .join("");
  const capped = Buffer.byteLength(result.stdout) > RAW_DIFF_CAP || Buffer.byteLength(diff) > DIFF_CAP;
  return { diff: capped ? Buffer.from(diff).subarray(0, DIFF_CAP).toString("utf8") : diff, capped };
}

const CACHE_PACKAGE = `${JSON.stringify({ type: "commonjs" }, null, 2)}\n`;

/**
 * Corepack's yarn.js sits in the cache, which lives under this repo whose package.json says module;
 * Node would load it as ESM and it would crash. A different or unreadable file is replaced.
 */
export async function pinCommonjs(cacheDir) {
  const file = join(cacheDir, "package.json");
  const current = await readFile(file, "utf8").catch(() => null);
  if (current !== CACHE_PACKAGE) await writeFile(file, CACHE_PACKAGE);
}

/** Download caches only; everything else a package manager keeps stays in the parcel's own HOME. */
function cacheEnv(cacheDir) {
  if (!cacheDir) return {};
  const yarn = join(cacheDir, "yarn");
  const pnpm = join(cacheDir, "pnpm");
  return {
    COREPACK_HOME: join(cacheDir, "corepack"),
    npm_config_cache: join(cacheDir, "npm"),
    YARN_GLOBAL_FOLDER: yarn,
    YARN_CACHE_FOLDER: yarn,
    npm_config_store_dir: pnpm,
    pnpm_config_store_dir: pnpm,
  };
}

/** The environment a parcel's own code runs in, for its test suite and for an exhibit alike. */
export function parcelEnv({ home, binDir, cacheDir }) {
  const path = [binDir, process.env.PATH].filter(Boolean).join(delimiter);
  // pnpm 11 no longer reads npm_config_*, so it needs its own switch.
  const switches = { PATH: path, YARN_ENABLE_SCRIPTS: "false", pnpm_config_ignore_scripts: "true" };
  return scrubbedEnv(home, { ...switches, ...cacheEnv(cacheDir) });
}

async function runStep(step, dir, { home, binDir, cacheDir, run, confine }) {
  const [command, ...args] = step.argv;
  const install = step.name === "install";
  // Build and test run the PR's own code: writing the shared cache there would let one parcel poison another.
  const readWrite = install ? [dir, home, cacheDir] : [dir, home];
  const wrapped = confine(command, args, { readWrite, denyRead: secretDirs(), network: install });
  const env = parcelEnv({ home, binDir, cacheDir });
  const timeoutMs = install ? INSTALL_TIMEOUT_MS : STEP_TIMEOUT_MS;
  const result = await run(wrapped.command, wrapped.args, { cwd: dir, env, timeoutMs, maxOutput: STEP_MAX_OUTPUT });
  return { ...result, confined: wrapped.confined };
}

// Without one of its own (Yarn PnP), Vite walks up to this repo's node_modules and the sandbox refuses the write.
// Not recursive: the copy exists, and whatever already holds the name, a link included, stays untouched.
async function ownNodeModules(dir) {
  try {
    await mkdir(join(dir, "node_modules"));
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
}

async function runSuite(steps, dir, context) {
  let durationMs = 0;
  let confined = true;
  let last;
  for (const step of steps) {
    const result = await runStep(step, dir, context);
    durationMs += result.durationMs ?? 0;
    confined &&= result.confined;
    last = { ...result, step: step.name };
    if (result.code !== 0 || result.timedOut) break;
    if (step.name === "install") await ownNodeModules(dir);
  }
  const ok = last.code === 0 && !last.timedOut;
  return {
    ok,
    ...(!ok && { tail: outputTail(last) }),
    step: last.step,
    code: last.code,
    timedOut: last.timedOut,
    stdout: last.stdout.slice(-OUTPUT_KEPT),
    stderr: last.stderr.slice(-OUTPUT_KEPT),
    durationMs,
    confined,
  };
}

async function prepare(parcel, paths, run) {
  // A half-made copy from a killed run must never be reused.
  for (const dir of Object.values(paths)) await rm(dir, { recursive: true, force: true });
  await mkdir(paths.home, { recursive: true });
  if (parcel.fixture) await copyFixture(parcel.fixture, paths);
  else await fetchReal(parcel, paths, run);
}

async function inspectCopies(parcel, workDir, { run, resolveNode, cacheDir, confine }, outcome) {
  const paths = { baseDir: join(workDir, "base"), headDir: join(workDir, "head"), home: join(workDir, "home") };
  Object.assign(outcome, { baseDir: paths.baseDir, headDir: paths.headDir });
  const steps = planSteps(parcel);
  if (!steps) return UNOPENED;
  const node = resolveNode(parcel.nodeVersion);
  if (!node.ok) return node.reason;
  outcome.nodeBin = join(node.binDir, "node");
  const context = { home: paths.home, binDir: node.binDir, run, confine };
  if (!parcel.fixture || steps.some((step) => step.name === "install")) {
    context.cacheDir = resolve(cacheDir);
    await mkdir(context.cacheDir, { recursive: true });
    await pinCommonjs(context.cacheDir);
    outcome.cacheDir = context.cacheDir;
  }
  await prepare(parcel, paths, run);
  const { diff, capped } = await diffCopies(workDir, paths.home, run);
  outcome.diff = diff;
  if (capped) return "parcel too big to inspect";
  outcome.base = await runSuite(steps, paths.baseDir, context);
  outcome.confined = outcome.base.confined;
  if (!outcome.base.ok) {
    outcome.failure = failureOf("before", outcome.base.step, outcome.base);
    return reasonFor(outcome.failure);
  }
  outcome.head = await runSuite(steps, paths.headDir, context);
  outcome.confined &&= outcome.head.confined;
  // A PR whose install or build breaks is not opened; its tests failing is still the finding.
  if (!outcome.head.ok && outcome.head.step !== "test") {
    outcome.failure = failureOf("after", outcome.head.step, outcome.head);
    return reasonFor(outcome.failure);
  }
  return null;
}

export async function unpackParcel(parcel, workDir, options = {}) {
  const { run = runProcess, resolveNode = nodeBinFor, cacheDir = DEFAULT_CACHE_DIR, confine = sandbox } = options;
  const { requireConfinement = !parcel.fixture, canConfine = sandboxAvailable } = options;
  const outcome = {
    ok: false, reason: null, baseDir: null, headDir: null, diff: "", base: null, head: null, confined: false, nodeBin: null,
    cacheDir: null, failure: null,
  };
  // Not even fetched: nothing of a stranger's is wanted on a machine that cannot hold it.
  if (requireConfinement && !canConfine()) return { ...outcome, reason: UNCONFINED };
  try {
    outcome.reason = await inspectCopies(parcel, resolve(workDir), { run, resolveNode, cacheDir, confine }, outcome);
    outcome.ok = outcome.reason === null;
  } catch (error) {
    outcome.failure = error.failure ?? null;
    outcome.reason = outcome.failure ? reasonFor(outcome.failure) : UNOPENED;
    outcome.error = scrub(error.message);
  }
  return outcome;
}
