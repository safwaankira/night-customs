import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeConfig } from "./src/index.mjs";

test("mergeConfig combines array values from defaults and overrides", () => {
  const merged = mergeConfig({ tags: ["a", "b"] }, { tags: ["c"] });
  assert.deepEqual(merged.tags, ["a", "b", "c"]);
});
