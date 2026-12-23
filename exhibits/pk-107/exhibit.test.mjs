import test from "node:test";
import assert from "node:assert/strict";
import { retry } from "./src/index.mjs";

test("retry reports the last error after all attempts fail", async () => {
  let outcome;
  try {
    const value = await retry((attempt) => {
      throw new Error("failure " + attempt);
    });
    outcome = { resolved: value };
  } catch (error) {
    outcome = { rejected: error.message };
  }
  assert.deepEqual(outcome, { rejected: "failure 3" });
});
