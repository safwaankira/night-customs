// The night's work: one parcel at a time, with the event log as the only memory across restarts.
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { BudgetExceededError } from "./budget.mjs";
import { judgeControl, loadControls, mixQueue } from "./controls.mjs";
import { openEventLog, readEvents } from "./eventlog.mjs";
import { guardDisk, pruneCache, sweepLeftovers, sweepRun } from "./housekeeping.mjs";
import { loadManifest } from "./manifest.mjs";
import { keyOf, paceWindow, planNextLook } from "./pacing.mjs";
import { firstLine, runParcel, saveFact, verdictFor } from "./parcel-workflow.mjs";
import { createShiftLog, startHeartbeat } from "./shiftlog.mjs";
import { OUTCOMES } from "./stamp.mjs";
import { createJournal, readJsonLines } from "./store.mjs";

const DEFAULT_LOOKS = 4;
// Short steps, so a clock that jumped (a sleeping laptop) is noticed soon.
const STEP_MS = 60_000;
const SETTLE_EVERY_MS = 300_000;
const WATCHABLE = new Set(["queue done", "budget"]);
const MAX_REWORKS = 2;
// Enough for a first push, two reworks and the removal of an exhibit that still fails.
const FINAL_ROUNDS = 5;
const UNANSWERED = new Set(["not-scanned", "unreachable"]);
// Real parcels held this many times in a row for a set-up reason mean the machine is wrong, not the parcels.
const SET_UP_STREAK = 5;
// Compared by kind: the text of a reason differs from parcel to parcel.
const SET_UP_KINDS = [
  ["sandbox", (reason) => /sandbox/i.test(reason)],
  ["unpack", (reason) => reason.startsWith("could not open the parcel")],
  ["inspector", (reason) => /inspect/i.test(reason)],
];
const NO_SANDBOX = "the OS sandbox is not available on this machine, so real parcels are not run";
const DEFAULT_HOUSEKEEPING = { sweepRun, sweepLeftovers, pruneCache, guardDisk };
// Loaded only when a rework is needed, so a shift without one never needs the x-ray code.
const defaultReworker = async (job) => (await import("./xray-workflow.mjs")).runXrayRework(job);

const runDirFor = (ctx, id, pass) => join(ctx.shiftDir, "parcels", `${id}-p${pass}`);
const pendingKeys = (state) => [...state.stamps].filter(([, data]) => data.pending).map(([key]) => key);

const APPLY = {
  "shift.started": (state, data, at) => {
    state.startedAt ??= Date.parse(at);
  },
  "parcel.started": (state, data, at) => {
    state.lastStart = { id: data.id, pass: data.pass, at: Date.parse(at) };
  },
  "watch.started": (state, data) => {
    state.watching = data.cause;
  },
  "watch.finished": (state) => {
    state.watching = null;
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
  incident: (state, data) => {
    if (data.where === "set-up") state.setUpNoted = true;
  },
};

function describeEvent(type, data) {
  const next = data.nextStartAt && `next look at ${data.nextStartAt}`;
  const until = data.until && `until ${data.until}`;
  const words = [type, data.id, data.step, data.outcome, data.where, data.message ?? data.reason, next, until];
  return words.filter((word) => typeof word === "string" && word !== "").join(" ");
}

function openShift({ options, now, print }) {
  const shiftDir = join(options.runsDir, options.shiftId);
  mkdirSync(shiftDir, { recursive: true });
  const clock = () => new Date(now());
  const file = join(shiftDir, "events.jsonl");
  const log = openEventLog(file, { now: clock });
  const readable = createShiftLog(join(shiftDir, "shift.log"), { now: clock, echo: print });
  const state = { startedAt: null, stamps: new Map(), covered: new Set(), reworks: new Map(), budgetNoted: false, setUpNoted: false, delayNoted: false, lastStart: null, watching: null };
  const apply = (event) => APPLY[event.type]?.(state, event.data, event.at);
  const earlier = readEvents(file);
  earlier.forEach(apply);
  // A log that cannot be written must not end the shift: the lines are kept back and counted.
  const note = (text) => {
    try {
      readable.line(text);
      return true;
    } catch {
      return false;
    }
  };
  const append = (type, data = {}) => {
    const event = log.append(type, data);
    apply(event);
    const written = note(describeEvent(type, data));
    const waiting = log.pending() + (written ? 0 : 1);
    if (waiting === 0) state.delayNoted = false;
    else if (!state.delayNoted) {
      state.delayNoted = true;
      append("incident", { where: "log", message: `${waiting} events delayed: the event log is not written yet` });
    }
    return event;
  };
  const restarted = earlier.some((event) => event.type === "shift.started");
  return { shiftDir, state, append, note, readable, restarted };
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

function control(ctx, id, verdict) {
  const answer = ctx.answers.get(id);
  if (!answer) return { control: null, controlCorrect: null, controlWaiting: false };
  const judged = judgeControl(answer, verdict.outcome, verdict.reason);
  return { control: answer.kind, controlCorrect: judged.correct, controlWaiting: judged.waiting === true };
}

function noteBudget(ctx) {
  if (ctx.state.budgetNoted) return;
  ctx.append("budget.exceeded", { totalUsd: ctx.budget.totalUsd(), capUsd: ctx.options.cap });
}

function isReal(parcel) {
  return parcel.fixture == null;
}

// Without the OS sandbox no real parcel may run, since its code would be unconfined. Controls still run.
function judgeParcel(ctx, parcel, pass, runDir) {
  if (ctx.options.sandboxDegraded && isReal(parcel)) return { outcome: OUTCOMES.held, reason: NO_SANDBOX, exhibitFile: null };
  return ctx.parcelRunner({
    parcel, pass, runDir, officers: ctx.officers, log: { append: ctx.append },
    journal: createJournal(join(runDir, "journal.jsonl")), unpack: ctx.unpack, scales: ctx.scales, memory: ctx.memory,
  });
}

async function sweepParcel(ctx, runDir) {
  try {
    await ctx.housekeeping.sweepRun(runDir);
  } catch (error) {
    incident(ctx, "sweep", firstLine(error));
  }
}

async function trimCache(ctx) {
  try {
    await ctx.housekeeping.pruneCache({ cacheDir: ctx.cacheDir });
  } catch (error) {
    incident(ctx, "cache", firstLine(error));
  }
}

async function sweepStart(ctx) {
  try {
    const { failed = [] } = (await ctx.housekeeping.sweepLeftovers({
      shiftsDir: ctx.options.runsDir, tmpDir: tmpdir(), workDir: join(ctx.rootDir, "work"), keepUnstamped: ctx.options.shiftId,
    })) ?? {};
    for (const { path, reason } of failed) incident(ctx, "sweep", `${path}: ${reason}`);
  } catch (error) {
    incident(ctx, "sweep", firstLine(error));
  }
}

async function diskStop(ctx) {
  const verdict = await ctx.housekeeping.guardDisk({
    path: ctx.options.runsDir, cacheDir: ctx.cacheDir, deadline: ctx.deadline, now: ctx.now, sleep: ctx.sleep,
    log: (text) => ctx.note(text),
  });
  return verdict === "stop" ? "disk" : null;
}

const setUpKind = (reason) => SET_UP_KINDS.find(([, matches]) => matches(reason))?.[0] ?? null;

function nextStreak(setUp, kind) {
  if (kind === null) return 0;
  return kind === setUp.kind ? setUp.streak + 1 : 1;
}

function trackSetUp(ctx, parcel, verdict) {
  if (!isReal(parcel)) return;
  const reason = verdict.reason ?? "";
  const kind = verdict.outcome === OUTCOMES.held ? setUpKind(reason) : null;
  ctx.setUp = { kind, streak: nextStreak(ctx.setUp, kind) };
  if (ctx.setUp.streak >= SET_UP_STREAK && !ctx.state.setUpNoted) {
    incident(ctx, "set-up", `${SET_UP_STREAK} real parcels in a row are held for the same kind of set-up reason (${kind}): ${reason}`);
  }
}

async function processParcel(ctx, parcel, pass) {
  const started = ctx.now();
  const spent = ctx.budget.totalUsd();
  const { id, title, repo, url = null } = parcel;
  const runDir = runDirFor(ctx, id, pass);
  ctx.current = `${id} pass ${pass}`;
  ctx.append("parcel.started", { id, pass });
  try {
    const verdict = await judgeParcel(ctx, parcel, pass, runDir);
    ctx.append("parcel.stamped", {
      id, title, repo, url, pass, ...verdict,
      costUsd: ctx.budget.totalUsd() - spent,
      durationMs: ctx.now() - started,
      ...control(ctx, id, verdict),
    });
    trackSetUp(ctx, parcel, verdict);
  } finally {
    // Also after a failed runner: its copies are no use to anyone once the parcel is over.
    await sweepParcel(ctx, runDir);
    await trimCache(ctx);
  }
}

function restamp(ctx, data, xray) {
  const runDir = runDirFor(ctx, data.id, data.pass);
  saveFact(runDir, "xray", { status: xray.status, reason: xray.reason });
  const verdict = verdictFor(runDir, data.id);
  // An exhibit that failed the x-ray is no longer on the branch, so it is not offered as proof.
  const exhibitFile = verdict.outcome === OUTCOMES.held ? null : verdict.exhibitFile;
  saveFact(runDir, "stamp", { ...verdict, exhibitFile });
  ctx.append("parcel.restamped", { ...data, ...verdict, exhibitFile, ...control(ctx, data.id, verdict) });
}

async function giveUp(ctx, data, xray) {
  await ctx.officers.publisher.unstage(data.id, `x-ray: ${xray.status}`);
  ctx.unpushed = true;
  restamp(ctx, data, xray);
}

/** One x-ray rework; a refusal, a fault or the budget leaves nothing to stage. */
async function reworkOnce(ctx, parcel, data, attempt, query) {
  const runDir = runDirFor(ctx, data.id, data.pass);
  try {
    ctx.budget.assertCanSpend(ctx.budget.headroomFor("rework"));
    return await ctx.reworker({
      parcel, pass: data.pass, runDir, query, attempt, officers: ctx.officers,
      journal: createJournal(join(runDir, "journal.jsonl")), log: { append: ctx.append },
      unpack: ctx.unpack, scales: ctx.scales, memory: ctx.memory,
    });
  } catch (error) {
    if (error instanceof BudgetExceededError) noteBudget(ctx);
    else incident(ctx, `rework ${data.id}`, firstLine(error));
    return null;
  } finally {
    // A rework unpacks fresh copies, however it ends.
    await sweepParcel(ctx, runDir);
  }
}

/** True when a corrected exhibit is staged and waiting for the next x-ray. */
async function rework(ctx, data, attempt, query) {
  const parcel = ctx.parcels.get(data.id);
  if (!parcel) return false;
  const spent = ctx.budget.totalUsd();
  const result = await reworkOnce(ctx, parcel, data, attempt, query);
  if (result?.accepted !== true) return false;
  const costUsd = data.costUsd + ctx.budget.totalUsd() - spent;
  ctx.append("parcel.reworked", { id: data.id, pass: data.pass, attempt, stagedSha: result.stagedSha, costUsd });
  return true;
}

async function answered(ctx, key, xray, { atEnd, canRework, query }) {
  const data = ctx.state.stamps.get(key);
  if (xray.status === "clean") {
    restamp(ctx, data, xray);
    return;
  }
  const attempt = (ctx.state.reworks.get(key) ?? 0) + 1;
  // A failed gate without a finding here may be another exhibit's fault, so wait while there is time.
  if (xray.status === "gate-failed" && !atEnd) return;
  const worthIt = xray.status === "issues" && canRework && attempt <= MAX_REWORKS && ctx.budget.remainingUsd() > 0;
  if (worthIt && await rework(ctx, data, attempt, query)) return;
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
    // Only the closing rounds block on an analysis; earlier, the next round simply asks again.
    const xray = wait ? await reader.waitFor(query) : await reader.read(query);
    // No analysis of this commit yet: the other parcels would only wait for the same answer.
    if (UNANSWERED.has(xray.status)) return;
    await answered(ctx, key, xray, { atEnd, canRework, query });
  }
}

/** Publishing trouble is reported and never stops the shift; unresolved parcels stay HELD. */
async function settle(ctx, { wait = false, atEnd = false } = {}) {
  if (!ctx.officers.publisher || (pendingKeys(ctx.state).length === 0 && !ctx.unpushed)) return null;
  try {
    const push = await pushExhibits(ctx);
    if (push.commitSha) await readXrays(ctx, push, { wait, atEnd });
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

/** Sleeps to a moment on the clock, looking after the x-rays meanwhile. Returns the time really waited. */
async function sleepUntil(ctx, until) {
  const started = ctx.now();
  let settledAt = started;
  while (ctx.now() < until) {
    await ctx.sleep(Math.min(STEP_MS, until - ctx.now()));
    if (ctx.now() - settledAt >= SETTLE_EVERY_MS) {
      await settle(ctx);
      settledAt = ctx.now();
    }
  }
  return ctx.now() - started;
}

async function pace(ctx, id, pass) {
  const { lastStart, stamps } = ctx.state;
  // A newest look without a stamp was interrupted: it is taken up again at once.
  if (ctx.options.only || !lastStart || !stamps.has(keyOf(lastStart.id, lastStart.pass))) return;
  const now = ctx.now();
  const plan = planNextLook({
    ids: ctx.queue.map((parcel) => parcel.id), stamps, looks: ctx.looks, now,
    remainingUsd: ctx.budget.remainingUsd(), headroomUsd: ctx.budget.headroomFor("inspect"),
    lastStartAt: lastStart.at, target: ctx.target,
  });
  if (!plan) return;
  const nextStartAt = new Date(plan.nextStartAt).toISOString();
  ctx.current = `pacing, next look at ${nextStartAt}`;
  ctx.append("pacing", { ...plan, nextStartAt, waitMs: plan.nextStartAt - now, id, pass });
  ctx.append("pacing.finished", { durationMs: await sleepUntil(ctx, plan.nextStartAt) });
}

async function watch(ctx, cause) {
  if (ctx.now() >= ctx.deadline) return;
  const reason = `inspection work is finished (${cause}): only x-rays are being watched until the window closes`;
  ctx.current = "inspection finished, only watching x-rays";
  ctx.append("watch.started", { reason, cause, until: new Date(ctx.deadline).toISOString() });
  ctx.append("watch.finished", { durationMs: await sleepUntil(ctx, ctx.deadline) });
}

async function workPass(ctx, pass) {
  for (const parcel of ctx.queue) {
    if (!isDue(ctx, parcel.id, pass)) continue;
    let stop = stopReason(ctx);
    if (stop) return stop;
    await pace(ctx, parcel.id, pass);
    stop = stopReason(ctx) ?? (await diskStop(ctx));
    if (stop) return stop;
    await processParcel(ctx, parcel, pass);
    await settle(ctx);
  }
  return null;
}

async function work(ctx) {
  try {
    await sweepStart(ctx);
    Object.assign(ctx, await loadQueue(ctx));
    // A restart during the watch goes back on watch, without a new look.
    if (ctx.state.watching) return ctx.state.watching;
    // Later passes look again, from another angle, at whatever went through green.
    for (let pass = 0; pass < ctx.looks; pass += 1) {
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
  housekeeping = DEFAULT_HOUSEKEEPING, reworker = defaultReworker, memory,
}) {
  const shift = openShift({ options, now, print });
  const ctx = {
    ...shift, options, officers, budget, rootDir, now, sleep, parcelRunner, unpack, scales,
    housekeeping, reworker, memory, cacheDir: join(rootDir, "work", "cache"),
    current: "starting", unpushed: false, setUp: { kind: null, streak: 0 },
  };
  if (ctx.restarted) ctx.append("shift.restarted");
  else {
    ctx.append("shift.started", {
      shiftId: options.shiftId, hours: options.hours, capUsd: options.cap, mode: officers.mode,
      sandboxDegraded: options.sandboxDegraded === true,
    });
  }
  Object.assign(ctx, paceWindow(ctx.state.startedAt, options.hours), { looks: options.looks ?? DEFAULT_LOOKS });
  const describe = () => `${ctx.current}, $${budget.totalUsd().toFixed(2)} spent`;
  const stopHeartbeat = heartbeat({ log: ctx.readable, describe });
  try {
    const reason = await work(ctx);
    if (reason === "budget") noteBudget(ctx);
    if (ctx.parcels && !options.only && WATCHABLE.has(reason)) await watch(ctx, reason);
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
