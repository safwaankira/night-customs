import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { BudgetExceededError, createBudget } from "../src/budget.mjs";
import { readEvents, verifyEventLog } from "../src/eventlog.mjs";
import { looksAffordable, looksDue, paceWindow, planNextLook } from "../src/pacing.mjs";
import { createRecordedProvider } from "../src/provider.mjs";
import { runShift } from "../src/shift-loop.mjs";
import { buildPublisher, defaultShiftId, main, newRunFolder, parseFlags, userExec } from "../src/shift.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const temp = realpathSync(mkdtempSync(join(tmpdir(), "nc-shift-")));
after(() => rmSync(temp, { recursive: true, force: true }));

const HOUR = 3_600_000;
const EXHIBIT = { kind: "exhibit", source: "// t", claim: { changedBehaviour: "a", before: "b", after: "c" } };

const body = (request) => request.messages.at(-1).content.split(/<<<(?:UNTRUSTED|END) PR DESCRIPTION \w+>>>/)[1].trim();

const provider = () => createRecordedProvider({
  replies: {
    "desk-officer": '{"declared":[]}',
    "appeals-officer": (request) => JSON.stringify({
      verdict: "undeclared", quote: body(request), reason: "r", ownTestsExpectIt: false,
    }),
    // Asks for the x-ray first, as the real officer must, then for a rework.
    "xray-officer": (request) => (request.messages.at(-1).role === "tool"
      ? '{"action":"rework","note":"fix it"}'
      : '{"tool":"read_xray","arguments":{}}'),
  },
});

const officersWith = (change) => ({
  mode: "recorded",
  provider: provider(),
  inspect: async () => ({ kind: "nothing" }),
  xray: async () => ({ status: "not-scanned", reason: "publishing is off" }),
  ...change,
});

// Real upkeep would sweep the machine's temp folder and the checkout's cache.
const upkeep = (change) => ({
  sweepRun: async () => [],
  sweepLeftovers: async () => ({ removed: [], failed: [] }),
  pruneCache: async () => {},
  guardDisk: async () => "ok",
  ...change,
});

let count = 0;
function harness({ only, looks, hours = 6, cap = 18, manifest, degraded, officers = officersWith(), ...deps } = {}) {
  count += 1;
  const runsDir = join(temp, `runs-${count}`);
  const clock = { at: Date.parse("2026-01-02T03:00:00Z") };
  const budget = createBudget({ file: join(runsDir, "spend.jsonl"), capUsd: cap });
  const options = {
    shiftId: "night", hours, cap, only, looks, runsDir, manifest: manifest ?? join(runsDir, "none.json"), sandboxDegraded: degraded,
  };
  const file = join(runsDir, "night", "events.jsonl");
  const run = () => runShift({
    options, officers, budget, rootDir: ROOT, now: () => clock.at, print: () => {},
    sleep: async (ms) => {
      clock.at += ms;
    },
    unpack: async (parcel, workDir) => ({ ok: true, reason: null, baseDir: workDir, headDir: workDir, diff: "d" }),
    scales: async () => ({ accepted: true, voidReason: null }),
    housekeeping: upkeep(),
    ...deps,
  });
  const events = () => readEvents(file);
  const of = (type) => events().filter((event) => event.type === type).map((event) => event.data);
  return { run, events, of, clock, budget, file, shiftDir: join(runsDir, "night") };
}

const incidents = (job) => job.of("incident").map((data) => `${data.where}: ${data.message}`).join("\n");

test("controls only: every parcel is stamped, green ones looked at again, restarts skip them", async () => {
  const angles = [];
  const job = harness({
    officers: officersWith({
      inspect: async (context) => {
        angles.push(context.angle);
        return { kind: "nothing" };
      },
    }),
  });
  const result = await job.run();
  assert.equal(result.reason, "queue done");
  assert.match(incidents(job), /no manifest; running controls only/);
  const stamps = job.of("parcel.stamped");
  assert.equal(stamps.length, 32);
  assert.deepEqual([...new Set(angles)], [0, 1, 2, 3]);
  assert.ok(stamps.every((data) => data.outcome === "GREEN CHANNEL" && ["planted", "empty"].includes(data.control)));
  assert.equal(stamps.filter((data) => data.pass === 0 && data.controlCorrect).length, 3);
  assert.equal(job.of("shift.finished")[0].reason, "queue done");
  assert.ok(existsSync(join(job.shiftDir, "report.html")));
  assert.match(readFileSync(join(job.shiftDir, "shift.log"), "utf8"), /UTC \| .* IST \| parcel\.stamped pk-10/);

  await job.run();
  assert.equal(job.of("parcel.started").length, 32);
  assert.equal(job.of("shift.restarted").length, 1);
  assert.equal(job.of("shift.started").length, 1);
  assert.equal(job.of("incident").length, 1);
  assert.equal(verifyEventLog(job.file).ok, true);
});

test("the deadline counts from the first start, not the restart", async () => {
  const job = harness({
    hours: 1,
    parcelRunner: async () => {
      job.clock.at += 0.6 * HOUR;
      return { outcome: "HELD", reason: "r" };
    },
  });
  assert.equal((await job.run()).reason, "deadline");
  assert.equal(job.of("parcel.stamped").length, 2);
  assert.equal((await job.run()).reason, "deadline");
  assert.equal(job.of("parcel.stamped").length, 2);
});

test("the budget ends the shift cleanly, mid-parcel or between parcels", async () => {
  let calls = 0;
  const job = harness({
    cap: 1,
    parcelRunner: async () => {
      calls += 1;
      if (calls > 1) throw new BudgetExceededError(1, 1);
      job.budget.record({ costUsd: 0.4 });
      return { outcome: "HELD", reason: "r" };
    },
  });
  assert.equal((await job.run()).reason, "budget");
  assert.equal(job.of("parcel.stamped")[0].costUsd, 0.4);
  assert.deepEqual(job.of("budget.exceeded"), [{ totalUsd: 0.4, capUsd: 1 }]);
  assert.equal(job.of("shift.finished")[0].totalUsd, 0.4);

  const spent = harness({ cap: 0 });
  assert.equal((await spent.run()).reason, "budget");
  assert.equal(spent.of("parcel.started").length, 0);
});

test("bad manifest entries become incidents and good ones are worked", async () => {
  const manifest = join(temp, "manifest.json");
  const entry = {
    id: "real-one", repo: "o/r", prNumber: 1, url: "https://github.com/o/r/pull/1", title: "t",
    body: "A long enough description.", baseSha: "a".repeat(40), headSha: "b".repeat(40), aiEvidence: ["x"], test: "node --test",
  };
  writeFileSync(manifest, JSON.stringify([entry, { ...entry, id: "Bad Id" }, { ...entry, id: "pk-101" }]));
  const job = harness({ manifest, only: "real-one" });
  await job.run();
  assert.match(incidents(job), /Bad Id skipped/);
  assert.match(incidents(job), /pk-101 skipped: the id is already in use/);
  const [stamp] = job.of("parcel.stamped");
  assert.deepEqual([stamp.id, stamp.url, stamp.control, stamp.controlCorrect], ["real-one", entry.url, null, null]);

  writeFileSync(manifest, "{");
  const broken = harness({ manifest, only: "nobody" });
  await broken.run();
  assert.match(incidents(broken), /unreadable manifest/);
  assert.match(incidents(broken), /no parcel matches nobody/);
});

test("an unexpected error and a failing report are recorded, not thrown", async () => {
  const job = harness({
    parcelRunner: async () => {
      throw new Error("boom\nmore");
    },
    report: async () => {
      throw new Error("no paper");
    },
  });
  assert.equal((await job.run()).reason, "error");
  assert.match(incidents(job), /shift: boom\nreport: no paper/);
  assert.equal(job.of("shift.finished")[0].reason, "error");

  const lost = harness({
    parcelRunner: async () => {
      throw new BudgetExceededError(1, 1);
    },
  });
  assert.equal((await lost.run()).reason, "budget");
});

/** Behaves like the real publisher: commits on stage, pushes at most once an hour. */
function fakePublisher(clock) {
  const state = { head: 0, pushed: 0, nextAt: 0, unstaged: [] };
  const commit = () => {
    state.head += 1;
    return { commitSha: `s${state.head}` };
  };
  return {
    state,
    stage: async () => commit(),
    unstage: async (id) => {
      state.unstaged.push(id);
      return commit();
    },
    pushIfDue: async () => {
      const due = state.head !== state.pushed && clock() >= state.nextAt;
      if (due) {
        state.pushed = state.head;
        state.nextAt = clock() + HOUR;
      }
      return { pushed: due, commitSha: state.pushed ? `s${state.pushed}` : null, nextAt: state.nextAt, pullRequest: 7 };
    },
  };
}

function xrayJob(statuses, { inspect = async () => EXHIBIT, hours, before = 0, ...deps } = {}) {
  const queries = [];
  const parts = {};
  const next = async (query) => {
    queries.push(query);
    const status = statuses.length > 1 ? statuses.shift() : statuses[0];
    return { status, issues: status === "issues" ? [{ rule: "S1", message: "m" }] : [] };
  };
  const officers = officersWith({ inspect, reader: { read: next, waitFor: next } });
  const job = harness({ only: "pk-104", officers, hours, ...deps });
  parts.publisher = fakePublisher(() => job.clock.at);
  if (before) parts.publisher.state.nextAt = job.clock.at + before;
  officers.publisher = parts.publisher;
  officers.xray = async () => {
    const { commitSha } = await parts.publisher.stage();
    return { status: "not-scanned", pending: true, commitSha };
  };
  return { ...job, ...parts, queries };
}

test("a clean x-ray restamps a pending parcel as seized", async () => {
  const job = xrayJob(["clean"]);
  await job.run();
  assert.equal(job.of("parcel.stamped")[0].reason, "x-ray: not-scanned");
  const [again] = job.of("parcel.restamped");
  assert.deepEqual([again.outcome, again.pending, again.controlCorrect], ["SEIZED", false, true]);
  assert.deepEqual(job.queries, [{ pullRequest: 7, commitSha: "s1", paths: ["exhibits/pk-104"] }]);
});

test("issues are reworked, then either pass or are unstaged and held", async () => {
  // The officer reads the same result the shift just saw; only the reworked exhibit is clean.
  const fixed = xrayJob(["issues", "issues", "clean"]);
  await fixed.run();
  assert.equal(fixed.of("parcel.reworked").length, 1);
  assert.equal(fixed.of("parcel.restamped")[0].outcome, "SEIZED");
  assert.equal(fixed.queries.at(-1).commitSha, "s2");

  const stubborn = xrayJob(["issues"]);
  await stubborn.run();
  assert.deepEqual(stubborn.of("parcel.reworked").map((data) => data.attempt), [1, 2]);
  const [held] = stubborn.of("parcel.restamped");
  assert.deepEqual([held.outcome, held.reason, held.exhibitFile], ["HELD", "x-ray: issues", null]);
  assert.deepEqual(stubborn.publisher.state.unstaged, ["pk-104"]);
  assert.equal(stubborn.publisher.state.pushed, stubborn.publisher.state.head, "the removal is published");
});

test("a rework that cannot be done unstages the exhibit", async () => {
  for (const failure of [new Error("inspector gone"), new BudgetExceededError(2, 2), null]) {
    let calls = 0;
    const inspect = async () => {
      calls += 1;
      if (calls === 1) return EXHIBIT;
      if (failure) throw failure;
      return { kind: "broken", reason: "no" };
    };
    const job = xrayJob(["issues"], { inspect });
    await job.run();
    assert.equal(job.of("parcel.restamped")[0].outcome, "HELD");
    assert.deepEqual(job.publisher.state.unstaged, ["pk-104"]);
    assert.equal(job.of("budget.exceeded").length, failure instanceof BudgetExceededError ? 1 : 0);
  }
});

test("a failed gate is given until the end, then unstaged", async () => {
  const job = xrayJob(["gate-failed"]);
  await job.run();
  assert.equal(job.of("parcel.restamped")[0].reason, "x-ray: gate-failed");
});

test("a throttled push is waited for, unless the shift would be over", async () => {
  const waited = xrayJob(["clean"], { before: HOUR });
  await waited.run();
  assert.equal(waited.of("parcel.restamped")[0].outcome, "SEIZED");

  const late = xrayJob(["clean"], { before: 2 * HOUR, hours: 1 });
  await late.run();
  assert.equal(late.of("parcel.restamped").length, 0);
  assert.match(incidents(late), /no verdict for pk-104/);
});

test("no analysis or a broken publisher leaves the parcel held", async () => {
  const silent = xrayJob(["not-scanned"]);
  await silent.run();
  assert.match(incidents(silent), /no verdict for pk-104/);

  const broken = xrayJob(["clean"]);
  broken.publisher.pushIfDue = async () => {
    throw new Error("gh is not signed in");
  };
  await broken.run();
  assert.match(incidents(broken), /x-ray: gh is not signed in/);
  assert.equal(broken.of("shift.finished").length, 1);
});

test("copies are swept after a stamp and after the runner throws", async () => {
  for (const fails of [false, true]) {
    const swept = [];
    const job = harness({
      only: "pk-104",
      housekeeping: upkeep({ sweepRun: async (dir) => swept.push(dir) }),
      parcelRunner: async () => {
        if (fails) throw new Error("boom");
        return { outcome: "HELD", reason: "r" };
      },
    });
    await job.run();
    assert.deepEqual(swept, [join(job.shiftDir, "parcels", "pk-104-p0")]);
  }
});

test("copies are swept after every rework, and a failing sweep is only an incident", async () => {
  for (const fails of [false, true]) {
    const order = [];
    const job = xrayJob(["issues", "clean"], {
      housekeeping: upkeep({
        sweepRun: async () => {
          order.push("sweep");
          if (order.includes("rework")) throw new Error("busy");
        },
      }),
      reworker: async () => {
        order.push("rework");
        if (fails) throw new Error("gone");
        return { action: "rework", accepted: true, stagedSha: "s1", reason: null };
      },
    });
    assert.equal((await job.run()).reason, "queue done");
    assert.deepEqual(order, ["sweep", "rework", "sweep"]);
    assert.match(incidents(job), /sweep: busy/);
  }
});

test("a full disk ends the shift with a report", async () => {
  const job = harness({ housekeeping: upkeep({ guardDisk: async () => "stop" }) });
  assert.equal((await job.run()).reason, "disk");
  assert.equal(job.of("parcel.started").length, 0);
  assert.ok(existsSync(join(job.shiftDir, "report.html")));
});

test("too little headroom stops a rework", async () => {
  let calls = 0;
  const job = xrayJob(["issues"], {
    inspect: async () => {
      job.budget.record({ costUsd: 17.99 });
      return EXHIBIT;
    },
    reworker: async () => {
      calls += 1;
    },
  });
  await job.run();
  assert.equal(calls, 0);
  assert.equal(job.of("budget.exceeded").length, 1);
  assert.equal(job.of("parcel.restamped")[0].outcome, "HELD");
});

test("real parcels held for the sandbox raise one incident, also across a restart", async () => {
  const manifest = join(temp, "sandbox-manifest.json");
  const entries = (prefix) => JSON.stringify(Array.from({ length: 6 }, (_, index) => ({
    id: `${prefix}-${index}`, repo: "o/r", prNumber: 1, url: "https://github.com/o/r/pull/1", title: "t",
    body: "A long enough description.", baseSha: "a".repeat(40), headSha: "b".repeat(40), aiEvidence: ["x"], test: "node --test",
  })));
  const job = harness({ manifest, degraded: true });
  const raised = () => job.of("incident").filter((data) => data.where === "set-up");
  writeFileSync(manifest, entries("first"));
  await job.run();
  assert.equal(raised().length, 1);
  assert.doesNotMatch(raised()[0].message, /the first/);
  writeFileSync(manifest, entries("later"));
  // The first run watched until the window closed; the restart has to fall inside it.
  job.clock.at = Date.parse("2026-01-02T03:00:00Z");
  await job.run();
  assert.equal(job.of("parcel.stamped").filter((data) => data.id.startsWith("later")).length, 6);
  assert.equal(raised().length, 1);
});

const realEntries = (name, total) => {
  const manifest = join(temp, `${name}.json`);
  writeFileSync(manifest, JSON.stringify(Array.from({ length: total }, (_, index) => ({
    id: `${name}-${index}`, repo: "o/r", prNumber: 1, url: "https://github.com/o/r/pull/1", title: "t",
    body: "A long enough description.", baseSha: "a".repeat(40), headSha: "b".repeat(40), aiEvidence: ["x"], test: "node --test",
  }))));
  return manifest;
};

test("five real parcels in a row held for one kind of set-up reason raise one incident", async () => {
  const unopened = (n) => `could not open the parcel: test step of the before copy ended with exit ${n}`;
  const cases = [
    ["unpack", unopened],
    ["sandbox", (n) => `the OS Sandbox refused step ${n}`],
    ["inspector", (n) => `the inspector run failed: ${n}`],
  ];
  for (const [kind, reasonFor] of cases) {
    let n = 0;
    const job = harness({
      manifest: realEntries(`kind-${kind}`, 7),
      parcelRunner: async ({ parcel }) => {
        if (!parcel.id.startsWith("kind-")) return { outcome: "HELD", reason: "a control" };
        n += 1;
        return { outcome: "HELD", reason: reasonFor(n) };
      },
    });
    await job.run();
    const raised = job.of("incident").filter((data) => data.where === "set-up");
    assert.equal(raised.length, 1, kind);
    assert.ok(raised[0].message.endsWith(`(${kind}): ${reasonFor(5)}`), raised[0].message);
  }
});

test("a change of kind, another reason or a green parcel breaks the set-up streak", async () => {
  const breakers = [
    { outcome: "HELD", reason: "the inspection timed out" },
    { outcome: "HELD", reason: "x-ray: issues" },
    { outcome: "GREEN CHANNEL", reason: null },
  ];
  for (const [index, breaker] of breakers.entries()) {
    let n = 0;
    const job = harness({
      manifest: realEntries(`break-${index}`, 9),
      parcelRunner: async ({ parcel, pass }) => {
        if (!parcel.id.startsWith("break-") || pass > 0) return { outcome: "HELD", reason: "r" };
        n += 1;
        return n === 5 ? breaker : { outcome: "HELD", reason: "could not open the parcel" };
      },
    });
    await job.run();
    assert.doesNotMatch(incidents(job), /set-up/);
  }
});

test("every parcel gets a first look before any gets a second, also after a restart in pass 0", async () => {
  let calls = 0;
  const job = harness({
    parcelRunner: async () => {
      calls += 1;
      if (calls === 4) throw new Error("cut off");
      return { outcome: "GREEN CHANNEL", reason: null };
    },
  });
  assert.equal((await job.run()).reason, "error");
  assert.equal((await job.run()).reason, "queue done");
  const passes = job.of("parcel.stamped").map((data) => data.pass);
  assert.deepEqual(passes, [0, 1, 2, 3].flatMap((pass) => Array.from({ length: 8 }, () => pass)));
  assert.equal(new Set(job.of("parcel.stamped").slice(0, 8).map((data) => data.id)).size, 8);
});

/** Just enough of git and gh for the publisher to commit and push. */
function fakeGit(rootDir) {
  const trees = new Map();
  const pushes = [];
  let head = 0;
  const answers = {
    "rev-parse": (args, cwd) => {
      if (args.includes("--git-common-dir")) return rootDir;
      return args.includes("HEAD") ? `sha${head}` : null;
    },
    worktree: (args) => {
      const [branch, dir] = args[1] === "-b" ? [args[2], args[3]] : [args[2], args[1]];
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, ".git"), "gitdir");
      trees.set(dir, branch);
      return "";
    },
    "symbolic-ref": (args, cwd) => `refs/heads/${trees.get(cwd)}`,
    status: () => "changed",
    commit: () => {
      head += 1;
      return "";
    },
    push: (args) => {
      pushes.push(args.at(-1));
      return "";
    },
  };
  const exec = async (command, args, { cwd }) => {
    if (command === "gh") return { code: 0, stdout: args[1] === "list" ? "[]" : "https://github.com/o/r/pull/7" };
    const rest = args.slice(4);
    const out = answers[rest[0]]?.(rest.slice(1), cwd) ?? (rest[0] === "rev-parse" ? null : "");
    return out === null ? { code: 1, stdout: "" } : { code: 0, stdout: out };
  };
  return { exec, pushes };
}

test("two shifts share one publish journal and one push an hour", async () => {
  const rootDir = join(temp, "publish-root");
  const runsDir = join(rootDir, "runs");
  mkdirSync(runsDir, { recursive: true });
  const { exec, pushes } = fakeGit(rootDir);
  let at = Date.parse("2026-01-02T03:00:00Z");
  const make = (shiftId) => buildPublisher({ shiftId, runsDir }, join(runsDir, shiftId), { exec, rootDir, now: () => at });
  const stage = async (publisher, parcelId) => {
    await publisher.stage({ parcelId, files: { "README.md": "x" } });
    return publisher.pushIfDue();
  };
  assert.equal((await stage(make("2026-01-02-a"), "p-1")).pushed, true);
  at += HOUR - 1;
  assert.equal((await stage(make("2026-01-03-b"), "p-2")).pushed, false);
  at += 1;
  assert.equal((await make("2026-01-03-b").pushIfDue()).pushed, true);
  assert.equal(pushes.length, 2);
  assert.ok(existsSync(join(runsDir, "publish-journal.jsonl")));
});

const T0 = Date.parse("2026-01-02T03:00:00Z");
const MINUTE = 60_000;
const TARGET = T0 + 365 * MINUTE;
const DEADLINE = T0 + 372 * MINUTE;
const GREEN = { outcome: "GREEN CHANNEL", reason: null };

function paced({ verdict = () => GREEN, takes = 0, ...options } = {}) {
  const job = harness({
    hours: 6.2,
    parcelRunner: async (context) => {
      job.clock.at += takes;
      return verdict(context, job);
    },
    ...options,
  });
  const times = (type) => job.events().filter((event) => event.type === type).map((event) => Date.parse(event.at));
  return { ...job, times };
}

const looksOf = (job, type = "parcel.started") => job.of(type).map((data) => `${data.id}:${data.pass}`);
const gaps = (times) => times.slice(1).map((at, index) => at - times[index]);

test("looks are spread over the window, first looks first, and every wait is logged", async () => {
  const job = paced({ takes: 2 * MINUTE });
  assert.equal((await job.run()).reason, "queue done");
  const starts = job.times("parcel.started");
  assert.equal(starts.length, 32);
  assert.equal(starts[0], T0);
  assert.ok(starts.at(-1) >= TARGET && starts.at(-1) < DEADLINE);
  assert.ok(gaps(starts).every((gap) => gap >= 2 * MINUTE));
  const waits = job.of("pacing");
  assert.equal(waits.length, 31);
  assert.ok(waits.every((data) => /spreading \d+ looks? over the shift/.test(data.reason)));
  assert.deepEqual(waits.map((data) => Date.parse(data.nextStartAt)), starts.slice(1));
  const passes = job.of("parcel.stamped").map((data) => data.pass);
  assert.deepEqual(passes, [...passes].sort((a, b) => a - b));
  assert.ok(job.times("shift.finished")[0] >= DEADLINE);
  assert.match(readFileSync(join(job.shiftDir, "shift.log"), "utf8"), /pacing .*spreading 31 looks.*next look at 2026-/);
});

test("fewer green parcels widen the gaps, and a low cap uses the affordable number", async () => {
  const held = paced({ verdict: () => ({ outcome: "HELD", reason: "r" }) });
  await held.run();
  const widening = gaps(held.times("parcel.started"));
  assert.equal(widening.length, 7);
  assert.ok(widening.every((gap, index) => index === 0 || gap > widening[index - 1]));

  const poor = paced({ cap: 1.5 });
  await poor.run();
  const [first] = poor.of("pacing");
  assert.deepEqual([first.looksDue, first.looksAffordable], [31, 6]);
  assert.equal(first.waitMs, Math.ceil((365 * MINUTE) / 6));
});

test("a kill during a wait restarts with the same next start and deadline", async () => {
  let sleeps = 0;
  const job = paced({
    sleep: async (ms) => {
      sleeps += 1;
      if (sleeps === 20) throw new Error("killed");
      job.clock.at += ms;
    },
  });
  await job.run();
  const announced = job.of("pacing").at(-1);
  const before = job.of("pacing").length;
  job.clock.at += MINUTE;
  await job.run();
  assert.equal(job.of("pacing")[before].nextStartAt, announced.nextStartAt);
  assert.equal(new Set(looksOf(job)).size, looksOf(job).length);
  assert.equal(looksOf(job).length, 32);
  assert.equal(job.of("watch.started").at(-1).until, new Date(DEADLINE).toISOString());
});

test("an interrupted look is resumed without a wait", async () => {
  let calls = 0;
  const job = paced({
    verdict: () => {
      calls += 1;
      if (calls === 3) throw new Error("cut off");
      return GREEN;
    },
  });
  await job.run();
  const cut = looksOf(job).at(-1);
  const seen = job.events().length;
  job.clock.at += MINUTE;
  const restartedAt = job.clock.at;
  await job.run();
  const after = job.events().slice(seen);
  const next = after.findIndex((event) => event.type === "parcel.started");
  assert.equal(`${after[next].data.id}:${after[next].data.pass}`, cut);
  assert.equal(Date.parse(after[next].at), restartedAt);
  assert.ok(after.slice(0, next).every((event) => event.type !== "pacing"));
});

test("a finished queue and a spent budget watch the x-rays until the deadline", async () => {
  for (const cause of ["queue done", "budget"]) {
    const pushes = [];
    const blocking = [];
    let calls = 0;
    const officers = officersWith({
      publisher: {
        pushIfDue: async () => {
          pushes.push(job.clock.at);
          return { pushed: false, commitSha: "s1", nextAt: job.clock.at, pullRequest: 7 };
        },
      },
      reader: {
        read: async () => ({ status: "not-scanned" }),
        waitFor: async () => {
          blocking.push(job.clock.at);
          return { status: "not-scanned" };
        },
      },
    });
    const job = paced({
      officers,
      verdict: () => {
        calls += 1;
        if (cause === "budget" && calls === 2) throw new BudgetExceededError(1, 1);
        return { outcome: "HELD", reason: "x-ray: not-scanned", pending: true, stagedSha: "s1" };
      },
    });
    assert.equal((await job.run()).reason, cause);
    const [began] = job.times("watch.started");
    assert.ok(began < DEADLINE);
    assert.match(job.of("watch.started")[0].reason, new RegExp(`finished \\(${cause}\\)`));
    assert.equal(job.of("watch.finished")[0].durationMs, DEADLINE - began);
    assert.ok(pushes.filter((at) => at > began && at < DEADLINE).length > 0);
    assert.ok(blocking.every((at) => at >= DEADLINE));
    assert.ok(job.times("parcel.started").every((at) => at <= began));
    assert.ok(job.times("shift.finished")[0] >= DEADLINE);
    assert.equal(job.of("budget.exceeded").length, cause === "budget" ? 1 : 0);
  }
});

test("a restart during the watch goes back on watch without a new look", async () => {
  let killed = false;
  let calls = 0;
  const job = paced({
    verdict: () => {
      calls += 1;
      if (calls === 2) throw new BudgetExceededError(1, 1);
      return GREEN;
    },
    sleep: async (ms) => {
      if (!killed && job.of("watch.started").length > 0) {
        killed = true;
        throw new Error("killed");
      }
      job.clock.at += ms;
    },
  });
  await assert.rejects(job.run(), /killed/);
  assert.equal((await job.run()).reason, "budget");
  assert.equal(calls, 2);
  assert.equal(job.of("watch.started").length, 2);
  assert.ok(job.times("shift.finished")[0] >= DEADLINE);
});

test("a trial is not paced or watched, and one look means one look", async () => {
  const job = paced({ only: "pk-104", looks: 1 });
  assert.equal((await job.run()).reason, "queue done");
  assert.equal(job.of("parcel.stamped").length, 1);
  assert.equal(job.of("pacing").length + job.of("watch.started").length, 0);
  assert.equal(job.times("shift.finished")[0], T0);
});

test("the pacing sums", () => {
  assert.deepEqual(paceWindow(0, 1), { deadline: 60 * MINUTE, target: 54 * MINUTE });
  const stamps = new Map([
    ["a:0", { outcome: "GREEN CHANNEL", costUsd: 1 }],
    ["a:1", { outcome: "GREEN CHANNEL", costUsd: 1 }],
    ["b:0", { outcome: "HELD", costUsd: 0 }],
  ]);
  assert.equal(looksDue(["a", "b", "c"], stamps, 4), 6);
  assert.equal(looksAffordable(stamps, 2.2, 0.4), 10);
  stamps.set("d:0", { outcome: "HELD", costUsd: 1 });
  assert.equal(looksAffordable(stamps, 2.4, 0.4), 2);
  assert.equal(looksAffordable(stamps, 0, 0.4), 0);
  const plan = { ids: ["b"], stamps, looks: 4, remainingUsd: 1, headroomUsd: 0.4, lastStartAt: 0, target: 10, now: 0 };
  assert.equal(planNextLook(plan), null);
  assert.equal(planNextLook({ ...plan, ids: ["c"], lastStartAt: 20, now: 20 }), null);
});

test("flags have the stated defaults and reject nonsense", () => {
  const options = parseFlags([]);
  assert.deepEqual(
    [options.hours, options.cap, options.looks, options.resume, options.publish, options.projectKey],
    [6.2, 18, 4, undefined, false, "safwaankira_night-customs"],
  );
  assert.equal(parseFlags(["--looks", "1"]).looks, 1);
  for (const bad of ["0", "5", "1.5", "x", ""]) assert.throws(() => parseFlags(["--looks", bad]), /looks/, bad);
  assert.equal(options.manifest, join(ROOT, "data", "manifest.json"));
  assert.equal(options.runsDir, join(ROOT, "runs"));
  assert.equal(defaultShiftId(new Date(0)), "1970-01-01-000000");
  for (const argv of [["--hours", "x"], ["--cap", "-1"], ["--cap", ""], ["--runs-dir", "x"], ["--manifest", "x"], ["--nope"]]) {
    assert.throws(() => parseFlags(argv), undefined, argv.join(" "));
  }
});

test("an unknown, traversal-looking or linked shift id creates nothing", async () => {
  const rootDir = join(temp, "guard-root");
  const elsewhere = join(temp, "elsewhere");
  mkdirSync(elsewhere);
  const shift = async () => assert.fail("must not start");
  const messages = [];
  const io = { shift, rootDir, fail: (text) => messages.push(text) };
  assert.equal(await main(["--shift-id", "night"], io), 2);
  assert.equal(existsSync(rootDir), false);
  mkdirSync(join(rootDir, "runs"), { recursive: true });
  symlinkSync(elsewhere, join(rootDir, "runs", "night"));
  for (const id of ["night", "../x", "a/b", elsewhere, "..", ""]) {
    assert.equal(await main([`--shift-id=${id}`], io), 2, id);
  }
  assert.match(messages.at(-1), /no such run folder in runs/);
  assert.equal(existsSync(join(rootDir, "x")), false);
});

test("two new shifts in the same second get different folders", () => {
  const runsDir = join(temp, "same-second");
  const now = () => 0;
  assert.deepEqual([newRunFolder(runsDir, now), newRunFolder(runsDir, now)], ["1970-01-01-000000", "1970-01-01-000001"]);
});

test("main builds live officers and turns a failure into exit code 1", async () => {
  mkdirSync(join(temp, "runs", "2026-01-02"), { recursive: true });
  const seen = [];
  const shift = async (input) => {
    seen.push(input);
    return { reason: seen.length === 1 ? "queue done" : "error" };
  };
  const argv = ["--shift-id", "2026-01-02", "--publish"];
  const exec = async () => ({ code: 0, stdout: '{"viewerPermission":"ADMIN"}', stderr: "" });
  const rootDir = temp;
  assert.equal(await main(argv, { shift, exec, rootDir }), 0);
  assert.equal(await main(argv.slice(0, -1), { shift, exec, rootDir }), 1);
  assert.deepEqual([seen[0].officers.mode, typeof seen[0].officers.publisher.pushIfDue], ["live", "function"]);
  assert.equal(seen[1].officers.publisher, undefined);
  assert.equal(typeof seen[0].memory.notesFor, "function");
  const messages = [];
  for (const bad of [["--nope"], ["--hours", "x"], ["--runs-dir", "x"]]) {
    assert.equal(await main(bad, { shift, fail: (text) => messages.push(text) }), 2, bad.join(" "));
  }
  assert.match(messages[0], /shift failed/);
  assert.equal(seen.length, 2);
  // Anything that goes wrong after the flags is still worth another go.
  const crash = async () => {
    throw new Error("boom");
  };
  assert.equal(await main(argv.slice(0, -1), { shift: crash, rootDir, fail: (text) => messages.push(text) }), 1);
  assert.equal(messages.at(-1), "shift failed: boom");
});

test("--publish starts the shift only when gh says the account can push", async () => {
  const rootDir = join(temp, "preflight-root");
  const argv = ["--publish"];
  const answer = (stdout, code = 0) => async () => ({ code, stdout, stderr: "" });
  const permission = (value) => answer(JSON.stringify({ viewerPermission: value }));
  let started = 0;
  const shift = async () => {
    started += 1;
    return { reason: "queue done" };
  };

  const refused = [
    permission("READ"), permission("TRIAGE"), permission(null), answer("{}"), answer("not json"),
    answer('{"viewerPermission":"ADMIN"}', 1),
    async () => {
      throw new Error("no gh");
    },
  ];
  for (const exec of refused) {
    const messages = [];
    assert.equal(await main(argv, { shift, exec, rootDir, fail: (text) => messages.push(text) }), 2);
    assert.equal(messages.length, 1);
    assert.match(messages[0], /active gh account cannot push.*`gh auth switch -u safwaankira`/);
  }
  assert.equal(started, 0);
  assert.equal(existsSync(rootDir), false, "nothing is set up for a shift that does not start");

  const calls = [];
  for (const value of ["WRITE", "MAINTAIN", "ADMIN"]) {
    const exec = async (...args) => {
      calls.push(args);
      return permission(value)();
    };
    assert.equal(await main(argv, { shift, exec, rootDir }), 0, value);
  }
  assert.equal(started, 3);
  assert.deepEqual(calls[0], ["gh", ["repo", "view", "safwaankira/night-customs", "--json", "viewerPermission"], { cwd: ROOT }]);

  calls.length = 0;
  await main(argv.slice(0, -1), { shift, rootDir, exec: async (...args) => calls.push(args) });
  assert.deepEqual([started, calls], [4, []], "without --publish there is no gh call");
});

test("the publisher keeps the first day's branch, and exec uses the user's env", async () => {
  const shiftDir = join(temp, "dated");
  mkdirSync(shiftDir, { recursive: true });
  assert.ok(buildPublisher({ shiftId: "nightly", runsDir: temp }, shiftDir));
  const job = harness({ only: "pk-102" });
  await job.run();
  assert.ok(buildPublisher({ shiftId: "nightly", runsDir: temp }, job.shiftDir));

  const calls = [];
  await userExec(async (...args) => calls.push(args))("git", ["status"], { cwd: temp });
  assert.equal(calls[0][2].env, process.env);
  assert.equal(calls[0][2].cwd, temp);
});
