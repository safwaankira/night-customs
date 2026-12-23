import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { decide } from "../scripts/night-decide.mjs";
import { openEventLog } from "../src/eventlog.mjs";

const SINCE = Date.parse("2026-01-02T10:00:00Z");
const GOOD = { "git push": 0, preflight: 0, inspectorcheck: 0, "opencheck es-toolkit": 0, "shift pk-104": 0, "shift marked-4359": 0 };
const WAITING = ["HELD", "x-ray: not-scanned"];
const GREEN = ["GREEN CHANNEL", "nothing found"];

function trial(t, { codes = GOOD, pk = [WAITING], marked = [GREEN], at = SINCE + 60_000 } = {}) {
  const runsDir = mkdtempSync(join(tmpdir(), "nc-decide-"));
  t.after(() => rmSync(runsDir, { recursive: true, force: true }));
  writeFileSync(join(runsDir, "trial3-results.tsv"), Object.entries(codes).map((pair) => `${pair.join("\t")}\n`).join(""));
  for (const [id, stamps] of [["pk-104", pk], ["marked-4359", marked]]) {
    mkdirSync(join(runsDir, `run-${id}`));
    const log = openEventLog(join(runsDir, `run-${id}`, "events.jsonl"), { now: () => new Date(at) });
    log.append("shift.started", {});
    stamps.forEach(([outcome, reason], pass) => {
      log.append("parcel.started", { id, pass });
      log.append("parcel.stamped", { id, pass, outcome, reason });
    });
  }
  return { runsDir, sinceMs: SINCE };
}

test("a good trial starts the shift, and es-toolkit alone only warns", (t) => {
  assert.deepEqual(decide(trial(t)), { start: true, reasons: [], warnings: [] });
  const warned = decide(trial(t, { codes: { ...GOOD, "opencheck es-toolkit": 1 } }));
  assert.equal(warned.start, true);
  assert.equal(warned.warnings.length, 1);
  for (const marked of [[["DECLARED", "the description declares it"]], [GREEN, WAITING]]) assert.equal(decide(trial(t, { marked })).start, true);
});

test("any required step that failed or never ran stops it", (t) => {
  for (const name of Object.keys(GOOD).filter((key) => key !== "opencheck es-toolkit")) {
    assert.match(decide(trial(t, { codes: { ...GOOD, [name]: 1 } })).reasons.join(), new RegExp(`${name} ended with exit 1`));
    const { [name]: _, ...codes } = GOOD;
    assert.match(decide(trial(t, { codes })).reasons.join(), new RegExp(`${name} did not run`));
  }
});

test("a wrong last stamp stops it", (t) => {
  const blocked = ["HELD", "the inspector could not finish: a file write was denied"];
  for (const pk of [[GREEN], [blocked], [WAITING, blocked], []]) assert.equal(decide(trial(t, { pk })).start, false);
  for (const marked of [[blocked], [GREEN, blocked], [["SEIZED", "x"]], []]) assert.equal(decide(trial(t, { marked })).start, false);
});

test("an older run, a changed log or an unknown start time stops it", (t) => {
  assert.equal(decide(trial(t, { at: SINCE - 60_000 })).start, false);
  assert.equal(decide({ ...trial(t), sinceMs: Number.NaN }).start, false);
  const changed = trial(t, { pk: [GREEN] });
  const file = join(changed.runsDir, "run-pk-104", "events.jsonl");
  writeFileSync(file, `${JSON.stringify({ seq: 1, at: new Date(SINCE + 1).toISOString(), type: "shift.started", data: {}, prev: "0", hash: "0" })}\n`);
  assert.equal(decide(changed).start, false);
});
