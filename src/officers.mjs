// Two sets of officers behind one interface: the live ones spend money, the recorded ones replay.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ANGLES, collectExhibit, inspectionTask, prepareInspection, reworkTask, runInspection } from "./inspect.mjs";
import { createRecordedProvider, createTirionProvider } from "./provider.mjs";
import { recordTirionRun, tirionArgs, tirionEnv } from "./tirion.mjs";

const INSPECT_TIMEOUT_SEC = 8 * 60;
const KILL_GRACE_SEC = 30;

const claimText = (claim) => JSON.stringify(claim, null, 2);

function setUp({ dir, baseDir, headDir, diff, declared, rework }) {
  const fingerprint = prepareInspection({ dir, baseDir, headDir, diff, declared });
  if (rework?.claim) writeFileSync(join(dir, "exhibit", "claim.json"), claimText(rework.claim));
  return fingerprint;
}

function taskFor({ declared, angle = 0, rework }) {
  if (rework) return reworkTask({ issues: rework.findings, source: rework.source });
  return inspectionTask({ declared, angle: angle % ANGLES.length });
}

export function createLiveOfficers({
  tirion, budget, xray, publisher, model = tirion.model, binary = "tirion",
  sandbox = { flag: "required", degraded: false }, inspection = runInspection,
}) {
  async function inspect(context) {
    budget.assertCanSpend();
    const { dir, runDir, parcel } = context;
    const fingerprint = setUp(context);
    const resultFile = join(runDir, "inspect-result.json");
    const args = tirionArgs({
      mode: "build", model, cwd: dir, timeoutSec: INSPECT_TIMEOUT_SEC, sandbox, resultFile,
      // One refused command would end the whole run, so it gets no shell at all.
      denyTools: ["shell"],
    });
    const run = await inspection({
      dir, task: taskFor(context), binary, args, env: tirionEnv(),
      timeoutMs: (INSPECT_TIMEOUT_SEC + KILL_GRACE_SEC) * 1000,
      storeFile: join(runDir, "inspector-sessions.json"),
    });
    const spent = recordTirionRun(budget, {
      task: `inspect:${parcel.id}`, resultText: run.resultText, sandboxDegraded: sandbox.degraded,
    });
    const { costUsd } = spent;
    if (run.timedOut) return { kind: "broken", reason: "the inspection timed out", costUsd };
    if (run.status !== "succeeded" || !spent.ok) {
      return { kind: "broken", reason: `the inspector run failed: ${spent.error ?? run.status}`, costUsd };
    }
    return { ...collectExhibit(dir, fingerprint), costUsd };
  }

  async function takeXray({ parcel, files }) {
    if (!publisher) return { status: "not-scanned", reason: "publishing is off" };
    const { commitSha } = await publisher.stage({ parcelId: parcel.id, files });
    return { status: "not-scanned", reason: "waiting for the hourly x-ray", pending: true, commitSha };
  }

  return { provider: createTirionProvider({ tirion }), inspect, xray: takeXray, mode: "live", publisher, reader: xray };
}

const asReply = (value) => (typeof value === "string" ? value : JSON.stringify(value));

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

  return {
    provider: createRecordedProvider({
      replies: { "desk-officer": asReply(recording.desk), "appeals-officer": asReply(recording.appeals) },
    }),
    inspect,
    xray: async () => recording.xray ?? { status: "not-scanned", reason: "no recorded x-ray" },
    mode: "recorded",
  };
}
