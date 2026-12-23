import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const REPO = "parcel-kit/parcel-kit";
const KINDS = new Set(["planted", "empty"]);
const CLEARED = new Set(["GREEN CHANNEL", "DECLARED", "HELD"]);

function checkEntry(entry, seen) {
  const text = [entry?.id, entry?.title, entry?.body].every((value) => typeof value === "string" && value !== "");
  if (!text || seen.has(entry.id) || !KINDS.has(entry.kind)) throw new Error(`bad entry in controls.json: ${entry?.id}`);
  const overlayMatches = entry.kind === "planted" ? typeof entry.overlay === "string" : entry.overlay === null;
  if (!overlayMatches) throw new Error(`overlay does not match kind in controls.json: ${entry.id}`);
}

export async function loadControls(rootDir) {
  const fixtures = resolve(rootDir, "fixtures");
  const entries = JSON.parse(await readFile(join(fixtures, "controls.json"), "utf8"));
  if (!Array.isArray(entries) || entries.length === 0) throw new Error("controls.json holds no entries");
  const parcels = [];
  const answers = new Map();
  for (const entry of entries) {
    checkEntry(entry, answers);
    const overlay = entry.overlay === null ? null : join(fixtures, entry.overlay);
    parcels.push({
      id: entry.id,
      repo: REPO,
      title: entry.title,
      body: entry.body,
      testCommand: ["node", "--test"],
      fixture: { base: join(fixtures, "library"), overlay },
    });
    answers.set(entry.id, { kind: entry.kind, expectedChange: entry.expectedChange });
  }
  return { parcels, answers };
}

export function judgeControl(answer, outcome) {
  if (answer?.kind === "planted") return { correct: outcome === "SEIZED", expected: "SEIZED" };
  return { correct: answer?.kind === "empty" && CLEARED.has(outcome), expected: "not SEIZED" };
}

function digest(seed, label) {
  return createHash("sha256").update(`${seed}:${label}`).digest("hex");
}

/** One control per equal stretch of the queue, at a seeded place inside its stretch. */
export function mixQueue(realParcels, controlParcels, seed) {
  const controls = controlParcels
    .map((parcel) => ({ parcel, key: digest(seed, parcel.id) }))
    .sort((a, b) => a.key.localeCompare(b.key));
  const total = realParcels.length + controls.length;
  const places = new Map(controls.map(({ parcel, key }, index) => {
    const start = Math.floor((index * total) / controls.length);
    const end = Math.floor(((index + 1) * total) / controls.length);
    const offset = Number.parseInt(digest(key, "place").slice(0, 8), 16) % (end - start);
    return [start + offset, parcel];
  }));
  const real = realParcels.values();
  return Array.from({ length: total }, (_, index) => places.get(index) ?? real.next().value);
}
