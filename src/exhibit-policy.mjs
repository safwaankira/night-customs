// A small lexer rather than regexes over the text: comments and strings must not
// be read as code, and anything it cannot read with certainty is refused.

const MAX_LINES = 200;
const ALLOWED_IMPORTS = new Set([
  "node:test", "node:assert", "node:assert/strict", "node:util", "node:events", "node:buffer", "node:stream",
]);
const BANNED = new Set([
  // network, processes and the file system
  "fetch", "http", "https", "net", "dns", "WebSocket", "XMLHttpRequest", "EventSource", "child_process", "worker_threads", "fs",
  // escape hatches
  "process", "global", "globalThis", "require", "createRequire", "eval", "Function", "constructor", "__proto__", "module",
  // clock and randomness
  "Date", "DateTimeFormat", "performance", "setTimeout", "setInterval", "setImmediate", "AbortSignal", "random", "crypto",
  // these reveal which copy the exhibit is running in
  "stack", "filePath",
  // tests that do not run
  "skip", "todo", "only",
  // these turn a crash into an assertion failure
  "doesNotThrow", "doesNotReject",
]);
// After these words a slash starts a regular expression, not a division.
const BEFORE_REGEX = new Set([
  "return", "typeof", "instanceof", "in", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await",
]);
const PATTERNS = [
  ["space", /\s+/y],
  ["comment", /\/\/[^\n\r\u2028\u2029]*/y],
  ["comment", /\/\*[\s\S]*?\*\//y],
  ["string", /"(?:[^"\\\n\r]|\\[\s\S])*"/y],
  ["string", /'(?:[^'\\\n\r]|\\[\s\S])*'/y],
  ["name", /[\p{ID_Start}$_][\p{ID_Continue}$\u200c\u200d]*/uy],
  ["number", /\d[\w.]*/y],
  ["punct", /\+\+|--/y],
];
const REGEX_LITERAL = /\/(?![*/])(?:[^/\\[\n\r]|\\.|\[(?:[^\]\\\n\r]|\\.)*\])+\/[a-z]*/y;
const TEMPLATE_CHUNK = /(?:[^`\\$]|\\[\s\S]|\$(?!\{))*(`|\$\{)/y;

function match(pattern, source, at) {
  pattern.lastIndex = at;
  return pattern.exec(source);
}

function regexAllowed(tokens) {
  const last = tokens.at(-1);
  if (!last) return true;
  if (last.type === "name") return BEFORE_REGEX.has(last.value) && tokens.at(-2)?.value !== ".";
  if (last.type === "punct") return ![")", "]", "}", "++", "--"].includes(last.value);
  return last.type === "template-open";
}

function readSlash(state) {
  const found = match(REGEX_LITERAL, state.source, state.at);
  if (!found) return false;
  if (regexAllowed(state.tokens)) {
    state.tokens.push({ type: "regex", value: found[0] });
    state.at += found[0].length;
    return true;
  }
  // `if (x) /'/.test(y)` would be misread as division and open a phantom string.
  const last = state.tokens.at(-1).value;
  if ((last === ")" || last === "}") && /["'`]/.test(found[0])) state.error = "a slash the checker cannot read";
  return false;
}

function readTemplate(state) {
  const found = match(TEMPLATE_CHUNK, state.source, state.at);
  if (!found) {
    state.error = "an unterminated template string";
    return;
  }
  state.at += found[0].length;
  const open = found[1] === "${";
  if (open) state.braces.push("template");
  state.tokens.push({ type: open ? "template-open" : "template", value: "`" });
}

function readPunct(state, char) {
  if (char === "{") state.braces.push("block");
  const closed = char === "}" ? state.braces.pop() : null;
  state.at += 1;
  if (closed === "template") readTemplate(state);
  else state.tokens.push({ type: "punct", value: char });
}

function readToken(state) {
  const { source, at } = state;
  for (const [type, pattern] of PATTERNS) {
    const found = match(pattern, source, at);
    if (!found) continue;
    state.at += found[0].length;
    if (type === "string") state.tokens.push({ type, value: found[0].slice(1, -1) });
    else if (type !== "space" && type !== "comment") state.tokens.push({ type, value: found[0] });
    return;
  }
  const char = source[at];
  if (char === "/" && readSlash(state)) return;
  if (char === "`") {
    state.at += 1;
    readTemplate(state);
  } else if (char === '"' || char === "'" || source.startsWith("/*", at)) {
    state.error = "an unterminated string or comment";
  } else if (char === "\\") {
    state.error = "an escaped identifier";
  } else {
    readPunct(state, char);
  }
}

function tokenize(source) {
  const state = { source, at: 0, tokens: [], braces: [], error: null };
  while (state.at < source.length && !state.error) readToken(state);
  return state;
}

function importAllowed(specifier) {
  if (ALLOWED_IMPORTS.has(specifier)) return true;
  return specifier.startsWith("./") && !["..", "\\", "%"].some((part) => specifier.includes(part));
}

function checkImportKeyword(tokens, index) {
  const next = tokens[index + 1]?.value;
  if (next === ".") return "import.meta is not allowed";
  if (next !== "(") return null;
  const literal = tokens[index + 2]?.type === "string" && [")", ","].includes(tokens[index + 3]?.value);
  return literal ? null : "dynamic import needs a plain string";
}

function checkName(tokens, index) {
  const { value } = tokens[index];
  if (value === "import") return checkImportKeyword(tokens, index);
  if (value === "Math" && tokens[index + 1]?.value !== ".") return "Math may only be used as Math.name";
  return BANNED.has(value) ? `${value} is not allowed` : null;
}

function isSpecifier(tokens, index) {
  const before = tokens[index - 1]?.value;
  if (tokens[index - 1]?.type === "name") return before === "from" || before === "import";
  return before === "(" && tokens[index - 2]?.value === "import";
}

function checkString(tokens, index) {
  const { value } = tokens[index];
  if (isSpecifier(tokens, index)) return importAllowed(value) ? null : `import of ${value} is not allowed`;
  const next = tokens[index + 1]?.value;
  const asKey = next === ":" || (next === "]" && tokens[index - 1]?.value === "[");
  return asKey && BANNED.has(value) ? `${value} is not allowed` : null;
}

function checkToken(tokens, index) {
  if (tokens[index].type === "name") return checkName(tokens, index);
  if (tokens[index].type === "string") return checkString(tokens, index);
  return null;
}

function callsTest(tokens) {
  return tokens.some(({ value }, index) => (value === "test" || value === "it")
    && tokens[index + 1]?.value === "(" && tokens[index - 1]?.value !== ".");
}

function usesAssert(tokens) {
  return tokens.some(({ type, value }, index) => type === "name" && value === "assert" && ["(", "."].includes(tokens[index + 1]?.value));
}

export function checkExhibitSource(source) {
  if (typeof source !== "string") return { ok: false, problems: ["the exhibit is not text"] };
  const { tokens, error } = tokenize(source);
  const problems = tokens.map((_, index) => checkToken(tokens, index)).filter(Boolean);
  if (error) problems.push(`the exhibit has ${error}`);
  if (source.trimEnd().split(/\r\n|[\n\r\u2028\u2029]/).length > MAX_LINES) problems.push(`more than ${MAX_LINES} lines`);
  if (!callsTest(tokens)) problems.push("no test( or it( call");
  if (!usesAssert(tokens)) problems.push("assert is never used");
  return { ok: problems.length === 0, problems: [...new Set(problems)] };
}
