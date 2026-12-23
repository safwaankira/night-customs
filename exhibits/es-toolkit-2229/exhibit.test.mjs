import { test, expect } from "vitest";
import { throttle } from "./compat/index.ts";

test("throttle reads leading: false from a function used as the options argument", () => {
  const options = Object.assign(() => {}, { leading: false });
  const throttled = throttle(value => value * 2, 100, options);

  const result = throttled(21);
  throttled.cancel();

  expect(result).toBe(undefined);
});
