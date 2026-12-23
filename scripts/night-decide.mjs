// May the long shift start? Decided from exit codes and event logs of the trial, never from printed text.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readEvents, verifyEventLog } from "../src/eventlog.mjs";

const RUNS = fileURLToPath(new URL("../runs", import.meta.url));
const REQUIRED = ["git push", "preflight", "inspectorcheck", "shift pk-104", "shift marked-4359"];
const OPTIONAL = "opencheck es-toolkit";
const STAMPS = new Set(["parcel.stamped", "parcel.restamped"]);

const unscanned = (stamp) => stamp.outcome === "HELD" && stamp.reason === "x-ray: not-scanned";
const EXPECTED = {
  "pk-104": unscanned,
  "marked-4359": (stamp) => stamp.outcome === "GREEN CHANNEL" || stamp.outcome === "DECLARED" || unscanned(stamp),
};

function readCodes(file) {
  if (!existsSync(file)) return new Map();
  const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
  return new Map(lines.map((line) => line.split("\t")));
}

/** The last stamp of the newest run since `sinceMs` that worked on this parcel alone, or null. */
function lastStamp(runsDir, id, sinceMs) {
  const runs = [];
  for (const entry of readdirSync(runsDir, { withFileTypes: true })) {
    const file = join(runsDir, entry.name, "events.jsonl");
    if (!entry.isDirectory() || !existsSync(file)) continue;
    const events = readEvents(file);
    const at = Date.parse(events.find((event) => event.type === "shift.started")?.at);
    const ids = new Set(events.filter((event) => event.type === "parcel.started").map((event) => event.data.id));
    if (at >= sinceMs && ids.size === 1 && ids.has(id)) runs.push({ at, events, intact: verifyEventLog(file).ok === true });
  }
  const newest = runs.sort((a, b) => b.at - a.at)[0];
  if (!newest?.intact) return null;
  return newest.events.findLast((event) => STAMPS.has(event.type))?.data ?? null;
}

export function decide({ runsDir = RUNS, sinceMs }) {
  if (!Number.isFinite(sinceMs)) return { start: false, reasons: ["the start time of the trial is unknown"], warnings: [] };
  const codes = readCodes(join(runsDir, "trial3-results.tsv"));
  const reasons = REQUIRED.filter((name) => codes.get(name) !== "0")
    .map((name) => (codes.has(name) ? `${name} ended with exit ${codes.get(name)}` : `${name} did not run`));
  for (const [id, fits] of Object.entries(EXPECTED)) {
    const stamp = lastStamp(runsDir, id, sinceMs);
    if (!stamp) reasons.push(`${id} has no finished, intact run in this trial`);
    else if (!fits(stamp)) reasons.push(`${id} ended ${stamp.outcome}: ${stamp.reason}`);
  }
  const warnings = codes.get(OPTIONAL) === "0" ? [] : [`es-toolkit did not open, so its parcels will be HELD (exit ${codes.get(OPTIONAL) ?? "none"})`];
  return { start: reasons.length === 0, reasons, warnings };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let verdict;
  try {
    verdict = decide({ sinceMs: Number(process.argv[2]) * 1000 });
  } catch (error) {
    verdict = { start: false, reasons: [`the results could not be read: ${error.message}`], warnings: [] };
  }
  for (const line of verdict.warnings) console.log(`WARN  ${line}`);
  for (const line of verdict.reasons) console.log(`FAIL  ${line}`);
  process.exitCode = verdict.start ? 0 : 1;
}
