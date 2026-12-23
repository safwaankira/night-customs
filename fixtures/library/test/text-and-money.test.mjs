import assert from "node:assert/strict";
import { test } from "node:test";
import { formatMoney, slugify, toMinorUnits } from "../src/index.mjs";

test("slugify joins words with dashes", () => {
  assert.equal(slugify("  Hello, World! 2 "), "hello-world-2");
});

test("money converts to minor units", () => {
  assert.equal(toMinorUnits(12.34), 1234);
  assert.equal(formatMoney(5, "EUR"), "EUR 5.00");
});

test("money rejects unknown currencies", () => {
  assert.throws(() => toMinorUnits(1, "XXX"), RangeError);
});
