// Prepares the manifest for the queue: entries the operator left out are dropped, and names and addresses are removed.

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { writeFileAtomic } from "./store.mjs";

const MANIFEST_FILE = fileURLToPath(new URL("../data/manifest.json", import.meta.url));
const EXCLUDED_FILE = fileURLToPath(new URL("../data/excluded.json", import.meta.url));
const SPECS_FILE = fileURLToPath(new URL("../data/local-server-specs.json", import.meta.url));

// The lookbehinds let a match start only at the head of a word, which also keeps the scan linear.
// A top level domain of letters keeps versions such as `core@7.1.0` out.
const ADDRESS = String.raw`[\w.+-]+(?:\[bot\])?@(?:[\w-]+\.)+[A-Za-z]{2,}`;
const BRACKETED_EMAIL = new RegExp(String.raw` ?<(?:mailto:)?${ADDRESS}>`, "g");
const EMAIL = new RegExp(String.raw` ?(?<![\w.+-])${ADDRESS}`, "g");
// `@scope/name` is a package, not a person, so a name followed by a path stays.
const MENTION = / ?(?<![\w./@-])@[A-Za-z0-9][A-Za-z0-9-]*(?:\[bot\])?(?![\w-]|\/[\w*.-])/g;

function strip(text) {
  return text.replaceAll(BRACKETED_EMAIL, "").replaceAll(EMAIL, "").replaceAll(MENTION, "");
}

function cleanEntry(entry) {
  if (typeof entry.title !== "string" || !Array.isArray(entry.aiEvidence)) {
    throw new TypeError(`entry ${entry.id} has no title text or no aiEvidence list`);
  }
  if (!entry.aiEvidence.every((line) => typeof line === "string")) {
    throw new TypeError(`entry ${entry.id} has aiEvidence that is not text`);
  }
  const { envWrapper, ...kept } = entry;
  kept.title = strip(entry.title);
  // A missing body stays missing: the manifest loader decides what that means.
  if (typeof entry.body === "string") kept.body = strip(entry.body);
  else if (entry.body !== undefined && entry.body !== null) throw new TypeError(`entry ${entry.id} has a body that is not text`);
  kept.aiEvidence = entry.aiEvidence.map(strip);
  return kept;
}

function excludedIds(excluded) {
  if (!Array.isArray(excluded) || !excluded.every((item) => typeof item?.id === "string" && item.id !== "")) {
    throw new TypeError("the excluded list is not an array of { id, reason }");
  }
  return new Set(excluded.map((item) => item.id));
}

const isText = (value) => typeof value === "string" && value.trim() !== "";

/** Specs that need a local server, by repo. Keys starting with "_" are remarks for people. */
function localServerRules(specs) {
  if (specs === null || typeof specs !== "object" || Array.isArray(specs)) {
    throw new TypeError("the local server specs are not an object keyed by repo");
  }
  const rules = Object.entries(specs).filter(([repo]) => !repo.startsWith("_"));
  for (const [repo, rule] of rules) {
    if (!isText(rule?.exclude) || !isText(rule.reason)) throw new TypeError(`the rule for ${repo} has no exclude or no reason`);
  }
  return new Map(rules);
}

function withoutServerSpec(entry, rule) {
  if (!rule) return entry;
  const name = entry.testCommand === undefined ? "test" : "testCommand";
  const command = entry[name];
  if (!isText(command)) throw new TypeError(`entry ${entry.id} has no test command text to exclude a spec from`);
  if (!` ${command} `.includes(` ${rule.exclude} `)) entry[name] = `${command} ${rule.exclude}`;
  const notes = entry.notes ?? "";
  if (!notes.includes(rule.reason)) entry.notes = [notes, rule.reason].filter(Boolean).join(" ");
  return entry;
}

export function curate(entries, excluded, specs) {
  if (!Array.isArray(entries) || !entries.every((entry) => typeof entry?.id === "string")) {
    throw new TypeError("the input is not an array of entries with an id");
  }
  const dropped = excludedIds(excluded);
  const rules = localServerRules(specs ?? Object.create(null));
  return entries.filter((entry) => !dropped.has(entry.id)).map((entry) => withoutServerSpec(cleanEntry(entry), rules.get(entry.repo)));
}

const readJson = async (file, read) => JSON.parse(await read(file, "utf8"));

export async function main(argv, options) {
  const { read = readFile, write = writeFileAtomic, log = console.log } = options ?? {};
  const { excludedFile = EXCLUDED_FILE, specsFile = SPECS_FILE } = options ?? {};
  const { manifestFile = MANIFEST_FILE, input = () => text(process.stdin) } = options ?? {};
  if (argv.length > 0) {
    log("usage: npm run curate < list.json");
    return 2;
  }
  try {
    const entries = JSON.parse(await input());
    // An empty list would wipe the manifest.
    if (entries?.length === 0) throw new TypeError("the input list is empty");
    const excluded = await readJson(excludedFile, read);
    const kept = curate(entries, excluded, await readJson(specsFile, read));
    write(manifestFile, `${JSON.stringify(kept, null, 2)}\n`);
    const present = new Set(entries.map((entry) => entry.id));
    for (const { id } of excluded.filter((item) => !present.has(item.id))) log(`excluded id not in the input: ${id}`);
    log(`${entries.length} entries read, ${entries.length - kept.length} excluded, ${kept.length} written`);
    return 0;
  } catch (error) {
    log(`curate failed: ${error.message}`);
    return 1;
  }
}

if (import.meta.main ?? process.argv[1] === resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = await main(process.argv.slice(2));
}
