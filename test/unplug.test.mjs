import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { judge, main, PLUGS } from "../src/unplug.mjs";

async function unplug(argv, deps = {}) {
  const lines = [];
  const code = await main(argv, { print: (line) => lines.push(line), ...deps });
  return { code, text: lines.join("\n") };
}

for (const at of PLUGS) {
  test(`plug pulled during ${at}: nothing finished runs twice`, { timeout: 20_000 }, async () => {
    const { code, text } = await unplug(at === "xray" ? [] : ["--at", at]);
    assert.equal(code, 0, text);
    assert.match(text, /^RECORDED/);
    assert.match(text, new RegExp(`${at} +cut off +ran`));
    assert.match(text, /unpack +finished +reused/);
    assert.match(text, /"inspect" happened 1 time/);
    assert.match(text, /"push" happened 1 time/);
    assert.match(text, /outcome: SEIZED/);
    assert.match(text, /hash chain: verifies/);
  });
}

test("an unknown plug point is refused", async () => {
  assert.equal((await unplug(["--at", "lunch"])).code, 1);
});

// A stand-in child that ends at once, leaving the "hung" marker behind when asked to.
function fake(exits, { hung }) {
  return (command, args) => {
    const child = new EventEmitter();
    const [code, marker] = [exits.shift(), join(args[2], "hung")];
    child.kill = () => {};
    if (hung) writeFileSync(marker, "");
    writeFileSync(join(args[2], "events.jsonl"), "");
    setImmediate(() => code === "error" ? child.emit("error", new Error("x")) : child.emit("exit", code));
    return child;
  };
}

test("a child that never reaches the step, or never finishes, is a failure", async () => {
  const early = await unplug([], { spawn: fake(["error"], { hung: false }) });
  assert.equal(early.code, 1);
  assert.match(early.text, /ended before reaching xray/);
  const unfinished = await unplug([], { spawn: fake([0, 1], { hung: true }) });
  assert.equal(unfinished.code, 1);
  assert.match(unfinished.text, /did not finish/);
});

test("the verdict fails on a repeated step, a repeated effect or a broken chain", () => {
  const event = (type, step) => ({ type, data: { step, reused: ["unpack"] } });
  const events = [event("step.started", "unpack"), event("step.finished", "unpack"), event("parcel.resumed")];
  const good = { events, cut: 2, effects: [{ effect: "push" }], chain: { ok: true } };
  assert.equal(judge(good).ok, true);
  assert.equal(judge({ ...good, chain: { ok: false } }).ok, false);
  assert.equal(judge({ ...good, effects: [{ effect: "push" }, { effect: "push" }] }).ok, false);
  const twice = judge({ ...good, events: [...events, event("step.started", "unpack")] });
  assert.equal(twice.ok, false);
  assert.equal(twice.rows[0].after, "ran AGAIN");
});
