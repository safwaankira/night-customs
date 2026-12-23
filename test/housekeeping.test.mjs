import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import * as fsp from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { freeBytes, guardDisk, pruneCache, sweepLeftovers, sweepRun, sweepWork } from "../src/housekeeping.mjs";

const GB = 1024 ** 3;
const HOUR = 3_600_000;

async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), "nc-house-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function put(path, text = "x") {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

const exists = (path) => access(path).then(() => true, () => false);
const statfsOf = (...values) => {
  let index = 0;
  return async () => ({ bsize: 1, bavail: values[Math.min(index++, values.length - 1)] });
};

test("freeBytes multiplies blocks, and refuses an unreadable answer", async (t) => {
  assert.equal(await freeBytes("/x", { statfs: async () => ({ bavail: 3, bsize: 4 }) }), 12);
  assert.ok((await freeBytes(await temp(t))) > 0);
  await assert.rejects(freeBytes("/x", { statfs: async () => ({}) }), /free space/);
});

test("sweepRun deletes only the copies and never follows a symlink", async (t) => {
  const root = await temp(t);
  const run = join(root, "run");
  const outside = join(root, "outside");
  for (const file of ["work/base/a", "inspect/base/a", "inspect/head/a", "inspect/exhibit/e", "facts/stamp.json", "journal.jsonl", "inspector-sessions.json"]) {
    await put(join(run, file));
  }
  await put(join(outside, "base", "precious"));
  await symlink(outside, join(run, "inspect-link"));
  await mkdir(join(run, "inspect2"));
  await symlink(join(outside, "base"), join(run, "inspect2", "head"));
  await symlink(outside, join(run, "inspect", "base", "node_modules"));

  assert.deepEqual((await sweepRun(run)).sort(), [join(run, "inspect/base"), join(run, "inspect/head"), join(run, "work")]);
  for (const kept of ["inspect/exhibit/e", "facts/stamp.json", "journal.jsonl", "inspect2/head"]) assert.ok(await exists(join(run, kept)), kept);
  assert.ok(await exists(join(outside, "base", "precious")));

  const trap = join(root, "trap");
  await mkdir(trap);
  await symlink(outside, join(trap, "work"));
  assert.deepEqual(await sweepRun(trap), []);
  await symlink(run, join(root, "run-link"));
  assert.deepEqual(await sweepRun(join(root, "run-link")), []);
  assert.deepEqual(await sweepRun(join(root, "absent")), []);
  assert.ok(await exists(join(outside, "base", "precious")));
});

test("sweepLeftovers keeps unstamped parcels of the named shift and fresh or foreign temp dirs", async (t) => {
  const root = await temp(t);
  const shiftsDir = join(root, "runs");
  const tmpDir = join(root, "tmp");
  await put(join(shiftsDir, "old/parcels/a-p1/work/f"));
  await put(join(shiftsDir, "now/parcels/a-p1/work/f"));
  await put(join(shiftsDir, "now/parcels/b-p1/work/f"));
  await put(join(shiftsDir, "now/parcels/b-p1/facts/stamp.json"));
  await put(join(shiftsDir, "note.txt"));
  const time = Date.now();
  const old = new Date(time - 2 * HOUR);
  for (const name of ["nc-scales-1", "nc-ask-1", "nc-unplug-1", "nc-other-1", "nc-ask-new"]) {
    await mkdir(join(tmpDir, name), { recursive: true });
    if (name !== "nc-ask-new") await utimes(join(tmpDir, name), old, old);
  }
  await put(join(root, "victim", "f"));
  await symlink(join(root, "victim"), join(tmpDir, "nc-ask-link"));
  await symlink(join(shiftsDir, "now"), join(shiftsDir, "linked"));

  const result = await sweepLeftovers({ shiftsDir, tmpDir, now: () => time, keepUnstamped: "now" });
  assert.deepEqual(result.failed, []);
  assert.equal(result.removed.length, 5);
  assert.ok(await exists(join(shiftsDir, "now/parcels/a-p1/work/f")));
  assert.ok(!(await exists(join(shiftsDir, "now/parcels/b-p1/work"))));
  assert.ok(!(await exists(join(shiftsDir, "old/parcels/a-p1/work"))));
  assert.deepEqual((await readdir(tmpDir)).sort(), ["nc-ask-link", "nc-ask-new", "nc-other-1"]);
  assert.ok(await exists(join(root, "victim", "f")));
  assert.deepEqual(await sweepLeftovers({ shiftsDir: join(root, "none"), tmpDir: join(root, "none") }), { removed: [], failed: [] });
});

test("sweepLeftovers reports what it could not delete and carries on", async (t) => {
  const root = await temp(t);
  await put(join(root, "runs/s/parcels/a-p1/work/f"));
  await mkdir(join(root, "tmp/nc-ask-1"), { recursive: true });
  const fs = { ...fsp, rm: async () => { throw new Error("busy"); } };
  const result = await sweepLeftovers({ shiftsDir: join(root, "runs"), tmpDir: join(root, "tmp"), now: () => Date.now() + 2 * HOUR, fs });
  assert.deepEqual(result.failed.map((item) => item.reason), ["busy", "busy"]);
});

async function cache(t) {
  const dir = await temp(t);
  const entries = ["npm/old", "yarn/middle", "npm/new"].map((name) => join(dir, name));
  for (const [index, path] of entries.entries()) {
    await put(join(path, "blob"), "x".repeat(100_000));
    const at = new Date(Date.UTC(2020 + index, 0, 1));
    await utimes(join(path, "blob"), at, at);
    await utimes(path, at, at);
  }
  await put(join(dir, "loose"));
  return { dir, entries };
}

test("pruneCache drops the least recently used entries until under 80%", async (t) => {
  const { dir, entries } = await cache(t);
  const untouched = await pruneCache({ cacheDir: dir });
  assert.deepEqual([untouched.removed, untouched.after], [[], untouched.before]);
  const pruned = await pruneCache({ cacheDir: dir, maxBytes: 280_000 });
  assert.deepEqual(pruned.removed, [entries[0]]);
  assert.ok(pruned.after < 224_000);
  assert.deepEqual((await pruneCache({ cacheDir: dir, maxBytes: 0 })).removed, entries.slice(1));
  assert.ok(await exists(join(dir, "loose")));
  assert.equal((await pruneCache({ cacheDir: join(dir, "absent") })).before, 0);
  await assert.rejects(pruneCache({ cacheDir: dir, maxBytes: Number.NaN }), TypeError);
});

test("pruneCache never deletes the CommonJS pin in the cache root", async (t) => {
  const dir = await temp(t);
  await put(join(dir, "package.json"), '{"type":"commonjs"}\n');
  await put(join(dir, "yarn", "big"), "x".repeat(1000));
  const result = await pruneCache({ cacheDir: dir, maxBytes: 0 });
  assert.deepEqual(result.removed, [join(dir, "yarn", "big")]);
  assert.ok(await exists(join(dir, "package.json")));
});

function guard(free, extra = {}) {
  const logged = [];
  const slept = [];
  let time = 0;
  const run = guardDisk({
    path: "/p", statfs: statfsOf(...free), log: (line) => logged.push(line), now: () => time, deadline: 12 * 60_000,
    sleep: async (ms) => {
      slept.push(ms);
      time += ms;
    },
    ...extra,
  });
  return { run, logged, slept };
}

test("guardDisk goes on with room, pauses in steps until the deadline, and stops below 3 GB", async () => {
  assert.equal(await guard([6 * GB]).run, "ok");
  const waited = guard([4 * GB, 4 * GB, 4 * GB, 4 * GB, 6 * GB]);
  assert.equal(await waited.run, "ok");
  assert.deepEqual([waited.slept, waited.logged.length], [[300_000, 300_000], 2]);
  const late = guard([4 * GB]);
  assert.equal(await late.run, "stop");
  assert.deepEqual(late.slept, [300_000, 300_000, 120_000]);
  const low = guard([2 * GB]);
  assert.equal(await low.run, "stop");
  assert.deepEqual(low.slept, []);
  assert.equal(await guard([4 * GB], { deadline: undefined }).run, "stop");
  assert.equal(await guard([], { statfs: async () => { throw new Error("gone"); } }).run, "stop");
});

test("guardDisk prunes the cache before giving up, and survives a failed prune", async (t) => {
  const { dir, entries } = await cache(t);
  assert.equal(await guard([4 * GB, 4 * GB, 6 * GB], { cacheDir: dir }).run, "ok");
  for (const path of entries) assert.ok(!(await exists(path)));
  const fs = { ...fsp, lstat: async () => { throw new Error("eio"); } };
  const broken = guard([2 * GB], { cacheDir: dir, fs });
  assert.equal(await broken.run, "stop");
  assert.match(broken.logged[0], /could not prune/);
});

test("sweepLeftovers clears stale opencheck and unplug folders in work, and nothing else there", async (t) => {
  const root = await temp(t);
  const workDir = join(root, "work");
  const time = Date.now();
  const old = new Date(time - 2 * HOUR);
  for (const name of ["inspectorcheck-a1B2c3", "opencheck-a1B2c3", "unplug-XYZ789", "cache", "publish-2026-01-01", "opencheck-abc12", "unplug-abc1234"]) {
    await mkdir(join(workDir, name), { recursive: true });
    await utimes(join(workDir, name), old, old);
  }
  await mkdir(join(workDir, "opencheck-fresh1"), { recursive: true });
  await put(join(workDir, "unplug-fil001"), "x");
  await utimes(join(workDir, "unplug-fil001"), old, old);
  await put(join(root, "victim", "f"));
  await symlink(join(root, "victim"), join(workDir, "unplug-abcdef"));

  const result = await sweepLeftovers({ shiftsDir: join(root, "runs"), tmpDir: join(root, "tmp"), workDir, now: () => time });
  assert.deepEqual(result.failed, []);
  assert.deepEqual(result.removed.sort(), [join(workDir, "inspectorcheck-a1B2c3"), join(workDir, "opencheck-a1B2c3"), join(workDir, "unplug-XYZ789")]);
  assert.deepEqual((await readdir(workDir)).sort(), [
    "cache", "opencheck-abc12", "opencheck-fresh1", "publish-2026-01-01", "unplug-abc1234", "unplug-abcdef", "unplug-fil001",
  ]);
  assert.ok(await exists(join(root, "victim", "f")));
});

test("sweepWork reports a folder it cannot delete and carries on", async (t) => {
  const workDir = await temp(t);
  await mkdir(join(workDir, "unplug-aaaaaa"));
  await mkdir(join(workDir, "opencheck-bbbbbb"));
  const fs = { ...fsp, rm: async () => { throw new Error("busy"); } };
  const result = await sweepWork({ workDir, now: () => Date.now() + 2 * HOUR, fs });
  assert.deepEqual(result.failed.map((item) => item.reason), ["busy", "busy"]);
  assert.deepEqual(result.removed, []);
  assert.deepEqual(await sweepWork({ workDir: join(workDir, "absent") }), { removed: [], failed: [] });
});
