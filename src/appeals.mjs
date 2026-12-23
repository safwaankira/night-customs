import { DATA_RULE, keyProblem, parseStrictJson, untrusted } from "./json-reply.mjs";

const MIN_QUOTE = 12;
const MIN_DESCRIPTION = 40;
const MAX_TEST_DIFF = 20_000;
const VERDICTS = new Set(["declared", "undeclared", "unsure"]);

const INSTRUCTIONS = `You are the Appeals Officer at a customs desk for pull requests.
A test has shown a behaviour change. Decide only whether the pull request's title or description declared it.
${DATA_RULE}
A refactor or performance claim does not declare a behaviour change.
A bug fix that the description names covers the behaviour that fix obviously changes, including other inputs that go through the same fixed path.
If the pull request's own test changes expect the new behaviour, say so with "ownTestsExpectIt": true.
If a vague sentence could cover the change, answer "unsure".
"declared": quote the sentence of the title or description that declares the change.
"undeclared": you may quote the closest sentence of the title or description that you considered, or leave the quote empty.
A quote is copied word for word from the title or description, at least ${MIN_QUOTE} characters. A quote from anywhere else does not count.
Reply with one JSON object and nothing else:
{"verdict":"declared"|"undeclared"|"unsure","quote":"...","reason":"one or two sentences","ownTestsExpectIt":true|false}`;

export function appealsAgentSpec(modelId) {
  return { id: "appeals-officer", name: "Appeals Officer", instructions: INSTRUCTIONS, model: modelId, tools: [] };
}

// A loop, not a regex: many unclosed openers would make a lazy match quadratic.
function withoutComments(text) {
  const [first, ...rest] = text.split("<!--");
  let kept = first;
  let open = false;
  for (const part of rest) {
    const end = part.indexOf("-->");
    // Openers inside an unclosed comment are still inside it.
    open = end === -1;
    if (!open) kept += ` ${part.slice(end + 3)}`;
  }
  return kept;
}

const NOISE = [
  /\bhttps?:\/\/[^\s)\]>]+/gi,
  // Issue references, with the closing keyword in front of them if there is one.
  /(?:\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|refs?)\b:?[ \t]+)?(?:(?<![\w./-])[\w.-]+\/[\w.-]+)?#\d+/gi,
  /\[[ x]?\]/gi,
  /^[ \t]*(?:[-+]|\d{1,9}[.)])[ \t]/gm,
  /[#*_`~>|[\]()!=]|-{3,}/g,
];

export function tooShortToJudge({ title, body }) {
  const text = withoutComments(`${title ?? ""}\n${body ?? ""}`);
  const said = NOISE.reduce((rest, noise) => rest.replaceAll(noise, " "), text);
  return said.replaceAll(/\s+/g, " ").trim().length < MIN_DESCRIPTION;
}

function testBlock(testDiff) {
  const diff = String(testDiff ?? "");
  const block = untrusted("PR OWN TEST CHANGES", diff.slice(0, MAX_TEST_DIFF));
  return diff.length > MAX_TEST_DIFF ? `${block}\n(The test changes above were cut off at ${MAX_TEST_DIFF} characters.)` : block;
}

export function appealsInput({ title, body, declared, claim, exhibitSource, testDiff = "", reading = 1 }) {
  // Rebuilt field by field: the Inspector's reasoning must not ride along.
  const stated = { changedBehaviour: claim?.changedBehaviour, before: claim?.before, after: claim?.after };
  const listed = (declared ?? []).map(({ change, quote }) => ({ change, quote }));
  const described = [
    untrusted("PR TITLE", title),
    untrusted("PR DESCRIPTION", body),
    untrusted("DECLARED CHANGES", JSON.stringify(listed, null, 2)),
  ];
  const shown = [
    untrusted("CLAIMED CHANGE", JSON.stringify(stated, null, 2)),
    untrusted("EXHIBIT TEST", exhibitSource),
    testBlock(testDiff),
  ];
  const second = reading === 2;
  const question = second
    ? "Was this behaviour change declared? First look for the best case that the change WAS declared, then decide."
    : "Was this behaviour change declared?";
  const facts = second ? [...shown, ...described] : [...described, ...shown];
  return [question, DATA_RULE, ...facts].join("\n\n");
}

const unixLines = (text) => String(text ?? "").replaceAll("\r\n", "\n");

function replyProblem(value) {
  const keys = keyProblem(value, ["verdict", "quote", "reason", "ownTestsExpectIt"]);
  if (keys) return keys;
  if (!VERDICTS.has(value.verdict)) return "unknown verdict";
  if (typeof value.ownTestsExpectIt !== "boolean") return "ownTestsExpectIt must be true or false";
  return typeof value.quote === "string" && typeof value.reason === "string" ? undefined : "quote and reason must be text";
}

function quoted(quote, texts) {
  const wanted = unixLines(quote);
  return wanted.trim().length >= MIN_QUOTE && texts.some((text) => text.includes(wanted));
}

const unsure = (reason, quote = "") => ({ verdict: "unsure", quote, reason });

export function judgeAppeal(replyText, { title, body }) {
  if (tooShortToJudge({ title, body })) return unsure("the description is too short to judge");
  const { ok, value, error } = parseStrictJson(replyText, replyProblem);
  if (!ok) return unsure(`the appeals reply was malformed: ${error}`);
  const { verdict, quote, reason, ownTestsExpectIt } = value;
  const found = quoted(quote, [unixLines(title), unixLines(body)]);
  const kept = found ? quote : "";
  if (ownTestsExpectIt) return unsure("the PR's own tests expect the new behaviour", kept);
  if (verdict === "declared" && !found) {
    return unsure(`answered declared, but the quote is not ${MIN_QUOTE} or more characters taken word for word from the PR text`);
  }
  return { verdict, quote: kept, reason };
}

/** A verdict stands only when two independent readings reach it. */
export function combineAppeals(appeals) {
  const [first, second] = appeals ?? [];
  const agreed = appeals?.length === 2 && first?.verdict === second?.verdict;
  if (agreed && (first.verdict === "declared" || first.verdict === "undeclared")) {
    return { verdict: first.verdict, quote: first.quote || second.quote || "", reason: first.reason };
  }
  const doubt = appeals?.find((appeal) => appeal?.verdict === "unsure");
  return unsure(doubt?.reason || "the two readings disagree");
}
