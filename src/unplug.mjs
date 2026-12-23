// The pull-the-plug demo: SIGKILL a parcel mid-step, start it again, and count what happened twice.
// No key and no network: agent replies are recorded and the push is a line in a file.
import { spawn as spawnChild } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { loadControls } from "./controls.mjs";
import { openEventLog, readEvents, verifyEventLog } from "./eventlog.mjs";
import { createRecordedOfficers, isSecondReading } from "./officers.mjs";
import { loadFact, runParcel } from "./parcel-workflow.mjs";
import { pickFolder } from "./paths.mjs";
import { createRecordedProvider } from "./provider.mjs";
import { weighExhibit } from "./scales.mjs";
import { appendJsonLine, createJournal, readJsonLines } from "./store.mjs";

const SELF = fileURLToPath(import.meta.url);
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const WORK = join(ROOT, "work");
// The child is told a folder name only, so no command line can point its writes elsewhere.
const DEMO_NAME = /^unplug-[A-Za-z0-9]{6}$/;
const PARCEL = "pk-104";
const RECORDING = join(ROOT, "fixtures", "recorded", `${PARCEL}.json`);
const STEPS = ["unpack", "desk", "declare", "inspect", "scales", "appeals", "appeals-second", "verdict", "xray", "stamp"];
export const PLUGS = ["inspect", "scales", "appeals", "appeals-second", "xray"];
const EFFECTS = ["inspect", "push"];
const CHILD_TIMEOUT_MS = 15_000;

async function hang(dir) {
  writeFileSync(join(dir, "hung"), "");
  // The timer keeps the process alive until the parent kills it.
  await new Promise(() => setInterval(() => {}, 1000));
}

const effect = (dir, name) => appendJsonLine(join(dir, "effects.jsonl"), { effect: name });

/** Recorded officers whose paid run and push are counted, and which stall at the chosen step. */
function demoOfficers(dir, at) {
  const recording = createRecordedOfficers({ recordingFile: RECORDING });
  const journal = createJournal(join(dir, "publish-journal.jsonl"));
  const stallAt = async (step) => {
    if (at === step) await hang(dir);
  };
  const replay = async (request) => (await recording.provider.generate(request)).content;
  const appeals = async (request) => {
    await stallAt(isSecondReading(request) ? "appeals-second" : "appeals");
    return replay(request);
  };
  return {
    ...recording,
    provider: createRecordedProvider({ replies: { "desk-officer": replay, "appeals-officer": appeals } }),
    async inspect(context) {
      await stallAt("inspect");
      const result = await recording.inspect(context);
      effect(dir, "inspect");
      return result;
    },
    async xray() {
      await journal.once(`push:${PARCEL}`, async () => effect(dir, "push"));
      await stallAt("xray");
      return recording.xray();
    },
  };
}

async function child(dir, at) {
  const { parcels } = await loadControls(ROOT);
  await runParcel({
    parcel: parcels.find((parcel) => parcel.id === PARCEL),
    runDir: join(dir, "parcel"),
    officers: demoOfficers(dir, at),
    log: openEventLog(join(dir, "events.jsonl")),
    scales: async (input) => {
      if (at === "scales") await hang(dir);
      return weighExhibit(input);
    },
  });
}

function startChild(dir, at, spawn) {
  const running = spawn(process.execPath, [SELF, "--child", basename(dir), "--at", at], { stdio: ["ignore", "ignore", "inherit"] });
  const exited = new Promise((resolve) => {
    running.once("error", () => resolve(null));
    running.once("exit", (code) => resolve(code));
  });
  const timer = setTimeout(() => running.kill("SIGKILL"), CHILD_TIMEOUT_MS);
  return { running, exited: exited.finally(() => clearTimeout(timer)) };
}

async function pullThePlug(dir, at, spawn) {
  const first = startChild(dir, at, spawn);
  const exited = first.exited.then(() => true);
  let waiting = true;
  while (waiting) {
    const gone = await Promise.race([exited, delay(25, false)]);
    waiting = !gone && !existsSync(join(dir, "hung"));
  }
  first.running.kill("SIGKILL");
  await exited;
  return existsSync(join(dir, "hung"));
}

const stepsOf = (events, type) => new Set(events.filter((event) => event.type === type).map((event) => event.data.step));

function beforeText(finished, started, step) {
  if (finished.has(step)) return "finished";
  return started.has(step) ? "cut off" : "not started";
}

/** What the two halves of the log and the effects file prove. */
export function judge({ events, cut, effects, chain }) {
  const first = events.slice(0, cut);
  const second = events.slice(cut);
  const finished = stepsOf(first, "step.finished");
  const started = stepsOf(first, "step.started");
  const ran = stepsOf(second, "step.started");
  const reused = new Set(second.find((event) => event.type === "parcel.resumed")?.data.reused);
  const rows = STEPS.map((step) => {
    let after = ran.has(step) ? "ran" : "-";
    if (reused.has(step)) after = ran.has(step) ? "ran AGAIN" : "reused";
    return { step, before: beforeText(finished, started, step), after };
  });
  const counts = EFFECTS.map((name) => [name, effects.filter((line) => line.effect === name).length]);
  const repeated = [...finished].some((step) => ran.has(step)) || counts.some(([, count]) => count > 1);
  return { rows, counts, ok: !repeated && chain.ok };
}

function table({ rows, counts }, outcome, chain) {
  return [
    `${"step".padEnd(16)}${"before the plug".padEnd(18)}after the plug`,
    ...rows.map((row) => `${row.step.padEnd(16)}${row.before.padEnd(18)}${row.after}`),
    "",
    ...counts.map(([name, count]) => `outside effect "${name}" happened ${count} time(s)`),
    `outcome: ${outcome}`,
    `event log hash chain: ${chain.ok ? "verifies" : "BROKEN"}`,
  ].join("\n");
}

async function demo(dir, at, { spawn, print }) {
  print("RECORDED: the agent replies are recordings, no model is called. No key, no network.");
  print(`Running a fixture parcel and pulling the plug during ${at}...`);
  if (!await pullThePlug(dir, at, spawn)) {
    print(`unplug failed: the first process ended before reaching ${at}`);
    return 1;
  }
  const log = join(dir, "events.jsonl");
  const cut = readEvents(log).length;
  print("SIGKILL sent. Starting a second process...\n");
  const code = await startChild(dir, "none", spawn).exited;
  const stamped = loadFact(join(dir, "parcel"), "stamp");
  if (code !== 0 || !stamped) {
    print("unplug failed: the second process did not finish the parcel");
    return 1;
  }
  const chain = verifyEventLog(log);
  const effects = readJsonLines(join(dir, "effects.jsonl")).values;
  const verdict = judge({ events: readEvents(log), cut, effects, chain });
  print(table(verdict, `${stamped.outcome} (${stamped.reason})`, chain));
  print(verdict.ok ? "\nNo finished step or effect ran twice." : "\nFAILED: something ran twice or the log is broken.");
  return verdict.ok ? 0 : 1;
}

export async function main(argv, { spawn = spawnChild, print = console.log } = {}) {
  const { values } = parseArgs({ args: argv, options: { at: { type: "string", default: "xray" }, child: { type: "string" } } });
  // What is used afterwards is our own entry, not the text given.
  const at = [...PLUGS, "none"].find((plug) => plug === values.at);
  if (values.child !== undefined) {
    const name = DEMO_NAME.test(values.child) ? pickFolder(WORK, values.child) : null;
    if (name === null || at === undefined) {
      print("--child must be the name of a demo folder, --at a known step");
      return 1;
    }
    await child(join(WORK, name), at);
    return 0;
  }
  if (at === undefined || at === "none") {
    print(`--at must be one of ${PLUGS.join(", ")}`);
    return 1;
  }
  mkdirSync(WORK, { recursive: true });
  const dir = mkdtempSync(join(WORK, "unplug-"));
  try {
    return await demo(dir, at, { spawn, print });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.main ?? process.argv[1] === SELF) {
  process.exitCode = await main(process.argv.slice(2));
}
