// The manifest is outside input: an entry is taken whole or turned away with a reason.

import { readFile } from "node:fs/promises";

const ID = /^[a-z0-9][a-z0-9-]{0,80}$/;
const REPO = /^[\w.-]+\/[\w.-]+$/;
const SHA = /^[0-9a-f]{40}$/i;
const PULL_URL = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)$/;
const COPIED = [
  "id", "repo", "prNumber", "url", "title", "baseSha", "headSha", "aiEvidence",
  "licence", "singleFileTest", "packageManager", "nodeVersion", "notes",
];

const commandOf = (entry, name) => entry[`${name}Command`] ?? entry[name];

function isCommand(value) {
  if (typeof value === "string") return value.trim() !== "";
  return Array.isArray(value) && value.length > 0 && value.every((word) => typeof word === "string" && word !== "");
}

const isRepo = (repo) => typeof repo === "string" && REPO.test(repo) && !repo.split("/").some((part) => /^\.+$/.test(part));
const isSha = (sha) => typeof sha === "string" && SHA.test(sha);
// The url may name a different repo from `repo`: GitHub repositories get renamed.
function isPullUrl({ url, prNumber }) {
  const [, owner, name, number] = PULL_URL.exec(typeof url === "string" ? url : "") ?? [];
  return Number.isInteger(prNumber) && prNumber > 0 && number === String(prNumber) && isRepo(`${owner}/${name}`);
}

const RULES = [
  [(entry) => typeof entry.id === "string" && entry.id !== "", "the id is missing"],
  [(entry) => ID.test(entry.id), "the id is not lower-case letters, digits and hyphens, at most 81 long"],
  [(entry, seen) => !seen.has(entry.id), "the id is a duplicate"],
  [(entry) => isRepo(entry.repo), "repo is not owner/name"],
  [(entry) => isSha(entry.baseSha), "baseSha is not 40 hex characters"],
  [(entry) => isSha(entry.headSha), "headSha is not 40 hex characters"],
  [(entry) => typeof entry.title === "string", "the title is not text"],
  [(entry) => entry.body === null || typeof entry.body === "string", "the body is neither text nor null"],
  [(entry) => Array.isArray(entry.aiEvidence) && entry.aiEvidence.length > 0, "there is no AI evidence"],
  [isPullUrl, "the url is not a GitHub pull request with this PR number"],
  [(entry) => isCommand(commandOf(entry, "test")), "the test command is missing"],
];

function toParcel(entry) {
  const parcel = Object.fromEntries(COPIED.filter((key) => entry[key] !== undefined).map((key) => [key, entry[key]]));
  parcel.body = entry.body ?? "";
  for (const name of ["install", "build", "test"]) {
    const command = commandOf(entry, name);
    if (command !== undefined && command !== null) parcel[`${name}Command`] = command;
  }
  const files = Array.isArray(entry.changedSourceFiles) ? entry.changedSourceFiles : [];
  parcel.changedSourceFiles = files.filter((file) => typeof file === "string");
  return parcel;
}

function problemWith(entry, seen) {
  if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return "the entry is not an object";
  return RULES.find(([holds]) => !holds(entry, seen))?.[1] ?? null;
}

export async function loadManifest(file) {
  const entries = JSON.parse(await readFile(file, "utf8"));
  if (!Array.isArray(entries)) throw new TypeError("the manifest is not a JSON array");
  const parcels = [];
  const rejected = [];
  const seen = new Set();
  for (const entry of entries) {
    const reason = problemWith(entry, seen);
    if (reason) rejected.push({ id: typeof entry?.id === "string" ? entry.id : null, reason });
    else parcels.push(toParcel(entry));
    // A rejected entry still claims its id, so a later twin cannot slip in under it.
    if (typeof entry?.id === "string") seen.add(entry.id);
  }
  return { parcels, rejected };
}
