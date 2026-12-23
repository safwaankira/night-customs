import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkExhibitSource } from "./exhibit-policy.mjs";
import { confine, runProcess, scrubbedEnv, secretDirs } from "./process.mjs";

const EXHIBIT_FILE = "night-customs-exhibit.test.mjs";
const REPORTER = fileURLToPath(new URL("exhibit-reporter.mjs", import.meta.url));
// Real parcels are TypeScript. node:test hands these on to the process that runs the exhibit.
const TYPESCRIPT_FLAGS = [
  "--import", fileURLToPath(new URL("ts-resolver.mjs", import.meta.url)),
  "--experimental-transform-types", "--disable-warning=ExperimentalWarning",
];

function parseReport(stdout) {
  try {
    return stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line));
  } catch {
    // A truncated or polluted report proves nothing.
    return [];
  }
}

function isAssertion(test) {
  return test.failureType === "testCodeFailure" && test.errorCode === "ERR_ASSERTION" && test.errorName === "AssertionError";
}

function classify(result, tests) {
  if (result.timedOut || result.signal || tests.length === 0) return "broken";
  if (tests.some((test) => test.skipped || test.todo)) return "broken";
  const failed = tests.filter((test) => !test.ok);
  if (failed.length === 0) return result.code === 0 ? "pass" : "broken";
  return result.code === 1 && failed.every(isAssertion) ? "assertion-failure" : "broken";
}

async function runOnce(dir, home, { timeoutMs, run, nodeBin }) {
  const args = [...TYPESCRIPT_FLAGS, "--test", `--test-reporter=${REPORTER}`, EXHIBIT_FILE];
  const wrapped = confine(nodeBin, args, { readWrite: [dir, home], denyRead: secretDirs() });
  const result = await run(wrapped.command, wrapped.args, { cwd: dir, env: scrubbedEnv(home), timeoutMs });
  const tests = parseReport(result.stdout);
  return {
    status: classify(result, tests),
    code: result.code,
    timedOut: result.timedOut,
    tests,
    failed: tests.filter((test) => !test.ok).map((test) => test.name).sort((a, b) => a.localeCompare(b)),
    durationMs: result.durationMs,
    confined: wrapped.confined,
  };
}

async function repeat(dir, home, options) {
  const results = [];
  for (let index = 0; index < options.runs; index += 1) results.push(await runOnce(dir, home, options));
  return results;
}

/** Writes the exhibit into both copies and always takes back exactly what it wrote. */
async function withExhibit(dirs, source, work) {
  const written = [];
  try {
    for (const dir of dirs) {
      const path = join(dir, EXHIBIT_FILE);
      await writeFile(path, source, { flag: "wx" });
      written.push(path);
    }
    return await work();
  } finally {
    for (const path of written) await rm(path, { force: true });
  }
}

function headProblem(head) {
  if (head.some((result) => result.timedOut)) return "The exhibit timed out on head.";
  const crash = head.flatMap((result) => result.tests).find((test) => !test.ok && !isAssertion(test));
  if (crash) {
    return `Head broke with ${crash.errorName ?? "an error"} instead of failing an assertion, so this is void even if the fault is real.`;
  }
  if (head.some((result) => result.status === "pass")) return "The exhibit passed on head, so it shows no change.";
  if (head.some((result) => result.status !== "assertion-failure")) return "Head did not give a clean assertion failure.";
  const names = new Set(head.map((result) => JSON.stringify(result.failed)));
  return names.size === 1 ? null : "Different tests failed on different head runs.";
}

function judge(base, head) {
  if (base.some((result) => result.status !== "pass")) return "The exhibit did not pass every run on base.";
  return headProblem(head);
}

export async function weighExhibit({ source, baseDir, headDir, runs = 5, timeoutMs = 30_000, run = runProcess, nodeBin = process.execPath }) {
  const policy = checkExhibitSource(source);
  const weighed = { accepted: false, voidReason: null, policy, base: [], head: [], confined: false };
  if (!policy.ok) return { ...weighed, voidReason: `The exhibit broke the rules: ${policy.problems[0]}.` };
  if (!Number.isInteger(runs) || runs < 1) return { ...weighed, voidReason: "The scales were asked for no runs." };
  let home;
  try {
    home = await mkdtemp(join(tmpdir(), "nc-scales-"));
    const dirs = [resolve(baseDir), resolve(headDir)];
    await withExhibit(dirs, source, async () => {
      const options = { runs, timeoutMs, run, nodeBin };
      weighed.base = await repeat(dirs[0], home, options);
      weighed.head = await repeat(dirs[1], home, options);
    });
    weighed.voidReason = judge(weighed.base, weighed.head);
    weighed.accepted = weighed.voidReason === null;
    weighed.confined = [...weighed.base, ...weighed.head].every((result) => result.confined);
  } catch (error) {
    weighed.voidReason = error.code === "EEXIST"
      ? `A file named ${EXHIBIT_FILE} is already in the parcel.`
      : `The scales could not run: ${error.message.split("\n", 1)[0]}.`;
  } finally {
    if (home) await rm(home, { recursive: true, force: true });
  }
  return weighed;
}
