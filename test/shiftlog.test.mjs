import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createShiftLog, formatLogLine, startHeartbeat } from "../src/shiftlog.mjs";

const date = new Date("2026-12-23T05:21:48Z");
const stamp = "2026-12-23 05:21:48 UTC | 10:51:48 IST";

test("formatLogLine shows UTC and IST and flattens newlines", () => {
  assert.equal(formatLogLine(date, "a\nb\r\nc\rd"), `${stamp} | a b c d`);
  assert.match(formatLogLine(new Date("2026-12-23T18:30:00Z"), "x"), /\| 00:00:00 IST \|/);
  assert.throws(() => formatLogLine(new Date("nope"), "x"), RangeError);
});

test("createShiftLog appends and echoes to a function or a stream", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "shiftlog-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "run", "shift.log");
  const seen = [];
  const now = () => date;
  createShiftLog(file, { now, echo: (text) => seen.push(text) }).line("one");
  createShiftLog(file, { now, echo: { write: (text) => seen.push(text) } }).line("two");
  createShiftLog(file, { now }).line("three");
  assert.equal(readFileSync(file, "utf8"), `${stamp} | one\n${stamp} | two\n${stamp} | three\n`);
  assert.deepEqual(seen, [`${stamp} | one`, `${stamp} | two\n`]);
});

test("line never throws; a failed write is echoed with a note", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "shiftlog-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const seen = [];
  const append = () => {
    throw new Error("ENOSPC");
  };
  createShiftLog(join(dir, "a.log"), { now: () => date, echo: (text) => seen.push(text), append }).line("one");
  createShiftLog(join(dir, "a.log"), { now: () => new Date("nope"), echo: (text) => seen.push(text), append }).line("two");
  const closed = () => {
    throw new Error("EPIPE");
  };
  createShiftLog(join(dir, "b.log"), { echo: closed }).line("three");
  assert.equal(seen[0], `${stamp} | one [not written to shift.log: ENOSPC]`);
  assert.match(seen[1], /^unreadable log line/);
  assert.match(readFileSync(join(dir, "b.log"), "utf8"), /three/);
});

test("startHeartbeat logs on each tick, unrefs the timer and can be stopped", () => {
  const logged = [];
  const calls = [];
  const timer = { unref: () => calls.push("unref") };
  let tick;
  let fail = false;
  const stop = startHeartbeat({
    log: { line: (message) => logged.push(message) },
    describe: () => {
      if (fail) throw new Error("no queue");
      return "parcel 2";
    },
    setTimer: (fn, ms) => {
      tick = fn;
      calls.push(ms);
      return timer;
    },
    clearTimer: (value) => calls.push(value),
  });
  tick();
  fail = true;
  tick();
  stop();
  assert.deepEqual(logged, ["heartbeat: parcel 2", "heartbeat: status unavailable (no queue)"]);
  assert.deepEqual(calls, [240000, "unref", timer]);
});
