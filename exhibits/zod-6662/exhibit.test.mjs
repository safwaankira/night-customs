import { expect, test } from "vitest";
import * as z from "./v4/index.ts";

test("union with an object option holding an unrecognised stringbool value", () => {
  const schema = z.union([z.object({ flag: z.stringbool() }), z.number()]);
  const result = schema.safeParse({ flag: "maybe" });
  expect(result.success).toBe(false);
  expect(result.error.issues.map((i) => [i.code, i.path])).toEqual([["invalid_union", []]]);
});
