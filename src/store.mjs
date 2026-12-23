import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

function syncPath(path) {
  const fd = openSync(path, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function writeSynced(path, text, flag) {
  const fd = openSync(path, flag);
  try {
    writeFileSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function writeFileAtomic(path, text) {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true });
  const temp = `${path}.tmp`;
  writeSynced(temp, text, "w");
  renameSync(temp, path);
  syncPath(dir);
}

function readIfPresent(path) {
  try {
    return readFileSync(path);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

const checkpointPath = (dir) => join(dir, "checkpoint.json");

export function saveCheckpoint(dir, record) {
  const text = JSON.stringify(record);
  if (text === undefined) throw new TypeError("checkpoint record cannot be written as JSON");
  writeFileAtomic(checkpointPath(dir), text);
}

export function loadCheckpoint(dir) {
  const path = checkpointPath(dir);
  const bytes = readIfPresent(path);
  if (bytes === null) return null;
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    throw new Error(`damaged checkpoint ${path}: ${error.message}`, { cause: error });
  }
}

function parseObject(text) {
  try {
    const value = JSON.parse(text);
    return value !== null && typeof value === "object" ? value : undefined;
  } catch {
    return undefined;
  }
}

// A kill during a write can only damage the bytes after the last newline, so only those
// count as torn. A damaged complete line stays in `values` as undefined: that is corruption.
export function readJsonLines(file) {
  const bytes = readIfPresent(file);
  if (bytes === null) return { exists: false, values: [], end: 0, torn: false, unterminated: false };
  const end = bytes.lastIndexOf("\n") + 1;
  const values = bytes.toString("utf8", 0, end).split("\n").slice(0, -1).map(parseObject);
  const tailText = bytes.toString("utf8", end);
  const tail = parseObject(tailText);
  if (tail !== undefined) values.push(tail);
  return {
    exists: true,
    values,
    end,
    torn: tailText !== "" && tail === undefined,
    unterminated: tail !== undefined,
  };
}

// Leaves the file ending on a line boundary so that the next append starts on a fresh line.
export function repairTail(file, { end, torn, unterminated }) {
  if (torn) {
    truncateSync(file, end);
    syncPath(file);
  }
  if (unterminated) writeSynced(file, "\n", "a");
}

export function appendJsonLine(file, value) {
  const dir = dirname(file);
  mkdirSync(dir, { recursive: true });
  const isNew = !existsSync(file);
  writeSynced(file, `${JSON.stringify(value)}\n`, "a");
  if (isNew) syncPath(dir);
}

export function createJournal(file, { now = () => new Date() } = {}) {
  const requireIntact = (log) => {
    if (log.values.includes(undefined)) throw new Error(`damaged journal ${file}`);
    return log;
  };
  const entries = () => requireIntact(readJsonLines(file)).values;
  const append = (key, state, extra) => {
    repairTail(file, requireIntact(readJsonLines(file)));
    appendJsonLine(file, { key, state, at: now().toISOString(), ...extra });
  };

  // The result goes through JSON so a first run and a reuse hand back the same value.
  const finish = (key, result, reused) => {
    const text = JSON.stringify(result);
    const stored = text === undefined ? undefined : JSON.parse(text);
    append(key, "finished", { result: stored });
    return { result: stored, reused };
  };

  async function once(key, fn, { reconcile } = {}) {
    const mine = entries().filter((entry) => entry.key === key);
    const done = mine.find((entry) => entry.state === "finished");
    if (done) return { result: done.result, reused: true };
    if (reconcile && mine.some((entry) => entry.state === "started")) {
      const found = await reconcile();
      if (found !== undefined) return finish(key, found, true);
    }
    append(key, "started");
    let result;
    try {
      result = await fn();
    } catch (error) {
      append(key, "failed", { error: String(error?.message ?? error) });
      throw error;
    }
    return finish(key, result, false);
  }

  return { once, entries };
}
