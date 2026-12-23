import { test, expect } from "vitest";
import { uniq } from "./array/uniq.ts";

test("uniq on a Map values iterator", () => {
  const roles = new Map([["a", "admin"], ["b", "user"], ["c", "admin"]]);
  expect(uniq(roles.values())).toEqual(["admin", "user"]);
});
