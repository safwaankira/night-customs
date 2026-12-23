import { isNeutral, neutralClaim, neutralSentences, withoutMentions } from "./neutral.mjs";

const OUTCOMES = new Set(["SEIZED", "HELD", "GREEN CHANNEL", "DECLARED"]);
const GREEN = "GREEN CHANNEL";
const GITHUB = "https://github.com/";

// Copy shared by both renderers, so the two reports cannot drift apart.
export const COPY = {
  title: "NIGHT CUSTOMS",
  subtitle: "Declaration and Seizure Record",
  recorded: "RECORDED REPLIES: the agents did not run live. These are replayed answers.",
  needs: "What needs you",
  noNeeds: "Nothing needs you this morning. Drink the coffee anyway.",
  openQuestions: "These are open questions for a maintainer, not verdicts on anyone's work.",
  seized: "Behaviour change the description doesn't mention",
  wrong: "What went wrong tonight",
  noWrong: "Nothing went wrong that we noticed.",
  rest: "Everything else",
  noRest: "Nothing else to file.",
  controls: "Controls",
  controlsNote: "Decoys we slipped into the queue. They are never counted as real finds.",
  noControls: "No controls were stamped, so nothing checked the officers tonight.",
  cost: "Cost",
  restarts: "Restarts",
  paced: "The looks were spread over the shift on purpose; pacing time is waiting, not work.",
};

function hoursAndMinutes(ms) {
  const minutes = Math.round(ms / 60_000);
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min`;
}

export const timeFields = (time) => [
  ["Active inspection time", hoursAndMinutes(time.activeMs)],
  ["Pacing time", hoursAndMinutes(time.pacingMs)],
  ["Watching x-rays only", hoursAndMinutes(time.watchMs)],
];

export function githubUrl(url) {
  if (typeof url !== "string" || !url.startsWith(GITHUB) || !URL.canParse(url)) return null;
  return new URL(url).href;
}

export const money = (value) => (Number.isFinite(value) ? `$${value.toFixed(2)}` : "unknown");

export function seizureFields(parcel) {
  return [
    ["Changed behaviour", parcel.claim?.changedBehaviour || "not recorded"],
    ["Before", parcel.claim?.before || "not recorded"],
    ["After", parcel.claim?.after || "not recorded"],
    ["What the description says", parcel.quote || "nothing on this"],
    ["Proof", `${parcel.exhibitFile}: 5/5 pass on base, 5/5 fail on head`],
  ];
}

export const failureFields = ({ side, step, code, timedOut }) => [
  ["Step", `${step} step of the ${side} copy`],
  ["Exit code", timedOut ? "timed out" : String(code ?? "none")],
];

export const declaredFields = (parcel) => [
  ["Changed behaviour", parcel.claim?.changedBehaviour || "not recorded"],
  ["What the description says", parcel.quote || "not recorded"],
];

export const parcelFields = (parcel) => [
  ["Parcel", parcel.id],
  ["Repository", parcel.repo || "not recorded"],
  ...(typeof parcel.licence === "string" && parcel.licence ? [["Licence", parcel.licence]] : []),
];

export function costFields({ totalUsd, capUsd, source }) {
  return [
    ["Spent", money(totalUsd)],
    ["Cap", money(capUsd)],
    ["Figure taken from", source],
  ];
}

export const resumedText = ({ id, reused }) =>
  `${id}: reused ${reused.length > 0 ? reused.join(", ") : "no finished steps"}`;

export const restartText = (count) => `Restarts: ${count}.`;

const WAITING = "proven, waiting for an x-ray";

export function controlLabel(item) {
  const judged = item.correct ? "judged correctly" : "judged wrongly";
  return `Control (${item.control}), ${item.waiting ? WAITING : judged}`;
}

export function controlSummary({ correct, waiting, total }) {
  const judged = `${correct} of ${total} controls judged correctly.`;
  return waiting > 0 ? `${judged} ${waiting} ${WAITING}.` : judged;
}

const plural = (count, noun) => `${count} ${noun}${count === 1 ? "" : "s"}`;

function verdictFor(seized, held, rest, controlCount) {
  if (seized.length + held.length + rest.length === 0) {
    return controlCount > 0
      ? "No real parcels tonight, only controls."
      : "No parcels tonight, neither real ones nor controls.";
  }
  const green = rest.filter((parcel) => parcel.outcome === GREEN).length;
  const declared = rest.length - green;
  const parts = [`${plural(seized.length, "parcel")} seized`, `${held.length} held`];
  if (declared > 0) parts.push(`${declared} declared`);
  parts.push(`${green} through the green channel`);
  return `${parts.join(", ")}.`;
}

function newState() {
  return {
    stamps: new Map(),
    started: new Set(),
    controls: new Map(),
    costs: new Map(),
    wrong: [],
    resumed: [],
    restarts: 0,
    shift: null,
    finished: null,
    budget: null,
    recorded: false,
    degraded: false,
    time: { activeMs: 0, pacingMs: 0, watchMs: 0, paced: false },
  };
}

function addTime(state, field, ms) {
  if (Number.isFinite(ms) && ms > 0) state.time[field] += ms;
}

const note = (state, text) => state.wrong.push(withoutMentions(text));

function recordStamp(state, data, replaces) {
  const { id, pass } = data;
  if (!id) {
    note(state, "A stamp arrived without a parcel id and could not be filed.");
    return;
  }
  // Once a control, always a control: a later stamp must not move it into the real finds.
  if (data.control) state.controls.set(id, data.control);
  if (Number.isFinite(data.costUsd)) state.costs.set(JSON.stringify([id, pass]), data.costUsd);
  if (!replaces && data.outcome === GREEN && state.stamps.has(id)) return;
  state.stamps.set(id, data);
}

const handlers = {
  "shift.started": (state, data) => {
    state.shift = data;
    state.finished = null;
    state.recorded ||= data.mode === "recorded";
    state.degraded ||= data.sandboxDegraded === true;
  },
  "shift.restarted": (state) => {
    state.restarts += 1;
    state.finished = null;
  },
  "shift.finished": (state, data) => {
    state.finished = data;
  },
  "parcel.started": (state, data) => state.started.add(data.id),
  // A restamp repeats the duration of its look, so only the first stamp is counted.
  "parcel.stamped": (state, data) => {
    addTime(state, "activeMs", data.durationMs);
    recordStamp(state, data, false);
  },
  pacing: (state) => {
    state.time.paced = true;
  },
  "pacing.finished": (state, data) => addTime(state, "pacingMs", data.durationMs),
  "watch.finished": (state, data) => addTime(state, "watchMs", data.durationMs),
  "parcel.restamped": (state, data) => recordStamp(state, data, true),
  "parcel.resumed": (state, data) => {
    const reused = Array.isArray(data.reused) ? data.reused : [];
    state.resumed.push({ id: data.id, reused });
  },
  incident: (state, data) => {
    note(state, `Incident at ${data.where ?? "an unknown place"}: ${data.message ?? "no message"}`);
  },
  "budget.exceeded": (state, data) => {
    state.budget = data;
    note(state, `Budget stop: spent ${money(data.totalUsd)} against a cap of ${money(data.capUsd)}.`);
  },
  "log.repaired": (state) => note(state, "The event log was repaired after a torn write."),
};

function chainProblem(chain) {
  if (chain?.ok === true) return null;
  const where = chain?.brokenAt ? ` at line ${chain.brokenAt}` : "";
  return `The hash chain is broken${where}. Read this report with suspicion.`;
}

function shiftProblems(state, chain) {
  const mode = state.shift?.mode;
  const checks = [
    chainProblem(chain),
    state.shift ? null : "The log has no record of the shift starting.",
    state.shift && mode !== "live" && mode !== "recorded"
      ? "The shift did not record whether its replies were live."
      : null,
    state.finished ? null : "Missing shift.finished: the shift never clocked out.",
    state.degraded ? "The sandbox was degraded: inspections had weaker isolation." : null,
  ];
  return checks.filter(Boolean);
}

// Anything that cannot be stood behind is HELD.
function judge(state, stamp) {
  if (!OUTCOMES.has(stamp.outcome)) {
    note(state, `Parcel ${stamp.id} had an unrecognised outcome and is held.`);
    return { ...stamp, outcome: "HELD", reason: "unrecognised outcome" };
  }
  if (stamp.outcome === "SEIZED" && !stamp.exhibitFile) {
    note(state, `Parcel ${stamp.id} was stamped SEIZED with no exhibit and is held.`);
    return { ...stamp, outcome: "HELD", reason: "seized without an exhibit on record" };
  }
  return stamp;
}

function controlItem(state, stamp) {
  const control = state.controls.get(stamp.id);
  const seizedEmpty = control === "empty" && stamp.outcome === "SEIZED";
  const correct = stamp.controlCorrect === true && !seizedEmpty;
  const waiting = !correct && control === "planted" && stamp.outcome === "HELD"
    && String(stamp.reason).startsWith("x-ray:");
  if (!correct && !waiting) {
    note(state, `Control ${stamp.id} (${control}) was judged wrongly: stamped ${stamp.outcome}.`);
  }
  return { ...neutralStamp(stamp), control, correct, waiting };
}

const LEFT_OUT = "[line left out, see events.jsonl]";

// A step's output is quoted line by line, so it pings nobody and repeats no blame.
const neutralLine = (line) => (isNeutral(line) ? withoutMentions(line) : LEFT_OUT);

function neutralFailure(failure) {
  if (failure === null || typeof failure !== "object") return null;
  const tail = String(failure.tail ?? "").split(/\r\n?|[\n\u2028\u2029]/).map(neutralLine).join("\n");
  return { ...failure, tail };
}

// Titles and quotes are the PR's own words, so they are only stripped of mentions, never rewritten.
function neutralStamp(stamp) {
  const reason = stamp.reason && (neutralSentences(withoutMentions(stamp.reason)) || "see events.jsonl");
  return {
    ...stamp,
    title: withoutMentions(stamp.title),
    quote: withoutMentions(stamp.quote),
    claim: neutralClaim(stamp.claim),
    reason,
    failure: neutralFailure(stamp.failure),
  };
}

function sortParcels(state) {
  const piles = { seized: [], held: [], rest: [], controls: [] };
  for (const stamp of state.stamps.values()) {
    if (state.controls.has(stamp.id)) {
      piles.controls.push(controlItem(state, stamp));
      continue;
    }
    const parcel = judge(state, stamp);
    const pile = { SEIZED: piles.seized, HELD: piles.held }[parcel.outcome] ?? piles.rest;
    pile.push(neutralStamp(parcel));
  }
  return piles;
}

// Whether an unstamped parcel was a control is unknown, so it is kept out of the piles.
function unstamped(state) {
  for (const id of state.started) {
    if (!state.stamps.has(id)) note(state, `Parcel ${id} was opened but never stamped.`);
  }
}

function costFor(state) {
  const capUsd = state.budget?.capUsd ?? state.shift?.capUsd;
  if (Number.isFinite(state.finished?.totalUsd)) {
    return { totalUsd: state.finished.totalUsd, capUsd, source: "the shift's closing total" };
  }
  if (Number.isFinite(state.budget?.totalUsd)) {
    return { totalUsd: state.budget.totalUsd, capUsd, source: "the budget stop" };
  }
  const sum = [...state.costs.values()].reduce((total, cost) => total + cost, 0);
  return { totalUsd: sum, capUsd, source: "parcel stamps only, so it may be short" };
}

function metaFor(state) {
  return {
    shiftId: state.shift?.shiftId ?? "unknown",
    hours: state.shift?.hours ?? "unknown",
    mode: state.shift?.mode ?? "unknown",
    recorded: state.recorded,
    sandboxDegraded: state.degraded,
    finishedReason: state.finished?.reason ?? "never clocked out",
  };
}

export function buildReportModel(events, chain) {
  const state = newState();
  for (const event of events) {
    if (event && Object.hasOwn(handlers, event.type)) handlers[event.type](state, event.data ?? {});
  }
  state.wrong.push(...shiftProblems(state, chain));
  unstamped(state);
  const { seized, held, rest, controls } = sortParcels(state);
  const resumed = state.resumed.map((entry) =>
    state.controls.has(entry.id) ? { ...entry, id: "a control parcel" } : entry,
  );
  return {
    verdict: verdictFor(seized, held, rest, controls.length),
    seized,
    held,
    wrong: state.wrong,
    rest,
    controls: {
      correct: controls.filter((item) => item.correct).length,
      waiting: controls.filter((item) => item.waiting).length,
      total: controls.length,
      items: controls,
    },
    cost: costFor(state),
    time: state.time,
    restarts: { count: state.restarts, resumed },
    meta: metaFor(state),
  };
}
