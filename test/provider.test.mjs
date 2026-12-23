import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runAgent } from "@future-agi/omega-core";
import { BudgetExceededError, createBudget } from "../src/budget.mjs";
import { runProcess } from "../src/process.mjs";
import { createRecordedProvider, createTirionProvider } from "../src/provider.mjs";
import { createTirion } from "../src/tirion.mjs";

const fake = fileURLToPath(new URL("helpers/fake-tirion.mjs", import.meta.url));
const run = (_binary, args, options) => runProcess(process.execPath, [fake, ...args], options);
const spec = (model) => ({ id: "desk-officer", name: "Desk Officer", instructions: "Answer in JSON.", model, tools: [] });

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), "nc-provider-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function door(t, capUsd = 5) {
  const budget = createBudget({ file: join(tempDir(t), "ledger.jsonl"), capUsd });
  return { budget, tirion: createTirion({ budget, run }) };
}

const request = (content, extra = {}) => ({
  agent: spec("tirion:ask"), messages: [{ role: "user", content }], tools: [], modalities: ["text"], ...extra,
});

test("runAgent goes through tirion in ask mode from an empty directory", async (t) => {
  const { budget, tirion } = door(t);
  const provider = createTirionProvider({ tirion });
  const output = await runAgent(spec(provider.id), "what is declared?", { providers: [provider] });
  const seen = JSON.parse(output.content);
  assert.match(seen.prompt, /## system\n[\s\S]*Answer in JSON\.[\s\S]*## user\nwhat is declared\?/);
  assert.deepEqual(seen.files, []);
  assert.equal(seen.args[seen.args.indexOf("--mode") + 1], "ask");
  assert.equal(seen.args[seen.args.indexOf("--deny-tool") + 1], "*");
  assert.equal(existsSync(seen.cwd), false);
  assert.deepEqual([output.usage.inputTokens, output.usage.outputTokens], [100, 20]);
  assert.equal(budget.totalUsd(), 0.25);
  assert.equal(provider.billing, "paid");
});

test("the ledger task is the metadata task, else the agent id, else unknown", async () => {
  const tasks = [];
  const tirion = { model: "m", call: async ({ task }) => { tasks.push(task); return { ok: true, text: "t" }; } };
  const provider = createTirionProvider({ tirion });
  await provider.generate(request("a"));
  await provider.generate(request([{ type: "text", text: "b" }], { metadata: { task: "p1:desk" } }));
  await provider.generate(request("c", { agent: undefined }));
  assert.deepEqual(tasks, ["desk-officer", "p1:desk", "unknown"]);
});

test("a failed run throws, as does a spent budget", async (t) => {
  const { tirion } = door(t);
  const provider = createTirionProvider({ tirion });
  await assert.rejects(runAgent(spec(provider.id), "FAKE:fail", { providers: [provider] }), /permission refused/);
  const spent = createTirionProvider({ tirion: door(t, 0).tirion });
  await assert.rejects(spent.generate(request("x")), BudgetExceededError);
});

test("refuses a dirty directory, non-text content and an empty request before spending", async (t) => {
  const tirion = { model: "m", call: () => assert.fail("must not run") };
  const dir = tempDir(t);
  writeFileSync(join(dir, "diff.patch"), "secret");
  await assert.rejects(createTirionProvider({ tirion, cwd: dir }).generate(request("x")), /not empty/);
  const provider = createTirionProvider({ tirion });
  await assert.rejects(provider.generate(request([{ type: "image" }])), /text only/);
  await assert.rejects(provider.generate(request("x", { messages: [] })), /no messages/);
});

test("uses a supplied empty directory", async (t) => {
  const dir = tempDir(t);
  const tirion = { model: "m", call: async ({ cwd }) => ({ ok: true, text: cwd }) };
  const response = await createTirionProvider({ tirion, cwd: dir }).generate(request("x"));
  assert.equal(response.content, dir);
  assert.equal(existsSync(dir), true);
});

const offered = [{ name: "read_xray", description: "Reads the x-ray.", inputSchema: { type: "object" } }];

test("tool calls go through the text door and results come back with their tool name", async () => {
  const prompts = [];
  const replies = ['{"tool":"read_xray","arguments":{}}', '{"tool":"rm","arguments":{}}', '{"action":"clean"}'];
  const tirion = { model: "m", call: async ({ prompt }) => { prompts.push(prompt); return { ok: true, text: replies.shift() }; } };
  const provider = createTirionProvider({ tirion });
  const first = await provider.generate(request("go", { tools: offered }));
  assert.deepEqual([first.content, first.toolCalls], ["", [{ id: "call-1", name: "read_xray", arguments: {} }]]);
  assert.match(prompts[0], /read_xray: Reads the x-ray\.\n {2}inputSchema: \{"type":"object"\}[\s\S]*nothing else/);
  const messages = [
    { role: "assistant", content: "", toolCalls: first.toolCalls },
    { role: "tool", name: "read_xray", toolCallId: "call-1", content: '{"status":"clean"}' },
  ];
  await assert.rejects(provider.generate(request("x", { messages, tools: offered })), /unknown tool: rm/);
  assert.match(prompts[1], /## assistant\n\{"tool":"read_xray"[\s\S]*## tool read_xray\n[\s\S]*"status":"clean"/);
  const last = await provider.generate(request("x", { tools: offered }));
  assert.deepEqual([last.content, last.toolCalls], ['{"action":"clean"}', []]);
});

test("a recorded tool object becomes a call only for an offered tool", async () => {
  const reply = { tool: "read_xray", arguments: {} };
  const provider = createRecordedProvider({ replies: { "desk-officer": reply } });
  assert.equal((await provider.generate(request("x", { tools: offered }))).toolCalls[0].name, "read_xray");
  await assert.rejects(provider.generate(request("x")), /unknown tool/);
});

test("recorded replies drive runAgent in order and are marked recorded", async () => {
  const provider = createRecordedProvider({ replies: { "desk-officer": ["one", "two"] } });
  const ask = () => runAgent(spec(provider.id), "go", { providers: [provider] });
  assert.equal((await ask()).content, "one");
  assert.equal((await ask()).content, "two");
  await assert.rejects(ask(), /no recorded reply/);
  assert.equal(provider.billing, "free");
});

test("recorded replies may be strings or functions; a missing agent throws", async () => {
  const fixed = createRecordedProvider({ replies: { "desk-officer": "same" } });
  const response = await fixed.generate(request("x"));
  assert.deepEqual([response.content, response.raw.recorded], ["same", true]);
  const computed = createRecordedProvider({ replies: { "desk-officer": (asked) => asked.messages[0].content } });
  assert.equal((await computed.generate(request("echo"))).content, "echo");
  const none = createRecordedProvider({ replies: {} });
  await assert.rejects(none.generate(request("x")), /no recorded reply for agent desk-officer/);
});
