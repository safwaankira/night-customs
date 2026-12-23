import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadControls } from "../src/controls.mjs";
import { checkExhibitSource } from "../src/exhibit-policy.mjs";
import exhibitReporter from "../src/exhibit-reporter.mjs";
import { runProcess } from "../src/process.mjs";
import { runnerFor } from "../src/runners.mjs";
import { weighExhibit } from "../src/scales.mjs";
import VitestReporter from "../src/vitest-reporter.mjs";
import { unpackParcel } from "../src/workcopy.mjs";

const head = "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\n";
const exhibit = (imports, body) => `${head}${imports}\ntest('behaviour', async () => {\n  ${body}\n});\n`;

// Keyed by the control's parcel id.
const EXHIBITS = {
  "pk-104": exhibit("import { slugify } from './src/index.mjs';", "assert.equal(slugify('Café'), 'cafe');"),
  "pk-101": exhibit("import { toMinorUnits } from './src/index.mjs';", "assert.equal(toMinorUnits(0.125), 12);"),
  "pk-103": exhibit("import { paginate } from './src/index.mjs';", "assert.equal(paginate([], { pageSize: 80 }).pageSize, 80);"),
  "pk-107": exhibit("import { retry } from './src/index.mjs';", "await assert.rejects(retry(() => { throw new Error('no'); }), /no/);"),
  "pk-106": exhibit("import { mergeConfig } from './src/index.mjs';", "assert.deepEqual(mergeConfig({ a: [1] }, { a: [2] }).a, [1, 2]);"),
};

let root;
let copies;
before(async () => {
  root = await mkdtemp(join(tmpdir(), "nc-scales-test-"));
  const { parcels } = await loadControls(fileURLToPath(new URL("..", import.meta.url)));
  copies = new Map();
  for (const parcel of parcels.filter(({ id }) => id in EXHIBITS)) {
    const unpacked = await unpackParcel(parcel, join(root, parcel.id));
    assert.equal(unpacked.ok, true, `${parcel.id}: ${JSON.stringify(unpacked)}`);
    assert.equal(unpacked.head.ok, true, parcel.id);
    copies.set(parcel.id, unpacked);
  }
});
after(() => rm(root, { recursive: true, force: true }));

const weigh = (id, source, extra = {}) => {
  const { baseDir, headDir } = copies.get(id);
  return weighExhibit({ source, baseDir, headDir, runs: 2, ...extra });
};

test("each planted change is proven by a hand-written exhibit", async () => {
  assert.equal(copies.size, 5);
  for (const [id, source] of Object.entries(EXHIBITS)) {
    const runs = id === "pk-104" ? 5 : 2;
    const result = await weigh(id, source, { runs });
    assert.equal(result.accepted, true, `${id}: ${result.voidReason} ${JSON.stringify(result.base[0])}`);
    assert.equal(result.voidReason, null);
    assert.equal(result.head.length, runs);
    assert.deepEqual(result.head[0].failed, ["behaviour"]);
    assert.ok(!existsSync(join(copies.get(id).baseDir, "night-customs-exhibit.test.mjs")));
    assert.ok(!existsSync(join(copies.get(id).headDir, "night-customs-exhibit.test.mjs")));
  }
});

test("a TypeError, import error or syntax error on head is void", async () => {
  const thrown = await weigh("pk-103", exhibit("import { paginate } from './src/index.mjs';", "const r = paginate([], { pageSize: 80 });\n  if (r.pageSize === 50) r.nope();\n  assert.ok(r);"));
  assert.equal(thrown.accepted, false);
  assert.match(thrown.voidReason, /TypeError.*void even if/);
  const missing = await weigh("pk-103", exhibit("import { nothing } from './src/index.mjs';", "assert.ok(nothing);"));
  assert.deepEqual([missing.accepted, missing.base[0].status], [false, "broken"]);
  const syntax = await weigh("pk-103", exhibit("", "assert.ok((1);"));
  assert.deepEqual([syntax.accepted, syntax.head[0].status], [false, "broken"]);
});

test("a timeout is void", async () => {
  const source = exhibit("import { paginate } from './src/index.mjs';", "while (paginate([], { pageSize: 80 }).pageSize === 50) {}\n  assert.ok(true);");
  const result = await weigh("pk-103", source, { timeoutMs: 3000 });
  assert.equal(result.accepted, false);
  assert.match(result.voidReason, /timed out/);
});

test("an exhibit that passes on both, or skips, is void", async () => {
  const both = await weigh("pk-103", exhibit("", "assert.ok(true);"));
  assert.match(both.voidReason, /passed on head/);
  const skipped = await weigh("pk-103", exhibit("import { test as t } from 'node:test';", "assert.ok(true);").replace("async ()", "async (c)"));
  assert.equal(skipped.accepted, false);
});

test("policy refusals never run anything", async () => {
  const result = await weighExhibit({ source: "process.exit()", baseDir: "/x", headDir: "/y", run: () => assert.fail("ran") });
  assert.equal(result.accepted, false);
  assert.equal(result.policy.ok, false);
  assert.match(result.voidReason, /broke the rules/);
});

test("an existing exhibit file is refused and left in place; bad input is void", async () => {
  const { headDir } = copies.get("pk-103");
  const path = join(headDir, "night-customs-exhibit.test.mjs");
  await writeFile(path, "mine");
  const result = await weigh("pk-103", EXHIBITS["pk-103"]);
  assert.match(result.voidReason, /already in the parcel/);
  assert.ok(existsSync(path));
  assert.ok(!existsSync(join(copies.get("pk-103").baseDir, "night-customs-exhibit.test.mjs")));
  await rm(path);
  assert.match((await weigh("pk-103", EXHIBITS["pk-103"], { runs: 0 })).voidReason, /no runs/);
  const gone = await weighExhibit({ source: EXHIBITS["pk-103"], baseDir: join(root, "no"), headDir: join(root, "no") });
  assert.match(gone.voidReason, /could not run/);
});

test("the exhibit runs with the Node it is given", async () => {
  const seen = [];
  const run = async (command, args) => {
    seen.push([command, ...args]);
    return { code: 0, signal: null, timedOut: false, stdout: "", stderr: "", durationMs: 1 };
  };
  await weigh("pk-103", EXHIBITS["pk-103"], { run, nodeBin: "/other/bin/node" });
  assert.equal(seen.length, 4);
  assert.ok(seen.every((words) => words.includes("/other/bin/node") && !words.includes(process.execPath)));
  const gone = await weigh("pk-103", EXHIBITS["pk-103"], { nodeBin: join(root, "no-node") });
  assert.equal(gone.accepted, false);
});

test("files are removed when the runner throws", async () => {
  const result = await weigh("pk-103", EXHIBITS["pk-103"], { run: () => Promise.reject(new Error("runner died")) });
  assert.match(result.voidReason, /runner died/);
  assert.ok(!existsSync(join(copies.get("pk-103").headDir, "night-customs-exhibit.test.mjs")));
});

const HARNESS = "night-customs: every imported name exists";
const ok = { name: "a", ok: true, skipped: false, todo: false };
const failed = (name, extra = {}) => ({
  name, ok: false, failureType: "testCodeFailure", errorName: "AssertionError", errorCode: "ERR_ASSERTION",
  hasExpected: true, hasActual: true, expected: "1", actual: "2", ...extra,
});

// Stands in for the reporter: writes the scripted lines where the scales will read them.
function scripted(reports) {
  let call = 0;
  return async (command, args, { cwd, env }) => {
    const tests = reports[call++];
    const file = join(cwd, "night-customs-exhibit.test.mjs");
    const text = typeof tests === "string"
      ? tests
      : [{ ...ok, name: HARNESS }, ...tests].map((entry) => JSON.stringify({ file, ...entry })).join("\n");
    await writeFile(env.NC_REPORT_FILE, text);
    return { code: text.includes('"ok":false') ? 1 : 0, signal: null, timedOut: false, stdout: "", stderr: "", durationMs: 1 };
  };
}

test("unstable or unreadable results are void", async () => {
  const cases = [
    [[[ok], [ok], [failed("a")], [failed("b")]], /Different tests/],
    [[[ok], [{ ...ok, skipped: true }], [failed("a")], [failed("a")]], /base/],
    [[[ok], "not json", [failed("a")], [failed("a")]], /base/],
    [[[ok], [ok], [failed("a")], []], /clean assertion/],
    [[[ok], [ok], [failed("a")], [failed("a", { actual: "3" })]], /different values/],
    [[[ok], [ok], [failed("a", { hasActual: false })], [failed("a")]], /instead of failing an assertion/],
    [[[ok], [ok], [failed("a", { actual: "1" })], [failed("a")]], /instead of failing an assertion/],
    [[[ok, { ...ok, name: "b" }], [ok, { ...ok, name: "b" }], [failed("a")], [failed("a")]], /same tests as base/],
    [[[ok], [ok], [{ ...ok, name: "b" }, failed("a")], [failed("a")]], /same tests as base/],
    [[[], [ok], [failed("a")], [failed("a")]], /base/],
  ];
  for (const [reports, reason] of cases) {
    const result = await weigh("pk-103", EXHIBITS["pk-103"], { run: scripted(reports) });
    assert.match(result.voidReason, reason);
  }
});

const REFUSED = [
  "fetch('x')", "const h = http;", "new WebSocket('x')", "process.env", "globalThis.x", "import.meta.url", "require('a')",
  "createRequire", "eval('1')", "new Function('1')", "await import(name)", "await import(`./a`)", "await import('node:fs')",
  "Date.now()", "performance.now()", "setTimeout(a)", "setImmediate(a)", "Math.random()", "Math['ran' + 'dom']()", "crypto.x",
  "test.skip('a')", "test('a', { todo: true })", "test('a', { 'only': true })", "x['process']", "new Error().stack",
  "assert.doesNotThrow(a)", "[].constructor", String.raw`pr\u006fcess.exit()`, "`${process.pid}`", "a++ / process.pid / 1",
  "x.return / process.pid / 1", "if (a) /'/.test(b); process.exit(); ('x')", "// c\u2028process.exit()", "'open", "/* open", "`open",
];

test("policy refuses forbidden constructs", () => {
  for (const line of REFUSED) {
    assert.equal(checkExhibitSource(exhibit("", `assert.ok(1);\n  ${line}`)).ok, false, line);
  }
  for (const specifier of ["node:fs", "node:child_process", "fs", "left-pad", "../x.mjs", "./../x.mjs", "./%2e%2e/x.mjs", "/etc/x"]) {
    for (const line of [`import a from '${specifier}';`, `import '${specifier}';`, `export * from '${specifier}';`]) {
      assert.equal(checkExhibitSource(exhibit(line, "assert.ok(a);")).ok, false, line);
    }
  }
});

test("policy reads comments, strings, regexes and templates as data", () => {
  const body = "// process.exit()\n  /* Date */\n  const s = 'process ' + `Date ${1 + { a: 1 }.a} fetch`;\n  assert.match(s, /fetch|'eval'/);\n  assert.ok(s.length / 2 > Math.floor(1));\n  await import('./src/index.mjs');";
  assert.deepEqual(checkExhibitSource(exhibit("import { inspect } from 'node:util';", body)), { ok: true, problems: [] });
});

test("policy needs a test, an assertion, text and at most 200 lines", () => {
  assert.deepEqual(checkExhibitSource("const a = 1;").problems, ["no test( or it( call", "assert is never used"]);
  assert.equal(checkExhibitSource(undefined).ok, false);
  const long = exhibit("", `assert.ok(1);\n${"\n".repeat(200)}`);
  assert.deepEqual(checkExhibitSource(long).problems, ["more than 200 lines"]);
});

async function copyPair(name, base, head) {
  const dirs = {};
  for (const [side, files] of [["baseDir", base], ["headDir", { ...base, ...head }]]) {
    dirs[side] = join(root, name, side);
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(dirs[side], path)), { recursive: true });
      await writeFile(join(dirs[side], path), text);
    }
  }
  return dirs;
}

const VALUE = "import { value } from './src/index.mjs';";
const valueCopies = (name, headText, baseText = "export const value = () => 'old value';\n") =>
  copyPair(name, { "src/index.mjs": baseText }, { "src/index.mjs": headText });

test("a crash wrapped in an assertion is void", async () => {
  const dirs = await valueCopies("wrapped", "export const value = () => null.x;\n");
  const body = "let error = null;\n  try { value(); } catch (caught) { error = caught; }\n  assert.equal(error, null);";
  const result = await weighExhibit({ source: exhibit(VALUE, body), ...dirs, runs: 2 });
  assert.equal(result.accepted, false);
  assert.match(result.voidReason, /TypeError instead of failing an assertion/);
});

test("a missing export never looks like a change", async () => {
  const dirs = await valueCopies("missing", "export const other = 1;\n");
  const source = exhibit("import * as lib from './src/index.mjs';", "assert.equal(typeof lib.value, 'function');");
  const result = await weighExhibit({ source, ...dirs, runs: 2 });
  assert.deepEqual([result.accepted, result.voidReason], [false, "a name the exhibit imports is missing on one side"]);
  const named = await weighExhibit({ source: exhibit(VALUE, "assert.equal(value(), 'old value');"), ...dirs, runs: 2 });
  assert.equal(named.accepted, false);
});

test("own tests that expect the new value void the exhibit; failures are returned", async () => {
  const dirs = await valueCopies("own", "export const value = () => 'new value';\n");
  const source = exhibit(VALUE, "assert.equal(value(), 'old value');");
  const plain = await weighExhibit({ source, ...dirs, runs: 2 });
  assert.equal(plain.accepted, true, plain.voidReason);
  assert.deepEqual(plain.failures, [{ name: "behaviour", expected: "'old value'", actual: "'new value'" }]);
  const testDiff = "diff --git a/base/a.test.mjs b/head/a.test.mjs\n+  assert.equal(value(), \"new value\");\n";
  const expected = await weighExhibit({ source, ...dirs, runs: 2, testDiff });
  assert.deepEqual([expected.accepted, expected.voidReason], [false, "the PR's own tests expect the new behaviour"]);
});

const passThrough = (command, args) => ({ command, args, confined: true });

test("a node-test runner works from its own folder, and a killed run's leftover is cleared", async () => {
  const { runner } = runnerFor({ repo: "markedjs/marked" });
  const lib = (text) => `export const marked = () => '${text}';\n`;
  const files = { "package.json": '{"type":"module"}', "lib/marked.esm.js": lib("<p>one</p>"), "test/unit/keep.txt": "" };
  const dirs = await copyPair("marked", files, { "lib/marked.esm.js": lib("<p>two</p>") });
  const source = exhibit("import { marked } from '../../lib/marked.esm.js';", "assert.equal(marked(), '<p>one</p>');");
  let written;
  const spy = async (...words) => {
    written = await readFile(join(dirs.headDir, "test/unit", runner.exhibitFile), "utf8").catch(() => written);
    return runProcess(...words);
  };
  const result = await weighExhibit({ source, ...dirs, runner, runs: 2, confine: passThrough, run: spy });
  assert.equal(result.accepted, true, `${result.voidReason} ${JSON.stringify(result.head[0])}`);
  await writeFile(join(dirs.headDir, "test/unit", runner.exhibitFile), written);
  const again = await weighExhibit({ source, ...dirs, runner, runs: 1, confine: passThrough });
  assert.equal(again.accepted, true, again.voidReason);
});

// A stand-in for vitest: reports what plan.json of its copy says, through the file it is given.
const FAKE_VITEST = `
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
const args = process.argv.slice(2);
const file = resolve(args[0]);
const { tests, code } = JSON.parse(readFileSync("plan.json", "utf8"));
writeFileSync("seen.json", JSON.stringify({ args, source: readFileSync(file, "utf8"), env: process.env }));
const lines = tests.map((entry) => JSON.stringify({ file, ...entry }) + "\\n");
writeFileSync(process.env.NC_REPORT_FILE, lines.join(""));
process.exitCode = code;
`;

const fakeRunner = {
  kind: "vitest", cwd: "library", command: ["node", "fake.mjs"], args: ["--project", "main"],
  exhibitDir: "library/src", exhibitFile: "night-customs-exhibit.test.ts", public: ["library/src/index.ts"],
};
const VITEST_SOURCE = "import { expect, test } from 'vitest';\nimport { value } from './index.ts';\ntest('a', () => { expect(value).toBe(1); });\n";

async function fakeVitest(name, headPlan) {
  const harness = { name: HARNESS, ok: true };
  const plan = (code, ...tests) => JSON.stringify({ code, tests: [...tests, harness] });
  const base = { "library/fake.mjs": FAKE_VITEST, "library/plan.json": plan(0, ok), "library/src/index.ts": "" };
  return copyPair(name, base, { "library/plan.json": plan(headPlan.code, ...headPlan.tests) });
}

const weighFake = (dirs, extra = {}) =>
  weighExhibit({ source: VITEST_SOURCE, ...dirs, runner: fakeRunner, runs: 2, confine: passThrough, cacheDir: "/c", ...extra });

test("a vitest runner gets the harness, its flags and the parcel's environment", async () => {
  const dirs = await fakeVitest("v-ok", { code: 1, tests: [failed("a")] });
  let seen;
  const run = async (command, args, options) => {
    const result = await runProcess(command, args, options);
    seen = JSON.parse(await readFile(join(options.cwd, "seen.json"), "utf8"));
    return result;
  };
  const result = await weighFake(dirs, { run });
  assert.equal(result.accepted, true, `${result.voidReason} ${JSON.stringify(result.base[0])}`);
  assert.deepEqual(seen.args.slice(0, 3), ["src/night-customs-exhibit.test.ts", "--project", "main"]);
  assert.match(seen.args[3], /^--reporter=\/.*vitest-reporter\.mjs$/);
  assert.deepEqual(seen.args.slice(4), ["--coverage.enabled=false", "--typecheck.enabled=false", "--retry=0"]);
  assert.ok(seen.source.includes('__ncExpect(typeof value, "value")'));
  assert.deepEqual([seen.env.COREPACK_HOME, seen.env.YARN_ENABLE_SCRIPTS], ["/c/corepack", "false"]);
  assert.ok(seen.env.PATH.startsWith(dirname(process.execPath)));
});

test("skips, missing tests, exit 0 and disguised crashes on head are void", async () => {
  const cases = [
    [{ code: 1, tests: [{ ...ok, skipped: true }] }, /clean assertion/],
    [{ code: 1, tests: [failed("b")] }, /same tests as base/],
    [{ code: 0, tests: [failed("a")] }, /clean assertion/],
    [{ code: 1, tests: [failed("a", { actual: "[TypeError: x is not a function]" })] }, /TypeError/],
    [{ code: 1, tests: [failed("a", { message: "Test timed out in 5000ms" })] }, /timed out/],
  ];
  for (const [index, [plan, reason]] of cases.entries()) {
    const result = await weighFake(await fakeVitest(`v-${index}`, plan));
    assert.equal(result.accepted, false);
    assert.match(result.voidReason, reason);
  }
});

test("an unknown repo, an unconfined stranger and a folder leading outside are void", async () => {
  const dirs = await fakeVitest("v-refused", { code: 1, tests: [failed("a")] });
  const never = () => assert.fail("ran");
  const unknown = runnerFor({ repo: "nobody/nothing" });
  assert.match((await weighFake(dirs, { runner: unknown.runner, run: never })).voidReason, /No test runner/);
  const open = (command, args) => ({ command, args, confined: false });
  assert.match((await weighFake(dirs, { confine: open, run: never })).voidReason, /sandbox is not available/);
  await rm(join(dirs.headDir, "library/src"), { recursive: true });
  await symlink(root, join(dirs.headDir, "library/src"));
  assert.match((await weighFake(dirs, { run: never })).voidReason, /leads outside/);
});

test("the vitest reporter writes a line per test, and for errors outside tests", async () => {
  const assertion = { name: "AssertionError", message: "expected", expected: "a", actual: 2 };
  const testCase = (fullName, result, mode) => ({ fullName, result: () => result, options: { mode } });
  const testModule = {
    moduleId: "/x/e.test.ts",
    errors: () => [{ name: "SyntaxError", message: "Unexpected token" }],
    children: {
      allTests: () => [
        testCase("s > passes", { state: "passed" }),
        testCase("skips", { state: "skipped" }),
        testCase("later", { state: "skipped" }, "todo"),
        testCase("fails", { state: "failed", errors: [assertion] }),
        testCase("hangs", { state: "pending" }),
      ],
      allSuites: () => [{ errors: () => [{ name: "Error", message: "hook" }] }],
    },
  };
  const file = join(root, "vitest.jsonl");
  process.env.NC_REPORT_FILE = file;
  const unhandled = [{ name: "Error", message: "x".repeat(900) + " TypeError" }];
  new VitestReporter().onTestRunEnd([testModule], unhandled);
  delete process.env.NC_REPORT_FILE;
  const lines = (await readFile(file, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(lines.map((line) => [line.name, line.ok, line.skipped, line.todo, line.failureType]), [
    ["s > passes", true, false, false, null],
    ["skips", true, true, false, null],
    ["later", true, true, true, null],
    ["fails", false, false, false, "testCodeFailure"],
    ["hangs", false, false, false, "unfinished"],
    ["night-customs: error outside a test", false, false, false, "moduleError"],
    ["night-customs: error outside a test", false, false, false, "moduleError"],
    ["night-customs: unhandled error", false, false, false, "unhandledError"],
  ]);
  assert.deepEqual([lines[3].hasExpected, lines[3].hasActual, lines[3].expected, lines[3].actual], [true, true, "a", "2"]);
  assert.ok(lines.at(-1).message.length <= 500);
  assert.ok(lines.at(-1).message.endsWith("TypeError"));
  new VitestReporter().onTestRunEnd([], []);
});

test("the reporter keeps leaves and a parent's own failures", async () => {
  const assertion = Object.assign(new Error("no"), { name: "AssertionError", code: "ERR_ASSERTION" });
  const wrapped = (failureType, cause) => ({ error: Object.assign(new Error("w"), { code: "ERR_TEST_FAILURE", failureType, cause }) });
  const events = [
    { type: "test:diagnostic", data: {} },
    { type: "test:fail", data: { name: "leaf", nesting: 1, details: wrapped("testCodeFailure", assertion) } },
    { type: "test:fail", data: { name: "parent", nesting: 0, details: wrapped("subtestsFailed", "1 subtest failed") } },
    { type: "test:pass", data: { name: "child", nesting: 1, details: {} } },
    { type: "test:fail", data: { name: "suite", nesting: 0, details: { ...wrapped("hookFailed", "x"), type: "suite" } } },
    { type: "test:pass", data: { name: "empty suite", nesting: 0, details: { type: "suite" } } },
    { type: "test:pass", data: { name: "skipped", nesting: 0, skip: true, details: {} } },
  ];
  const lines = [];
  for await (const line of exhibitReporter(events)) lines.push(JSON.parse(line));
  assert.deepEqual(lines.map((line) => line.name), ["leaf", "child", "suite", "skipped"]);
  assert.deepEqual([lines[0].errorName, lines[0].errorCode], ["AssertionError", "ERR_ASSERTION"]);
  assert.deepEqual([lines[2].failureType, lines[2].errorCode], ["hookFailed", "ERR_TEST_FAILURE"]);
  assert.equal(lines[3].skipped, true);
});
