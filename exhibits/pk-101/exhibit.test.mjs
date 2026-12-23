import assert from "node:assert/strict";
import { test } from "node:test";
import { formatMoney, toMinorUnits } from "./src/index.mjs";

test("a half cent rounds to the even cent", () => {
  assert.equal(toMinorUnits(0.125, "USD"), 12);
  assert.equal(formatMoney(0.125, "USD"), "USD 0.12");
});
