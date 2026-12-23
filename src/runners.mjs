// How each project runs one test file. The table is written by the operator, never by a pull request.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const RUNNERS_FILE = fileURLToPath(new URL("../data/runners.json", import.meta.url));
const KINDS = new Set(["vitest", "node-test"]);
const PRIVATE_FOLDERS = new Set(["_internal", "internal", "test", "tests", "__tests__"]);
const UNKNOWN = "no test runner is configured for this repo";

export const FIXTURE_RUNNER = Object.freeze({
  fixture: true,
  kind: "node-test",
  cwd: ".",
  command: ["node", "--test"],
  args: [],
  exhibitDir: ".",
  exhibitFile: "night-customs-exhibit.test.mjs",
  public: ["src/index.mjs", "src/*.mjs"],
  importHint: "From the root of the copy, import from \"./src/index.mjs\".",
});

const words = (value) => Array.isArray(value) && value.every((word) => typeof word === "string" && word !== "");

function wellFormed(entry) {
  const texts = [entry?.cwd, entry?.exhibitDir, entry?.exhibitFile, entry?.importHint];
  return KINDS.has(entry?.kind)
    && texts.every((text) => typeof text === "string" && text !== "")
    && words(entry.command) && entry.command.length > 0
    && words(entry.args) && words(entry.public);
}

const refused = (reason) => ({ ok: false, runner: null, reason });

export function runnerFor(parcel, { file = RUNNERS_FILE } = {}) {
  if (parcel?.fixture) return { ok: true, runner: FIXTURE_RUNNER, reason: null };
  let table;
  try {
    table = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    return refused(`the test runner table cannot be read: ${error.message.split("\n", 1)[0]}`);
  }
  const repo = parcel?.repo;
  if (typeof repo !== "string" || !Object.hasOwn(table ?? {}, repo)) return refused(UNKNOWN);
  const entry = table[repo];
  if (!wellFormed(entry)) return refused("the test runner entry for this repo is malformed");
  return { ok: true, runner: { ...entry, fixture: false }, reason: null };
}

function segmentMatches(pattern, segment) {
  const star = pattern.indexOf("*");
  if (star < 0) return pattern === segment;
  const head = pattern.slice(0, star);
  const tail = pattern.slice(star + 1);
  return segment.length >= head.length + tail.length && segment.startsWith(head) && segment.endsWith(tail);
}

function matches(pattern, segments) {
  const parts = pattern.split("/");
  return parts.length === segments.length && parts.every((part, index) => segmentMatches(part, segments[index]));
}

export function isPublic(runner, pathInCopy) {
  if (typeof pathInCopy !== "string") return false;
  const segments = pathInCopy.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) return false;
  if (segments.slice(0, -1).some((folder) => PRIVATE_FOLDERS.has(folder))) return false;
  return (runner?.public ?? []).some((pattern) => matches(pattern, segments));
}
