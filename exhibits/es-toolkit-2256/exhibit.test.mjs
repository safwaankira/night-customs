import { describe, expect, test } from "vitest";
import { retry } from "./function/retry.ts";

describe("retry with an abort signal", () => {
  test("rejects with the null reason of the failed attempt when aborted before the delay", async () => {
    const controller = new AbortController();
    let outcome = "not rejected";
    try {
      await retry(
        async () => {
          controller.abort();
          throw null;
        },
        { retries: 3, delay: 0, signal: controller.signal }
      );
    } catch (error) {
      outcome = error === null ? "null" : error.message;
    }
    expect(outcome).toBe("null");
  });
});
