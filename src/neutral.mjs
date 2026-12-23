// The report talks about real people's work, so nobody is pinged and nobody is blamed.

// The lookbehinds pin each match to the start of a run, which also keeps the scan linear.
const EMAIL = /(?<![\w.+-])[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const HANDLE = /(?<![\w.@-])@[a-z\d][\w.-]*(?:\/[\w.-]+)?(?:\[bot\])?/gi;
const SCOPED_PACKAGE = /^@[a-z\d][a-z\d._-]*\/[a-z\d._-]+$/;
const CODE_SPAN = /(`[^`]*`)/;
const BLAME = /\b(?:bug|bad|broken|wrong|regression|sloppy|careless|mistake|fault|incorrect|breaks)\b/i;
const SENTENCE_END = /(?<=[.!?])\s+|\n+/;
const NEUTRAL_CHANGE = "a behaviour change the description doesn't mention";

// A version such as name@1.2.3 is not an address: an address ends in letters.
const dropEmail = (match) => (/\.[a-z]{2,}$/i.test(match) ? "" : match);

function dropHandle(match, offset, text) {
  // Sentence punctuation is not part of the name.
  let end = match.length;
  while (match[end - 1] === "." || match[end - 1] === "-") end -= 1;
  const name = match.slice(0, end);
  const decorator = text[offset + match.length] === "(";
  return decorator || SCOPED_PACKAGE.test(name) ? match : match.slice(end);
}

export function withoutMentions(text) {
  const source = String(text ?? "");
  const cleaned = source
    .replaceAll(EMAIL, dropEmail)
    .split(CODE_SPAN)
    // Odd parts are code spans, where an @ is most likely a decorator.
    .map((part, index) => (index % 2 === 1 ? part : part.replaceAll(HANDLE, dropHandle)))
    .join("");
  return cleaned === source ? source : cleaned.replaceAll(/ {2,}/g, " ").trim();
}

export const isNeutral = (text) => !BLAME.test(String(text ?? ""));

/** Drops only the sentences that carry blame; neutral text comes back untouched. */
export function neutralSentences(text) {
  const source = String(text ?? "");
  return isNeutral(source) ? source : source.split(SENTENCE_END).filter(isNeutral).join(" ");
}

export function neutralClaim(claim) {
  if (claim === null || typeof claim !== "object") return claim;
  const clean = Object.fromEntries(Object.entries(claim)
    .map(([key, value]) => [key, typeof value === "string" ? withoutMentions(value) : value]));
  if (typeof clean.changedBehaviour === "string" && !isNeutral(clean.changedBehaviour)) {
    clean.changedBehaviour = NEUTRAL_CHANGE;
  }
  for (const key of ["before", "after"]) {
    if (typeof clean[key] === "string") clean[key] = neutralSentences(clean[key]);
  }
  return clean;
}
