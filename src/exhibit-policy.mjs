// A small lexer rather than regexes over the text: comments and strings must not
// be read as code, and anything it cannot read with certainty is refused.
import { posix } from "node:path";
import { isNeutral } from "./neutral.mjs";
import { isPublic } from "./runners.mjs";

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
const VITEST_NAMES = new Set(["test", "it", "describe", "expect"]);
const NODE_TEST_ONLY = new Set(["node:test", "node:assert", "node:assert/strict"]);
// Mocks, and the switches that turn a failing test into a passing one or stop it running.
const VITEST_BANNED = new Set(["vi", "jest", "fails", "skipIf", "runIf", "poll"]);
const THROW_MATCHERS = new Set(["toThrow", "toThrowError"]);
const MENTION = /(?:^|\W)@[a-z\d]|[\w+-]@[\w-]+\.[a-z]{2}/i;
const NOT_PUBLIC = "the exhibit imports something that is not public";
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
  state.tokens.push({ type: open ? "template-open" : "template", value: "`", text: found[0] });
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
    if (type === "string") state.tokens.push({ type, value: found[0].slice(1, -1), start: at, end: state.at });
    else if (type === "comment") state.comments.push(found[0]);
    else if (type !== "space") state.tokens.push({ type, value: found[0] });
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
  const state = { source, at: 0, tokens: [], comments: [], braces: [], error: null };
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

function checkString(tokens, index, allowed) {
  const { value } = tokens[index];
  if (isSpecifier(tokens, index)) return allowed(value) ? null : `import of ${value} is not allowed`;
  const next = tokens[index + 1]?.value;
  const asKey = next === ":" || (next === "]" && tokens[index - 1]?.value === "[");
  return asKey && BANNED.has(value) ? `${value} is not allowed` : null;
}

function checkToken(tokens, index, allowed) {
  if (tokens[index].type === "name") return checkName(tokens, index);
  if (tokens[index].type === "string") return checkString(tokens, index, allowed);
  return null;
}

function callsTest(tokens) {
  return tokens.some(({ value }, index) => (value === "test" || value === "it")
    && tokens[index + 1]?.value === "(" && tokens[index - 1]?.value !== ".");
}

function usesAssert(tokens) {
  return tokens.some(({ type, value }, index) => type === "name" && value === "assert" && ["(", "."].includes(tokens[index + 1]?.value));
}

const isRelative = (specifier) => specifier.startsWith("./") || specifier.startsWith("../");
// `a.b` is a property, `...b` is not.
const isProperty = (tokens, index) => tokens[index - 1]?.value === "." && tokens[index - 2]?.value !== ".";

const CATCH_BINDING = "a catch must bind the error it handles";
const CATCH_MESSAGE = "a catch must check error.message";
const CHAIN = "use await instead of then, catch or finally";
// Read off an imported function, these describe the function rather than what it does.
const FUNCTION_READS = new Set(["toString", "length", "name"]);

function blockEnd(tokens, open) {
  let depth = 0;
  for (let at = open; at < tokens.length; at += 1) {
    if (tokens[at].type === "punct" && tokens[at].value === "{") depth += 1;
    if (tokens[at].type === "punct" && tokens[at].value === "}") depth -= 1;
    if (depth === 0) return at;
  }
  return tokens.length;
}

function checksMessage(tokens, name, open) {
  const end = blockEnd(tokens, open);
  return tokens.slice(open, end).some(({ type, value }, offset) => {
    const at = open + offset;
    return type === "name" && value === name && tokens[at + 1]?.value === "."
      && tokens[at + 2]?.value === "message" && !isProperty(tokens, at);
  });
}

function catchProblem(tokens, index) {
  if (tokens[index + 1]?.value === "{") return CATCH_BINDING;
  if (tokens[index + 1]?.value !== "(") return null;
  const bound = tokens[index + 2]?.type === "name" && tokens[index + 3]?.value === ")" && tokens[index + 4]?.value === "{";
  if (!bound) return CATCH_BINDING;
  return checksMessage(tokens, tokens[index + 2].value, index + 4) ? null : CATCH_MESSAGE;
}

function catchKeywordProblem(tokens, index) {
  const { type, value } = tokens[index];
  if (type !== "name" || value !== "catch" || isProperty(tokens, index)) return null;
  return catchProblem(tokens, index);
}

function chainProblem(tokens, index) {
  const { type, value } = tokens[index];
  const chained = type === "name" && ["then", "catch", "finally"].includes(value)
    && tokens[index - 1]?.value === "." && tokens[index + 1]?.value === "(";
  return chained ? CHAIN : null;
}

// A crash must stay a crash: these turn it into a checked value or a chained promise.
function crashProblem(tokens, index) {
  return catchKeywordProblem(tokens, index) ?? chainProblem(tokens, index);
}

function functionReads(tokens, clauses) {
  const direct = new Set(clauses.flatMap(({ defaultName, named }) => [defaultName, ...named]).filter(Boolean));
  const spaces = new Set(clauses.map(({ namespace }) => namespace).filter(Boolean));
  const reads = [];
  tokens.forEach(({ type, value }, index) => {
    if (type !== "name" || isProperty(tokens, index) || tokens[index + 1]?.value !== ".") return;
    const member = tokens[index + 2];
    if (direct.has(value) && FUNCTION_READS.has(member?.value)) reads.push(`${value}.${member.value}`);
    const inner = tokens[index + 4];
    if (spaces.has(value) && member?.type === "name" && tokens[index + 3]?.value === "." && FUNCTION_READS.has(inner?.value)) {
      reads.push(`${value}.${member.value}.${inner.value}`);
    }
  });
  return reads;
}

function readNames(tokens, open) {
  const names = [];
  let at = open + 1;
  while (tokens[at]?.value !== "}") {
    if (tokens[at]?.type !== "name" || ![",", "}"].includes(tokens[at + 1]?.value)) return null;
    names.push(tokens[at].value);
    at += tokens[at + 1].value === "," ? 2 : 1;
  }
  return { names, next: at + 1 };
}

function readBindings(tokens, start, clause) {
  let at = start;
  if (tokens[at]?.type === "name" && ["from", ","].includes(tokens[at + 1]?.value)) {
    clause.defaultName = tokens[at].value;
    at += tokens[at + 1].value === "," ? 2 : 1;
  }
  if (tokens[at]?.value === "{") {
    const read = readNames(tokens, at);
    if (!read) return null;
    clause.named = read.names;
    return read.next;
  }
  if (tokens[at]?.value === "*" && tokens[at + 1]?.value === "as" && tokens[at + 2]?.type === "name") {
    clause.namespace = tokens[at + 2].value;
    return at + 3;
  }
  return at;
}

/** Reads one plain static import, or null when it is anything else. */
function parseImport(tokens, index) {
  const clause = { defaultName: null, named: [], namespace: null, specifier: null, start: index, end: index };
  const at = readBindings(tokens, index + 1, clause);
  if (at === null || tokens[at]?.value !== "from" || tokens[at + 1]?.type !== "string") return null;
  return { ...clause, specifier: tokens[at + 1].value, end: at + 1 };
}

function importsIn(tokens) {
  return tokens.flatMap(({ type, value }, index) =>
    (type === "name" && value === "import" && !isProperty(tokens, index) ? [parseImport(tokens, index)] : []));
}

const bindingsOf = ({ defaultName, named, namespace }) => [defaultName, namespace, ...named].filter(Boolean);

/** Every name an exhibit takes from the parcel, and every member it reads off one. */
export function parcelImports(source) {
  const { tokens } = tokenize(source);
  const names = new Set(importsIn(tokens)
    .filter((clause) => clause && isRelative(clause.specifier))
    .flatMap(bindingsOf));
  const members = tokens.flatMap(({ value }, index) => {
    const member = tokens[index + 2];
    const read = names.has(value) && !isProperty(tokens, index) && tokens[index + 1]?.value === "." && member?.type === "name";
    return read ? [`${value}.${member.value}`] : [];
  });
  return [...new Set([...names, ...members])];
}

/** The public file a relative import stands for, or null. */
function publicTarget(runner, specifier) {
  if (["\\", "%", "?", "#"].some((part) => specifier.includes(part))) return null;
  const path = posix.join(runner.exhibitDir, specifier).replace(/\/$/, "");
  const endings = ["", ".ts", ".js", ".mjs", "/index.ts", "/index.js"];
  let candidates = endings.map((ending) => `${path}${ending}`);
  // TypeScript sources are often imported under the name of their built file.
  if (/\.[cm]?[jt]s$/.test(path)) candidates = [path, path.replace(/js$/, "ts")];
  return candidates.find((candidate) => isPublic(runner, candidate)) ?? null;
}

function vitestImportProblem({ defaultName, namespace, named }) {
  const plain = !defaultName && !namespace && named.every((name) => VITEST_NAMES.has(name));
  return plain ? null : "only test, it, describe and expect may come from vitest";
}

function importProblem(runner, clause) {
  if (!clause) return "only plain static imports are allowed";
  if (clause.specifier === "vitest") return vitestImportProblem(clause);
  if (!isRelative(clause.specifier)) return null;
  const target = publicTarget(runner, clause.specifier);
  if (!target) return NOT_PUBLIC;
  const wholeFile = clause.namespace && !posix.basename(target).startsWith("index.");
  return wholeFile ? "import * is only allowed from a public index file" : null;
}

/** A default or namespace import may only be used where a missing member can be seen. */
function wholeUseProblem(tokens, clauses) {
  const followers = new Map();
  for (const { defaultName, namespace } of clauses) {
    if (defaultName) followers.set(defaultName, [".", "("]);
    if (namespace) followers.set(namespace, ["."]);
  }
  const inImport = (index) => clauses.some(({ start, end }) => index >= start && index <= end);
  const loose = tokens.find(({ type, value }, index) => type === "name" && followers.has(value)
    && !inImport(index) && !isProperty(tokens, index) && !followers.get(value).includes(tokens[index + 1]?.value));
  return loose ? `${loose.value} may only be used as ${loose.value}.name` : null;
}

function typeofProblem(tokens, names) {
  const probes = tokens.some(({ value }, index) => {
    if (value !== "typeof") return false;
    let at = index + 1;
    while (tokens[at]?.value === "(") at += 1;
    return names.has(tokens[at]?.value);
  });
  return probes ? "typeof on an imported name is not allowed" : null;
}

function resolvesWithValue(tokens, index) {
  const [dot, matcher, open, first] = tokens.slice(index + 1, index + 5).map((token) => token.value);
  return dot === "." && matcher !== "not" && open === "(" && first !== ")";
}

function matcherProblem(tokens, index) {
  const { type, value } = tokens[index];
  if (type !== "name") return null;
  if (value.includes("Snapshot")) return "snapshots are not allowed";
  if (value === "export") return "export is not allowed";
  if (value === "resolves" && !resolvesWithValue(tokens, index)) return "resolves needs a matcher with an expected value";
  if (!THROW_MATCHERS.has(value)) return null;
  if (tokens[index - 2]?.value === "not") return "not-to-throw checks are not allowed";
  const bare = tokens[index + 1]?.value === "(" && tokens[index + 2]?.value === ")";
  return bare ? `${value}() needs an expected value` : null;
}

function vitestProblem(tokens, index) {
  const { type, value } = tokens[index];
  return type === "name" && VITEST_BANNED.has(value) ? `${value} is not allowed` : null;
}

/** The string parts of a call's first argument, and where the call ends. */
function readCall(tokens, open) {
  const texts = [];
  let depth = 0;
  let first = true;
  let at = open;
  for (; at < tokens.length; at += 1) {
    const { type, value, text } = tokens[at];
    if (first && type === "string") texts.push(value);
    if (first && type.startsWith("template")) texts.push(text);
    if (type !== "punct") continue;
    if (["(", "[", "{"].includes(value)) depth += 1;
    if ([")", "]", "}"].includes(value)) depth -= 1;
    if (depth === 1 && value === ",") first = false;
    if (depth === 0) break;
  }
  return { texts, next: at + 1 };
}

// `pattern.test("...")` takes data, not a name; a test context is the exception.
function namesTest(tokens, index) {
  if (!["test", "it", "describe"].includes(tokens[index].value)) return false;
  return !isProperty(tokens, index) || ["t", "context"].includes(tokens[index - 2]?.value);
}

function testName(tokens, index) {
  let at = index + 1;
  while (tokens[at]?.value === ".") at += 2;
  let texts = [];
  // In `test.each(rows)("name", fn)` the name belongs to the last call.
  while (tokens[at]?.value === "(") ({ texts, next: at } = readCall(tokens, at));
  return texts;
}

function wordingProblem(comments, tokens) {
  const names = tokens.flatMap((_, index) => (namesTest(tokens, index) ? testName(tokens, index) : []));
  const loose = [...comments, ...names].some((text) => !isNeutral(text) || MENTION.test(text));
  return loose ? "test names and comments must be neutral" : null;
}

// An npm scope in an import is a package, not a person.
function withoutSpecifiers(source, tokens) {
  return tokens
    .filter(({ type }, index) => type === "string" && isSpecifier(tokens, index))
    .reduceRight((text, { start, end }) => text.slice(0, start + 1) + text.slice(end - 1), source);
}

function runnerProblems(source, tokens, runner) {
  const clauses = importsIn(tokens);
  const plain = clauses.filter(Boolean);
  const parcel = plain.filter(({ specifier }) => isRelative(specifier));
  const problems = [
    ...clauses.map((clause) => importProblem(runner, clause)),
    ...tokens.map((_, index) => matcherProblem(tokens, index)),
    wholeUseProblem(tokens, parcel),
    typeofProblem(tokens, new Set(parcel.flatMap(bindingsOf))),
    ...functionReads(tokens, parcel).map((text) => `${text} reads the function itself, not what it does`),
  ];
  if (runner.kind === "vitest") problems.push(...tokens.map((_, index) => vitestProblem(tokens, index)));
  if (parcel.filter((clause) => clause.defaultName).length > 1) problems.push("more than one default import");
  if (MENTION.test(withoutSpecifiers(source, tokens))) problems.push("the exhibit names a person or an address");
  return problems.filter(Boolean);
}

function specifierRule(runner) {
  if (!runner) return importAllowed;
  const vitest = runner.kind === "vitest";
  return (specifier) => {
    if (isRelative(specifier)) return true;
    if (!vitest) return ALLOWED_IMPORTS.has(specifier);
    return specifier === "vitest" || (ALLOWED_IMPORTS.has(specifier) && !NODE_TEST_ONLY.has(specifier));
  };
}

function assertionProblem(tokens, runner) {
  if (runner?.kind !== "vitest") return usesAssert(tokens) ? null : "assert is never used";
  const expects = tokens.some(({ value }, index) => value === "expect" && tokens[index + 1]?.value === "(");
  return expects ? null : "expect is never used";
}

export function checkExhibitSource(source, { runner } = {}) {
  if (typeof source !== "string") return { ok: false, problems: ["the exhibit is not text"] };
  const { tokens, comments, error } = tokenize(source);
  const allowed = specifierRule(runner);
  const problems = [
    ...tokens.map((_, index) => checkToken(tokens, index, allowed)),
    ...tokens.map((_, index) => crashProblem(tokens, index)),
  ].filter(Boolean);
  const wording = wordingProblem(comments, tokens);
  if (wording) problems.push(wording);
  if (runner) problems.push(...runnerProblems(source, tokens, runner));
  if (error) problems.push(`the exhibit has ${error}`);
  if (source.trimEnd().split(/\r\n|[\n\r\u2028\u2029]/).length > MAX_LINES) problems.push(`more than ${MAX_LINES} lines`);
  if (!callsTest(tokens)) problems.push("no test( or it( call");
  const assertion = assertionProblem(tokens, runner);
  if (assertion) problems.push(assertion);
  return { ok: problems.length === 0, problems: [...new Set(problems)] };
}
