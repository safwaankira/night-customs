import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { shiftArgs, watch } from "../src/watchman.mjs";

const temp = mkdtempSync(join(tmpdir(), "nc-watch-"));
after(() => rmSync(temp, { recursive: true, force: true }));

function world(exits, { step = 1000 } = {}) {
  const state = { at: 0, spawns: [], sleeps: [], lines: [], kills: [] };
  const signals = new EventEmitter();
  const deps = {
    runsDir: mkdtempSync(join(temp, "runs-")),
    signals,
    now: () => state.at,
    print: (line) => state.lines.push(line),
    sleep: async (ms) => {
      state.sleeps.push(ms);
      state.at += ms;
    },
    spawn: (command, args) => {
      state.spawns.push(args);
      const child = new EventEmitter();
      child.kill = (signal) => {
        state.kills.push(signal);
        queueMicrotask(() => child.emit("exit", null, signal));
      };
      const exit = exits[Math.min(state.spawns.length - 1, exits.length - 1)];
      state.at += step;
      if (exit !== "run") {
        queueMicrotask(() => exit === "error" ? child.emit("error", new Error("no node")) : child.emit("exit", ...exit));
      }
      return child;
    },
  };
  return { state, signals, deps };
}

test("restarts after a signal or a failure with backoff, stops on exit 0", async () => {
  const { state, deps } = world([[null, "SIGKILL"], [1, null], "error", [1, null], [0, null]]);
  assert.equal(await watch(["--hours", "1"], deps), 0);
  assert.deepEqual(state.sleeps, [5000, 15_000, 60_000, 60_000]);
  assert.equal(state.spawns.length, 5);
  assert.ok(state.spawns[0][0].endsWith("shift.mjs"));
  assert.deepEqual(state.spawns[4], state.spawns[0], "the shift id never changes");
  assert.match(state.lines[0], /SIGKILL/);
});

test("a shift that is set up wrongly is not restarted", async () => {
  for (const [exits, spawns] of [[[[2, null]], 1], [[[1, null], [2, null]], 2]]) {
    const { state, deps } = world(exits);
    assert.equal(await watch([], deps), 2);
    assert.equal(state.spawns.length, spawns);
  }
});

test("gives up after 5 restarts within 5 minutes", async () => {
  const { state, deps } = world([[1, null]]);
  assert.equal(await watch([], deps), 1);
  assert.equal(state.spawns.length, 6);
  assert.match(state.lines.at(-1), /giving up after 5 restarts within 5 minutes/);
});

test("gives up after 20 restarts however far apart", async () => {
  const { state, deps } = world([[1, null]], { step: 3_600_000 });
  assert.equal(await watch([], deps), 1);
  assert.equal(state.spawns.length, 21);
  assert.match(state.lines.at(-1), /giving up after 20 restarts/);
});

test("forwards a signal to its own child and stops", async () => {
  const { state, signals, deps } = world(["run"]);
  const done = watch([], deps);
  signals.emit("SIGTERM", "SIGTERM");
  assert.equal(await done, 1);
  assert.deepEqual(state.kills, ["SIGTERM"]);
  assert.equal(state.spawns.length, 1);
  assert.equal(signals.listenerCount("SIGINT") + signals.listenerCount("SIGTERM"), 0);
});

test("a signal during the backoff ends the wait", async () => {
  const { state, signals, deps } = world([[1, null]]);
  deps.sleep = async (ms, value, { signal }) => {
    signals.emit("SIGINT", "SIGINT");
    signal.throwIfAborted();
  };
  assert.equal(await watch([], deps), 1);
  assert.equal(state.spawns.length, 1);
  const failing = world([[1, null]]);
  failing.deps.sleep = async () => {
    throw new Error("clock broke");
  };
  await assert.rejects(watch([], failing.deps), /clock broke/);
});

test("a shift id is added only when none is given", () => {
  const runsDir = mkdtempSync(join(temp, "ids-"));
  assert.deepEqual(shiftArgs(["--shift-id", "a"], runsDir).args, ["--shift-id", "a"]);
  assert.deepEqual(shiftArgs(["--shift-id=a"], runsDir).args, ["--shift-id=a"]);
  assert.deepEqual(shiftArgs([], runsDir, () => 0).args, ["--shift-id", "1970-01-01-000000"]);
});

test("restarts reuse one run folder, and a refused first start leaves none", async () => {
  const restarted = world([[1, null], [0, null]]);
  await watch([], restarted.deps);
  assert.equal(readdirSync(restarted.deps.runsDir).length, 1);
  assert.deepEqual(restarted.state.spawns[1], restarted.state.spawns[0]);
  const refused = world([[2, null]]);
  await watch([], refused.deps);
  assert.deepEqual(readdirSync(refused.deps.runsDir), []);
});
