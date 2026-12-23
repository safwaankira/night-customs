import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openEventLog, readEvents, verifyEventLog } from "../src/eventlog.mjs";

const now = () => new Date("2026-12-23T05:21:48Z");

function tempFile(t) {
  const dir = mkdtempSync(join(tmpdir(), "eventlog-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "run", "events.jsonl");
}

function seeded(t) {
  const file = tempFile(t);
  const log = openEventLog(file, { now });
  log.append("shift.started");
  log.append("parcel.started", { id: "p1" });
  log.append("parcel.stamped", { id: "p1" });
  return file;
}

const lines = (file) => readFileSync(file, "utf8").trimEnd().split("\n");

test("lines are chained by sha256 and reopening continues the chain", (t) => {
  const file = seeded(t);
  openEventLog(file, { now }).append("shift.finished", { totalUsd: 0 });
  const events = readEvents(file);
  assert.deepEqual(events.map((event) => event.seq), [1, 2, 3, 4]);
  assert.equal(events[0].prev, "0".repeat(64));
  assert.equal(events[3].prev, events[2].hash);
  const { hash, ...fields } = events[1];
  assert.deepEqual(Object.keys(fields), ["seq", "at", "type", "data", "prev"]);
  assert.equal(hash, createHash("sha256").update(JSON.stringify(fields)).digest("hex"));
  assert.deepEqual(verifyEventLog(file), { ok: true, count: 4, brokenAt: null });
});

test("a torn last line is cut off and recorded", (t) => {
  const file = seeded(t);
  appendFileSync(file, '{"seq":4,"at":"₹');
  assert.equal(readEvents(file).length, 3);
  assert.deepEqual(verifyEventLog(file), { ok: false, count: 3, brokenAt: 4 });
  openEventLog(file, { now });
  assert.equal(readEvents(file).at(-1).type, "log.repaired");
  assert.deepEqual(verifyEventLog(file), { ok: true, count: 4, brokenAt: null });
});

test("a complete last line missing only its newline is kept", (t) => {
  const file = seeded(t);
  writeFileSync(file, readFileSync(file, "utf8").trimEnd());
  openEventLog(file, { now }).append("next");
  assert.deepEqual(verifyEventLog(file), { ok: true, count: 4, brokenAt: null });
});

const tampering = {
  "edited data": (all) => [all[0], all[1].replace("p1", "p2"), all[2]],
  "removed line": (all) => [all[0], all[2]],
  "added field": (all) => [all[0], all[1].replace("{", '{"x":1,'), all[2]],
  "unparseable line": (all) => [all[0], "garbage", all[2]],
};

for (const [name, tamper] of Object.entries(tampering)) {
  test(`${name} in the middle breaks the chain and blocks opening`, (t) => {
    const file = seeded(t);
    writeFileSync(file, `${tamper(lines(file)).join("\n")}\n`);
    assert.deepEqual(verifyEventLog(file), { ok: false, count: 1, brokenAt: 2 });
    assert.throws(() => openEventLog(file), /broken chain at line 2/);
  });
}

test("a missing log is not verified, and unparseable lines cannot be read", (t) => {
  const file = tempFile(t);
  assert.deepEqual(readEvents(file), []);
  assert.deepEqual(verifyEventLog(file), { ok: false, count: 0, brokenAt: 1 });
  const damaged = seeded(t);
  appendFileSync(damaged, "garbage\n");
  assert.throws(() => readEvents(damaged), /damaged event log/);
});
