import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { nodeBinFor } from "../src/toolchain.mjs";

let root;
let options;

async function install(dir, name) {
  await mkdir(join(dir, name, "bin"), { recursive: true });
  await writeFile(join(dir, name, "bin", "node"), "");
}

before(async () => {
  root = await mkdtemp(join(tmpdir(), "nc-toolchain-"));
  const first = join(root, "a");
  const second = join(root, "b");
  for (const name of ["v22.9.0", "v22.10.1", "v22.10.0", "v20.1.0", "v22.99.0-rc.1"]) await install(first, name);
  await install(second, "v22.2.30");
  await mkdir(join(first, "v22.50.0"), { recursive: true });
  options = { current: "24.3.0", currentBin: "/current/bin", roots: [first, second, join(root, "none")] };
});
after(() => rm(root, { recursive: true, force: true }));

test("no version or the current major uses the running Node", () => {
  for (const wanted of [undefined, null, "24", "v24.1", 24]) {
    assert.deepEqual(nodeBinFor(wanted, options), { binDir: "/current/bin", version: "24.3.0", ok: true, reason: null });
  }
});

test("another major takes the newest installed release, compared as numbers", () => {
  const result = nodeBinFor("22 (engines >=22.19)", options);
  assert.deepEqual(result, { binDir: join(root, "a", "v22.10.1", "bin"), version: "22.10.1", ok: true, reason: null });
});

test("a missing major or an unreadable version fails closed", () => {
  assert.deepEqual(nodeBinFor("18", options), {
    binDir: null, version: null, ok: false, reason: "needs Node 18, which is not installed",
  });
  for (const wanted of ["lts", "", ">=22"]) {
    const result = nodeBinFor(wanted, options);
    assert.equal(result.ok, false, wanted);
    assert.match(result.reason, /cannot read/);
  }
});

test("the defaults are the running Node", () => {
  assert.equal(nodeBinFor(process.versions.node).binDir, dirname(process.execPath));
});
