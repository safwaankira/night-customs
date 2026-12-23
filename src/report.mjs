import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readEvents, verifyEventLog } from "./eventlog.mjs";
import { pickFolder } from "./paths.mjs";
import { renderHtml } from "./report-html.mjs";
import { renderMarkdown } from "./report-md.mjs";
import { buildReportModel } from "./report-model.mjs";
import { readJsonLines, writeFileAtomic } from "./store.mjs";

const RUNS = fileURLToPath(new URL("../runs", import.meta.url));

// A damaged log still gets a report: the readable lines, with the broken chain on show.
function loadEvents(file, chain) {
  try {
    return readEvents(file);
  } catch (error) {
    if (chain.ok) throw error;
    return readJsonLines(file).values.filter(Boolean);
  }
}

export function renderShift(shiftDir) {
  const file = join(shiftDir, "events.jsonl");
  if (!existsSync(file)) throw new Error(`no event log at ${file}`);
  const chain = verifyEventLog(file);
  const model = buildReportModel(loadEvents(file, chain), chain);
  const paths = { html: join(shiftDir, "report.html"), md: join(shiftDir, "report.md") };
  writeFileAtomic(paths.html, renderHtml(model));
  writeFileAtomic(paths.md, renderMarkdown(model));
  return paths;
}

// Age comes from the event log, because writing a report touches the folder itself.
function age(dir) {
  return statSync(join(dir, "events.jsonl")).mtimeMs;
}

export function newestShiftDir(runsDir = RUNS) {
  const dirs = existsSync(runsDir)
    ? readdirSync(runsDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => join(runsDir, entry.name))
        .filter((dir) => existsSync(join(dir, "events.jsonl")))
    : [];
  if (dirs.length === 0) throw new Error(`no shift folders in ${runsDir}`);
  return dirs.map((dir) => ({ dir, at: age(dir) })).sort((a, b) => b.at - a.at)[0].dir;
}

function namedShiftDir(runsDir, wanted) {
  const name = pickFolder(runsDir, wanted);
  if (name === null) throw new Error("no such run folder in runs/");
  return join(runsDir, name);
}

export function main(args, { runsDir = RUNS, print = console.log, fail = console.error } = {}) {
  try {
    const paths = renderShift(args[0] === undefined ? newestShiftDir(runsDir) : namedShiftDir(runsDir, args[0]));
    print(`${paths.html}\n${paths.md}`);
    return 0;
  } catch (error) {
    fail(`report failed: ${error.message}`);
    return 1;
  }
}

if (import.meta.main ?? process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
