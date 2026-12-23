// Run before the night: can one parcel of every repo still be opened under the sandbox? No model is called.
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs as parseArgv } from "node:util";
import { freeBytes, sweepWork } from "./housekeeping.mjs";
import { loadManifest } from "./manifest.mjs";
import { canConfine as sandboxAvailable } from "./process.mjs";
import { scrub } from "./scrub.mjs";
import { unpackParcel } from "./workcopy.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const ROOM_BYTES = 5 * 1024 ** 3;

function firstPerRepo(parcels) {
  const first = new Map();
  for (const parcel of parcels) {
    if (!first.has(parcel.repo)) first.set(parcel.repo, parcel);
  }
  return [...first.values()];
}

/** Reads `--only <repo or parcel id>`; anything else on the command line is refused. */
export function parseArgs(argv) {
  const { values } = parseArgv({ args: argv, options: { only: { type: "string" } }, strict: true });
  return { only: values.only ?? null };
}

/** A parcel id picks that parcel; a repo, full or by its last part, picks its first parcel. */
export function chooseParcels(parcels, only) {
  if (only === null) return firstPerRepo(parcels);
  const byId = parcels.filter((parcel) => parcel.id === only);
  if (byId.length > 0) return byId;
  return firstPerRepo(parcels.filter((parcel) => parcel.repo === only || parcel.repo?.endsWith(`/${only}`)));
}

const suitePassed = (result) => result.ok === true && result.base?.ok === true && result.head?.ok === true;

/** The step that decided: the failed one, or else the last one that ran. */
function lastStep(result) {
  return result.failure ?? result.head ?? result.base ?? { step: "none", code: null, timedOut: false };
}

function report(parcel, result, seconds) {
  const passed = suitePassed(result);
  const { step, code, timedOut, tail } = lastStep(result);
  const exit = timedOut ? "timed out" : (code ?? "none");
  const head = `${passed ? "PASS" : "FAIL"} ${parcel.repo} ${parcel.id} step=${step} exit=${exit} ${seconds.toFixed(1)}s`;
  if (passed) return [head];
  const said = tail || scrub(result.error ?? result.reason ?? "no output");
  return [head, ...said.split("\n").map((line) => `    ${line}`)];
}

async function openOne(parcel, deps) {
  const { workDir, unpack, canConfine, now, print } = deps;
  const started = now();
  const dir = await mkdtemp(join(workDir, "opencheck-"));
  let result;
  try {
    result = await unpack(parcel, dir, { requireConfinement: true, canConfine });
  } catch (error) {
    result = { ok: false, error: error.message };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  for (const line of report(parcel, result, (now() - started) / 1000)) print(line);
  return suitePassed(result);
}

async function checkAll(parcels, deps) {
  const { workDir, free, print } = deps;
  let failed = 0;
  for (const parcel of parcels) {
    if ((await free(workDir)) < ROOM_BYTES) {
      print(`opencheck stopped: less than 5 GB is free, ${parcel.repo} and any after it were not checked`);
      return 1;
    }
    if (!(await openOne(parcel, deps))) failed += 1;
  }
  return failed > 0 ? 1 : 0;
}

/** A failed clear only prints a line: the parcels can still be checked. */
async function clearOldWork(sweep, workDir, print) {
  try {
    const { failed } = await sweep({ workDir });
    for (const { path, reason } of failed) print(`opencheck could not clear ${path}: ${reason}`);
  } catch (error) {
    print(`opencheck could not clear old work folders: ${scrub(error.message)}`);
  }
}

export async function main(options) {
  const {
    root = ROOT, load = loadManifest, unpack = unpackParcel, canConfine = sandboxAvailable, free = freeBytes, sweep = sweepWork,
    now = () => performance.now(), print = console.log, argv = [],
  } = options ?? {};
  if (!canConfine()) {
    print("opencheck stopped: the OS sandbox is not available, so no third-party code was run");
    return 1;
  }
  try {
    const { only } = parseArgs(argv);
    const { parcels, rejected } = await load(resolve(root, "data", "manifest.json"));
    for (const { id, reason } of rejected) print(`FAIL manifest entry ${id ?? "without an id"}: ${reason}`);
    if (parcels.length === 0) {
      print("opencheck stopped: the manifest has no usable parcel");
      return 1;
    }
    const selected = chooseParcels(parcels, only);
    if (selected.length === 0) {
      print(`opencheck stopped: no parcel in the manifest matches --only ${only}`);
      return 1;
    }
    const workDir = resolve(root, "work");
    await mkdir(workDir, { recursive: true });
    await clearOldWork(sweep, workDir, print);
    const code = await checkAll(selected, { workDir, unpack, canConfine, free, now, print });
    return rejected.length > 0 ? 1 : code;
  } catch (error) {
    print(`opencheck failed: ${scrub(error.message)}`);
    return 1;
  }
}

if (import.meta.main ?? process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await main({ argv: process.argv.slice(2) });
}
