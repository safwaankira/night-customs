// Two sets of officers behind one interface: the live ones spend money, the recorded ones replay.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ANGLES, collectExhibit, inspectionTask, prepareInspection, reworkTask, runInspection } from "./inspect.mjs";
import { createRecordedProvider, createTirionProvider } from "./provider.mjs";
import { scrub } from "./scrub.mjs";
import { confinedTirion, parseTirionResult, recordTirionRun, tirionArgs, tirionEnv } from "./tirion.mjs";
import { toolFailures } from "./tool-events.mjs";

const INSPECT_TIMEOUT_SEC = 8 * 60;
const KILL_GRACE_SEC = 30;
const MAX_MODEL_REQUESTS = 60;
const UNCONFINED = "the OS sandbox is not available, so the Inspector was not run";
const SECOND_READING = "Was this behaviour change declared? First look for the best case";

const UNFINISHED = "the inspector could not finish: ";

const claimText = (claim) => JSON.stringify(claim, null, 2);
const resultFileOf = (runDir) => join(runDir, "inspect-result.json");
// Beside the inspection folder, never inside it: the Inspector must not reach its own fingerprint.
const fingerprintFile = (dir) => `${dir}-fingerprint.json`;
const kindOf = (context) => (context.rework ? "rework" : "inspect");
const taskName = (context) => `${kindOf(context)}:${context.parcel.id}`;

/** How the Inspector is launched; the inspector check launches it the same way. */
export function inspectorArgs({ model, cwd, sandbox, resultFile, timeoutSec = INSPECT_TIMEOUT_SEC, maxModelRequests = MAX_MODEL_REQUESTS }) {
  return tirionArgs({
    mode: "build", model, cwd, timeoutSec, sandbox, resultFile, maxModelRequests,
    // The tool events go to stdout; cost and final text come from the result file.
    format: "jsonl",
    // One refused command would end the whole run, so it gets no shell at all.
    denyTools: ["shell"],
  });
}

const DENIED_WRITE = "a file write was denied";
const NO_ANSWER = "it did not answer NOTHING FOUND";

// An empty folder also follows a blocked Inspector, so "nothing" needs its own clean word for it.
function judged(found, { text, tools }, events = toolFailures("")) {
  if (found.kind !== "nothing") return found;
  const lost = events.failures.find((failure) => failure.write && !failure.recovered);
  if (lost) {
    const toolError = scrub(lost.error).split("\n")[0];
    return { kind: "broken", reason: `${UNFINISHED}${DENIED_WRITE}`, toolError };
  }
  // Without events nothing tells a harmless failure from a lost write, so any failure counts.
  if (!events.readable && (tools.errors !== 0 || tools.denials !== 0)) {
    return { kind: "broken", reason: `${UNFINISHED}${DENIED_WRITE}` };
  }
  if (text.trim() !== "NOTHING FOUND") return { kind: "broken", reason: `${UNFINISHED}${NO_ANSWER}` };
  return found;
}

function setUp({ dir, baseDir, headDir, diff, declared, rework }) {
  const fingerprint = prepareInspection({ dir, baseDir, headDir, diff, declared });
  if (rework?.claim) writeFileSync(join(dir, "exhibit", "claim.json"), claimText(rework.claim));
  return fingerprint;
}

/** The fingerprint is kept on disk, so a killed run's exhibit can still be checked. */
function setUpLive(context) {
  // An earlier step's result must never sit beside this step's fingerprint.
  rmSync(resultFileOf(context.runDir), { force: true });
  rmSync(fingerprintFile(context.dir), { force: true });
  const fingerprint = setUp(context);
  writeFileSync(fingerprintFile(context.dir), JSON.stringify([...fingerprint]));
  return fingerprint;
}

function readOrNull(path) {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

function taskFor({ declared, angle = 0, rework, runner, notes }) {
  if (rework) return reworkTask({ issues: rework.findings, source: rework.source, runner });
  return inspectionTask({ declared, angle: angle % ANGLES.length, runner, notes });
}

export function createLiveOfficers({
  tirion, budget, xray, publisher, model = tirion.model, binary = "tirion",
  sandbox = { flag: "required", degraded: false }, inspection = runInspection, confine, home,
}) {
  async function inspect(context) {
    budget.assertCanSpend(budget.headroomFor(kindOf(context)));
    const { dir, runDir } = context;
    const args = inspectorArgs({ model, cwd: dir, sandbox, resultFile: resultFileOf(runDir) });
    // The sandbox profile resolves real paths, so the folder has to be there first.
    mkdirSync(runDir, { recursive: true });
    const wrapped = confinedTirion({ binary, args, dir: runDir, confine, home });
    // A stranger's code and words are never put before an unconfined agent.
    if (context.real && !wrapped.confined) return { kind: "broken", reason: UNCONFINED };
    const fingerprint = setUpLive(context);
    const run = await inspection({
      dir, task: taskFor(context), binary: wrapped.command, args: wrapped.args,
      env: wrapped.confined ? wrapped.env : tirionEnv(),
      timeoutMs: (INSPECT_TIMEOUT_SEC + KILL_GRACE_SEC) * 1000,
      storeFile: join(runDir, "inspector-sessions.json"),
    });
    const spent = recordTirionRun(budget, {
      task: taskName(context), resultText: run.resultText, sandboxDegraded: !wrapped.confined && sandbox.degraded,
    });
    const { costUsd } = spent;
    if (run.timedOut) return { kind: "broken", reason: "the inspection timed out", costUsd };
    if (run.status !== "succeeded" || !spent.ok) {
      return { kind: "broken", reason: `the inspector run failed: ${spent.error ?? run.status}`, costUsd };
    }
    return { ...judged(collectExhibit(dir, fingerprint), spent, toolFailures(run.stdout)), costUsd };
  }

  /** After a kill: books a finished run's cost once, and hands back its exhibit when that is safe. */
  async function reconcileInspect(context) {
    const resultText = readOrNull(resultFileOf(context.runDir));
    const saved = readOrNull(fingerprintFile(context.dir));
    const parsed = parseTirionResult(resultText ?? "");
    // No fingerprint means the result file belongs to an earlier step, already booked.
    if (saved === null || parsed.sessionId === null) return undefined;
    if (!budget.hasSession(parsed.sessionId)) {
      recordTirionRun(budget, { task: taskName(context), resultText, sandboxDegraded: sandbox.degraded });
    }
    if (!parsed.ok) return undefined;
    const found = judged(collectExhibit(context.dir, new Map(JSON.parse(saved))), parsed);
    return found.kind === "broken" ? undefined : { ...found, costUsd: parsed.costUsd };
  }

  async function takeXray({ parcel, files }) {
    if (!publisher) return { status: "not-scanned", reason: "publishing is off" };
    const { commitSha } = await publisher.stage({ parcelId: parcel.id, files });
    return { status: "not-scanned", reason: "waiting for the hourly x-ray", pending: true, commitSha };
  }

  const provider = createTirionProvider({ tirion });
  return { provider, inspect, reconcileInspect, xray: takeXray, mode: "live", publisher, reader: xray };
}

const asReply = (value) => (typeof value === "string" ? value : JSON.stringify(value));

/** Both readings are the same officer, so only the question tells them apart. */
export const isSecondReading = (request) => request.messages
  .some(({ content }) => JSON.stringify(content).includes(SECOND_READING));

export function createRecordedOfficers({ recordingFile }) {
  const recording = JSON.parse(readFileSync(recordingFile, "utf8"));
  if (recording.recorded !== true) throw new Error(`not marked as a recording: ${recordingFile}`);

  async function inspect(context) {
    const fingerprint = setUp(context);
    if (recording.inspect) {
      writeFileSync(join(context.dir, "exhibit", "exhibit.test.mjs"), recording.inspect.source);
      writeFileSync(join(context.dir, "exhibit", "claim.json"), claimText(recording.inspect.claim));
    }
    return collectExhibit(context.dir, fingerprint);
  }

  const appeals = (request) => asReply(isSecondReading(request) ? recording.appealsSecond : recording.appeals);

  return {
    provider: createRecordedProvider({ replies: { "desk-officer": asReply(recording.desk), "appeals-officer": appeals } }),
    inspect,
    xray: async () => recording.xray ?? { status: "not-scanned", reason: "no recorded x-ray" },
    mode: "recorded",
  };
}
