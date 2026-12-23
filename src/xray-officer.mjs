// The officer may look at the x-ray and suggest; code decides what happens to the exhibit.
import { tool } from "@future-agi/omega-core";
import { DATA_RULE, keyProblem, parseStrictJson, untrusted } from "./json-reply.mjs";

const TOOL_NAME = "read_xray";
const MAX_NOTE = 800;
const ACTIONS = new Set(["rework", "remove", "clean"]);
const PENDING = new Set(["not-scanned", "unreachable"]);
const FAILED = new Set(["issues", "gate-failed"]);

const INSTRUCTIONS = `You are the X-ray Officer at a customs desk for pull requests.
Call the tool ${TOOL_NAME} to see what the scanner says about the exhibit test. Never answer before you have called it.
${DATA_RULE}
Then answer "clean" when the scanner reports no problem, "rework" when its issues can be fixed without changing what the test proves, or "remove" when they cannot.
For "rework", "note" tells the test's author what to fix, in at most ${MAX_NOTE} characters.
Reply with one JSON object and nothing else:
{"action":"rework"|"remove"|"clean","note":"..."}`;

export function xrayOfficerSpec(modelId, tools = [TOOL_NAME]) {
  const names = tools.map((entry) => (typeof entry === "string" ? entry : entry.name));
  return { id: "xray-officer", name: "X-ray Officer", instructions: INSTRUCTIONS, model: modelId, tools: names };
}

/** The query is fixed here, so the agent cannot choose the PR, commit or paths. */
export function createXrayTool({ reader, query, onResult }) {
  return tool({
    name: TOOL_NAME,
    description: "Reads the scanner's result for the exhibit under inspection. Takes no arguments.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnly: true },
    async execute() {
      const result = await reader.read(query);
      onResult?.(result);
      const { status, gate, issues } = result;
      return { status, gate, issues };
    },
  });
}

export function xrayOfficerInput({ exhibitSource, attempt }) {
  return [
    `Read the x-ray of this exhibit and decide. This is attempt ${Number(attempt)}.`,
    DATA_RULE,
    untrusted("EXHIBIT TEST", exhibitSource),
  ].join("\n\n");
}

function replyProblem(value) {
  const keys = keyProblem(value, ["action", "note"]);
  if (keys) return keys;
  return ACTIONS.has(value.action) && typeof value.note === "string" ? undefined : "unknown action or note";
}

const decision = (action, reason, note = "") => ({ action, note, reason });

function onIssues(replyText, attempt, maxAttempts) {
  if (!Number.isInteger(attempt) || attempt < 1 || attempt > maxAttempts) return decision("remove", "no rework attempts left");
  const { ok, value } = parseStrictJson(replyText, replyProblem);
  if (!ok) return decision("remove", "the officer's reply was malformed");
  if (value.action !== "rework") return decision("remove", "the officer did not ask for rework");
  const note = value.note.trim();
  if (note === "" || note.length > MAX_NOTE) return decision("remove", `the rework note is not 1 to ${MAX_NOTE} characters`);
  return decision("rework", "the officer asked for rework", note);
}

/** `seen` is what the tool really returned, never what the agent says it saw. */
export function decideXray({ replyText, seen, attempt, maxAttempts = 2 }) {
  if (!seen) return decision("hold", "the officer never read the x-ray");
  if (seen.status === "clean") return decision("clean", "the x-ray is clean");
  if (PENDING.has(seen.status)) return decision("wait", `the x-ray is ${seen.status}`);
  if (!FAILED.has(seen.status)) return decision("hold", "the x-ray status is unknown");
  if (seen.status === "gate-failed") return decision("remove", "the quality gate failed");
  return onIssues(replyText, attempt, maxAttempts);
}

/** For the Inspector's rework task, which wraps the whole list as untrusted data. */
export function reworkFindings({ note, issues }) {
  return [{ rule: "x-ray officer", message: note }, ...(issues ?? [])];
}
