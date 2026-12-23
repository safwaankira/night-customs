import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeConfig, paginate, retry } from "../src/index.mjs";

test("paginate returns the requested page", () => {
  const result = paginate([1, 2, 3, 4, 5], { page: 2, pageSize: 2 });
  assert.deepEqual(result.items, [3, 4]);
  assert.equal(result.total, 5);
});

test("retry returns the first success", async () => {
  const value = await retry((attempt) => {
    if (attempt < 3) throw new Error("not yet");
    return attempt;
  });
  assert.equal(value, 3);
});

test("mergeConfig merges nested objects", () => {
  const merged = mergeConfig({ http: { port: 80, host: "a" } }, { http: { port: 81 }, tags: ["x"] });
  assert.equal(merged.http.port, 81);
  assert.equal(merged.http.host, "a");
  assert.equal(merged.tags.length, 1);
});
