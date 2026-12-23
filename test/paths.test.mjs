import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { insideFolder } from "../src/paths.mjs";

function folders(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "nc-paths-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, "root");
  const outside = join(dir, "outside");
  mkdirSync(join(root, "a"), { recursive: true });
  mkdirSync(outside);
  return { dir, root, outside };
}

test("paths inside the root come back resolved, existing or not", (t) => {
  const { dir, root } = folders(t);
  assert.equal(insideFolder(root, "a"), join(root, "a"));
  assert.equal(insideFolder(root, "new/deeper"), join(root, "new", "deeper"));
  assert.equal(insideFolder(`${root}/`, join(root, "a", "..", "b")), join(root, "b"));
  symlinkSync(join(root, "a"), join(root, "in"));
  assert.equal(insideFolder(root, "in/x"), join(root, "a", "x"));
  symlinkSync(root, join(dir, "alias"));
  assert.equal(insideFolder(join(dir, "alias"), "a"), join(root, "a"));
});

test("the root itself, its neighbours and anything above are refused", (t) => {
  const { root, outside } = folders(t);
  for (const path of ["", ".", "..", "../outside", "a/../..", `${root}-twin`, outside]) {
    assert.throws(() => insideFolder(root, path), /is not inside/, path);
  }
});

test("links that lead out, or nowhere, are refused", (t) => {
  const { root, outside } = folders(t);
  symlinkSync(outside, join(root, "out"));
  assert.throws(() => insideFolder(root, "out"), /is not inside/);
  assert.throws(() => insideFolder(root, "out/new"), /is not inside/);
  symlinkSync(join(outside, "gone"), join(root, "dangling"));
  assert.throws(() => insideFolder(root, "dangling"), { code: "ENOENT" });
  writeFileSync(join(root, "file"), "");
  assert.throws(() => insideFolder(root, "file/under"), { code: "ENOTDIR" });
});
