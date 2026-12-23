// The night's work: one parcel at a time, with the event log as the only memory across restarts.
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { BudgetExceededError } from "./budget.mjs";
import { judgeControl, loadControls, mixQueue } from "./controls.mjs";
import { openEventLog, readEvents } from "./eventlog.mjs";
import { loadManifest } from "./manifest.mjs";
import { exhibitFiles, firstLine, loadFact, reworkExhibit, runParcel, saveFact, verdictFor } from "./parcel-workflow.mjs";
import { createShiftLog, startHeartbeat } from "./shiftlog.mjs";
import { OUTCOMES } from "./stamp.mjs";
import { createJournal, readJsonLines } from "./store.mjs";

const HOUR_MS = 3_600_000;
const LAST_PASS = 3;
const MAX_REWORKS = 2;
// Enough for a first push, two reworks and the removal of an exhibit that still fails.
const FINAL_ROUNDS = 5;
const UNANSWERED = new Set(["not-scanned", "unreachable"]);

const keyOf = (id, pass) => `${id}:${pass}`;
const runDirFor = (ctx, id, pass) => join(ctx.shiftDir, "parcels", `${id}-p${pass}`);
const pendingKeys = (state) => [...state.stamps].filter(([, data]) => data.pending).map(([key]) => key);

const APPLY = {
  "shift.started": (state, data, at) => {
    state.startedAt ??= Date.parse(at);
  },
  "parcel.stamped": (state, data) => state.stamps.set(keyOf(data.id, data.pass), data),
  "parcel.restamped": (state, data) => state.stamps.set(keyOf(data.id, data.pass), data),
  "xray.pushed": (state, data) => {
    for (const key of data.keys) state.covered.add(key);
  },
  "parcel.reworked": (state, data) => {
    const key = keyOf(data.id, data.pass);
    state.reworks.set(key, data.attempt);
    state.covered.delete(key);
    state.stamps.set(key, { ...state.stamps.get(key), stagedSha: data.stagedSha, costUsd: data.costUsd });
  },
  "budget.exceeded": (state) => {
    state.budgetNoted = true;
  },
};

function describeEvent(type, data) {
  const words = [type, data.id, data.step, data.outcome, data.where, data.message ?? data.reason];
  return words.filter((word) => typeof word === "string" && word !== "").join(" ");
}

function openShift({ options, now, print }) {
  const shiftDir = resolve(options.runsDir, options.shiftId);
  mkdirSync(shiftDir, { recursive: true });
  const clock = () => new Date(now());
  const file = join(shiftDir, "events.jsonl");
  const log = openEventLog(file, { now: clock });
  const readable = createShiftLog(join(shiftDir, "shift.log"), { now: clock, echo: print });
  const state = { startedAt: null, stamps: new Map(), covered: new Set(), reworks: new Map(), budgetNoted: false };
  const apply = (event) => APPLY[event.type]?.(state, event.data, event.at);
  const earlier = readEvents(file);
  earlier.forEach(apply);
  const append = (type, data = {}) => {
    const event = log.append(type, data);
    apply(event);
    readable.line(describeEvent(type, data));
    return event;
  };
  const restarted = earlier.some((event) => event.type === "shift.started");
  return { shiftDir, state, append, readable, restarted };
}

const incident = (ctx, where, message) => ctx.append("incident", { where, message });

async function realParcels(ctx, file, taken) {
  try {
    const { parcels, rejected } = await loadManifest(file);
    const clashes = parcels.filter((parcel) => taken.has(parcel.id)).map(({ id }) => ({ id, reason: "the id is already in use" }));
    const problems = [...rejected, ...clashes].map(({ id, reason }) => `entry ${id ?? "without an id"} skipped: ${reason}`);
    return { parcels: parcels.filter((parcel) => !taken.has(parcel.id)), problems };
  } catch (error) {
    const why = error.code === "ENOENT" ? "no manifest" : `unreadable manifest (${firstLine(error)})`;
    return { parcels: [], problems: [`${why}; running controls only`] };
  }
}

async function loadQueue(ctx) {
  const { options, rootDir } = ctx;
  const controls = await loadControls(rootDir);
  const real = await realParcels(ctx, resolve(rootDir, options.manifest), controls.answers);
  if (!ctx.restarted) for (const problem of real.problems) incident(ctx, "manifest", problem);
  const mixed = mixQueue(real.parcels, controls.parcels, options.shiftId);
  const queue = options.only ? mixed.filter((parcel) => parcel.id === options.only) : mixed;
  if (queue.length === 0) incident(ctx, "queue", `no parcel matches ${options.only}`);
  return { queue, answers: controls.answers, parcels: new Map(queue.map((parcel) => [parcel.id, parcel])) };
}

function control(ctx, id, outcome) {
  const answer = ctx.answers.get(id);
  return { control: answer?.kind ?? null, controlCorrect: answer ? judgeControl(answer, outcome).correct : null };
}

function noteBudget(ctx) {
  if (ctx.state.budgetNoted) return;
  ctx.append("budget.exceeded", { totalUsd: ctx.budget.totalUsd(), capUsd: ctx.options.cap });
}

async function processParcel(ctx, parcel, pass) {
  const started = ctx.now();
  const spent = ctx.budget.totalUsd();
  const { id, title, repo, url = null } = parcel;
  ctx.current = `${id} pass ${pass}`;
  ctx.append("parcel.started", { id, pass });
  const verdict = await ctx.parcelRunner({
    parcel, pass, runDir: runDirFor(ctx, id, pass), officers: ctx.officers, log: { append: ctx.append },
    unpack: ctx.unpack, scales: ctx.scales,
  });
  ctx.append("parcel.stamped", {
    id, title, repo, url, pass, ...verdict,
    costUsd: ctx.budget.totalUsd() - spent,
    durationMs: ctx.now() - started,
    ...control(ctx, id, verdict.outcome),
  });
}

function restamp(ctx, data, xray) {
  const runDir = runDirFor(ctx, data.id, data.pass);
  saveFact(runDir, "xray", { status: xray.status, reason: xray.reason });
  const verdict = verdictFor(runDir, data.id);
  // An exhibit that failed the x-ray is no longer on the branch, so it is not offered as proof.
  const exhibitFile = verdict.outcome === OUTCOMES.held ? null : verdict.exhibitFile;
  saveFact(runDir, "stamp", { ...verdict, exhibitFile });
  ctx.append("parcel.restamped", { ...data, ...verdict, exhibitFile, ...control(ctx, data.id, verdict.outcome) });
}

async function giveUp(ctx, data, xray) {
  await ctx.officers.publisher.unstage(data.id, `x-ray: ${xray.status}`);
  ctx.unpushed = true;
  restamp(ctx, data, xray);
}

/** True when a corrected exhibit is staged and waiting for the next x-ray. */
async function rework(ctx, data, xray, attempt) {
  const parcel = ctx.parcels.get(data.id);
  if (!parcel) return false;
  const spent = ctx.budget.totalUsd();
  const runDir = runDirFor(ctx, data.id, data.pass);
  try {
    const weighed = await reworkExhibit({
      parcel, runDir, pass: data.pass, officers: ctx.officers, scales: ctx.scales,
      journal: createJournal(join(runDir, "journal.jsonl")),
      step: `xray-rework-${attempt}`, findings: xray.issues,
    });
    if (!weighed.accepted) return false;
  } catch (error) {
    if (error instanceof BudgetExceededError) noteBudget(ctx);
    else incident(ctx, `rework ${data.id}`, firstLine(error));
    return false;
  }
  const { commitSha } = await ctx.officers.publisher.stage({
    parcelId: data.id, files: exhibitFiles(loadFact(runDir, "inspection")),
  });
  const costUsd = data.costUsd + ctx.budget.totalUsd() - spent;
  ctx.append("parcel.reworked", { id: data.id, pass: data.pass, attempt, stagedSha: commitSha, costUsd });
  return true;
}

async function answered(ctx, key, xray, { atEnd, canRework }) {
  const data = ctx.state.stamps.get(key);
  if (xray.status === "clean") {
    restamp(ctx, data, xray);
    return;
  }
  const attempt = (ctx.state.reworks.get(key) ?? 0) + 1;
  // A failed gate without a finding here may be another exhibit's fault, so wait while there is time.
  if (xray.status === "gate-failed" && !atEnd) return;
  const worthIt = xray.status === "issues" && canRework && attempt <= MAX_REWORKS && ctx.budget.remainingUsd() > 0;
  if (worthIt && await rework(ctx, data, xray, attempt)) return;
  await giveUp(ctx, data, xray);
}

async function pushExhibits(ctx) {
  const push = await ctx.officers.publisher.pushIfDue();
  if (push.pushed) {
    ctx.unpushed = false;
    ctx.append("xray.pushed", { commitSha: push.commitSha, keys: pendingKeys(ctx.state) });
  }
  return push;
}

async function readXrays(ctx, push, { wait, atEnd }) {
  const { reader } = ctx.officers;
  const { commitSha, pullRequest } = push;
  const covered = pendingKeys(ctx.state)
    .filter((key) => ctx.state.covered.has(key) || ctx.state.stamps.get(key).stagedSha === commitSha);
  const canRework = !atEnd || (push.nextAt ?? ctx.now()) <= ctx.deadline;
  for (const key of covered) {
    const query = { pullRequest, commitSha, paths: [`exhibits/${ctx.state.stamps.get(key).id}`] };
    const xray = wait || push.pushed ? await reader.waitFor(query) : await reader.read(query);
    // No analysis of this commit yet: the other parcels would only wait for the same answer.
    if (UNANSWERED.has(xray.status)) return;
    await answered(ctx, key, xray, { atEnd, canRework });
  }
}

/** Publishing trouble is reported and never stops the shift; unresolved parcels stay HELD. */
async function settle(ctx, mode = { wait: false, atEnd: false }) {
  if (!ctx.officers.publisher || (pendingKeys(ctx.state).length === 0 && !ctx.unpushed)) return null;
  try {
    const push = await pushExhibits(ctx);
    if (push.commitSha) await readXrays(ctx, push, mode);
    return push;
  } catch (error) {
    incident(ctx, "x-ray", firstLine(error));
    return null;
  }
}

async function finalSettle(ctx) {
  for (let round = 0; round < FINAL_ROUNDS; round += 1) {
    const push = await settle(ctx, { wait: true, atEnd: true });
    const waiting = pendingKeys(ctx.state).length > 0 || ctx.unpushed;
    if (!push || !waiting) break;
    const pause = (push.nextAt ?? ctx.now()) - ctx.now();
    if (ctx.now() + pause > ctx.deadline) break;
    if (pause > 0) await ctx.sleep(pause);
  }
  const unresolved = pendingKeys(ctx.state).map((key) => ctx.state.stamps.get(key).id);
  if (unresolved.length > 0) incident(ctx, "x-ray", `no verdict for ${unresolved.join(", ")}; they stay held`);
  if (ctx.unpushed) incident(ctx, "x-ray", "a removed exhibit has not been pushed yet");
}

function stopReason(ctx) {
  if (ctx.budget.remainingUsd() <= 0) return "budget";
  return ctx.now() >= ctx.deadline ? "deadline" : null;
}

const isDue = (ctx, id, pass) => !ctx.state.stamps.has(keyOf(id, pass))
  && (pass === 0 || ctx.state.stamps.get(keyOf(id, pass - 1))?.outcome === OUTCOMES.green);

async function workPass(ctx, pass) {
  for (const parcel of ctx.queue) {
    if (!isDue(ctx, parcel.id, pass)) continue;
    const stop = stopReason(ctx);
    if (stop) return stop;
    await processParcel(ctx, parcel, pass);
    await settle(ctx);
  }
  return null;
}

async function work(ctx) {
  try {
    Object.assign(ctx, await loadQueue(ctx));
    // Later passes look again, from another angle, at whatever went through green.
    for (let pass = 0; pass <= LAST_PASS; pass += 1) {
      const stop = await workPass(ctx, pass);
      if (stop) return stop;
    }
    return "queue done";
  } catch (error) {
    if (error instanceof BudgetExceededError) return "budget";
    incident(ctx, "shift", firstLine(error));
    return "error";
  }
}

async function renderReport(shiftDir) {
  const { renderShift } = await import("./report.mjs");
  return renderShift(shiftDir);
}

export async function runShift({
  options, officers, budget, rootDir, now = Date.now, sleep = delay, print, parcelRunner = runParcel,
  unpack, scales, report = renderReport, heartbeat = startHeartbeat,
}) {
  const shift = openShift({ options, now, print });
  const ctx = {
    ...shift, options, officers, budget, rootDir, now, sleep, parcelRunner, unpack, scales,
    current: "starting", unpushed: false,
  };
  if (ctx.restarted) ctx.append("shift.restarted");
  else {
    ctx.append("shift.started", {
      shiftId: options.shiftId, hours: options.hours, capUsd: options.cap, mode: officers.mode,
      sandboxDegraded: options.sandboxDegraded === true,
    });
  }
  ctx.deadline = ctx.state.startedAt + options.hours * HOUR_MS;
  const describe = () => `${ctx.current}, $${budget.totalUsd().toFixed(2)} spent`;
  const stopHeartbeat = heartbeat({ log: ctx.readable, describe });
  try {
    const reason = await work(ctx);
    if (reason === "budget") noteBudget(ctx);
    ctx.current = "closing";
    if (ctx.parcels) await finalSettle(ctx);
    ctx.append("shift.finished", { reason, totalUsd: budget.totalUsd() });
    try {
      await report(ctx.shiftDir);
    } catch (error) {
      incident(ctx, "report", firstLine(error));
    }
    return { reason, shiftDir: ctx.shiftDir, events: readJsonLines(join(ctx.shiftDir, "events.jsonl")).values };
  } finally {
    stopHeartbeat();
  }
}
