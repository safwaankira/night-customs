import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { BudgetExceededError } from "../src/budget.mjs";
import { loadControls } from "../src/controls.mjs";
import { openEventLog, readEvents } from "../src/eventlog.mjs";
import { createRecordedOfficers } from "../src/officers.mjs";
import { loadFact, runParcel } from "../src/parcel-workflow.mjs";
import { createRecordedProvider } from "../src/provider.mjs";
import { runXrayRework } from "../src/xray-workflow.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const temp = mkdtempSync(join(tmpdir(), "nc-xray-flow-"));
after(() => rmSync(temp, { recursive: true, force: true }));

const { parcels } = await loadControls(ROOT);
const parcel = parcels.find((entry) => entry.id === "pk-104");
const recordingFile = join(ROOT, "fixtures", "recorded", "pk-104.json");
const query = { pullRequest: 7, commitSha: "abc", paths: ["exhibits/pk-104"] };
const issues = [{ path: "exhibits/pk-104/exhibit.test.mjs", message: "unused import" }];
const CALL = { tool: "read_xray", arguments: {} };
const say = (action, note = "") => JSON.stringify({ action, note });
const REWORKED = { kind: "exhibit", source: "// reworked", claim: { changedBehaviour: "other", before: "x", after: "y" } };

let count = 0;
/** A parcel stamped by the recorded officers, then handed to the rework with fakes around it. */
async function stamped({ replies = [CALL, say("rework", "remove the unused import")] } = {}) {
  count += 1;
  const dir = join(temp, `case-${count}`);
  const runDir = join(dir, "run");
  const log = openEventLog(join(dir, "events.jsonl"));
  const recorded = createRecordedOfficers({ recordingFile });
  await runParcel({ parcel, runDir, officers: recorded, log, scales: async () => ({ accepted: true }) });
  const seen = { inspected: [], staged: [], asked: 0, weighed: 0, unpacked: 0 };
  const scripted = createRecordedProvider({ replies: { "xray-officer": replies } });
  const officers = {
    provider: {
      ...scripted,
      generate: (request) => {
        seen.asked += 1;
        return scripted.generate(request);
      },
    },
    reader: { read: async () => ({ status: "issues", gate: "OK", issues }) },
    inspect: async (context) => {
      seen.inspected.push(context);
      return REWORKED;
    },
    publisher: {
      stage: async (input) => {
        seen.staged.push(input);
        return { commitSha: "s2" };
      },
    },
  };
  const job = {
    parcel, pass: 0, runDir, query, attempt: 1, officers, log,
    scales: async () => {
      seen.weighed += 1;
      return { accepted: true, voidReason: null };
    },
    unpack: async () => {
      seen.unpacked += 1;
      return { ok: true, baseDir: temp, headDir: temp, diff: "" };
    },
  };
  return { job, seen, events: () => readEvents(join(dir, "events.jsonl")) };
}

test("the note and the issues reach the Inspector, and the reworked exhibit keeps the original claim", async () => {
  const { job, seen } = await stamped();
  const original = loadFact(job.runDir, "inspection").claim;
  const result = await runXrayRework(job);
  assert.deepEqual(result, { action: "rework", accepted: true, stagedSha: "s2", reason: null });
  const [context] = seen.inspected;
  assert.deepEqual(context.rework.findings, [{ rule: "x-ray officer", message: "remove the unused import" }, ...issues]);
  assert.deepEqual(context.rework.claim, original);
  assert.deepEqual(loadFact(job.runDir, "inspection").claim, original);
  assert.equal(loadFact(job.runDir, "inspection").source, "// reworked");
  assert.equal(seen.staged[0].parcelId, "pk-104");
  assert.equal(seen.staged[0].files["exhibit.test.mjs"], "// reworked");
  assert.ok(seen.staged[0].files["README.md"]);

  assert.deepEqual(await runXrayRework(job), result, "a finished attempt runs nothing");
  assert.deepEqual([seen.asked, seen.inspected.length, seen.staged.length], [2, 1, 1]);
});

test("copies that were swept are unpacked again", async () => {
  const { job, seen } = await stamped();
  rmSync(join(job.runDir, "work"), { recursive: true, force: true });
  assert.equal((await runXrayRework(job)).accepted, true);
  assert.equal(seen.unpacked, 1);

  const closed = await stamped();
  rmSync(join(closed.job.runDir, "work"), { recursive: true, force: true });
  closed.job.unpack = async () => ({ ok: false, reason: "could not open the parcel" });
  await assert.rejects(runXrayRework(closed.job), { message: "could not open the parcel" });
});

test("an officer that never calls its tool, or says remove, drops the exhibit", async () => {
  for (const [replies, reason] of [
    [[say("rework", "n")], "the officer never read the x-ray"],
    [[CALL, say("remove")], "the officer did not ask for rework"],
  ]) {
    const { job, seen } = await stamped({ replies });
    assert.deepEqual(await runXrayRework(job), { action: "drop", accepted: false, stagedSha: null, reason });
    assert.deepEqual([seen.inspected.length, seen.staged.length], [0, 0]);
  }
});

test("a rework with no exhibit, or a void one, is not staged", async () => {
  const none = await stamped();
  none.job.officers.inspect = async () => ({ kind: "broken", reason: "the inspector run failed: no" });
  assert.deepEqual(await runXrayRework(none.job), {
    action: "rework", accepted: false, stagedSha: null, reason: "the inspector run failed: no",
  });

  const voided = await stamped();
  voided.job.scales = async () => ({ accepted: false, voidReason: "it passed on head" });
  const result = await runXrayRework(voided.job);
  assert.deepEqual([result.accepted, result.reason, voided.seen.staged.length], [false, "it passed on head", 0]);
  assert.notEqual(loadFact(voided.job.runDir, "inspection").source, "// reworked");
});

test("the budget stop gets out as itself and the resume pays for nothing twice", async () => {
  const { job, seen, events } = await stamped();
  const { inspect } = job.officers;
  job.officers.inspect = async () => {
    throw new BudgetExceededError(18, 18);
  };
  await assert.rejects(runXrayRework(job), BudgetExceededError);
  job.officers.inspect = inspect;
  assert.equal((await runXrayRework(job)).accepted, true);
  assert.equal(seen.asked, 2);
  assert.ok(events().some((event) => event.type === "parcel.resumed" && event.data.reused.includes("decide")));
});

test("any other fault is thrown as an Error, and a bad attempt number does nothing", async () => {
  const { job, seen } = await stamped();
  job.officers.publisher.stage = async () => {
    throw new Error("git said no\nstack");
  };
  await assert.rejects(runXrayRework(job), { message: "git said no" });
  assert.equal((await runXrayRework({ ...job, attempt: 0 })).action, "drop");
  assert.equal(seen.staged.length, 0);
});
