// Run by the operator before the night: one small real Inspector run, to prove it can still write under our sandbox.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inspectorArgs } from "./officers.mjs";
import { confine, runProcess } from "./process.mjs";
import { outputTail, scrub } from "./scrub.mjs";
import { confinedTirion, parseTirionResult } from "./tirion.mjs";
import { toolFailures } from "./tool-events.mjs";

const MODEL = "claude-haiku-5-5";
const MAX_MODEL_REQUESTS = 6;
const TIMEOUT_SEC = 90;
const KILL_GRACE_SEC = 30;
const LOG_TIMEOUT_MS = 30_000;
const MAX_DENIALS = 20;
const LOG_ARGS = [
  "show", "--last", "2m", "--style", "compact",
  "--predicate", 'eventMessage CONTAINS "deny(" AND eventMessage CONTAINS "tirion"',
];
const TASK = 'Write the file hello.txt containing "hello". Then edit note.txt so it says "two" instead of "one". Then answer exactly DONE.';

function holds(path, wanted) {
  try {
    return readFileSync(path, "utf8").trim() === wanted;
  } catch {
    return false;
  }
}

function resultText(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

async function deniedPaths(deps) {
  const log = await deps.exec("/usr/bin/log", LOG_ARGS, { timeoutMs: LOG_TIMEOUT_MS, maxOutput: 2_000_000 });
  if (log.code !== 0 || log.timedOut) return ["the sandbox log could not be read"];
  const found = [...new Set(log.stdout.match(/deny\(\d+\) [^\n]+/g))].slice(0, MAX_DENIALS);
  return found.length > 0 ? found.map((line) => scrub(line.trim())) : ["the sandbox log shows no denial"];
}

async function explain(deps, outcome, parsed) {
  const events = toolFailures(outcome.stdout);
  const errors = events.failures.map(({ tool, error }) => `tool error: ${tool}: ${scrub(error)}`);
  if (!events.readable) errors.push(`the tool events could not be read: ${outputTail(outcome)}`);
  if (parsed.error) errors.push(`run error: ${scrub(parsed.error)}`);
  for (const line of [...errors, ...await deniedPaths(deps)]) deps.log(line);
}

async function attempt(deps, runDir) {
  const dir = join(runDir, "inspect");
  mkdirSync(dir);
  writeFileSync(join(dir, "note.txt"), "one\n");
  const resultFile = join(runDir, "inspect-result.json");
  const args = inspectorArgs({
    model: MODEL, cwd: dir, sandbox: { flag: "required" }, resultFile, timeoutSec: TIMEOUT_SEC, maxModelRequests: MAX_MODEL_REQUESTS,
  });
  const wrapped = confinedTirion({ binary: deps.binary, args, dir: runDir, home: deps.home, confine: deps.confine });
  if (!wrapped.confined) {
    deps.log("FAIL  inspector check: the OS sandbox is not available, so nothing was run");
    return 1;
  }
  const outcome = await deps.exec(wrapped.command, wrapped.args, {
    cwd: dir, env: wrapped.env, stdin: TASK, timeoutMs: (TIMEOUT_SEC + KILL_GRACE_SEC) * 1000, maxOutput: 20_000_000,
  });
  const parsed = parseTirionResult(resultText(resultFile));
  const passed = holds(join(dir, "hello.txt"), "hello") && holds(join(dir, "note.txt"), "two");
  const cost = parsed.costUsd === null ? "cost unknown" : `$${parsed.costUsd.toFixed(4)}`;
  const verdict = passed ? "PASS  inspector check: it wrote and edited under the sandbox" : "FAIL  inspector check: the files are not as asked";
  deps.log(`${verdict} (${(outcome.durationMs / 1000).toFixed(1)} s, ${cost})`);
  if (passed) return 0;
  await explain(deps, outcome, parsed);
  return 1;
}

function defaults() {
  return {
    rootDir: resolve(fileURLToPath(new URL("..", import.meta.url))), home: homedir(), binary: "tirion",
    confine, exec: runProcess, log: console.log,
  };
}

export async function main(overrides = {}) {
  const deps = { ...defaults(), ...overrides };
  let runDir;
  try {
    const work = join(deps.rootDir, "work");
    mkdirSync(work, { recursive: true });
    runDir = mkdtempSync(join(work, "inspectorcheck-"));
    return await attempt(deps, runDir);
  } catch (error) {
    deps.log(`FAIL  inspector check: it could not run: ${scrub(error.message)}`);
    return 1;
  } finally {
    if (runDir) rmSync(runDir, { recursive: true, force: true });
  }
}

if (import.meta.main ?? process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
