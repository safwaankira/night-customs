import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createBudget } from "../src/budget.mjs";
import { createLiveOfficers } from "../src/officers.mjs";
import { stampParcel } from "../src/stamp.mjs";

const LIBRARY = fileURLToPath(new URL("../fixtures/library", import.meta.url));
const BLOCKED = JSON.parse(readFileSync(new URL("fixtures/inspector-blocked.json", import.meta.url), "utf8"));
const CLEAN = { ...BLOCKED, final_text: " NOTHING FOUND\n", tools: { errors: 0, denials: 0 } };
const TOOLS_FAILED = "the inspector could not finish: its file tools failed or were denied";
const NO_ANSWER = "the inspector could not finish: it did not answer NOTHING FOUND";

function setup(t, reply, write = () => {}) {
  const runDir = mkdtempSync(join(tmpdir(), "nc-officers-"));
  t.after(() => rmSync(runDir, { recursive: true, force: true }));
  const resultText = JSON.stringify({ ...reply, session_id: "made-up" });
  const inspection = async ({ dir }) => {
    write(dir);
    writeFileSync(join(runDir, "inspect-result.json"), resultText);
    return { status: "succeeded", resultText, timedOut: false };
  };
  const officers = createLiveOfficers({
    tirion: { model: "m" }, budget: createBudget({ file: join(runDir, "spend.jsonl"), capUsd: 5 }), inspection,
    confine: (command, args) => ({ command, args, confined: false }), home: runDir,
  });
  const context = {
    parcel: { id: "pk-104" }, runDir, dir: join(runDir, "inspect"), baseDir: LIBRARY, headDir: LIBRARY, diff: "", declared: [],
  };
  return { officers, context };
}

const stamp = (inspection) => stampParcel({ unpack: { ok: true }, desk: { ok: true }, inspection });

test("the blocked run that was stamped GREEN is now HELD, and is not reused", async (t) => {
  const { officers, context } = setup(t, BLOCKED);
  const found = await officers.inspect(context);
  assert.deepEqual([found.kind, found.reason], ["broken", TOOLS_FAILED]);
  assert.deepEqual(stamp(found), { outcome: "HELD", reason: TOOLS_FAILED });
  assert.equal(await officers.reconcileInspect(context), undefined);
});

test("an honest empty run stays nothing, live and reconciled", async (t) => {
  const { officers, context } = setup(t, CLEAN);
  const found = await officers.inspect(context);
  assert.equal(found.kind, "nothing");
  assert.equal(stamp(found).outcome, "GREEN CHANNEL");
  assert.equal((await officers.reconcileInspect(context)).kind, "nothing");
});

test("any doubt about an empty run breaks it", async (t) => {
  const cases = [
    [{ tools: { errors: 1, denials: 0 } }, TOOLS_FAILED],
    [{ tools: { errors: 0, denials: 1 } }, TOOLS_FAILED],
    [{ tools: undefined }, TOOLS_FAILED],
    [{ final_text: "NOTHING FOUND, but I could not look" }, NO_ANSWER],
    [{ final_text: "" }, NO_ANSWER],
  ];
  for (const [change, reason] of cases) {
    const { officers, context } = setup(t, { ...CLEAN, ...change });
    assert.equal((await officers.inspect(context)).reason, reason, JSON.stringify(change));
    assert.equal(await officers.reconcileInspect(context), undefined);
  }
});

test("a real exhibit is unaffected by a denied tool", async (t) => {
  const claim = { changedBehaviour: "a", before: "b", after: "c" };
  const { officers, context } = setup(t, BLOCKED, (dir) => {
    writeFileSync(join(dir, "exhibit", "exhibit.test.mjs"), "// t");
    writeFileSync(join(dir, "exhibit", "claim.json"), JSON.stringify(claim));
  });
  assert.equal((await officers.inspect(context)).kind, "exhibit");
  assert.equal((await officers.reconcileInspect(context)).kind, "exhibit");
});
