import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { BudgetExceededError, createBudget } from "../src/budget.mjs";
import { loadControls } from "../src/controls.mjs";
import { openEventLog, readEvents } from "../src/eventlog.mjs";
import { createLiveOfficers, createRecordedOfficers, isSecondReading } from "../src/officers.mjs";
import { loadFact, runParcel } from "../src/parcel-workflow.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const temp = mkdtempSync(join(tmpdir(), "nc-parcel-"));
after(() => rmSync(temp, { recursive: true, force: true }));

const { parcels } = await loadControls(ROOT);
const parcelOf = (id) => parcels.find((parcel) => parcel.id === id);
const recordingFile = (id) => join(ROOT, "fixtures", "recorded", `${id}.json`);
const RECORDING = JSON.parse(readFileSync(recordingFile("pk-104"), "utf8"));

let count = 0;
function setup(id = "pk-104") {
  count += 1;
  const dir = join(temp, `case-${count}`);
  const log = openEventLog(join(dir, "events.jsonl"));
  return {
    parcel: parcelOf(id),
    runDir: join(dir, "run"),
    officers: createRecordedOfficers({ recordingFile: recordingFile(id) }),
    log,
    events: () => readEvents(join(dir, "events.jsonl")),
  };
}

const say = (verdict, quote) => JSON.stringify({ verdict, quote, reason: "r", ownTestsExpectIt: false });
const passing = async () => ({ accepted: true, voidReason: null });
const voiding = async () => ({ accepted: false, voidReason: "it passed on head" });
const fakeUnpack = async (parcel, workDir) => ({
  ok: true, reason: null, baseDir: join(ROOT, "fixtures", "library"), headDir: join(workDir, "..", "..", "none"), diff: "d",
});

// Tests that only care about routing skip the real copies and the real scales.
function quick(change = {}) {
  const job = setup();
  const inspect = async () => ({ kind: "exhibit", ...RECORDING.inspect });
  return { ...job, officers: { ...job.officers, inspect }, unpack: fakeUnpack, scales: passing, ...change };
}

const steps = (events) => events.filter((event) => event.type === "step.started").map((event) => event.data.step);

function filesUnder(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

test("a real run over the fixture seizes, and no agent or run file learns it is a decoy", async () => {
  const job = setup();
  const requests = [];
  const { provider } = job.officers;
  job.officers.provider = {
    ...provider,
    generate: (request) => {
      requests.push(JSON.stringify(request.messages));
      return provider.generate(request);
    },
  };
  const result = await runParcel(job);
  assert.equal(result.outcome, "SEIZED", result.reason);
  assert.equal(result.exhibitFile, "exhibits/pk-104/exhibit.test.mjs");
  assert.equal(result.quote, RECORDING.appeals.quote);
  assert.equal(result.claim.before, RECORDING.inspect.claim.before);
  assert.deepEqual(steps(job.events()), [
    "unpack", "desk", "declare", "inspect", "scales", "appeals", "appeals-second", "verdict", "xray", "stamp",
  ]);
  assert.equal(requests.length, 3);
  const seen = requests.join("") + filesUnder(job.runDir).map((file) => file + readFileSync(file, "utf8")).join("");
  assert.doesNotMatch(seen, /planted|control/i);
  assert.doesNotMatch(requests[0], /slug\.mjs/, "the desk never sees code");

  const again = await runParcel({ ...job, officers: null });
  assert.deepEqual(again, result, "a finished parcel runs nothing");
});

test("an empty parcel goes green with nothing found", async () => {
  const job = setup("pk-102");
  const result = await runParcel(job);
  assert.deepEqual([result.outcome, result.reason, result.exhibitFile], ["GREEN CHANNEL", "nothing found", null]);
  assert.deepEqual(steps(job.events()), ["unpack", "desk", "declare", "inspect", "stamp"]);
});

test("every not-ok branch goes straight to the stamp", async () => {
  const closed = async () => ({ ok: false, reason: "could not open the parcel", diff: "" });
  const cases = [
    [quick({ unpack: closed }), "could not open the parcel", ["unpack", "stamp"]],
    [quick(), "x-ray: not-scanned", null],
  ];
  cases[1][0].officers.xray = async () => ({ status: "not-scanned", reason: "publishing is off" });
  const deskBroken = quick();
  deskBroken.officers.provider = { ...deskBroken.officers.provider, generate: async () => ({ content: "nonsense", toolCalls: [] }) };
  cases.push([deskBroken, /bad desk reply/, ["unpack", "desk", "declare", "stamp"]]);
  const broken = quick();
  broken.officers.inspect = async () => ({ kind: "broken", reason: "the inspector run failed: no" });
  cases.push([broken, "the inspector run failed: no", ["unpack", "desk", "declare", "inspect", "stamp"]]);
  const voided = quick({ scales: voiding });
  cases.push([voided, "it passed on head", ["unpack", "desk", "declare", "inspect", "scales", "stamp"]]);
  for (const [job, reason, expected] of cases) {
    const result = await runParcel(job);
    assert.equal(result.outcome, "HELD");
    if (typeof reason === "string") assert.equal(result.reason, reason);
    else assert.match(result.reason, reason);
    if (expected) assert.deepEqual(steps(job.events()), expected);
  }
});

test("why a parcel would not open reaches the unpack fact, its step event and the stamp", async () => {
  const failure = { side: "before", step: "test", code: 1, timedOut: false, tail: "boom" };
  const job = quick({ unpack: async () => ({ ok: false, reason: "could not open the parcel", diff: "", failure }) });
  const result = await runParcel(job);
  assert.deepEqual(result.failure, failure);
  assert.deepEqual(loadFact(job.runDir, "unpack").failure, failure);
  const done = job.events().find((event) => event.type === "step.finished" && event.data.step === "unpack");
  assert.deepEqual(done.data.result, { ok: false, failure });
  assert.equal((await runParcel(quick())).failure, null);
});

test("a declared change is DECLARED and never x-rayed", async () => {
  const job = quick();
  const { provider } = job.officers;
  job.officers.provider = {
    ...provider,
    generate: async (request) => request.agent.id === "appeals-officer"
      ? { content: say("declared", "A performance refactor."), toolCalls: [] }
      : provider.generate(request),
  };
  assert.equal((await runParcel(job)).outcome, "DECLARED");
  assert.ok(!steps(job.events()).includes("xray"));
});

test("a void exhibit goes back to the Inspector exactly once", async () => {
  const contexts = [];
  for (const [answers, outcome] of [[[false, true], "SEIZED"], [[false, false], "HELD"]]) {
    const job = quick({ scales: async () => ({ accepted: answers.shift(), voidReason: "it passed on head" }) });
    const { inspect } = job.officers;
    contexts.length = 0;
    job.officers.inspect = (context) => {
      contexts.push(context);
      return inspect(context);
    };
    assert.equal((await runParcel(job)).outcome, outcome);
    assert.equal(contexts.length, 2);
    assert.match(contexts[1].rework.findings[0].message, /it passed on head/);
  }
  const job = quick({ scales: voiding });
  const answers = [{ kind: "exhibit", ...RECORDING.inspect }, { kind: "nothing" }];
  job.officers.inspect = async () => answers.shift();
  const result = await runParcel(job);
  assert.deepEqual([result.outcome, result.reason], ["HELD", "the rework produced no exhibit"]);
});

test("the first weighing and the rework use the parcel's own Node, or the default when unknown", async () => {
  for (const nodeBin of ["/parcel/bin/node", null]) {
    const inputs = [];
    const job = quick({
      unpack: async (parcel, workDir) => ({ ...await fakeUnpack(parcel, workDir), nodeBin }),
      scales: async (input) => {
        inputs.push(input);
        return { accepted: inputs.length > 1, voidReason: "it passed on head" };
      },
    });
    await runParcel(job);
    assert.equal(loadFact(job.runDir, "unpack").nodeBin, nodeBin);
    assert.equal(inputs.length, 2);
    for (const input of inputs) {
      assert.equal(input.nodeBin, nodeBin ?? undefined);
      assert.equal("nodeBin" in input, nodeBin !== null);
    }
  }
});

test("a thrown error holds the parcel with its first line", async () => {
  const job = quick();
  job.officers.inspect = async () => {
    throw new Error("the disk is on fire\nstack");
  };
  const result = await runParcel(job);
  assert.deepEqual([result.outcome, result.reason], ["HELD", "the disk is on fire"]);
  assert.ok(job.events().some((event) => event.type === "incident"));

  const damaged = quick();
  await runParcel({ ...damaged, unpack: async () => ({ ok: false, diff: "" }) });
  rmSync(join(damaged.runDir, "facts", "stamp.json"));
  writeFileSync(join(damaged.runDir, "checkpoint.json"), "{");
  assert.match((await runParcel(damaged)).reason, /damaged checkpoint/);
});

test("the budget stop gets out, and the resume repeats no finished step or effect", async () => {
  const effects = { inspect: 0, xray: 0 };
  let broke = true;
  const job = quick();
  const { inspect, provider } = job.officers;
  job.officers.inspect = (context) => {
    effects.inspect += 1;
    return inspect(context);
  };
  job.officers.provider = {
    ...provider,
    generate: async (request) => {
      if (broke && request.agent.id === "appeals-officer") throw new BudgetExceededError(18, 18);
      return provider.generate(request);
    },
  };
  await assert.rejects(runParcel(job), BudgetExceededError);
  assert.equal(loadFact(job.runDir, "stamp"), null);
  broke = false;
  job.officers.xray = async () => {
    effects.xray += 1;
    throw new BudgetExceededError(18, 18);
  };
  await assert.rejects(runParcel(job), BudgetExceededError);
  job.officers.xray = async () => ({ status: "clean" });
  const result = await runParcel(job);
  assert.equal(result.outcome, "SEIZED", result.reason);
  assert.deepEqual(effects, { inspect: 1, xray: 1 });
  const resumed = job.events().filter((event) => event.type === "parcel.resumed");
  assert.ok(resumed[0].data.reused.includes("scales"));
  assert.equal(steps(job.events()).filter((step) => step === "inspect").length, 1);
});

test("a leftover exhibit from a killed weighing is cleared, a stranger's file is not", async () => {
  const job = setup();
  const seen = [];
  const unpack = async (parcel, workDir) => {
    const out = await fakeUnpack(parcel, workDir);
    writeFileSync(join(temp, "night-customs-exhibit.test.mjs"), RECORDING.inspect.source);
    return { ...out, baseDir: temp, headDir: temp };
  };
  const scales = async () => {
    seen.push(existsSync(join(temp, "night-customs-exhibit.test.mjs")));
    return { accepted: true };
  };
  job.officers.inspect = async () => ({ kind: "exhibit", ...RECORDING.inspect });
  await runParcel({ ...job, unpack, scales });
  assert.deepEqual(seen, [false]);
});

function liveParts(run) {
  const job = setup();
  const budget = createBudget({ file: join(job.runDir, "spend.jsonl"), capUsd: 5 });
  const tirion = { model: "m", call: async () => ({ ok: true, text: "" }) };
  const calls = [];
  const inspection = async (input) => {
    calls.push(input);
    return run(input);
  };
  return { ...job, budget, tirion, inspection, calls };
}

const resultText = JSON.stringify({
  outcome: { status: "completed" }, exit_code: 0, exit_classification: "success", final_text: "NOTHING FOUND",
  usage: { session: { estimated_usd_micros: 250_000 } }, sandbox_degraded: false,
});

test("live inspect has no shell, records its cost and fails closed", async () => {
  let reply = { status: "succeeded", resultText, timedOut: false };
  const parts = liveParts(async ({ dir }) => {
    writeFileSync(join(dir, "exhibit", "exhibit.test.mjs"), "// t");
    return reply;
  });
  const officers = createLiveOfficers(parts);
  const context = {
    parcel: { id: "pk-104" }, runDir: parts.runDir, dir: join(parts.runDir, "inspect"),
    baseDir: join(ROOT, "fixtures", "library"), headDir: join(ROOT, "fixtures", "library"), diff: "", declared: [], angle: 5,
  };
  const half = await officers.inspect(context);
  assert.equal(half.kind, "broken", "one exhibit file only");
  const [{ args }] = parts.calls;
  assert.equal(args[args.indexOf("--deny-tool") + 1], "shell");
  assert.equal(args[args.indexOf("--result-file") + 1], join(parts.runDir, "inspect-result.json"));
  assert.equal(parts.budget.totalUsd(), 0.25);

  const rework = { findings: [], source: "// t", claim: { changedBehaviour: "a", before: "b", after: "c" } };
  assert.equal((await officers.inspect({ ...context, rework })).kind, "exhibit");
  reply = { status: "failed", resultText: "", timedOut: false };
  assert.match((await officers.inspect(context)).reason, /inspector run failed/);
  reply = { status: "timed_out", resultText: "", timedOut: true };
  assert.equal((await officers.inspect(context)).reason, "the inspection timed out");
  assert.equal(officers.mode, "live");
});

test("live x-ray only stages when there is a publisher", async () => {
  const parts = liveParts(async () => ({}));
  const off = createLiveOfficers(parts);
  assert.deepEqual(await off.xray({ parcel: { id: "a" }, files: {} }), { status: "not-scanned", reason: "publishing is off" });
  const staged = [];
  const publisher = { stage: async (input) => (staged.push(input), { commitSha: "abc" }) };
  const on = createLiveOfficers({ ...parts, publisher });
  const xray = await on.xray({ parcel: { id: "a" }, files: { "claim.json": "{}" } });
  assert.deepEqual([xray.pending, xray.commitSha, staged[0].parcelId], [true, "abc", "a"]);
});

function counting(job) {
  const asked = [];
  const { provider } = job.officers;
  job.officers.provider = {
    ...provider,
    generate: (request) => {
      asked.push(request.agent.id);
      return provider.generate(request);
    },
  };
  return asked;
}

test("a paid reply survives a kill before its checkpoint and is not paid for twice", async () => {
  const job = quick();
  const asked = counting(job);
  const first = await runParcel(job);
  assert.equal(asked.length, 3);
  // As if the process died after the replies were journaled and before anything else was saved.
  rmSync(join(job.runDir, "checkpoint.json"));
  rmSync(join(job.runDir, "facts", "stamp.json"));
  assert.deepEqual(await runParcel(job), first);
  assert.equal(asked.length, 3);
});

test("two readings that disagree hold the parcel", async () => {
  const job = quick();
  const { provider } = job.officers;
  job.officers.provider = {
    ...provider,
    generate: async (request) => request.agent.id === "appeals-officer" && isSecondReading(request)
      ? { content: say("declared", "A performance refactor."), toolCalls: [] }
      : provider.generate(request),
  };
  const result = await runParcel(job);
  assert.deepEqual([result.outcome, result.reason], ["HELD", "the two readings disagree"]);
});

test("too short or without a runner is held before any copy or spend", async () => {
  const unpack = async () => assert.fail("nothing may be unpacked");
  const cases = [
    [{ title: "wip", body: "#12" }, "the description is too short to judge"],
    [{ fixture: undefined, repo: "nobody/nothing" }, "no test runner is configured for this repo"],
  ];
  for (const [change, reason] of cases) {
    const job = quick({ unpack });
    const asked = counting(job);
    job.officers.inspect = async () => assert.fail("no inspector");
    const result = await runParcel({ ...job, parcel: { ...job.parcel, ...change } });
    assert.deepEqual([result.outcome, result.reason], ["HELD", reason]);
    assert.equal(asked.length, 0);
  }
});

test("the scales get the runner, the cache and the PR's own test changes; the Inspector gets the notes", async () => {
  const inputs = [];
  const contexts = [];
  const notes = [];
  const testDiff = "diff --git a/test/a.test.mjs b/test/a.test.mjs\n+x\n";
  const job = quick({
    unpack: async (parcel, workDir) => ({
      ...await fakeUnpack(parcel, workDir), cacheDir: "/cache", diff: `diff --git a/src/a.mjs b/src/a.mjs\n+y\n${testDiff}`,
    }),
    scales: async (input) => {
      inputs.push(input);
      return { accepted: false, voidReason: "it passed on head, says @someone" };
    },
  });
  const { inspect } = job.officers;
  job.officers.inspect = (context) => {
    contexts.push(context);
    return inspect(context);
  };
  const memory = {
    remember: async (note) => notes.push(note),
    notesFor: async () => ["an earlier note"],
  };
  await runParcel({ ...job, memory });
  assert.deepEqual([inputs[0].testDiff, inputs[0].cacheDir, inputs[0].runner.kind], [testDiff, "/cache", "node-test"]);
  assert.deepEqual([contexts[0].real, contexts[0].notes], [false, ["an earlier note"]]);
  assert.deepEqual(notes.map((note) => note.kind), ["convention", "void", "void"]);
  assert.doesNotMatch(notes[1].text, /@/);

  const forgetful = quick();
  const fail = async () => {
    throw new Error("memory is gone");
  };
  assert.equal((await runParcel({ ...forgetful, memory: { remember: fail, notesFor: fail } })).outcome, "SEIZED");
  assert.ok(forgetful.events().some((event) => event.data.where === "memory pk-104"));
});

test("saved claims are neutral and the exhibit's README names nobody", async () => {
  const job = quick();
  const claim = { changedBehaviour: "a bug by @someone", before: "returns 1", after: "returns 2, ask @someone" };
  job.officers.inspect = async () => ({ kind: "exhibit", source: "// t", claim });
  let files;
  job.officers.xray = async (context) => {
    files = context.files;
    return { status: "clean" };
  };
  const result = await runParcel(job);
  assert.doesNotMatch(JSON.stringify(result.claim) + files["README.md"], /@|bug/);
  for (const words of [
    "A behaviour change the description doesn't mention", "returns 1", "returns 2", "licence",
    "node --test night-customs-exhibit.test.mjs", "not a verdict",
  ]) assert.ok(files["README.md"].includes(words), words);
});

test("budget headroom stops before an inspection and before a rework", async () => {
  const parts = liveParts(async () => assert.fail("nothing may run"));
  const officers = createLiveOfficers(parts);
  parts.budget.record({ task: "ask", costUsd: 4.7, status: "completed" });
  const context = { parcel: { id: "pk-104" }, runDir: parts.runDir, dir: join(parts.runDir, "inspect") };
  await assert.rejects(officers.inspect(context), BudgetExceededError);
  await assert.rejects(officers.inspect({ ...context, rework: { findings: [] } }), BudgetExceededError);
  assert.equal(parts.calls.length, 0);
});

test("a real parcel without a confined Tirion is held and the Inspector never runs", async () => {
  const parts = liveParts(async () => assert.fail("nothing may run"));
  const confine = (command, args) => ({ command, args, confined: false });
  const live = createLiveOfficers({ ...parts, confine });
  const { provider } = quick().officers;
  const parcel = { ...parcelOf("pk-104"), fixture: undefined, repo: "toss/es-toolkit" };
  const result = await runParcel({ ...parts, parcel, officers: { ...live, provider }, unpack: fakeUnpack });
  assert.deepEqual([result.outcome, result.reason], ["HELD", "the OS sandbox is not available, so the Inspector was not run"]);
  assert.equal(parts.calls.length, 0);
});

test("a confined Inspector runs wrapped, and a killed run is booked once and collected", async () => {
  const parts = liveParts(async ({ dir }) => {
    writeFileSync(join(dir, "exhibit", "exhibit.test.mjs"), "// t");
    writeFileSync(join(dir, "exhibit", "claim.json"), JSON.stringify(RECORDING.inspect.claim));
    const text = JSON.stringify({ ...JSON.parse(resultText), session_id: "s-1" });
    writeFileSync(join(dir, "..", "inspect-result.json"), text);
    return { status: "succeeded", resultText: text, timedOut: false };
  });
  const confine = (command, args) => ({ command: "wrapper", args: [command, ...args], confined: true });
  const officers = createLiveOfficers({ ...parts, confine });
  const context = {
    parcel: { id: "pk-104" }, real: true, runDir: parts.runDir, dir: join(parts.runDir, "inspect"),
    baseDir: join(ROOT, "fixtures", "library"), headDir: join(ROOT, "fixtures", "library"), diff: "", declared: [],
  };
  assert.equal(await officers.reconcileInspect(context), undefined, "nothing to reconcile yet");
  assert.equal((await officers.inspect(context)).kind, "exhibit");
  const [{ binary, args }] = parts.calls;
  assert.equal(binary, "wrapper");
  assert.equal(args[args.indexOf("--max-model-requests") + 1], "60");
  assert.equal(args[args.indexOf("--shell-sandbox") + 1], "external");

  // A second ledger stands for the one that never heard of the run.
  const budget = createBudget({ file: join(parts.runDir, "other-spend.jsonl"), capUsd: 5 });
  const restarted = createLiveOfficers({ ...parts, budget, confine });
  assert.equal((await restarted.reconcileInspect(context)).kind, "exhibit");
  await restarted.reconcileInspect(context);
  assert.equal(budget.totalUsd(), 0.25);
  rmSync(join(context.dir, "exhibit", "claim.json"));
  assert.equal(await restarted.reconcileInspect(context), undefined, "a half exhibit is run again");
});

test("an unmarked recording is refused", () => {
  const file = join(temp, "unmarked.json");
  writeFileSync(file, "{}");
  assert.throws(() => createRecordedOfficers({ recordingFile: file }), /not marked/);
});
