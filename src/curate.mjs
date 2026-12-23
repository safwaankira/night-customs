// Prepares the manifest for the queue: entries the operator left out are dropped, and names and addresses are removed.

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { writeFileAtomic } from "./store.mjs";

const EXCLUDED_FILE = fileURLToPath(new URL("../data/excluded.json", import.meta.url));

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

export function curate(entries, excluded) {
  if (!Array.isArray(entries) || !entries.every((entry) => typeof entry?.id === "string")) {
    throw new TypeError("the input is not an array of entries with an id");
  }
  const dropped = excludedIds(excluded);
  return entries.filter((entry) => !dropped.has(entry.id)).map(cleanEntry);
}

const readJson = async (file, read) => JSON.parse(await read(file, "utf8"));

export async function main(argv, { read = readFile, write = writeFileAtomic, log = console.log, excludedFile = EXCLUDED_FILE } = {}) {
  const [input, output] = argv;
  if (argv.length !== 2) {
    log("usage: node src/curate.mjs <input.json> <output.json>");
    return 2;
  }
  try {
    const entries = await readJson(input, read);
    const excluded = await readJson(excludedFile, read);
    const kept = curate(entries, excluded);
    write(output, `${JSON.stringify(kept, null, 2)}\n`);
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
