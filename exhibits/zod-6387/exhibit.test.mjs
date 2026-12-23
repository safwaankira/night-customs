import { test, expect } from "vitest";
import { z } from "./index.ts";

test("issue paths for one invalid object held at two positions of a recursive schema", () => {
  const Node = z.object({
    v: z.number(),
    get kids() {
      return z.array(Node);
    },
  });

  const shared = { v: "x", kids: [] };
  const result = Node.safeParse({ v: 0, kids: [shared, shared] });

  expect(result.success).toBe(false);
  expect(result.error.issues.map((issue) => issue.path)).toEqual([
    ["kids", 0, "v"],
    ["kids", 1, "v"],
  ]);
});
