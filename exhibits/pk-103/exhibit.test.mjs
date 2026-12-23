import assert from "node:assert/strict";
import { test } from "node:test";
import { paginate } from "./src/index.mjs";

test("paginate with pageSize 80 over 120 items", () => {
  const items = Array.from({ length: 120 }, (_, i) => i);
  const result = paginate(items, { pageSize: 80 });
  assert.equal(result.pageSize, 80);
  assert.equal(result.items.length, 80);
});
