import { describe, expect, test } from "vitest";
import { debounce } from "./compat/index.ts";

describe("compat debounce with an undefined maxWait", () => {
  test("two back-to-back calls with wait 0 do not invoke synchronously", () => {
    const calls = [];
    const debounced = debounce(
      (value) => {
        calls.push(value);
        return value;
      },
      0,
      { maxWait: undefined }
    );

    const first = debounced("a");
    const second = debounced("b");
    const seen = calls.slice();
    debounced.cancel();

    expect([first, second]).toEqual([undefined, undefined]);
    expect(seen).toEqual([]);
  });
});
