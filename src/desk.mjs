import { DATA_RULE, keyProblem, parseStrictJson, untrusted } from "./json-reply.mjs";

const MAX_ITEMS = 20;

const INSTRUCTIONS = `You are the Desk Officer at a customs desk for pull requests.
You see only a pull request's title and description, never its code.
List the behaviour changes that the text itself declares: things a user of the code would observe working differently.
${DATA_RULE}
A refactor or performance claim does not declare a behaviour change. Do not guess at changes the text does not state.
For each item, "quote" is the words of the title or description that declare it, copied exactly.
Reply with one JSON object and nothing else:
{"declared":[{"change":"...","quote":"..."}]}
At most ${MAX_ITEMS} items. If nothing is declared, reply {"declared":[]}.`;

export function deskAgentSpec(modelId) {
  return { id: "desk-officer", name: "Desk Officer", instructions: INSTRUCTIONS, model: modelId, tools: [] };
}

/** Takes the title and body only, so nothing else about the parcel can reach the desk. */
export function deskInput({ title, body }) {
  return [
    "List the behaviour changes this pull request declares.",
    DATA_RULE,
    untrusted("PR TITLE", title),
    untrusted("PR DESCRIPTION", body),
  ].join("\n\n");
}

const filled = (value) => typeof value === "string" && value.trim() !== "";

function itemProblem(item) {
  const keys = keyProblem(item, ["change", "quote"]);
  if (keys) return keys;
  return filled(item.change) && filled(item.quote) ? undefined : "change and quote must be non-empty text";
}

function replyProblem(value) {
  const keys = keyProblem(value, ["declared"]);
  if (keys) return keys;
  if (!Array.isArray(value.declared)) return "declared is not a list";
  if (value.declared.length > MAX_ITEMS) return `more than ${MAX_ITEMS} items`;
  return value.declared.map(itemProblem).find(Boolean);
}

export function parseDeskReply(text) {
  const { ok, value, error } = parseStrictJson(text, replyProblem);
  return { ok, declared: ok ? value.declared : [], error };
}
