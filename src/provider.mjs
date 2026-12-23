import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOmegaModelProviderAdapter } from "@future-agi/omega-model-provider-adapter";
import { isPlainObject, keyProblem, parseStrictJson, untrusted } from "./json-reply.mjs";

function textOf(content) {
  if (typeof content === "string") return content;
  return content
    .map((part) => {
      // Dropping a part silently would have the officer judge less than it was given.
      if (part.type !== "text") throw new Error(`the model door carries text only, not ${part.type}`);
      return part.text;
    })
    .join("\n");
}

const toolJson = (tool, args) => JSON.stringify({ tool, arguments: args });

function section(message) {
  const text = textOf(message.content);
  if (message.role === "tool") {
    const name = message.name ?? "unknown";
    return `## tool ${name}\n${untrusted(`RESULT OF ${name}`, text)}`;
  }
  // An earlier tool turn has no text of its own; without the call the model would ask again.
  const calls = (message.toolCalls ?? []).map((call) => toolJson(call.name, call.arguments));
  return `## ${message.role}\n${[text, ...calls].filter(Boolean).join("\n")}`;
}

function toolSection(tools) {
  const listed = tools.map(({ name, description, inputSchema }) =>
    `- ${name}: ${description}\n  inputSchema: ${JSON.stringify(inputSchema)}`);
  return [
    "## tools",
    ...listed,
    'To use a tool reply with exactly one JSON object {"tool":"<name>","arguments":{...}} and nothing else; otherwise answer normally.',
  ].join("\n");
}

function flatten(messages, tools) {
  if (!messages?.length) throw new Error("the model request has no messages");
  const sections = messages.map(section);
  if (tools?.length) sections.push(toolSection(tools));
  return sections.join("\n\n");
}

function toolProblem(value) {
  const keys = keyProblem(value, ["tool", "arguments"]);
  if (keys) return keys;
  return typeof value.tool === "string" && isPlainObject(value.arguments) ? undefined : "not a tool call";
}

function turn(content, request) {
  const call = parseStrictJson(content, toolProblem);
  if (!call.ok || !request.tools?.length) return { content, toolCalls: [] };
  const { tool: name, arguments: args } = call.value;
  if (!request.tools.some((offered) => offered.name === name)) throw new Error(`the model asked for an unknown tool: ${name}`);
  // The message count grows every turn, so the id is unique in a run and stable on replay.
  return { content: "", toolCalls: [{ id: `call-${request.messages.length}`, name, arguments: args }] };
}

// A directory the caller supplies may hold nothing the agent could read (Tirion's own folder aside).
async function withEmptyDir(cwd, use) {
  if (cwd !== undefined) {
    const found = (await readdir(cwd)).filter((name) => name !== ".tirion");
    if (found.length > 0) throw new Error(`the ask directory is not empty: ${cwd}`);
    return use(cwd);
  }
  const fresh = await mkdtemp(join(tmpdir(), "nc-ask-"));
  try {
    return await use(fresh);
  } finally {
    await rm(fresh, { recursive: true, force: true });
  }
}

function adapter({ id, providerKind, providerModel, credentialRef, billing, generate }) {
  return createOmegaModelProviderAdapter({
    id,
    supports: ["text"],
    providerKind,
    providerModel,
    credentialRef,
    packageId: "night-customs",
    adapterFamily: providerKind,
    billing,
    generate,
  });
}

export function createTirionProvider({ tirion, id = "tirion:ask", cwd }) {
  async function generate({ request }) {
    request.signal?.throwIfAborted();
    const task = request.metadata?.task ?? request.agent?.id ?? "unknown";
    const prompt = flatten(request.messages, request.tools);
    const result = await withEmptyDir(cwd, (dir) => tirion.call({ prompt, task, mode: "ask", cwd: dir }));
    if (!result.ok) throw new Error(`tirion ask failed for ${task}: ${result.error}`);
    const { text, usage, sessionId, costUsd, model, sandboxDegraded } = result;
    return { ...turn(text, request), usage, raw: { sessionId, costUsd, model, sandboxDegraded } };
  }

  return adapter({
    id,
    providerKind: "tirion-cli",
    providerModel: tirion.model,
    credentialRef: "tirion:local-sign-in",
    billing: "paid",
    generate,
  });
}

export function createRecordedProvider({ id = "recorded", replies }) {
  const used = new Map();

  function replyFor(request) {
    const agentId = request.agent?.id;
    const reply = Object.hasOwn(replies, agentId) ? replies[agentId] : undefined;
    if (typeof reply === "function") return reply(request);
    if (!Array.isArray(reply)) return reply;
    const index = used.get(agentId) ?? 0;
    used.set(agentId, index + 1);
    return reply[index];
  }

  async function generate({ request }) {
    const reply = await replyFor(request);
    const asksForTool = isPlainObject(reply) && !toolProblem(reply);
    if (asksForTool && !request.tools?.length) throw new Error(`the model asked for an unknown tool: ${reply.tool}`);
    const content = asksForTool ? JSON.stringify(reply) : reply;
    if (typeof content !== "string") throw new TypeError(`no recorded reply for agent ${request.agent?.id}`);
    return { ...turn(content, request), raw: { recorded: true } };
  }

  return adapter({
    id,
    providerKind: "recorded",
    providerModel: "recorded",
    credentialRef: "none",
    billing: "free",
    generate,
  });
}
