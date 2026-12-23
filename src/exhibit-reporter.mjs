// node:test reporter: one JSON line per finished leaf test, plus any failure a
// parent, suite or file has of its own.
import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import { inspect } from "node:util";

const MAX_TEXT = 500;
const KEPT = 420;
// A crash that reached an assertion still reads like a crash.
const CRASH_MARKERS = [
  "TypeError", "ReferenceError", "SyntaxError", "is not a function", "is not defined", "is not a constructor",
  "Cannot read propert", "Cannot find module", "does not provide an export", "timed out", "Unexpected token",
];

export function findCrash(...texts) {
  return CRASH_MARKERS.find((marker) => texts.some((text) => text?.includes(marker))) ?? null;
}

/** Cuts a long text but keeps what comparisons need: a digest of the whole and any crash marker in it. */
export function shorten(text) {
  if (text.length <= MAX_TEXT) return text;
  const digest = createHash("sha256").update(text).digest("hex").slice(0, 16);
  return `${text.slice(0, KEPT)}… [${digest}] ${findCrash(text) ?? ""}`;
}

export function showValue(value) {
  return shorten(inspect(value, { depth: 8, breakLength: Infinity, maxArrayLength: 1000, maxStringLength: 10_000 }));
}

function originalError(error) {
  const cause = error?.cause;
  return cause !== null && typeof cause === "object" ? cause : error;
}

function describe(data, failed) {
  const error = failed ? data.details?.error : undefined;
  const original = originalError(error);
  const detail = original !== null && typeof original === "object" ? original : {};
  const hasExpected = "expected" in detail;
  const hasActual = "actual" in detail;
  return {
    file: data.file ?? null,
    name: data.name,
    ok: !failed,
    skipped: data.skip !== undefined && data.skip !== false,
    todo: data.todo !== undefined && data.todo !== false,
    failureType: error?.failureType ?? null,
    errorName: original?.name ?? null,
    errorCode: original?.code ?? null,
    message: typeof detail.message === "string" ? shorten(detail.message) : null,
    hasExpected,
    hasActual,
    expected: hasExpected ? showValue(detail.expected) : null,
    actual: hasActual ? showValue(detail.actual) : null,
  };
}

function worthReporting(line, data, isParent) {
  if (!line.ok && line.failureType !== "subtestsFailed") return true;
  if (isParent) return false;
  if (data.details?.type !== "suite") return true;
  return !line.ok || line.skipped || line.todo;
}

export default async function* exhibitReporter(source) {
  // Children finish before their parent, so a deeper level seen means "this is a parent".
  const finishedLevels = new Set();
  for await (const { type, data } of source) {
    if (type !== "test:pass" && type !== "test:fail") continue;
    const nesting = data.nesting ?? 0;
    const isParent = finishedLevels.delete(nesting + 1);
    finishedLevels.add(nesting);
    const line = describe(data, type === "test:fail");
    if (!worthReporting(line, data, isParent)) continue;
    const text = `${JSON.stringify(line)}\n`;
    // A file of its own, so nothing the parcel prints can pass for a report line.
    if (process.env.NC_REPORT_FILE) appendFileSync(process.env.NC_REPORT_FILE, text);
    else yield text;
  }
}
