import assert from "node:assert/strict";
import { test } from "node:test";
import { contradictsOwnTests, testDiffOf } from "../src/own-tests.mjs";

const section = (path, added) => `diff --git a/base/${path} b/head/${path}\n--- a/base/${path}\n+++ b/head/${path}\n+${added}\n`;

test("only the sections of test files are kept", () => {
  const kept = ["test/a.js", "x/tests/a.js", "spec/a.js", "src/__tests__/a.js", "src/a.test.ts", "src/a.spec.ts"];
  const dropped = ["src/a.ts", "src/latest/a.ts", "src/contest.ts", "docs/testing.md"];
  const diff = [...kept, ...dropped].map((path) => section(path, path)).join("");
  assert.equal(testDiffOf(diff), kept.map((path) => section(path, path)).join(""));
  assert.equal(testDiffOf(undefined), "");
});

const against = (actual, added) => contradictsOwnTests({ testDiff: section("a.test.js", added), failures: [{ actual }] });

test("an actual value found in the added test lines contradicts", () => {
  const cases = [
    ["'new value'", "expect(f()).toBe(\"new value\");"],
    ["[ 1, 2 ]", "expect(f()).toEqual([1, 2]);"],
    ["Object {\n  \"a\": 100,\n}", "expect(f()).toEqual({ a: 100 });"],
    ["100", "expect(f()).toBe(100);"],
    [`'${"x".repeat(50)}… [abc] `, `expect(f()).toBe('${"x".repeat(60)}');`],
  ];
  for (const [actual, added] of cases) {
    assert.deepEqual(against(actual, added), { contradicts: true, reason: "the PR's own tests expect the new behaviour" }, actual);
  }
});

test("short, plain, absent or removed values do not contradict", () => {
  for (const actual of ["12", "true", "false", "null", "undefined", "{}", "[]", "'other'", null]) {
    assert.equal(against(actual, "12 true false null undefined {} [] 'value'").contradicts, false, String(actual));
  }
  const removed = "diff --git a/base/a.test.js b/head/a.test.js\n+++ b/head/gone-value\n-gone-value\n";
  assert.equal(contradictsOwnTests({ testDiff: removed, failures: [{ actual: "gone-value" }] }).contradicts, false);
  assert.equal(contradictsOwnTests().contradicts, false);
});
