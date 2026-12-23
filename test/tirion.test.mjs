import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BudgetExceededError, createBudget } from "../src/budget.mjs";
import { confine as sandboxExec, profileFor, runProcess, secretDirs } from "../src/process.mjs";
import { confinedTirion, createTirion, parseTirionResult, recordTirionRun, sandboxMode, tirionArgs, tirionEnv } from "../src/tirion.mjs";

const fake = fileURLToPath(new URL("helpers/fake-tirion.mjs", import.meta.url));
const sample = (name) => readFileSync(new URL(`../docs/tirion/results/${name}`, import.meta.url), "utf8");
const runFake = (_binary, args, options) => runProcess(process.execPath, [fake, ...args], options);

function setup(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "nc-tirion-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const budget = createBudget({ file: join(dir, "ledger.jsonl"), capUsd: options.capUsd ?? 5 });
  const tirion = createTirion({ budget, run: runFake, ...options });
  const call = (prompt, extra) => tirion.call({ prompt, task: "desk", mode: "ask", cwd: dir, ...extra });
  const entries = () => readFileSync(join(dir, "ledger.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  return { dir, budget, call, entries };
}

const valuesOf = (args, flag) => args.filter((_, index) => args[index - 1] === flag);

test("tirionArgs builds the headless launch and never allows the network", () => {
  const args = tirionArgs({
    mode: "build", model: "m", cwd: "/w", timeoutSec: 60.2, sandbox: { flag: "best-effort" },
    outputSchema: { type: "object" }, resultFile: "/r.json", denyTools: ["shell"],
  });
  const expected = {
    "--prompt": "-", "--mode": "build", "--build-provider-profile": "anthropic", "--build-base-model": "m",
    "--format": "result-json", "--prompt-permission-mode": "fail-on-ask", "--access": "workspace",
    "--timeout": "61", "--shell-sandbox": "best-effort", "--deny-tool": "shell",
    "--output-schema": '{"type":"object"}', "--result-file": "/r.json", "-C": "/w",
  };
  for (const [flag, value] of Object.entries(expected)) assert.deepEqual(valuesOf(args, flag), [value], flag);
  assert.ok(args.includes("--no-memory-auto-save") && args.includes("--no-subagents"));
  assert.ok(!args.some((arg) => arg.startsWith("--allow-network")));
});

test("tirionArgs denies all tools in ask mode, defaults to a required sandbox and rejects gaps", () => {
  const args = tirionArgs({ mode: "ask", model: "m", cwd: "/w", outputSchema: "@s.json" });
  assert.deepEqual(valuesOf(args, "--deny-tool"), ["*"]);
  assert.deepEqual(valuesOf(args, "--shell-sandbox"), ["required"]);
  assert.deepEqual(valuesOf(args, "--output-schema"), ["@s.json"]);
  assert.deepEqual(valuesOf(tirionArgs({ mode: "ask", model: "m", cwd: "/w", sandbox: "off" }), "--shell-sandbox"), ["required"]);
  assert.throws(() => tirionArgs({ mode: "ask", model: "m" }), TypeError);
  assert.throws(() => tirionArgs({ mode: "ask", model: "m", cwd: "/w", timeoutSec: 0 }), TypeError);
});

test("tirionEnv passes only the allowlist", () => {
  const source = { PATH: "p", HOME: "h", USER: "u", ANTHROPIC_API_KEY: "k", GITHUB_TOKEN: "t" };
  assert.deepEqual(tirionEnv(source), { PATH: "p", HOME: "h", USER: "u", DO_NOT_TRACK: "1" });
});

test("sandboxMode is degraded unless confinement is proven", () => {
  assert.deepEqual(sandboxMode({ canConfine: true }), { flag: "required", degraded: false });
  assert.deepEqual(sandboxMode({ canConfine: () => true }), { flag: "required", degraded: false });
  for (const canConfine of [false, undefined, () => false, "yes"]) {
    assert.deepEqual(sandboxMode({ canConfine }), { flag: "best-effort", degraded: true });
  }
});

test("parses the real result samples", () => {
  const good = parseTirionResult(sample("T01.json"));
  assert.equal(good.ok, true);
  assert.equal(good.costUsd, 0.250782);
  assert.equal(good.model, "claude-sonnet-5-6");
  assert.equal(good.sessionId, "sess_5bded1395a2f32ad");
  assert.equal(good.sandboxDegraded, true);
  const schema = parseTirionResult(sample("sample-schema.json"));
  assert.equal(schema.costUsd, 0.001914);
  assert.ok(Array.isArray(schema.structured.declared));
  const denied = parseTirionResult(sample("T08-denied.json"));
  assert.equal(denied.ok, false);
  assert.equal(denied.exitStatus, "failed");
  assert.equal(denied.costUsd, 0.132971);
  assert.match(denied.error, /permission/);
});

test("malformed or partial results fail without throwing", () => {
  for (const text of ["", "{", "null", "[1]", "7", undefined]) {
    const result = parseTirionResult(text);
    assert.equal(result.ok, false, String(text));
    assert.equal(result.costUsd, null);
  }
  assert.equal(parseTirionResult("{}").ok, false);
  const unpriced = { usage: { session: { estimated_usd_micros: 0, pricing: [{ accounting_unavailable: true }] } } };
  assert.equal(parseTirionResult(JSON.stringify(unpriced)).costUsd, null);
});

test("a successful call feeds stdin, scrubs the env and records the cost", async (t) => {
  const { dir, budget, call, entries } = setup(t);
  const result = await call("hello");
  assert.equal(result.ok, true);
  assert.equal(result.sandboxDegraded, false);
  const seen = JSON.parse(result.text);
  assert.equal(seen.prompt, "hello");
  assert.ok(seen.cwd.endsWith(dir.split("/").at(-1)));
  assert.ok(!seen.env.includes("NODE_TEST_CONTEXT"));
  assert.equal(budget.totalUsd(), 0.25);
  assert.equal(entries()[0].status, "completed");
  assert.equal(entries()[0].task, "desk");
});

test("failed, garbled and hung runs are all recorded", async (t) => {
  const hurried = (binary, args, options) => runFake(binary, args, { ...options, timeoutMs: 400 });
  const { budget, call, entries } = setup(t, { sandbox: sandboxMode({ canConfine: false }) });
  const failed = await call("FAKE:fail");
  assert.deepEqual([failed.ok, failed.error, failed.sandboxDegraded], [false, "permission refused", true]);
  const garbled = await call("FAKE:garbage");
  assert.equal(garbled.ok, false);
  assert.deepEqual(entries().map((entry) => entry.status), ["failed", "unreadable"]);
  assert.equal(budget.totalUsd(), 0.75);

  const slow = setup(t, { run: hurried });
  const hung = await slow.call("FAKE:hang");
  assert.deepEqual([hung.ok, hung.error], [false, "tirion timed out"]);
  assert.equal(slow.entries()[0].status, "timeout");
  assert.equal(slow.budget.totalUsd(), 0.5);
});

test("a good result from a process that failed is not a success", async (t) => {
  const run = async (...spec) => ({ ...(await runFake(...spec)), code: 1 });
  const { call, entries } = setup(t, { run });
  const result = await call("hello");
  assert.equal(result.ok, false);
  assert.match(result.error, /exited with 1/);
  assert.equal(entries()[0].status, "failed");
});

test("a run that rejects, or a binary that cannot run tirion flags, is a recorded failure", async (t) => {
  const broken = setup(t, { run: async () => { throw new Error("spawn exploded"); } });
  assert.match((await broken.call("x")).error, /spawn exploded/);
  assert.equal(broken.budget.totalUsd(), 0.5);
  const real = setup(t, { binary: process.execPath, run: undefined });
  assert.equal((await real.call("x")).ok, false);
  assert.equal(real.budget.totalUsd(), 0.5);
});

test("an exhausted budget stops the call before anything runs", async (t) => {
  const run = () => assert.fail("must not run");
  const { call } = setup(t, { capUsd: 0, run });
  await assert.rejects(call("x"), BudgetExceededError);
});

test("maxModelRequests is passed on only as a positive whole number", () => {
  const base = { mode: "build", model: "m", cwd: "/w" };
  assert.deepEqual(valuesOf(tirionArgs({ ...base, maxModelRequests: 12 }), "--max-model-requests"), ["12"]);
  assert.ok(!tirionArgs(base).includes("--max-model-requests"));
  for (const maxModelRequests of [0, 1.5, "3"]) assert.throws(() => tirionArgs({ ...base, maxModelRequests }), TypeError);
});

test("confinedTirion opens only its own sign-in and the network", (t) => {
  const { dir } = setup(t);
  const home = join(dir, "home");
  for (const name of [".tirion", ".ssh", "Library/Keychains"]) mkdirSync(join(home, name), { recursive: true });
  const args = tirionArgs({ mode: "build", model: "m", cwd: dir, resultFile: "/r/out.json" });
  let asked;
  const confine = (command, wrappedArgs, options) => {
    asked = options;
    return { command: "box", args: [command, ...wrappedArgs], confined: true };
  };
  const launch = confinedTirion({ binary: "t", args, dir, home, confine });
  assert.deepEqual([launch.command, launch.args[0], launch.confined, launch.env.HOME], ["box", "t", true, home]);
  assert.deepEqual(valuesOf(launch.args, "--shell-sandbox"), ["external"]);
  assert.deepEqual(asked.readWrite, [dir, join(home, ".tirion")]);
  assert.deepEqual(asked.readOnly, [join(home, "Library/Keychains")]);
  assert.ok(asked.denyRead.includes(join(home, ".ssh")));
  assert.deepEqual([asked.network, asked.writeFiles], [true, ["/r/out.json"]]);
  const bare = confinedTirion({ args: ["--x"], dir, home: join(dir, "none"), confine });
  assert.deepEqual(bare.args, ["tirion", "--x", "--shell-sandbox", "external"]);
  assert.deepEqual([asked.readOnly, asked.writeFiles], [[], []]);
});

test("the profile opens Tirion's own support folder and no sibling of it", (t) => {
  const { dir } = setup(t);
  const home = join(realpathSync(dir), "home");
  const support = join(home, "Library/Application Support");
  for (const name of ["Tirion", "Other"]) mkdirSync(join(support, name), { recursive: true });
  const confine = (command, args, options) => sandboxExec(command, args, { ...options, available: true });
  const launch = confinedTirion({ args: [], dir, home, confine });
  const profile = launch.args[1];
  const allows = profile.split("\n").filter((line) => line.startsWith("(allow file-read* ") || line.startsWith("(allow file-write*"));
  assert.equal(allows.filter((line) => line.includes(`(subpath "${support}/Tirion")`)).length, 2);
  assert.ok(profile.includes(`(deny file-read* (subpath "${support}"))`));
  assert.ok(!allows.some((line) => line.includes(`(subpath "${support}")`) || line.includes("Other")));
  // Its parents can be opened by name only, after every deny.
  const literals = allows.find((line) => line.startsWith("(allow file-read* (literal "));
  assert.ok(literals.includes(`(literal "${support}")`));
  assert.ok(profile.indexOf(literals) > profile.lastIndexOf("(deny file-read*"));

  const tests = profileFor({ readWrite: [dir], denyRead: secretDirs(home) });
  assert.ok(tests.includes(`(deny file-read* (subpath "${support}"))`));
  assert.ok(!tests.includes(`${support}/Tirion`));
});

test("tool errors and denials are reported, and null when missing", () => {
  const tools = (value) => parseTirionResult(JSON.stringify({ tools: value })).tools;
  assert.deepEqual(tools({ errors: 1, denials: 0 }), { errors: 1, denials: 0 });
  assert.deepEqual(tools({ errors: "1" }), { errors: null, denials: null });
  assert.deepEqual(parseTirionResult("").tools, { errors: null, denials: null });
});

test("confinedTirion leaves the command unchanged when confinement is unavailable", () => {
  const args = ["--shell-sandbox", "required"];
  const confine = (command, wrappedArgs) => ({ command, args: wrappedArgs, confined: false });
  const launch = confinedTirion({ binary: "t", args, dir: "/d", home: "/nowhere", confine });
  assert.deepEqual([launch.command, launch.args, launch.confined], ["t", args, false]);
});

test("a call without headroom for itself does not start", async (t) => {
  const run = () => assert.fail("must not run");
  const { call } = setup(t, { capUsd: 0.04, run });
  await assert.rejects(call("x"), BudgetExceededError);
});

test("recordTirionRun records runs started elsewhere", (t) => {
  const { budget, entries } = setup(t);
  const good = recordTirionRun(budget, { task: "inspect", resultText: sample("T01.json"), sandboxDegraded: false });
  assert.equal(good.sandboxDegraded, true);
  const bad = recordTirionRun(budget, { task: "inspect", resultText: "", sandboxDegraded: false });
  assert.equal(bad.ok, false);
  assert.deepEqual(entries().map((entry) => [entry.task, entry.costUsd, entry.sandboxDegraded]), [
    ["inspect", 0.250782, true],
    ["inspect", null, false],
  ]);
});
