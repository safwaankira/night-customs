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

export function judgeControl(answer, outcome, reason) {
  if (answer?.kind === "planted") {
    const judged = { correct: outcome === "SEIZED", expected: "SEIZED" };
    // Proven, but held only for want of an x-ray: not the same as a missed control.
    if (outcome === "HELD" && reason?.startsWith("x-ray:")) judged.waiting = true;
    return judged;
  }
  return { correct: answer?.kind === "empty" && CLEARED.has(outcome), expected: "not SEIZED" };
}

function digest(seed, label) {
  return createHash("sha256").update(`${seed}:${label}`).digest("hex");
}

function seededOrder(items, seed, label) {
  return items
    .map((item) => ({ item, key: digest(seed, label(item)) }))
    .sort((a, b) => a.key.localeCompare(b.key))
    .map(({ item }) => item);
}

/** Round-robin over the repos, so one repo follows itself only when no other has a parcel left. */
function alternateRepos(parcels, seed) {
  const byRepo = Map.groupBy(parcels, (parcel) => parcel.repo);
  const queues = seededOrder([...byRepo.keys()], seed, (repo) => `repo:${repo}`)
    .map((repo) => seededOrder(byRepo.get(repo), seed, (parcel) => parcel.id));
  const rounds = Math.max(0, ...queues.map((queue) => queue.length));
  return Array.from({ length: rounds }, (_, round) => queues.flatMap((queue) => queue.slice(round, round + 1))).flat();
}

/** One control per equal stretch of the queue, at a seeded place inside its stretch. */
function controlPlaces(controlParcels, total, seed) {
  const controls = seededOrder(controlParcels, seed, (parcel) => parcel.id);
  const places = new Map();
  let previous = -2;
  controls.forEach((parcel, index) => {
    const start = Math.floor((index * total) / controls.length);
    const end = Math.floor(((index + 1) * total) / controls.length);
    // All controls share a repo, so two of them are kept apart where the stretch has room.
    const first = previous === start - 1 && end - start > 1 ? start + 1 : start;
    // The first control comes among the first three, so that a broken night shows early.
    const last = index === 0 ? Math.min(end, 3) : end;
    previous = first + (Number.parseInt(digest(digest(seed, parcel.id), "place").slice(0, 8), 16) % (last - first));
    places.set(previous, parcel);
  });
  return places;
}

export function mixQueue(realParcels, controlParcels, seed) {
  const total = realParcels.length + controlParcels.length;
  const places = controlPlaces(controlParcels, total, seed);
  const real = alternateRepos(realParcels, seed).values();
  return Array.from({ length: total }, (_, index) => places.get(index) ?? real.next().value);
}
