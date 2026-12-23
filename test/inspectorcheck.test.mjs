import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "../src/inspectorcheck.mjs";

const valueOf = (args, flag) => args[args.indexOf(flag) + 1];
const DENY = "kernel: Sandbox: tirion(1) deny(1) file-read-data /Users/someone/Library/Application Support";

function setup(t, { writes = true, log = { code: 0, stdout: `${DENY}\n${DENY}\n` }, confined = true } = {}) {
  const rootDir = mkdtempSync(join(tmpdir(), "nc-check-"));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const lines = [];
  const calls = [];
  const exec = async (command, args, options) => {
    calls.push({ command, args, options });
    if (command === "/usr/bin/log") return log;
    if (writes) {
      writeFileSync(join(options.cwd, "hello.txt"), "hello");
      writeFileSync(join(options.cwd, "note.txt"), "two\n");
      writeFileSync(valueOf(args, "--result-file"), JSON.stringify({ usage: { session: { estimated_usd_micros: 1200 } } }));
    }
    const event = { type: "tool_call_completed", data: { call_id: "1", tool_name: "write_file", status: "Error", content: { error: "not permitted" } } };
    return { code: 0, stdout: `${JSON.stringify(event)}\n`, stderr: "", durationMs: 2500 };
  };
  const confine = (command, args) => ({ command: "box", args: [command, ...args], confined });
  const run = () => main({ rootDir, home: rootDir, exec, confine, log: (line) => lines.push(line) });
  return { rootDir, lines, calls, run };
}

test("passes when both files are right, with the Inspector's own arguments, and cleans up", async (t) => {
  const { rootDir, lines, calls, run } = setup(t);
  assert.equal(await run(), 0);
  assert.deepEqual(lines, ["PASS  inspector check: it wrote and edited under the sandbox (2.5 s, $0.0012)"]);
  const [{ args }] = calls;
  assert.deepEqual(["--format", "--build-base-model", "--max-model-requests", "--timeout", "--deny-tool"].map((flag) => valueOf(args, flag)),
    ["jsonl", "claude-haiku-5-5", "6", "90", "shell"]);
  assert.deepEqual(readdirSync(join(rootDir, "work")), []);
});

test("a failure prints the tool errors and each denial once", async (t) => {
  const { rootDir, lines, run } = setup(t, { writes: false });
  assert.equal(await run(), 1);
  assert.match(lines[0], /^FAIL .*cost unknown/);
  assert.ok(lines.includes("tool error: write_file: not permitted"));
  assert.deepEqual(lines.filter((line) => line.startsWith("deny(")), ["deny(1) file-read-data ~/Library/Application Support"]);
  assert.deepEqual(readdirSync(join(rootDir, "work")), []);
});

test("an unreadable sandbox log is said in one line", async (t) => {
  const { lines, run } = setup(t, { writes: false, log: { code: 1, stdout: "" } });
  assert.equal(await run(), 1);
  assert.equal(lines.at(-1), "the sandbox log could not be read");
});

test("without the sandbox nothing is run", async (t) => {
  const { rootDir, lines, calls, run } = setup(t, { confined: false });
  assert.equal(await run(), 1);
  assert.equal(calls.length, 0);
  assert.match(lines[0], /nothing was run/);
  assert.deepEqual(readdirSync(join(rootDir, "work")), []);
});

test("a run that throws is a failure and leaves nothing behind", async (t) => {
  const { rootDir, lines } = setup(t);
  const exec = async () => {
    throw new Error("boom");
  };
  const confine = (command, args) => ({ command, args, confined: true });
  assert.equal(await main({ rootDir, home: rootDir, exec, confine, log: (line) => lines.push(line) }), 1);
  assert.match(lines[0], /could not run: boom/);
  assert.deepEqual(readdirSync(join(rootDir, "work")), []);
});
