// The x-ray rework as its own Omega workflow: an officer reads the scanner, code decides, and only a
// corrected exhibit that the scales accept again is staged. Pushing and unstaging stay with the shift.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { agentStep, defineWorkflow, inputStep, outputStep, workflowEdge } from "@future-agi/omega-core";
import { BudgetExceededError } from "./budget.mjs";
import {
  branch, driveWorkflow, exhibitFiles, firstLine, loadFact, paidInspection, rememberVoid, saveFact, saveUnpack, step, weigh,
} from "./parcel-workflow.mjs";
import { weighExhibit } from "./scales.mjs";
import { createJournal } from "./store.mjs";
import { unpackParcel } from "./workcopy.mjs";
import { createXrayTool, decideXray, reworkFindings, xrayOfficerInput, xrayOfficerSpec } from "./xray-officer.mjs";

const MAX_REWORKS = 2;

const dropped = (reason) => ({ action: "drop", accepted: false, stagedSha: null, reason });

/** The shift sweeps the copies of a stamped parcel, so every step that needs them makes sure of them. */
async function ensureCopies(job) {
  const { parcel, runDir, unpack } = job;
  const facts = loadFact(runDir, "unpack");
  if ([facts?.baseDir, facts?.headDir].every((dir) => dir && existsSync(dir))) return;
  const out = await unpack(parcel, join(runDir, "work"));
  if (!out.ok) throw new Error(out.reason ?? "could not open the parcel again");
  saveUnpack(runDir, parcel, out);
}

function decideStep(job, { reply }) {
  const seen = loadFact(job.xrayDir, "seen");
  const decision = decideXray({ replyText: reply, seen, attempt: job.attempt, maxAttempts: MAX_REWORKS });
  saveFact(job.xrayDir, "decision", { ...decision, issues: seen?.issues ?? [], status: seen?.status ?? null });
  return { ok: true, action: decision.action };
}

async function reopenStep(job) {
  await ensureCopies(job);
  return { ok: true };
}

async function reworkStep(job) {
  const { xrayDir, runDir, attempt } = job;
  await ensureCopies(job);
  const previous = loadFact(runDir, "inspection");
  const { note, issues } = loadFact(xrayDir, "decision");
  const step = `xray-rework-${attempt}`;
  const rework = { findings: reworkFindings({ note, issues }), source: previous.source, claim: previous.claim };
  const result = await paidInspection(job, { step, folder: `inspect-${step}`, rework });
  // The exhibit may be rewritten, what it claims may not.
  saveFact(xrayDir, "rework", { ...result, claim: previous.claim });
  return { ok: true, exhibit: result.kind === "exhibit" };
}

async function scalesStep(job) {
  await ensureCopies(job);
  const weighed = await weigh(job.runDir, loadFact(job.xrayDir, "rework").source, job.scales);
  if (!weighed.accepted) await rememberVoid(job, weighed.voidReason);
  saveFact(job.xrayDir, "scales", weighed);
  return { ok: weighed.accepted };
}

async function restageStep(job) {
  const { parcel, pass, attempt, runDir, xrayDir, officers, journal } = job;
  const reworked = loadFact(xrayDir, "rework");
  const files = exhibitFiles(reworked, parcel, loadFact(runDir, "unpack").runner);
  const { result } = await journal.once(
    `${parcel.id}:${pass}:xray-restage-${attempt}`,
    () => officers.publisher.stage({ parcelId: parcel.id, files }),
  );
  // Only a staged exhibit replaces the one the parcel was stamped on.
  saveFact(runDir, "inspection", reworked);
  saveFact(runDir, "scales", loadFact(xrayDir, "scales"));
  saveFact(xrayDir, "staged", { commitSha: result.commitSha });
  return { ok: true };
}

function whyNot(xrayDir) {
  const decision = loadFact(xrayDir, "decision");
  if (decision.action !== "rework") return decision.reason;
  const rework = loadFact(xrayDir, "rework");
  if (rework.kind !== "exhibit") return rework.reason ?? "the rework produced no exhibit";
  return loadFact(xrayDir, "scales").voidReason ?? "the reworked exhibit was not accepted";
}

function finishStep(job) {
  const { xrayDir } = job;
  const { action, status } = loadFact(xrayDir, "decision");
  const staged = loadFact(xrayDir, "staged");
  const outcome = {
    action: action === "rework" ? "rework" : "drop",
    accepted: staged !== null,
    xray: status,
    stagedSha: staged?.commitSha ?? null,
    reason: staged ? null : whyNot(xrayDir),
  };
  saveFact(xrayDir, "result", outcome);
  return outcome;
}

const STEPS = {
  decide: decideStep,
  reopen: reopenStep,
  rework: reworkStep,
  scales: scalesStep,
  restage: restageStep,
  finish: finishStep,
};

function buildWorkflow(officer) {
  return defineWorkflow({
    id: "night-customs-xray",
    name: "Night Customs x-ray rework",
    steps: [
      inputStep("input"),
      agentStep("officer", officer, { config: { input: "{{input.prompt}}" } }),
      step("decide", { reply: "{{nodes.officer.content}}" }),
      step("reopen"),
      step("rework"),
      step("scales"),
      step("restage"),
      step("finish"),
      outputStep("final"),
    ],
    edges: [
      workflowEdge("input", "officer"),
      workflowEdge("officer", "decide"),
      ...branch("decide", "reopen", "action", "rework", "finish"),
      workflowEdge("reopen", "rework"),
      ...branch("rework", "scales", "exhibit", true, "finish"),
      ...branch("scales", "restage", "ok", true, "finish"),
      workflowEdge("restage", "finish"),
      workflowEdge("finish", "final"),
    ],
  }).workflow;
}

function drive(job) {
  const { runDir, xrayDir, officers, query, attempt } = job;
  const readXray = createXrayTool({
    reader: officers.reader, query, onResult: (seen) => saveFact(xrayDir, "seen", seen),
  });
  const officer = xrayOfficerSpec(officers.provider.id, [readXray]);
  const { source } = loadFact(runDir, "inspection");
  return driveWorkflow(job, {
    dir: xrayDir, workflow: buildWorkflow(officer), agents: [officer], steps: STEPS, extraTools: [readXray],
    input: { prompt: xrayOfficerInput({ exhibitSource: source, attempt }) }, result: "result",
  });
}

export async function runXrayRework({
  parcel, pass = 0, runDir, query, attempt, officers, journal, log, unpack = unpackParcel, scales = weighExhibit, memory,
}) {
  try {
    // The number names a folder and journal keys, so nothing else may get in.
    if (!Number.isInteger(attempt) || attempt < 1) return dropped("no rework attempts left");
    const xrayDir = join(runDir, `xray-${attempt}`);
    const book = journal ?? createJournal(join(runDir, "journal.jsonl"));
    const job = { parcel, pass, runDir, xrayDir, query, attempt, officers, journal: book, log, unpack, scales, memory };
    const { action, accepted, stagedSha, reason } = loadFact(xrayDir, "result") ?? await drive(job);
    return { action, accepted, stagedSha, reason };
  } catch (error) {
    if (error instanceof BudgetExceededError) throw error;
    throw new Error(firstLine(error), { cause: error });
  }
}
