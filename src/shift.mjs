// Entry point of a shift: flags in, live officers built, the loop run.
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createBudget } from "./budget.mjs";
import { readEvents } from "./eventlog.mjs";
import { createLiveOfficers } from "./officers.mjs";
import { openParcelMemory } from "./parcel-memory.mjs";
import { insideFolder } from "./paths.mjs";
import { canConfine, runProcess } from "./process.mjs";
import { createPublisher } from "./publish.mjs";
import { runShift } from "./shift-loop.mjs";
import { createJournal } from "./store.mjs";
import { createTirion, sandboxMode } from "./tirion.mjs";
import { createXrayReader } from "./xray.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const REPO_SLUG = "safwaankira/night-customs";
const DATE = /\d{4}-\d{2}-\d{2}/;
const CAN_PUSH = new Set(["WRITE", "MAINTAIN", "ADMIN"]);
const NO_PUSH = `The active gh account cannot push to ${REPO_SLUG}; run \`gh auth switch -u safwaankira\` to fix it.`;
// The watchman does not restart on this code: trying again cannot mend a wrong set-up.
const SET_UP_WRONGLY = 2;

const FLAGS = {
  hours: { type: "string", default: "6.25" },
  cap: { type: "string", default: "18" },
  "shift-id": { type: "string" },
  only: { type: "string" },
  publish: { type: "boolean", default: false },
  "project-key": { type: "string", default: "safwaankira_night-customs" },
  "runs-dir": { type: "string", default: "runs" },
  manifest: { type: "string", default: "data/manifest.json" },
};

export const defaultShiftId = (date) => date.toISOString().slice(0, 16).replace("T", "-").replace(":", "");

function number(name, text, atLeast) {
  const value = Number(text);
  if (text.trim() === "" || !Number.isFinite(value) || value < atLeast) throw new TypeError(`--${name} is not a usable number: ${text}`);
  return value;
}

export function parseFlags(argv, now = Date.now, rootDir = ROOT) {
  const { values } = parseArgs({ args: argv, options: FLAGS });
  const shiftId = values["shift-id"] ?? defaultShiftId(new Date(now()));
  if (!/^\w[\w.-]*$/.test(shiftId)) throw new TypeError(`--shift-id is not a plain name: ${shiftId}`);
  return {
    hours: number("hours", values.hours, 0),
    cap: number("cap", values.cap, 0),
    shiftId,
    only: values.only,
    publish: values.publish,
    projectKey: values["project-key"],
    runsDir: insideFolder(rootDir, values["runs-dir"]),
    manifest: resolve(rootDir, values.manifest),
  };
}

/** For the publisher only: git and gh need the user's own sign-in. */
export function userExec(run = runProcess) {
  return (command, args, { cwd }) => run(command, args, { cwd, env: process.env, timeoutMs: 120_000, maxOutput: 5_000_000 });
}

// A shift that crosses midnight must keep its first branch.
function branchDate(shiftId, shiftDir, now) {
  const named = DATE.exec(shiftId)?.[0];
  if (named) return named;
  const file = join(shiftDir, "events.jsonl");
  const first = existsSync(file) ? readEvents(file).find((event) => event.type === "shift.started") : undefined;
  return (first?.at ?? new Date(now()).toISOString()).slice(0, 10);
}

export function buildPublisher(options, shiftDir, { exec = userExec(), now = Date.now, rootDir = ROOT } = {}) {
  const date = branchDate(options.shiftId, shiftDir, now);
  return createPublisher({
    repoDir: rootDir,
    workDir: join(rootDir, "work", `publish-${date}`),
    remoteUrl: `https://github.com/${REPO_SLUG}.git`,
    repoSlug: REPO_SLUG,
    branch: `shift/${date}`,
    // One file for every shift, so one push an hour holds across restarts and shifts.
    journal: createJournal(join(options.runsDir, "publish-journal.jsonl"), { now: () => new Date(now()) }),
    exec,
    now,
  });
}

/** Fails closed: an answer that cannot be read counts as no permission. */
async function canPush(exec) {
  try {
    const args = ["repo", "view", REPO_SLUG, "--json", "viewerPermission"];
    const { code, stdout } = await exec("gh", args, { cwd: ROOT });
    return code === 0 && CAN_PUSH.has(JSON.parse(stdout).viewerPermission);
  } catch {
    // Whatever went wrong, the caller tells the user the one thing to do about it.
    return false;
  }
}

export async function main(argv, {
  shift = runShift, now = Date.now, print = console.log, fail = console.error, exec = userExec(), rootDir = ROOT,
} = {}) {
  let options;
  try {
    options = parseFlags(argv, now, rootDir);
  } catch (error) {
    fail(`shift failed: ${error.message}`);
    return SET_UP_WRONGLY;
  }
  try {
    if (options.publish && !await canPush(exec)) {
      fail(NO_PUSH);
      return SET_UP_WRONGLY;
    }
    const shiftDir = insideFolder(options.runsDir, options.shiftId);
    mkdirSync(shiftDir, { recursive: true });
    const budget = createBudget({ file: join(shiftDir, "spend.jsonl"), capUsd: options.cap });
    const sandbox = sandboxMode({ canConfine });
    const officers = createLiveOfficers({
      tirion: createTirion({ budget, sandbox }),
      budget,
      sandbox,
      xray: createXrayReader({ projectKey: options.projectKey }),
      publisher: options.publish ? buildPublisher(options, shiftDir, { exec, now }) : undefined,
    });
    const { reason } = await shift({
      options: { ...options, sandboxDegraded: sandbox.degraded }, officers, budget, rootDir: ROOT, print,
      memory: openParcelMemory(join(options.runsDir, "memory", "parcels.json")),
    });
    // Non-zero asks the watchman for another go.
    return reason === "error" ? 1 : 0;
  } catch (error) {
    fail(`shift failed: ${error.message}`);
    return 1;
  }
}

if (import.meta.main ?? process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
