import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, posix, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { checkExhibitSource, parcelImports } from "./exhibit-policy.mjs";
import { findCrash } from "./exhibit-reporter.mjs";
import { contradictsOwnTests } from "./own-tests.mjs";
import { confine as sandbox, runProcess, secretDirs } from "./process.mjs";
import { FIXTURE_RUNNER } from "./runners.mjs";
import { parcelEnv } from "./workcopy.mjs";

const REPORTER = fileURLToPath(new URL("exhibit-reporter.mjs", import.meta.url));
const VITEST_REPORTER = fileURLToPath(new URL("vitest-reporter.mjs", import.meta.url));
// Real parcels are TypeScript. node:test hands these on to the process that runs the exhibit.
const TYPESCRIPT_FLAGS = [
  "--import", fileURLToPath(new URL("ts-resolver.mjs", import.meta.url)),
  "--experimental-transform-types", "--disable-warning=ExperimentalWarning",
];
const HARNESS = "night-customs: every imported name exists";
const MISSING_NAME = "a name the exhibit imports is missing on one side";
const HARNESSES = {
  vitest: {
    imports: 'import { expect as __ncExpect, test as __ncTest } from "vitest";',
    check: (name) => `__ncExpect(typeof ${name}, "${name}").not.toBe("undefined");`,
  },
  "node-test": {
    imports: 'import { test as __ncTest } from "node:test";\nimport __ncAssert from "node:assert/strict";',
    check: (name) => `__ncAssert.notEqual(typeof ${name}, "undefined", "${name}");`,
  },
};

/** A missing export reads as undefined under some runners, which must never pass for a change. */
function withHarness(source, kind) {
  const { imports, check } = HARNESSES[kind];
  const checks = parcelImports(source).map((name) => `  ${check(name)}`);
  return [source, imports, `__ncTest("${HARNESS}", () => {`, ...checks, "});", ""].join("\n");
}

function parseReport(text) {
  try {
    return text.split("\n").filter(Boolean).map((line) => JSON.parse(line));
  } catch {
    // A truncated or polluted report proves nothing.
    return [];
  }
}

async function readReport(file) {
  try {
    return parseReport(await readFile(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

function isAssertion(test) {
  return test.failureType === "testCodeFailure"
    && (test.errorName === "AssertionError" || test.errorCode === "ERR_ASSERTION")
    && test.hasExpected === true && test.hasActual === true
    && test.expected !== test.actual
    && !findCrash(test.message, test.expected, test.actual);
}

const sorted = (names) => [...names].sort((a, b) => a.localeCompare(b));
const testNames = (result) => JSON.stringify(sorted(new Set(result.tests.map((test) => test.name))));
const didNotRun = (test) => test.skipped || test.todo;

function commandFor(runner, nodeBin) {
  const file = posix.relative(runner.cwd, posix.join(runner.exhibitDir, runner.exhibitFile));
  if (runner.kind === "node-test") {
    return [nodeBin, [...TYPESCRIPT_FLAGS, "--test", `--test-reporter=${REPORTER}`, file, ...runner.args]];
  }
  const [command, ...start] = runner.command;
  const flags = [`--reporter=${VITEST_REPORTER}`, "--coverage.enabled=false", "--typecheck.enabled=false", "--retry=0"];
  return [command === "node" ? nodeBin : command, [...start, file, ...runner.args, ...flags]];
}

async function runOnce(copy, report, { home, runner, timeoutMs, run, confine, nodeBin, cacheDir }) {
  const [program, args] = commandFor(runner, nodeBin);
  const wrapped = confine(program, args, { readWrite: [copy, home], denyRead: secretDirs() });
  if (!runner.fixture && !wrapped.confined) throw new Error("the OS sandbox is not available, so third-party code was not run");
  const env = { ...parcelEnv({ home, binDir: dirname(nodeBin), cacheDir }), NC_REPORT_FILE: report };
  const result = await run(wrapped.command, wrapped.args, { cwd: join(copy, runner.cwd), env, timeoutMs });
  return { ...result, tests: await readReport(report), confined: wrapped.confined };
}

/** What one run shows by itself; comparing runs is the judge's job. */
function classify({ tests, code, timedOut, signal }, exhibitPaths) {
  if (timedOut || signal || !Number.isInteger(code) || tests.some(didNotRun)) return "broken";
  const fromExhibit = tests.every((test) => exhibitPaths.has(test.file));
  const harnessPassed = tests.some((test) => test.name === HARNESS && test.ok);
  const ownTests = tests.some((test) => test.name !== HARNESS);
  if (!fromExhibit || !harnessPassed || !ownTests) return "broken";
  const failed = tests.filter((test) => !test.ok);
  if (failed.length === 0) {
    const distinct = new Set(tests.map((test) => test.name)).size === tests.length;
    return code === 0 && distinct ? "pass" : "broken";
  }
  return code !== 0 && failed.every(isAssertion) ? "assertion-failure" : "broken";
}

async function repeat(copy, side, options) {
  const path = join(copy, options.runner.exhibitDir, options.runner.exhibitFile);
  const exhibitPaths = new Set([path, await realpath(path)]);
  const results = [];
  for (let index = 0; index < options.runs; index += 1) {
    const result = await runOnce(copy, join(options.home, `${side}-${index}.jsonl`), options);
    results.push({
      status: classify(result, exhibitPaths),
      code: result.code,
      timedOut: result.timedOut,
      tests: result.tests,
      failed: sorted(new Set(result.tests.filter((test) => !test.ok).map((test) => test.name))),
      durationMs: result.durationMs,
      confined: result.confined,
    });
  }
  return results;
}

/** Refuses a folder that a link inside the parcel leads out of the copy. */
async function assertInside(copy, folder) {
  const root = await realpath(copy);
  const real = await realpath(join(copy, folder));
  if (real !== root && !real.startsWith(`${root}${sep}`)) throw new Error(`${folder} leads outside the parcel`);
}

async function removeOwnLeftover(path, text) {
  try {
    // Only an exact copy of what would be written now: a killed weighing left it.
    if (await readFile(path, "utf8") === text) await rm(path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

/** Writes the exhibit into both copies and always takes back exactly what it wrote. */
async function withExhibit(copies, runner, text, work) {
  const written = [];
  try {
    for (const copy of copies) {
      await assertInside(copy, runner.cwd);
      await assertInside(copy, runner.exhibitDir);
      const path = join(copy, runner.exhibitDir, runner.exhibitFile);
      await removeOwnLeftover(path, text);
      await writeFile(path, text, { flag: "wx" });
      written.push(path);
    }
    return await work();
  } finally {
    for (const path of written) await rm(path, { force: true });
  }
}

function headProblem(base, head) {
  const failing = head.map((result) => JSON.stringify(result.failed));
  if (head.every((result) => result.failed.length > 0) && new Set(failing).size > 1) {
    return "Different tests failed on different head runs.";
  }
  const crash = head.flatMap((result) => result.tests).find((test) => !test.ok && !isAssertion(test));
  if (crash) {
    const marker = findCrash(crash.message, crash.expected, crash.actual);
    const thrown = crash.errorName === "AssertionError" ? null : crash.errorName;
    const name = thrown ?? marker ?? crash.errorName ?? "an error";
    return `Head broke with ${name} instead of failing an assertion, so this is void even if the fault is real.`;
  }
  if (head.some((result) => result.status === "pass")) return "The exhibit passed on head, so it shows no change.";
  if (head.some((result) => result.status !== "assertion-failure")) return "Head did not give a clean assertion failure.";
  if (head.some((result) => testNames(result) !== testNames(base[0]))) return "Head did not run the same tests as base.";
  const values = head.map((result) => JSON.stringify(sorted(result.tests
    .filter((test) => !test.ok)
    .map((test) => JSON.stringify([test.name, test.actual])))));
  return new Set(values).size === 1 ? null : "Head gave different values on different runs.";
}

function judge(base, head) {
  if (base.some((result) => result.timedOut)) return "The exhibit timed out on base.";
  if (head.some((result) => result.timedOut)) return "The exhibit timed out on head.";
  const all = [...base, ...head].flatMap((result) => result.tests);
  if (all.some((test) => test.name === HARNESS && !test.ok)) return MISSING_NAME;
  // A report that ran the exhibit's tests but not the harness says nothing about the imported names.
  const unchecked = ({ code, tests }) => code === 0 && tests.length > 0 && !tests.some((test) => test.name === HARNESS);
  if (base.some(unchecked)) return MISSING_NAME;
  const unstable = base.some((result) => result.status !== "pass" || testNames(result) !== testNames(base[0]));
  return unstable ? "The exhibit did not pass every run on base." : headProblem(base, head);
}

function failuresOf(result) {
  return (result?.tests ?? [])
    .filter((test) => !test.ok)
    .map(({ name, expected, actual }) => ({ name, expected, actual }));
}

function refusal({ runner, policy, runs }) {
  if (!HARNESSES[runner?.kind]) return "No test runner is configured for this repo.";
  if (!policy.ok) return `The exhibit broke the rules: ${policy.problems[0]}.`;
  return Number.isInteger(runs) && runs >= 1 ? null : "The scales were asked for no runs.";
}

export async function weighExhibit({
  source, baseDir, headDir, runner, nodeBin = process.execPath, cacheDir, testDiff = "",
  runs = 5, timeoutMs = 60_000, run = runProcess, confine = sandbox,
}) {
  // No runner means a fixture, under the old rules; null means an unknown repo.
  const policy = checkExhibitSource(source, { runner: runner ?? undefined });
  const weighed = { accepted: false, voidReason: null, policy, base: [], head: [], failures: [], confined: false };
  const used = runner === undefined ? FIXTURE_RUNNER : runner;
  const refused = refusal({ runner: used, policy, runs });
  if (refused) return { ...weighed, voidReason: refused };
  let home;
  try {
    home = await mkdtemp(join(tmpdir(), "nc-scales-"));
    const copies = [resolve(baseDir), resolve(headDir)];
    await withExhibit(copies, used, withHarness(source, used.kind), async () => {
      const options = { home, runner: used, runs, timeoutMs, run, confine, nodeBin, cacheDir };
      weighed.base = await repeat(copies[0], "base", options);
      weighed.head = await repeat(copies[1], "head", options);
    });
    weighed.failures = failuresOf(weighed.head[0]);
    weighed.voidReason = judge(weighed.base, weighed.head)
      ?? contradictsOwnTests({ testDiff, failures: weighed.failures }).reason;
    weighed.accepted = weighed.voidReason === null;
    weighed.confined = [...weighed.base, ...weighed.head].every((result) => result.confined);
  } catch (error) {
    weighed.voidReason = error.code === "EEXIST"
      ? `A file named ${used.exhibitFile} is already in the parcel.`
      : `The scales could not run: ${error.message.split("\n", 1)[0]}.`;
  } finally {
    if (home) await rm(home, { recursive: true, force: true });
  }
  return weighed;
}
