import test from "node:test";
import assert from "node:assert/strict";
import { slugify } from "./src/index.mjs";

test("slugify keeps the base letters of accented characters", () => {
  assert.equal(slugify("Crème Brûlée"), "creme-brulee");
});
