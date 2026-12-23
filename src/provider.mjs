import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOmegaModelProviderAdapter } from "@future-agi/omega-model-provider-adapter";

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

function flatten(messages) {
  if (!messages?.length) throw new Error("the model request has no messages");
  return messages.map((message) => `## ${message.role}\n${textOf(message.content)}`).join("\n\n");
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
    const prompt = flatten(request.messages);
    const result = await withEmptyDir(cwd, (dir) => tirion.call({ prompt, task, mode: "ask", cwd: dir }));
    if (!result.ok) throw new Error(`tirion ask failed for ${task}: ${result.error}`);
    const { text, usage, sessionId, costUsd, model, sandboxDegraded } = result;
    return { content: text, toolCalls: [], usage, raw: { sessionId, costUsd, model, sandboxDegraded } };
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
    const content = await replyFor(request);
    if (typeof content !== "string") throw new TypeError(`no recorded reply for agent ${request.agent?.id}`);
    return { content, toolCalls: [], raw: { recorded: true } };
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
