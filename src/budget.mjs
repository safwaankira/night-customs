import { appendJsonLine, readJsonLines, repairTail } from "./store.mjs";

const MICROS = 1_000_000;

export class BudgetExceededError extends Error {
  constructor(totalUsd, capUsd) {
    super(`spending cap reached: $${totalUsd.toFixed(4)} of $${capUsd.toFixed(2)}`);
    this.name = "BudgetExceededError";
    this.totalUsd = totalUsd;
    this.capUsd = capUsd;
  }
}

const isAmount = (value) => Number.isFinite(value) && value >= 0;

function requireAmount(name, value) {
  if (!isAmount(value)) throw new TypeError(`${name} must be a finite number of at least 0`);
}

/** The spend ledger. One process writes a given file at a time. */
export function createBudget({ file, capUsd, now = () => new Date(), unknownCostUsd = 0.5 }) {
  // A NaN cap or price would compare false forever and let spending run on.
  requireAmount("capUsd", capUsd);
  requireAmount("unknownCostUsd", unknownCostUsd);
  const chargeOf = (entry) => (isAmount(entry.costUsd) ? entry.costUsd : unknownCostUsd);
  // Rounded to millionths so that float drift cannot leave a full budget a hair under its cap.
  const add = (sum, amount) => Math.round((sum + amount) * MICROS) / MICROS;
  let total = 0;

  function record(entry) {
    const known = isAmount(entry.costUsd);
    const stored = {
      at: now().toISOString(),
      sessionId: entry.sessionId ?? null,
      task: entry.task ?? "unknown",
      model: entry.model ?? null,
      costUsd: known ? entry.costUsd : null,
      status: entry.status ?? "unknown",
      sandboxDegraded: entry.sandboxDegraded !== false,
      ...(known ? {} : { estimated: true }),
    };
    appendJsonLine(file, stored);
    total = add(total, chargeOf(stored));
    return stored;
  }

  function open() {
    const log = readJsonLines(file);
    if (log.values.some((value) => typeof value !== "object" || value === null)) {
      throw new Error(`damaged spend ledger ${file}`);
    }
    total = log.values.reduce((sum, entry) => add(sum, chargeOf(entry)), 0);
    if (!log.exists) return;
    repairTail(file, log);
    // A torn line was a run that cost something, so it must not vanish from the total.
    if (log.torn) record({ task: "ledger-repair", status: "torn-entry" });
  }

  open();

  return {
    record,
    totalUsd: () => total,
    remainingUsd: () => Math.max(0, add(capUsd, -total)),
    assertCanSpend() {
      if (total >= capUsd) throw new BudgetExceededError(total, capUsd);
    },
  };
}
