import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "../src/opencheck.mjs";

const GB = 1024 ** 3;
const parcels = [{ id: "a-1", repo: "o/a" }, { id: "a-2", repo: "o/a" }, { id: "b-1", repo: "o/b" }];
const suite = (ok, extra = {}) => ({ ok, step: "test", code: ok ? 0 : 1, timedOut: false, ...extra });
const good = { ok: true, base: suite(true), head: suite(true), failure: null };

function run(t, change = {}) {
  const root = mkdtempSync(join(tmpdir(), "nc-opencheck-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const lines = [];
  const seen = [];
  const options = {
    root,
    load: async () => ({ parcels, rejected: [] }),
    unpack: async (parcel, dir, asked) => {
      assert.equal(asked.requireConfinement, true);
      assert.deepEqual(readdirSync(join(root, "work")).length, 1, "the folder before is gone");
      seen.push({ id: parcel.id, dir });
      return good;
    },
    canConfine: () => true,
    free: async () => 6 * GB,
    now: () => 1000,
    print: (line) => lines.push(line),
    ...change,
  };
  return { root, lines, seen, code: main(options) };
}

test("the first parcel of each repo is opened in turn and its folder deleted", async (t) => {
  const { code, seen, lines } = run(t);
  assert.equal(await code, 0);
  assert.deepEqual(seen.map((entry) => entry.id), ["a-1", "b-1"]);
  assert.ok(seen.every((entry) => !existsSync(entry.dir)));
  assert.deepEqual(lines, ["PASS o/a a-1 step=test exit=0 0.0s", "PASS o/b b-1 step=test exit=0 0.0s"]);
});

test("a failed step, a failed head and a thrown error each fail with an indented tail", async (t) => {
  const outcomes = [
    { ok: false, failure: { step: "install", code: null, timedOut: true, tail: "slow\nvery slow" } },
    { ok: true, base: suite(true), head: suite(false, { tail: "head said no" }) },
  ];
  const { code, lines } = run(t, { unpack: async () => outcomes.shift() });
  assert.equal(await code, 1);
  assert.deepEqual(lines, [
    "FAIL o/a a-1 step=install exit=timed out 0.0s", "    slow", "    very slow",
    "FAIL o/b b-1 step=test exit=1 0.0s", "    head said no",
  ]);
  const thrown = run(t, {
    unpack: async () => {
      throw new Error("no room at /Users/alice/x");
    },
  });
  assert.equal(await thrown.code, 1);
  assert.deepEqual(thrown.lines.slice(0, 2), ["FAIL o/a a-1 step=none exit=none 0.0s", "    no room at ~/x"]);
  assert.deepEqual(readdirSync(join(thrown.root, "work")), []);
});

test("old folders from killed runs are cleared at start, and a failed clear only prints a line", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "nc-opencheck-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const stale = join(root, "work", "opencheck-a1B2c3");
  mkdirSync(stale, { recursive: true });
  const old = new Date(Date.now() - 2 * 3_600_000);
  utimesSync(stale, old, old);
  const lines = [];
  const options = {
    root, load: async () => ({ parcels: [parcels[0]], rejected: [] }), unpack: async () => good,
    canConfine: () => true, free: async () => 6 * GB, print: (line) => lines.push(line),
  };
  assert.equal(await main(options), 0);
  assert.equal(existsSync(stale), false);
  assert.deepEqual(lines, ["PASS o/a a-1 step=test exit=0 0.0s"]);
  assert.equal(await main({ ...options, sweep: async () => { throw new Error("denied"); } }), 0);
  assert.ok(lines.includes("opencheck could not clear old work folders: denied"));
});

test("it stops without a sandbox, without room, without parcels or without a manifest", async (t) => {
  const cases = [
    [{ canConfine: () => false }, /sandbox is not available/],
    [{ free: async () => 4 * GB }, /less than 5 GB/],
    [{ load: async () => ({ parcels: [], rejected: [{ reason: "bad" }] }) }, /without an id: bad\n.*no usable parcel/],
    [{ load: async () => Promise.reject(new Error("gone")) }, /opencheck failed: gone/],
  ];
  for (const [change, expected] of cases) {
    const { code, lines, seen } = run(t, change);
    assert.equal(await code, 1);
    assert.match(lines.join("\n"), expected);
    assert.equal(seen.length, 0);
  }
  const rejected = run(t, { load: async () => ({ parcels, rejected: [{ id: "z", reason: "bad" }] }) });
  assert.equal(await rejected.code, 1);
});
