// Spreads the shift's looks over its window. Pure: the loop supplies the clock, the stamps and the money.
import { OUTCOMES } from "./stamp.mjs";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const MARGIN_MS = 7 * MINUTE_MS;
const SHORT_WINDOW_MS = 70 * MINUTE_MS;
const ASSUMED_COST_USD = 0.18;
const COSTS_NEEDED = 3;

export const keyOf = (id, pass) => `${id}:${pass}`;

/** When the window closes, and when the last look should start. */
export function paceWindow(startMs, hours) {
  const length = hours * HOUR_MS;
  const margin = length < SHORT_WINDOW_MS ? length / 10 : MARGIN_MS;
  return { deadline: startMs + length, target: startMs + length - margin };
}

function dueFor(id, stamps, looks) {
  if (!stamps.has(keyOf(id, 0))) return looks;
  let newest = 0;
  while (stamps.has(keyOf(id, newest + 1))) newest += 1;
  if (stamps.get(keyOf(id, newest)).outcome !== OUTCOMES.green) return 0;
  return Math.max(0, looks - newest - 1);
}

export const looksDue = (ids, stamps, looks) => ids.reduce((sum, id) => sum + dueFor(id, stamps, looks), 0);

export function looksAffordable(stamps, remainingUsd, headroomUsd) {
  const costs = [...stamps.values()].map((stamp) => stamp.costUsd).filter((cost) => cost > 0);
  const mean = costs.length < COSTS_NEEDED
    ? ASSUMED_COST_USD
    : costs.reduce((sum, cost) => sum + cost, 0) / costs.length;
  return Math.max(0, Math.floor((remainingUsd - headroomUsd) / mean));
}

/** The wait before the next look, or null when it may start at once. */
export function planNextLook({ ids, stamps, looks, remainingUsd, headroomUsd, lastStartAt, target, now }) {
  const due = looksDue(ids, stamps, looks);
  if (due === 0) return null;
  const affordable = looksAffordable(stamps, remainingUsd, headroomUsd);
  const count = Math.max(1, Math.min(due, affordable));
  const nextStartAt = Math.ceil(lastStartAt + (target - lastStartAt) / count);
  if (nextStartAt <= now) return null;
  const reason = `spreading ${count} ${count === 1 ? "look" : "looks"} over the shift`;
  return { reason, nextStartAt, looksDue: due, looksAffordable: affordable };
}
