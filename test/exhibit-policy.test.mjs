import assert from "node:assert/strict";
import { test } from "node:test";
import { checkExhibitSource, parcelImports } from "../src/exhibit-policy.mjs";
import { FIXTURE_RUNNER, runnerFor } from "../src/runners.mjs";

const runner = runnerFor({ repo: "toss/es-toolkit" }).runner;
const marked = runnerFor({ repo: "markedjs/marked" }).runner;
const NOT_PUBLIC = "the exhibit imports something that is not public";

const vitest = (imports, body = "expect(uniq([1, 1])).toEqual([1]);") =>
  `import { describe, expect, it, test } from "vitest";\n${imports}\ntest("t", async () => {\n  ${body}\n});\n`;
const UNIQ = 'import { uniq } from "./array/uniq.ts";';
const check = (source, using = runner) => checkExhibitSource(source, { runner: using });

test("a simple TypeScript vitest exhibit with public imports is allowed", () => {
  const body = "const list: Array<number> = [1, 1];\n  const out = uniq<number>(list as number[]);\n  expect(out).toEqual([1]);\n  await expect(Promise.resolve(1)).resolves.toBe(1);\n  expect(() => uniq(out)).toThrow(\"x\");";
  assert.deepEqual(check(vitest(UNIQ, body)), { ok: true, problems: [] });
  for (const line of ['import * as lib from "./index";', 'import * as lib from "./array/index.js";']) {
    const result = check(vitest(line, "expect(lib.uniq([1])).toEqual([1]);"));
    assert.deepEqual(result.problems, [], line);
  }
});

test("anything that is not public is refused", () => {
  const paths = ["./_internal/x.ts", "./array/_internal/x", "../test/x.ts", "../../outside.ts", "./array/deep/x.ts", "../package.json"];
  for (const path of paths) {
    assert.deepEqual(check(vitest(`import { uniq } from "${path}";`)).problems, [NOT_PUBLIC], path);
  }
});

test("only plain imports and known names are allowed", () => {
  const imports = [
    'import * as lib from "./array/uniq.ts";', 'import { uniq as u } from "./array/uniq.ts";', 'import "./index.ts";',
    'import type { U } from "./index.ts";', 'export * from "./index.ts";', 'const m = await import("./index.ts");',
    'import a from "./index.ts";\nimport b from "./array/index.ts";', 'import { vi } from "vitest";',
    'import { beforeEach } from "vitest";', 'import v from "vitest";', 'import assert from "node:assert";',
    'import { test as t } from "node:test";', 'import x from "lodash";', 'import { x } from ".\\x2e/a";',
    'import * as lib from "./index.ts";\nconst { uniq } = lib;', 'import * as lib from "./index.ts";\nconst o = { ...lib };',
    'import d from "./index.ts";\nconst { a } = d;',
  ];
  for (const line of imports) assert.equal(check(vitest(line)).ok, false, line);
});

test("weak, mocked or personal checks are refused", () => {
  const lines = [
    "expect(f).not.toThrow();", "expect(f).not.toThrowError('x');", "assert.doesNotThrow(f);", "expect(f).toThrow();",
    "expect(f).toThrowError();", "await expect(p).resolves.toBeDefined();", "await expect(p).resolves.not.toBe(1);",
    "expect(a).toMatchSnapshot();", "expect(a).toMatchInlineSnapshot('1');", "vi.fn();", "test.fails('x', f);",
    "test.skipIf(1)('x', f);", "expect.poll(f).toBe(1);", "expect(typeof uniq).toBe('function');",
    "expect(typeof (uniq)).toBe('function');", "// thanks @someone", "const mail = 'a.b@example.com';",
  ];
  for (const line of lines) assert.equal(check(vitest(UNIQ, `expect(1).toBe(1);\n  ${line}`)).ok, false, line);
});

test("each framework needs its own assertion", () => {
  assert.deepEqual(check(vitest("", "const a = 1;")).problems, ["expect is never used"]);
  const node = "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport marked from '../../lib/marked.esm.js';\ntest('t', () => { assert.equal(marked.parse('a'), 'a'); });\n";
  assert.deepEqual(check(node, marked), { ok: true, problems: [] });
  assert.equal(check(node.replace("'../../lib/marked.esm.js'", "'../../src/marked.ts'"), marked).ok, false);
});

test("test names and comments must be neutral", () => {
  const reason = "test names and comments must be neutral";
  const refused = [
    "// this is a bug", "/* thanks @someone */", "test('the broken path', () => {});",
    "describe(`wrong ${1} result`, () => {});", "it('ping ' + '@someone', () => {});",
    "test.each([1])('a regression %s', () => {});", "t.test('careless', () => {});",
  ];
  for (const line of refused) {
    const result = check(vitest(UNIQ, `expect(1).toBe(1);\n  ${line}`));
    assert.ok(result.problems.includes(reason), line);
  }
  const data = "expect(parse('wrong bug')).toBe('broken');\n  /x/.test('a mistake');\n  test('t2', () => 'bad');";
  assert.deepEqual(check(vitest(UNIQ, data)).problems, []);
  const scoped = check(vitest('import { a } from "@scope/pkg";')).problems;
  assert.ok(!scoped.includes(reason) && !scoped.includes("the exhibit names a person or an address"), scoped.join());
});

test("without a runner the old rules apply", () => {
  const source = "import assert from 'node:assert';\nimport { test } from 'node:test';\ntest('t', async () => { const m = await import('./src/x.mjs'); assert.ok(m, '@name'); });\n";
  assert.deepEqual(checkExhibitSource(source), { ok: true, problems: [] });
  assert.equal(check(source, FIXTURE_RUNNER).ok, false);
});

test("the imported names and the members read off them are listed", () => {
  const source = 'import d, { a } from "./index.ts";\nimport * as n from "./index.ts";\nimport { test } from "vitest";\nd.parse(a); n.other; x.a.b;';
  assert.deepEqual(parcelImports(source), ["d", "a", "n", "d.parse", "n.other"]);
});

test("a catch must bind the error and check its message", () => {
  const refused = [
    ["try { uniq(1); } catch {}", "a catch must bind the error it handles"],
    ["try { uniq(1); } catch ({ message }) { expect(message).toBe('x'); }", "a catch must bind the error it handles"],
    ["try { uniq(1); } catch (error) { expect(1).toBe(1); }", "a catch must check error.message"],
    ["try { uniq(1); } catch (error) { expect(error.name).toBe('x'); }", "a catch must check error.message"],
  ];
  for (const [body, reason] of refused) assert.ok(check(vitest(UNIQ, body)).problems.includes(reason), body);
  const allowed = [
    "try { uniq(1); } catch (error) { expect(error.message).toBe('x'); }",
    "try { uniq(1); } catch (error) { const message = error.message; expect(message).toBe('x'); }",
  ];
  for (const body of allowed) assert.deepEqual(check(vitest(UNIQ, body)).problems, [], body);
});

test("then, catch and finally calls are refused, but not in strings or comments", () => {
  const reason = "use await instead of then, catch or finally";
  const refused = ["await Promise.resolve(1).then(f);", "Promise.resolve(1).catch(f);", "Promise.resolve(1).finally(f);", "Promise.resolve(1)?.then(f);"];
  for (const line of refused) assert.ok(check(vitest(UNIQ, `expect(1).toBe(1);\n  ${line}`)).problems.includes(reason), line);
  const quiet = ["const a = 'x.then(1)';", 'const b = "p.catch(f)";', "// note: p.finally(f)", "const c = `x.then(1)`;"];
  for (const line of quiet) assert.deepEqual(check(vitest(UNIQ, `expect(1).toBe(1);\n  ${line}`)).problems, [], line);
});

test("a member read straight off an imported name is refused", () => {
  const reason = (text) => `${text} reads the function itself, not what it does`;
  const refused = [["expect(uniq.toString()).toBe('x');", "uniq.toString"], ["expect(uniq.length).toBe(1);", "uniq.length"], ["expect(uniq.name).toBe('uniq');", "uniq.name"]];
  for (const [line, text] of refused) assert.ok(check(vitest(UNIQ, line)).problems.includes(reason(text)), line);
  const ns = 'import * as lib from "./index";';
  assert.ok(check(vitest(ns, "expect(lib.uniq.length).toBe(1);")).problems.includes(reason("lib.uniq.length")));
  const allowed = [
    [UNIQ, "expect(uniq([1]).length).toBe(1);"],
    [UNIQ, "const result = { name: 'x' };\n  expect(result.name).toBe('x');"],
    [ns, "expect(lib.uniq([1]).length).toBe(1);"],
  ];
  for (const [imports, body] of allowed) assert.deepEqual(check(vitest(imports, body)).problems, [], body);
});
