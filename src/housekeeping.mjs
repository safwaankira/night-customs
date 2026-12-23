// Disk upkeep for a long shift. Only paths it is given are touched, and symlinks are never followed.
import { lstat, readdir, rm, statfs as fsStatfs } from "node:fs/promises";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const REAL_FS = { lstat, readdir, rm };
const GB = 1024 ** 3;
const DEFAULT_CACHE_BYTES = 3 * GB;
const TRIMMED_CACHE_BYTES = GB;
const ROOM_BYTES = 5 * GB;
const FLOOR_BYTES = 3 * GB;
const PAUSE_MS = 5 * 60_000;
const STALE_MS = 3_600_000;
const TEMP_DIR = /^nc-(?:scales|ask|unplug)-/;
// Work folders a killed opencheck, unplug or inspectorcheck run leaves behind; the cache and publish-* stay out of this.
const WORK_DIR = /^(?:opencheck|unplug|inspectorcheck)-[A-Za-z0-9]{6}$/;

async function statOrNull(fs, path) {
  try {
    return await fs.lstat(path);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    throw error;
  }
}

const isRealDir = async (fs, path) => (await statOrNull(fs, path))?.isDirectory() === true;

/** Names inside a real directory; nothing for a missing one or a symlink. */
async function namesIn(fs, dir) {
  return (await isRealDir(fs, dir)) ? fs.readdir(dir) : [];
}

async function dirsIn(fs, dir) {
  const found = [];
  for (const name of await namesIn(fs, dir)) {
    if (await isRealDir(fs, join(dir, name))) found.push(name);
  }
  return found;
}

export async function freeBytes(path, { statfs = fsStatfs } = {}) {
  const stats = await statfs(path);
  const free = Number(stats.bavail) * Number(stats.bsize);
  if (!Number.isFinite(free)) throw new Error(`cannot tell the free space of ${path}`);
  return free;
}

/** Deletes the bulky copies of one parcel run; facts, exhibits and journals stay. */
export async function sweepRun(runDir, { fs = REAL_FS } = {}) {
  const targets = [];
  for (const name of await dirsIn(fs, runDir)) {
    if (name === "work") targets.push(join(runDir, name));
    if (name.startsWith("inspect")) targets.push(join(runDir, name, "base"), join(runDir, name, "head"));
  }
  const removed = [];
  for (const target of targets) {
    if (!(await isRealDir(fs, target))) continue;
    await fs.rm(target, { recursive: true, force: true });
    removed.push(target);
  }
  return removed;
}

async function sweepShift(fs, shiftDir, keepUnstamped, result) {
  const parcels = join(shiftDir, "parcels");
  if (!(await isRealDir(fs, shiftDir))) return;
  for (const name of await dirsIn(fs, parcels)) {
    const runDir = join(parcels, name);
    try {
      // Without a stamp the parcel is still to be finished, and may need its copies.
      if (keepUnstamped && !(await statOrNull(fs, join(runDir, "facts", "stamp.json")))) continue;
      result.removed.push(...(await sweepRun(runDir, { fs })));
    } catch (error) {
      result.failed.push({ path: runDir, reason: error.message });
    }
  }
}

/** Removes real folders in `dir` whose whole name matches `pattern` and that have not changed for STALE_MS. */
async function sweepStale(fs, dir, pattern, time, result) {
  for (const name of await namesIn(fs, dir)) {
    if (!pattern.test(name)) continue;
    const path = join(dir, name);
    try {
      const stat = await statOrNull(fs, path);
      if (!stat?.isDirectory() || !(time - stat.mtimeMs > STALE_MS)) continue;
      await fs.rm(path, { recursive: true, force: true });
      result.removed.push(path);
    } catch (error) {
      result.failed.push({ path, reason: error.message });
    }
  }
}

/** At start: clears what earlier shifts left. `keepUnstamped` is the id or folder of a shift being resumed; `workDir` also gets its killed-run folders cleared. */
export async function sweepLeftovers({ shiftsDir, tmpDir, workDir, now = Date.now, keepUnstamped, fs = REAL_FS }) {
  const result = { removed: [], failed: [] };
  const kept = keepUnstamped ? basename(keepUnstamped) : null;
  const time = Number(now());
  for (const shift of await namesIn(fs, shiftsDir)) {
    await sweepShift(fs, join(shiftsDir, shift), shift === kept, result);
  }
  await sweepStale(fs, tmpDir, TEMP_DIR, time, result);
  if (workDir) await sweepStale(fs, workDir, WORK_DIR, time, result);
  return result;
}

/** Clears the stale opencheck and unplug folders in `workDir`; the cache, publish-* folders, files and links stay. */
export async function sweepWork({ workDir, now = Date.now, fs = REAL_FS }) {
  const result = { removed: [], failed: [] };
  await sweepStale(fs, workDir, WORK_DIR, Number(now()), result);
  return result;
}

/** Size and latest change of a tree, counting a symlink as itself. */
async function measure(fs, path) {
  const stat = await statOrNull(fs, path);
  if (!stat) return { bytes: 0, mtimeMs: 0 };
  let { size: bytes, mtimeMs } = stat;
  if (stat.isDirectory()) {
    for (const name of await fs.readdir(path)) {
      const child = await measure(fs, join(path, name));
      bytes += child.bytes;
      mtimeMs = Math.max(mtimeMs, child.mtimeMs);
    }
  }
  return { bytes, mtimeMs };
}

async function cacheEntries(fs, cacheDir) {
  const entries = [];
  let loose = 0;
  for (const name of await namesIn(fs, cacheDir)) {
    const group = join(cacheDir, name);
    if (!(await isRealDir(fs, group))) {
      loose += (await measure(fs, group)).bytes;
      continue;
    }
    for (const child of await fs.readdir(group)) {
      const path = join(group, child);
      entries.push({ path, ...(await measure(fs, path)) });
    }
  }
  return { entries, loose };
}

/** When the cache is over `maxBytes`, drops the least recently used entries until under 80% of it. */
export async function pruneCache({ cacheDir, maxBytes = DEFAULT_CACHE_BYTES, fs = REAL_FS }) {
  if (!Number.isFinite(maxBytes) || maxBytes < 0) throw new TypeError("maxBytes must be a number of at least 0");
  const { entries, loose } = await cacheEntries(fs, cacheDir);
  const before = entries.reduce((sum, entry) => sum + entry.bytes, loose);
  const removed = [];
  let after = before;
  if (before > maxBytes) {
    for (const entry of entries.sort((a, b) => a.mtimeMs - b.mtimeMs)) {
      if (after < maxBytes * 0.8) break;
      await fs.rm(entry.path, { recursive: true, force: true });
      after -= entry.bytes;
      removed.push(entry.path);
    }
  }
  return { before, after, removed };
}

async function trim({ cacheDir, fs, log }, maxBytes) {
  if (!cacheDir) return;
  try {
    await pruneCache({ cacheDir, maxBytes, fs });
  } catch (error) {
    log(`disk: could not prune the cache: ${error.message}`);
  }
}

async function freeAfterPruning(path, options, statfs) {
  let free = await freeBytes(path, { statfs });
  for (const maxBytes of [TRIMMED_CACHE_BYTES, 0]) {
    if (free >= ROOM_BYTES) break;
    await trim(options, maxBytes);
    free = await freeBytes(path, { statfs });
  }
  return free;
}

const inGb = (bytes) => `${(bytes / GB).toFixed(1)} GB`;

/** "ok" once there is room to go on, "stop" when there will not be. */
export async function guardDisk({
  path, cacheDir, sleep = delay, log = console.log, deadline, now = Date.now, statfs = fsStatfs, fs = REAL_FS,
}) {
  try {
    let free = await freeAfterPruning(path, { cacheDir, fs, log }, statfs);
    while (free < ROOM_BYTES) {
      const left = Number(deadline) - Number(now());
      // A missing deadline gives NaN, which must end the wait rather than prolong it.
      if (free < FLOOR_BYTES || !(left > 0)) {
        log(`disk: only ${inGb(free)} free, stopping`);
        return "stop";
      }
      log(`disk: only ${inGb(free)} free, pausing`);
      await sleep(Math.min(PAUSE_MS, left));
      free = await freeBytes(path, { statfs });
    }
    return "ok";
  } catch (error) {
    log(`disk: cannot check free space, stopping: ${error.message}`);
    return "stop";
  }
}
