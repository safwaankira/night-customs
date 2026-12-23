import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pickFolder } from "../src/paths.mjs";

test("only a real folder of the root is picked, by its exact name", (t) => {
  const root = mkdtempSync(join(tmpdir(), "nc-paths-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "a", "b"), { recursive: true });
  writeFileSync(join(root, "file"), "");
  symlinkSync(join(root, "a"), join(root, "link"));
  assert.equal(pickFolder(root, "a"), "a");
  for (const name of ["", ".", "..", "../a", "a/b", join(root, "a"), "file", "link", "none"]) {
    assert.equal(pickFolder(root, name), null, name);
  }
  assert.equal(pickFolder(join(root, "absent"), "a"), null);
});
