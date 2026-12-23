import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadControls } from "../src/controls.mjs";
import { checkExhibitSource } from "../src/exhibit-policy.mjs";
import exhibitReporter from "../src/exhibit-reporter.mjs";
import { weighExhibit } from "../src/scales.mjs";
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

function scripted(reports) {
  let call = 0;
  return async () => {
    const tests = reports[call++];
    const stdout = typeof tests === "string" ? tests : tests.map((entry) => JSON.stringify(entry)).join("\n");
    return { code: stdout.includes('"ok":false') ? 1 : 0, signal: null, timedOut: false, stdout, stderr: "", durationMs: 1 };
  };
}

const ok = { name: "a", ok: true, skipped: false, todo: false };
const failed = (name) => ({ name, ok: false, failureType: "testCodeFailure", errorName: "AssertionError", errorCode: "ERR_ASSERTION" });

test("unstable or unreadable results are void", async () => {
  const cases = [
    [[[ok], [ok], [failed("a")], [failed("b")]], /Different tests/],
    [[[ok], [{ ...ok, skipped: true }], [failed("a")], [failed("a")]], /base/],
    [[[ok], "not json", [failed("a")], [failed("a")]], /base/],
    [[[ok], [ok], [failed("a")], []], /clean assertion/],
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
