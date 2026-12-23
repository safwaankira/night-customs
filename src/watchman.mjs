// Starts the shift and starts it again if it dies. It only ever signals the child it started.
import { spawn as spawnChild } from "node:child_process";
import { rmdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { newRunFolder } from "./shift.mjs";

const RUNS = fileURLToPath(new URL("../runs", import.meta.url));
const SHIFT = fileURLToPath(new URL("shift.mjs", import.meta.url));
const BACKOFF_MS = [5000, 15_000, 60_000];
const MAX_RESTARTS = 20;
const BURST = 5;
const BURST_WINDOW_MS = 5 * 60_000;
const SIGNALS = ["SIGINT", "SIGTERM"];

/** `made` is the id of the run folder made here, or null when the caller named one. */
export function shiftArgs(argv, runsDir = RUNS, now = Date.now) {
  const named = argv.some((arg) => arg === "--shift-id" || arg.startsWith("--shift-id="));
  if (named) return { args: [...argv], made: null };
  const made = newRunFolder(runsDir, now);
  return { args: [...argv, "--shift-id", made], made };
}

// rmdir only takes an empty folder, so a shift that wrote anything is kept.
function dropEmpty(dir) {
  try {
    rmdirSync(dir);
  } catch (error) {
    if (error.code !== "ENOTEMPTY") throw error;
  }
}

const exitOf = (child) => new Promise((resolve) => {
  child.once("error", (error) => resolve({ code: null, signal: null, error: error.message }));
  child.once("exit", (code, signal) => resolve({ code, signal }));
});

function giveUpReason(restarts, now) {
  if (restarts.length >= MAX_RESTARTS) return `${MAX_RESTARTS} restarts`;
  const recent = restarts.filter((at) => now - at < BURST_WINDOW_MS);
  return recent.length >= BURST ? `${BURST} restarts within 5 minutes` : null;
}

async function pause(sleep, ms, signal) {
  try {
    await sleep(ms, undefined, { signal });
  } catch (error) {
    if (!signal.aborted) throw error;
  }
}

async function guard({ start, sleep, now, print, stop, refused }) {
  const restarts = [];
  while (!stop.signal.aborted) {
    const { code, signal, error } = await start();
    // 2 means set up wrongly, which another go cannot mend.
    if (code === 2 && restarts.length === 0) refused();
    if (code === 0 || code === 2) return code;
    if (stop.signal.aborted) break;
    const reason = giveUpReason(restarts, now());
    if (reason) {
      print(`watchman: giving up after ${reason}`);
      return 1;
    }
    const recent = restarts.filter((at) => now() - at < BURST_WINDOW_MS).length;
    const wait = BACKOFF_MS[Math.min(recent, BACKOFF_MS.length - 1)];
    print(`watchman: the shift died (${error ?? signal ?? `exit ${code}`}), restarting in ${wait / 1000} s`);
    await pause(sleep, wait, stop.signal);
    restarts.push(now());
  }
  print("watchman: stopped on request");
  return 1;
}

export async function watch(argv, {
  spawn = spawnChild, sleep = delay, now = Date.now, print = console.log, signals = process, runsDir = RUNS,
} = {}) {
  const { args: flags, made } = shiftArgs(argv, runsDir, now);
  const args = [SHIFT, ...flags];
  const refused = () => {
    if (made) dropEmpty(join(runsDir, made));
  };
  const stop = new AbortController();
  let child;
  const forward = (signal) => {
    stop.abort();
    child?.kill(signal);
  };
  const start = () => {
    child = spawn(process.execPath, args, { stdio: "inherit" });
    return exitOf(child);
  };
  for (const signal of SIGNALS) signals.on(signal, forward);
  try {
    return await guard({ start, sleep, now, print, stop, refused });
  } finally {
    for (const signal of SIGNALS) signals.off(signal, forward);
  }
}

export const main = watch;

if (import.meta.main ?? process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await watch(process.argv.slice(2));
}
