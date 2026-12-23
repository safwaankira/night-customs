// One Omega workflow per parcel. Each tool leaves a small JSON file in the run folder, so the stamp
// reads the same facts whichever route was taken, and a killed process can pick up where it stopped.
import { readFileSync, rmSync } from "node:fs";
import { join, posix } from "node:path";
import {
  AgentWorkflowRunner, OmegaRuntime, ProviderRegistry, ToolRegistry, agentStep, defineWorkflow, inputStep, outputStep,
  tool, toolStep, workflowEdge,
} from "@future-agi/omega-core";
import { appealsAgentSpec, appealsInput, combineAppeals, judgeAppeal, tooShortToJudge } from "./appeals.mjs";
import { BudgetExceededError } from "./budget.mjs";
import { deskAgentSpec, deskInput, parseDeskReply } from "./desk.mjs";
import { sha256 } from "./json-reply.mjs";
import { neutralClaim, withoutMentions } from "./neutral.mjs";
import { testDiffOf } from "./own-tests.mjs";
import { FIXTURE_RUNNER, runnerFor } from "./runners.mjs";
import { weighExhibit } from "./scales.mjs";
import { OUTCOMES, stampParcel } from "./stamp.mjs";
import { createJournal, loadCheckpoint, saveCheckpoint, writeFileAtomic } from "./store.mjs";
import { unpackParcel } from "./workcopy.mjs";

// The scales write the exhibit under this name; a killed weighing can leave it behind.
const LEFTOVER = "night-customs-exhibit.test.mjs";
const FACTS = ["unpack", "desk", "inspection", "scales", "appeal", "xray"];
const SUMMARY_KEYS = ["ok", "exhibit", "verdict", "status", "outcome", "failure"];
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

function readme(claim, parcel, runner) {
  const file = posix.relative(runner.cwd, posix.join(runner.exhibitDir, runner.exhibitFile));
  const command = [...runner.command, file, ...runner.args].join(" ");
  const stated = (value) => withoutMentions(value ?? "not recorded");
  return [
    "# A behaviour change the description doesn't mention",
    "",
    `Before: ${stated(claim?.before)}`,
    "",
    `After: ${stated(claim?.after)}`,
    "",
    `- Pull request: ${parcel.url ?? "none, this is a local sample"}`,
    `- Repository licence: ${parcel.licence ?? "not recorded"}`,
    `- Save the test as \`${runner.exhibitFile}\` in the folder \`${runner.exhibitDir}\` of the repository.`,
    `- Then, from the folder \`${runner.cwd}\`, run \`${command}\``,
    "",
    "This is an open question for a maintainer, not a verdict.",
    "",
  ].join("\n");
}

export function exhibitFiles({ source, claim }, parcel = {}, runner = FIXTURE_RUNNER) {
  return {
    "exhibit.test.mjs": source,
    "claim.json": `${JSON.stringify(claim, null, 2)}\n`,
    "README.md": readme(claim, parcel, runner ?? FIXTURE_RUNNER),
  };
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

const diffOf = (runDir) => readFileSync(join(runDir, "diff.patch"), "utf8");

export async function weigh(runDir, source, scales = weighExhibit) {
  const { baseDir, headDir, nodeBin, cacheDir, runner } = loadFact(runDir, "unpack");
  removeLeftover([baseDir, headDir], source);
  // A null would override weighExhibit's defaults, so it is left out altogether.
  const { accepted, voidReason } = await scales({
    source, baseDir, headDir, testDiff: testDiffOf(diffOf(runDir)),
    ...(runner && { runner }), ...(nodeBin && { nodeBin }), ...(cacheDir && { cacheDir }),
  });
  return { accepted: accepted === true, voidReason };
}

/** The memory only helps; its trouble never changes a parcel. */
async function withMemory({ memory, log, parcel }, use, fallback) {
  if (!memory) return fallback;
  try {
    return await use(memory);
  } catch (error) {
    log.append("incident", { where: `memory ${parcel.id}`, message: firstLine(error) });
    return fallback;
  }
}

function remember(job, kind, sentence) {
  const text = withoutMentions(sentence.replaceAll("`", "")).slice(0, 200).trim();
  return withMemory(job, (memory) => memory.remember({ repo: job.parcel.repo, kind, text }));
}

export const rememberVoid = (job, reason) => remember(job, "void", `An earlier exhibit was void: ${firstLine(reason)}`);

export function saveUnpack(runDir, parcel, out) {
  writeFileAtomic(join(runDir, "diff.patch"), out.diff ?? "");
  const { ok, reason, baseDir, headDir, confined, nodeBin, cacheDir, failure = null } = out;
  const { runner } = runnerFor(parcel);
  saveFact(runDir, "unpack", { ok, reason, baseDir, headDir, confined, nodeBin, cacheDir, runner, failure });
}

async function inspectionContext(job, folder) {
  const { parcel, runDir, pass } = job;
  const { baseDir, headDir, runner } = loadFact(runDir, "unpack");
  return {
    parcel: publicParcel(parcel),
    real: !parcel.fixture,
    runner: runner ?? undefined,
    notes: await withMemory(job, (memory) => memory.notesFor(parcel.repo), []),
    runDir,
    dir: join(runDir, folder),
    baseDir,
    headDir,
    diff: diffOf(runDir),
    declared: loadFact(runDir, "desk").declared,
    angle: pass,
  };
}

const neutral = (result) => (result?.kind === "exhibit" ? { ...result, claim: neutralClaim(result.claim) } : result);

/** One paid run of the Inspector under its own journal key. */
export async function paidInspection(job, { step, folder, rework }) {
  const { parcel, pass, officers, journal } = job;
  const context = { ...await inspectionContext(job, folder), ...(rework && { rework }) };
  const { result } = await journal.once(
    `${parcel.id}:${pass}:${step}`,
    async () => neutral(await officers.inspect(context)),
    { reconcile: async () => neutral(await officers.reconcileInspect?.(context)) },
  );
  return result;
}

/**
 * Sends an exhibit back to the Inspector under its own journal key and weighs the answer.
 * The inspection and scales facts are replaced only when the answer is an exhibit.
 */
export async function reworkExhibit(job) {
  const { runDir, step, findings, scales } = job;
  const previous = loadFact(runDir, "inspection");
  const result = await paidInspection(job, {
    step, folder: `inspect-${step}`, rework: { findings, source: previous.source, claim: previous.claim },
  });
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
    failure: facts.unpack?.failure ?? null,
  };
}

async function unpackStep(job) {
  const out = await job.unpack(job.parcel, join(job.runDir, "work"));
  saveUnpack(job.runDir, job.parcel, out);
  const { runner } = loadFact(job.runDir, "unpack");
  if (out.ok && runner) {
    const { kind, exhibitDir, exhibitFile } = runner;
    await remember(job, "convention", `Exhibits here run with ${kind} from the folder ${exhibitDir} as ${exhibitFile}.`);
  }
  return { ok: out.ok, ...(out.failure && { failure: out.failure }) };
}

function declareStep(job, { reply }) {
  const { ok, declared, error } = parseDeskReply(reply);
  saveFact(job.runDir, "desk", { ok, declared, error: ok ? null : `bad desk reply: ${error}` });
  return { ok };
}

async function inspectStep(job) {
  const result = await paidInspection(job, { step: "inspect", folder: "inspect" });
  saveFact(job.runDir, "inspection", result);
  return { ok: result.kind !== "broken", exhibit: result.kind === "exhibit" };
}

// The Inspector has no shell, so a void exhibit goes back to it exactly once.
async function scalesStep(job) {
  const { runDir, parcel } = job;
  const first = loadFact(runDir, "inspection");
  let weighed = await weigh(runDir, first.source, job.scales);
  if (!weighed.accepted) {
    await rememberVoid(job, weighed.voidReason);
    const findings = [{ rule: "scales", message: `This is from the scales, not SonarQube. ${weighed.voidReason}` }];
    weighed = await reworkExhibit({ ...job, step: "rework", findings });
    if (!weighed.accepted) await rememberVoid(job, weighed.voidReason);
  }
  saveFact(runDir, "scales", weighed);
  if (!weighed.accepted) return { ok: false, appealsPrompt: "", secondPrompt: "" };
  const { source, claim } = loadFact(runDir, "inspection");
  const { declared } = loadFact(runDir, "desk");
  const facts = { ...publicParcel(parcel), declared, claim, exhibitSource: source, testDiff: testDiffOf(diffOf(runDir)) };
  return { ok: true, appealsPrompt: appealsInput(facts), secondPrompt: appealsInput({ ...facts, reading: 2 }) };
}

function verdictStep(job, { first, second }) {
  const appeal = combineAppeals([first, second].map((reply) => judgeAppeal(reply, job.parcel)));
  saveFact(job.runDir, "appeal", appeal);
  return { ok: true, verdict: appeal.verdict };
}

async function xrayStep(job) {
  const { parcel, pass, runDir, officers, journal } = job;
  const { source, claim } = loadFact(runDir, "inspection");
  const files = exhibitFiles({ source, claim }, parcel, loadFact(runDir, "unpack").runner);
  const context = { parcel: publicParcel(parcel), pass, runDir, files };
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
function registry(job, steps, caught) {
  const tools = new ToolRegistry();
  const text = { type: "string" };
  for (const [name, work] of Object.entries(steps)) {
    tools.register(tool({
      name,
      description: `Night Customs step: ${name}`,
      inputSchema: { type: "object", properties: { reply: text, first: text, second: text } },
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

const messageFacts = ({ role, name, content, toolCalls }) => ({
  role, name, content, toolCalls: toolCalls?.map((call) => ({ name: call.name, arguments: call.arguments })),
});

/** A reply is paid for once: after a kill the journal hands it back. */
function journaled(provider, { parcel, pass, journal }) {
  return {
    ...provider,
    async generate(request) {
      const digest = sha256(JSON.stringify(request.messages.map(messageFacts)));
      const key = `${parcel.id}:${pass}:agent:${request.agent?.id}:${digest}`;
      const { result } = await journal.once(key, () => provider.generate(request));
      return result;
    },
  };
}

const when = (path, equals) => ({ condition: { path: `output.content.${path}`, equals } });
const unless = (path, equals) => ({ condition: { path: `output.content.${path}`, equals, not: true } });

export function branch(source, next, path, equals, otherwise = "stamp") {
  return [workflowEdge(source, next, when(path, equals)), workflowEdge(source, otherwise, unless(path, equals))];
}

// A tool reports "not ok" in its content. A throw must fail the step, so nothing after it (the stamp
// above all) runs on half the facts and a resume retries it.
export const step = (name, args = {}) => toolStep(name, name, { arguments: args });

function buildWorkflow(desk, appeals) {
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
      agentStep("appeals-second", appeals, { config: { input: "{{nodes.scales.content.secondPrompt}}" } }),
      step("verdict", { first: "{{nodes.appeals.content}}", second: "{{nodes.appeals-second.content}}" }),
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
      workflowEdge("appeals", "appeals-second"),
      workflowEdge("appeals-second", "verdict"),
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

function recorder({ dir, parcel, log }) {
  return (event) => {
    if (event.kind === "workflow.checkpointed") {
      saveCheckpoint(dir, { workflowRunId: event.workflowRunId, checkpoint: event.checkpoint });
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

/**
 * Runs or resumes a workflow whose checkpoint lives in `dir`, and returns the fact its last step left there.
 * `job` carries the parcel, pass, journal, log and officers.
 */
export async function driveWorkflow(job, { dir, workflow, agents, steps, extraTools = [], input, result }) {
  const { parcel, officers, log } = job;
  const caught = [];
  const tools = registry(job, steps, caught);
  for (const extra of extraTools) tools.register(extra);
  const runtime = new OmegaRuntime({
    tools,
    providers: new ProviderRegistry().register(guarded(journaled(officers.provider, job), caught)),
  });
  // Our own journal guards the effects; Omega's tool journal is off on purpose.
  const onEvent = recorder({ dir, parcel, log });
  const runner = new AgentWorkflowRunner({ runtime, agents, onEvent, journal: false });
  const saved = loadCheckpoint(dir);
  let run;
  if (saved) {
    const { checkpoint } = saved;
    log.append("parcel.resumed", { id: parcel.id, reused: [...checkpoint.completedNodeIds] });
    run = await runner.resume(workflow, { input: checkpoint.state.input }, { checkpoint });
  } else {
    run = await runner.run(workflow, { input });
  }
  const overBudget = caught.find((error) => error instanceof BudgetExceededError);
  if (overBudget) throw overBudget;
  const left = loadFact(dir, result);
  if (run.status === "succeeded" && left) return left;
  throw new Error(caught.at(-1)?.message ?? run.output?.error ?? `the workflow ended ${run.status}`);
}

function drive(job) {
  const { parcel, runDir, officers } = job;
  const desk = deskAgentSpec(officers.provider.id);
  const appeals = appealsAgentSpec(officers.provider.id);
  const { title, body } = parcel;
  return driveWorkflow(job, {
    dir: runDir, workflow: buildWorkflow(desk, appeals), agents: [desk, appeals], steps: TOOLS,
    input: { deskPrompt: deskInput({ title, body }) }, result: "stamp",
  });
}

/** Why a parcel is not worth a copy or a cent, or null. */
function refusalOf(parcel) {
  const { ok, reason } = runnerFor(parcel);
  if (!ok) return reason;
  return tooShortToJudge(parcel) ? "the description is too short to judge" : null;
}

function holdFor(runDir, error) {
  const held = {
    outcome: OUTCOMES.held, reason: firstLine(error), claim: null, quote: "", exhibitFile: null, pending: false, stagedSha: null,
    failure: null,
  };
  saveFact(runDir, "stamp", held);
  return held;
}

/** Never throws for a broken parcel; only the spending cap gets out, leaving the parcel resumable. */
export async function runParcel({
  parcel, runDir, officers, log, pass = 0, journal, unpack = unpackParcel, scales = weighExhibit, memory,
}) {
  try {
    const finished = loadFact(runDir, "stamp");
    if (finished) return finished;
    const refusal = refusalOf(parcel);
    if (refusal) return holdFor(runDir, refusal);
    const book = journal ?? createJournal(join(runDir, "journal.jsonl"));
    return await drive({ parcel, runDir, officers, log, pass, journal: book, unpack, scales, memory });
  } catch (error) {
    if (error instanceof BudgetExceededError) throw error;
    log.append("incident", { where: `parcel ${parcel.id}`, message: firstLine(error) });
    return holdFor(runDir, error);
  }
}
