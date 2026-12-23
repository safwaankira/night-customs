import { test, expect } from "vitest";
import * as z from "./v4/index.ts";

test("a caller-supplied `schema` field on a custom issue is kept on the returned issue", () => {
  const validator = z.string().superRefine((value, ctx) => {
    ctx.addIssue({ code: "custom", message: "Unknown table", schema: "public" });
  });

  const result = validator.safeParse("users");

  expect(result.success).toBe(false);
  expect(result.error.issues[0].message).toBe("Unknown table");
  expect(result.error.issues[0].schema).toBe("public");
});
