import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { toolFailures } from "../src/tool-events.mjs";

const sample = readFileSync(new URL("fixtures/tirion-tool-events.jsonl", import.meta.url), "utf8");
const started = (id, name, args) => ({ type: "tool_call_started", data: { call_id: id, name, arguments: args } });
const done = (id, tool, status, error) => ({ type: "tool_call_completed", data: { call_id: id, tool_name: tool, status, content: { error } } });
const read = (...events) => toolFailures(`${events.map((event) => JSON.stringify(event)).join("\n")}\n`);
const call = (id, tool, path, status = "Success", error = undefined) => [started(id, tool, { path }), done(id, tool, status, error)];

test("reads the real sample: a failed read and a failed write", () => {
  const { readable, failures } = toolFailures(sample);
  assert.equal(readable, true);
  assert.deepEqual(failures.map(({ tool, write, recovered }) => [tool, write, recovered]), [
    ["read_slice", false, false],
    ["write_file", true, false],
  ]);
  assert.match(failures[1].error, /Permission denied/);
});

test("a failed write is recovered only by a later good write on the same path", () => {
  const failed = call("1", "write_file", "a", "Error", "no");
  const recovered = (...later) => read(...failed, ...later).failures[0].recovered;
  assert.equal(recovered(...call("2", "write_file", "./a")), true);
  assert.equal(recovered(started("2", "apply_patch", { operations: [{ path: "a" }] }), done("2", "apply_patch", "Success")), true);
  assert.equal(recovered(...call("2", "write_file", "b")), false);
  assert.equal(recovered(...call("2", "read_slice", "a")), false);
  assert.equal(read(...call("0", "write_file", "a"), ...failed).failures[0].recovered, false);
});

test("a failed apply_patch is recovered by any later good file write", () => {
  const failed = call("1", "apply_patch", undefined, "Denied");
  assert.equal(read(...failed, ...call("2", "write_file", "z")).failures[0].recovered, true);
  assert.equal(read(...failed, ...call("2", "memory", "z")).failures[0].recovered, false);
  assert.equal(read(...failed).failures[0].error, "status Denied");
});

test("a denied shell is not a write failure, and a call without a result is", () => {
  for (const [status, error] of [["Denied"], ["Error", "denied by --deny-tool"]]) {
    assert.equal(read(...call("1", "shell", undefined, status, error)).failures[0].write, false);
  }
  assert.equal(read(...call("1", "shell", undefined, "Error", "disk full")).failures[0].write, true);
  assert.deepEqual(read(started("1", "write_file", { path: "a" })).failures, [
    { tool: "write_file", error: "status no result", write: true, recovered: false },
  ]);
});

test("anything unparseable or empty is unreadable", () => {
  for (const text of ["", "  \n", undefined, "nope", `${sample}{"type":`, '{"final_text":"x"}', "[1]"]) {
    assert.deepEqual(toolFailures(text), { readable: false, failures: [] }, String(text));
  }
});
