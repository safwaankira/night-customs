// One Omega workflow per parcel. Each tool leaves a small JSON file in the run folder, so the stamp
// reads the same facts whichever route was taken, and a killed process can pick up where it stopped.
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  AgentWorkflowRunner, OmegaRuntime, ProviderRegistry, ToolRegistry, agentStep, defineWorkflow, inputStep, outputStep,
  tool, toolStep, workflowEdge,
} from "@future-agi/omega-core";
import { appealsAgentSpec, appealsInput, judgeAppeal } from "./appeals.mjs";
import { BudgetExceededError } from "./budget.mjs";
import { deskAgentSpec, deskInput, parseDeskReply } from "./desk.mjs";
import { weighExhibit } from "./scales.mjs";
import { OUTCOMES, stampParcel } from "./stamp.mjs";
import { createJournal, loadCheckpoint, saveCheckpoint, writeFileAtomic } from "./store.mjs";
import { unpackParcel } from "./workcopy.mjs";

// The scales write the exhibit under this name; a killed weighing can leave it behind.
const LEFTOVER = "night-customs-exhibit.test.mjs";
const FACTS = ["unpack", "desk", "inspection", "scales", "appeal", "xray"];
const SUMMARY_KEYS = ["ok", "exhibit", "verdict", "status", "outcome"];
const UNLOGGED = new Set(["input", "final"]);

const factPath = (runDir, name) => join(runDir, "facts", `${name}.json`);
export const saveFact = (runDir, name, value) => writeFileAtomic(factPath(runDir, name), JSON.stringify(value));

export function loadFact(runDir, name) {
  try {
    return JSON.parse(readFileSync(factPath(runDir, name), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

export const firstLine = (error) => String(error?.message ?? error).split("\n", 1)[0];

export function exhibitFiles({ source, claim }) {
  return { "exhibit.test.mjs": source, "claim.json": `${JSON.stringify(claim, null, 2)}\n` };
}

/** What officers may know about a parcel. Fixture paths and anything else stay behind. */
const publicParcel = ({ id, title, body, repo, url }) => ({ id, title, body, repo, url: url ?? null });

function removeLeftover(dirs, source) {
  for (const dir of dirs) {
    const path = join(dir, LEFTOVER);
    try {
      // Only our own leftover: a parcel's file of the same name must still void the weighing.
      if (readFileSync(path, "utf8") === source) rmSync(path);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
}

export async function weigh(runDir, source, scales = weighExhibit) {
  const { baseDir, headDir, nodeBin } = loadFact(runDir, "unpack");
  removeLeftover([baseDir, headDir], source);
  // A null would override weighExhibit's default Node, so it is left out altogether.
  const { accepted, voidReason } = await scales({ source, baseDir, headDir, ...(nodeBin && { nodeBin }) });
  return { accepted: accepted === true, voidReason };
}

function inspectionContext({ parcel, runDir, pass }, folder) {
  const { baseDir, headDir } = loadFact(runDir, "unpack");
  return {
    parcel: publicParcel(parcel),
    runDir,
    dir: join(runDir, folder),
    baseDir,
    headDir,
    diff: readFileSync(join(runDir, "diff.patch"), "utf8"),
    declared: loadFact(runDir, "desk").declared,
    angle: pass,
  };
}

/**
 * Sends an exhibit back to the Inspector under its own journal key and weighs the answer.
 * The inspection and scales facts are replaced only when the answer is an exhibit.
 */
export async function reworkExhibit({ parcel, runDir, pass, officers, journal, step, findings, scales }) {
  const previous = loadFact(runDir, "inspection");
  const { result } = await journal.once(`${parcel.id}:${pass}:${step}`, () => officers.inspect({
    ...inspectionContext({ parcel, runDir, pass }, `inspect-${step}`),
    rework: { findings, source: previous.source, claim: previous.claim },
  }));
  if (result.kind !== "exhibit") return { accepted: false, voidReason: result.reason ?? "the rework produced no exhibit" };
  const weighed = await weigh(runDir, result.source, scales);
  saveFact(runDir, "inspection", result);
  saveFact(runDir, "scales", weighed);
  return weighed;
}

function factsOf(runDir) {
  return Object.fromEntries(FACTS.map((name) => [name, loadFact(runDir, name)]));
}

export function verdictFor(runDir, id, facts = factsOf(runDir)) {
  const stamped = stampParcel(facts);
  const accepted = facts.scales?.accepted === true;
  return {
    ...stamped,
    claim: facts.inspection?.claim ?? null,
    quote: facts.appeal?.quote ?? "",
    exhibitFile: accepted ? `exhibits/${id}/exhibit.test.mjs` : null,
    pending: facts.appeal?.verdict === "undeclared" && facts.xray?.pending === true,
    stagedSha: facts.xray?.commitSha ?? null,
  };
}

async function unpackStep(job) {
  const out = await job.unpack(job.parcel, join(job.runDir, "work"));
  writeFileAtomic(join(job.runDir, "diff.patch"), out.diff ?? "");
  const { ok, reason, baseDir, headDir, confined, nodeBin } = out;
  saveFact(job.runDir, "unpack", { ok, reason, baseDir, headDir, confined, nodeBin });
  return { ok };
}

function declareStep(job, { reply }) {
  const { ok, declared, error } = parseDeskReply(reply);
  saveFact(job.runDir, "desk", { ok, declared, error: ok ? null : `bad desk reply: ${error}` });
  return { ok };
}

async function inspectStep(job) {
  const { parcel, pass, officers, journal, runDir } = job;
  const { result } = await journal.once(`${parcel.id}:${pass}:inspect`, () => officers.inspect(inspectionContext(job, "inspect")));
  saveFact(runDir, "inspection", result);
  return { ok: result.kind !== "broken", exhibit: result.kind === "exhibit" };
}

// The Inspector has no shell, so a void exhibit goes back to it exactly once.
async function scalesStep(job) {
  const { runDir, parcel } = job;
  const first = loadFact(runDir, "inspection");
  let weighed = await weigh(runDir, first.source, job.scales);
  if (!weighed.accepted) {
    const findings = [{ rule: "scales", message: `This is from the scales, not SonarQube. ${weighed.voidReason}` }];
    weighed = await reworkExhibit({ ...job, step: "rework", findings });
  }
  saveFact(runDir, "scales", weighed);
  if (!weighed.accepted) return { ok: false, appealsPrompt: "" };
  const { source, claim } = loadFact(runDir, "inspection");
  const { declared } = loadFact(runDir, "desk");
  return { ok: true, appealsPrompt: appealsInput({ ...publicParcel(parcel), declared, claim, exhibitSource: source }) };
}

function verdictStep(job, { reply }) {
  const appeal = judgeAppeal(reply, job.parcel);
  saveFact(job.runDir, "appeal", appeal);
  return { ok: true, verdict: appeal.verdict };
}

async function xrayStep(job) {
  const { parcel, pass, runDir, officers, journal } = job;
  const { source, claim } = loadFact(runDir, "inspection");
  const context = { parcel: publicParcel(parcel), pass, runDir, files: exhibitFiles({ source, claim }) };
  const { result } = await journal.once(`${parcel.id}:${pass}:xray`, () => officers.xray(context));
  saveFact(runDir, "xray", result);
  return { ok: true, status: result.status };
}

function stampStep(job) {
  const stamped = verdictFor(job.runDir, job.parcel.id);
  saveFact(job.runDir, "stamp", stamped);
  return { ok: true, outcome: stamped.outcome };
}

const TOOLS = {
  unpack: unpackStep,
  declare: declareStep,
  inspect: inspectStep,
  scales: scalesStep,
  verdict: verdictStep,
  xray: xrayStep,
  stamp: stampStep,
};

// Omega masks a tool's error, so the original is kept here for the reason and the budget stop.
function registry(job, caught) {
  const tools = new ToolRegistry();
  for (const [name, work] of Object.entries(TOOLS)) {
    tools.register(tool({
      name,
      description: `Night Customs step: ${name}`,
      inputSchema: { type: "object", properties: { reply: { type: "string" } } },
      async execute(args) {
        try {
          return await work(job, args);
        } catch (error) {
          caught.push(error);
          throw error;
        }
      },
    }));
  }
  return tools;
}

function guarded(provider, caught) {
  return {
    ...provider,
    async generate(request) {
      try {
        return await provider.generate(request);
      } catch (error) {
        caught.push(error);
        throw error;
      }
    },
  };
}

const when = (path, equals) => ({ condition: { path: `output.content.${path}`, equals } });
const unless = (path, equals) => ({ condition: { path: `output.content.${path}`, equals, not: true } });

function branch(source, next, path, equals) {
  return [workflowEdge(source, next, when(path, equals)), workflowEdge(source, "stamp", unless(path, equals))];
}

function buildWorkflow(desk, appeals) {
  // A tool reports "not ok" in its content. A throw must fail the step, so nothing after it (the stamp
  // above all) runs on half the facts and a resume retries it.
  const step = (name, args = {}) => toolStep(name, name, { arguments: args });
  return defineWorkflow({
    id: "night-customs-parcel",
    name: "Night Customs parcel",
    steps: [
      inputStep("input"),
      step("unpack"),
      agentStep("desk", desk, { config: { input: "{{input.deskPrompt}}" } }),
      step("declare", { reply: "{{nodes.desk.content}}" }),
      step("inspect"),
      step("scales"),
      agentStep("appeals", appeals, { config: { input: "{{nodes.scales.content.appealsPrompt}}" } }),
      step("verdict", { reply: "{{nodes.appeals.content}}" }),
      step("xray"),
      step("stamp"),
      outputStep("final"),
    ],
    edges: [
      workflowEdge("input", "unpack"),
      ...branch("unpack", "desk", "ok", true),
      workflowEdge("desk", "declare"),
      ...branch("declare", "inspect", "ok", true),
      ...branch("inspect", "scales", "exhibit", true),
      ...branch("scales", "appeals", "ok", true),
      workflowEdge("appeals", "verdict"),
      ...branch("verdict", "xray", "verdict", "undeclared"),
      workflowEdge("xray", "stamp"),
      workflowEdge("stamp", "final"),
    ],
  }).workflow;
}

function summary(step) {
  const content = step?.output?.content;
  if (content === null || typeof content !== "object") return { ok: step?.status === "succeeded" };
  return Object.fromEntries(SUMMARY_KEYS.filter((key) => content[key] !== undefined).map((key) => [key, content[key]]));
}

function recorder({ runDir, parcel, log }) {
  return (event) => {
    if (event.kind === "workflow.checkpointed") {
      saveCheckpoint(runDir, { workflowRunId: event.workflowRunId, checkpoint: event.checkpoint });
      return;
    }
    if (UNLOGGED.has(event.nodeId)) return;
    if (event.kind === "workflow.step.started") log.append("step.started", { id: parcel.id, step: event.nodeId });
    if (event.kind === "workflow.step.finished" || event.kind === "workflow.step.failed") {
      const { startedAt, endedAt } = event.step;
      const durationMs = Date.parse(endedAt) - Date.parse(startedAt);
      log.append("step.finished", { id: parcel.id, step: event.nodeId, durationMs, result: summary(event.step) });
    }
  };
}

async function drive(job) {
  const { parcel, runDir, officers, log } = job;
  const caught = [];
  const desk = deskAgentSpec(officers.provider.id);
  const appeals = appealsAgentSpec(officers.provider.id);
  const runtime = new OmegaRuntime({
    tools: registry(job, caught),
    providers: new ProviderRegistry().register(guarded(officers.provider, caught)),
  });
  // Our own journal guards the effects; Omega's tool journal is off on purpose.
  const runner = new AgentWorkflowRunner({ runtime, agents: [desk, appeals], onEvent: recorder(job), journal: false });
  const workflow = buildWorkflow(desk, appeals);
  const saved = loadCheckpoint(runDir);
  let run;
  if (saved) {
    const { checkpoint } = saved;
    log.append("parcel.resumed", { id: parcel.id, reused: [...checkpoint.completedNodeIds] });
    run = await runner.resume(workflow, { input: checkpoint.state.input }, { checkpoint });
  } else {
    const { title, body } = parcel;
    run = await runner.run(workflow, { input: { deskPrompt: deskInput({ title, body }) } });
  }
  const overBudget = caught.find((error) => error instanceof BudgetExceededError);
  if (overBudget) throw overBudget;
  const stamped = loadFact(runDir, "stamp");
  if (run.status === "succeeded" && stamped) return stamped;
  throw new Error(caught.at(-1)?.message ?? run.output?.error ?? `the workflow ended ${run.status}`);
}

function holdFor(runDir, error) {
  const held = {
    outcome: OUTCOMES.held, reason: firstLine(error), claim: null, quote: "", exhibitFile: null, pending: false, stagedSha: null,
  };
  saveFact(runDir, "stamp", held);
  return held;
}

/** Never throws for a broken parcel; only the spending cap gets out, leaving the parcel resumable. */
export async function runParcel({
  parcel, runDir, officers, log, pass = 0, journal, unpack = unpackParcel, scales = weighExhibit,
}) {
  try {
    const finished = loadFact(runDir, "stamp");
    if (finished) return finished;
    const book = journal ?? createJournal(join(runDir, "journal.jsonl"));
    return await drive({ parcel, runDir, officers, log, pass, journal: book, unpack, scales });
  } catch (error) {
    if (error instanceof BudgetExceededError) throw error;
    log.append("incident", { where: `parcel ${parcel.id}`, message: firstLine(error) });
    return holdFor(runDir, error);
  }
}
