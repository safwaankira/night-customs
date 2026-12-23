import { DATA_RULE, keyProblem, parseStrictJson, untrusted } from "./json-reply.mjs";

const MIN_QUOTE = 12;
const VERDICTS = new Set(["declared", "undeclared", "unsure"]);

const INSTRUCTIONS = `You are the Appeals Officer at a customs desk for pull requests.
A test has shown a behaviour change. Decide only whether the pull request's title or description declared it.
${DATA_RULE}
A refactor or performance claim does not declare a behaviour change.
If a vague sentence could cover the change, answer "unsure".
"declared": quote the sentence of the title or description that declares the change.
"undeclared": quote the closest sentence of the title or description that you considered. Only if both are empty may the quote be empty.
A quote is copied word for word from the title or description, at least ${MIN_QUOTE} characters. A quote from anywhere else does not count.
Reply with one JSON object and nothing else:
{"verdict":"declared"|"undeclared"|"unsure","quote":"...","reason":"one or two sentences"}`;

export function appealsAgentSpec(modelId) {
  return { id: "appeals-officer", name: "Appeals Officer", instructions: INSTRUCTIONS, model: modelId, tools: [] };
}

export function appealsInput({ title, body, declared, claim, exhibitSource }) {
  // Rebuilt field by field: the Inspector's reasoning must not ride along.
  const stated = { changedBehaviour: claim?.changedBehaviour, before: claim?.before, after: claim?.after };
  const listed = (declared ?? []).map(({ change, quote }) => ({ change, quote }));
  return [
    "Was this behaviour change declared?",
    DATA_RULE,
    untrusted("PR TITLE", title),
    untrusted("PR DESCRIPTION", body),
    untrusted("DECLARED CHANGES", JSON.stringify(listed, null, 2)),
    untrusted("CLAIMED CHANGE", JSON.stringify(stated, null, 2)),
    untrusted("EXHIBIT TEST", exhibitSource),
  ].join("\n\n");
}

const unixLines = (text) => String(text ?? "").replaceAll("\r\n", "\n");

function replyProblem(value) {
  const keys = keyProblem(value, ["verdict", "quote", "reason"]);
  if (keys) return keys;
  if (!VERDICTS.has(value.verdict)) return "unknown verdict";
  return typeof value.quote === "string" && typeof value.reason === "string" ? undefined : "quote and reason must be text";
}

function quoted(quote, texts) {
  const wanted = unixLines(quote);
  return wanted.trim().length >= MIN_QUOTE && texts.some((text) => text.includes(wanted));
}

const unsure = (reason, quote = "") => ({ verdict: "unsure", quote, reason });

export function judgeAppeal(replyText, { title, body }) {
  const { ok, value, error } = parseStrictJson(replyText, replyProblem);
  if (!ok) return unsure(`the appeals reply was malformed: ${error}`);
  const { verdict, quote, reason } = value;
  const texts = [unixLines(title), unixLines(body)];
  const found = quoted(quote, texts);
  if (verdict === "unsure") return unsure(reason, found ? quote : "");
  const nothingToQuote = texts.join("").trim().length < MIN_QUOTE;
  if (found || (verdict === "undeclared" && quote === "" && nothingToQuote)) return { verdict, quote, reason };
  return unsure(`answered ${verdict}, but the quote is not ${MIN_QUOTE} or more characters taken word for word from the PR text`);
}
