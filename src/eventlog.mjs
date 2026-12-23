import { createHash } from "node:crypto";
import { appendJsonLine, readJsonLines, repairTail } from "./store.mjs";

const GENESIS = "0".repeat(64);

function seal({ seq, at, type, data, prev }) {
  const fields = { seq, at, type, data, prev };
  const hash = createHash("sha256").update(JSON.stringify(fields)).digest("hex");
  return { ...fields, hash };
}

// Rebuilding the line from the expected position catches edits, gaps, reordering and extra fields.
function isLink(event, seq, prev) {
  return event !== undefined && JSON.stringify(seal({ ...event, seq, prev })) === JSON.stringify(event);
}

function checkChain(events) {
  let prev = GENESIS;
  for (const [index, event] of events.entries()) {
    if (!isLink(event, index + 1, prev)) return { count: index, brokenAt: index + 1, last: prev };
    prev = event.hash;
  }
  return { count: events.length, brokenAt: null, last: prev };
}

export function readEvents(file) {
  const { values } = readJsonLines(file);
  if (values.includes(undefined)) throw new Error(`damaged event log ${file}`);
  return values;
}

// A missing, empty or half-written log proves nothing, so none of them is ok.
export function verifyEventLog(file) {
  const { values, torn } = readJsonLines(file);
  const { count, brokenAt } = checkChain(values);
  if (brokenAt !== null) return { ok: false, count, brokenAt };
  if (torn || count === 0) return { ok: false, count, brokenAt: count + 1 };
  return { ok: true, count, brokenAt: null };
}

export function openEventLog(file, { now = () => new Date(), write = appendJsonLine } = {}) {
  const log = readJsonLines(file);
  const chain = checkChain(log.values);
  if (chain.brokenAt !== null) {
    throw new Error(`event log ${file} has a broken chain at line ${chain.brokenAt}`);
  }
  let { count: seq, last: prev } = chain;
  const queue = [];
  let failed = false;

  // A failed write may have left a torn tail, or the whole line with only the sync failing.
  function catchUp() {
    const disk = readJsonLines(file);
    repairTail(file, disk);
    while (queue.length > 0 && queue[0].seq <= disk.values.length) queue.shift();
  }

  function flush() {
    try {
      if (failed) catchUp();
      while (queue.length > 0) {
        write(file, queue[0]);
        queue.shift();
      }
      failed = false;
    } catch {
      // A full or failing disk must not end the shift; the queue goes out with a later append.
      failed = true;
    }
  }

  function append(type, data = {}) {
    const event = seal({ seq: seq + 1, at: now().toISOString(), type, data, prev });
    // A copy, so a caller changing `data` later cannot break the hash of a queued line.
    queue.push(JSON.parse(JSON.stringify(event)));
    seq = event.seq;
    prev = event.hash;
    flush();
    return event;
  }

  repairTail(file, log);
  if (log.torn) append("log.repaired", { reason: "torn last line cut off" });
  return { append, pending: () => queue.length };
}
