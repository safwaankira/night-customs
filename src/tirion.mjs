import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { confine as sandboxExec, runProcess, secretDirs } from "./process.mjs";

const ENV_ALLOWED = ["PATH", "HOME", "TMPDIR", "LANG", "USER"];
const DEFAULT_TIMEOUT_SEC = 300;
// Tirion gets this long past its own --timeout to write its result, and with it the cost.
const KILL_GRACE_SEC = 30;
const MAX_RESULT_BYTES = 20_000_000;

export function tirionEnv(source = process.env) {
  const inherited = ENV_ALLOWED.filter((key) => source[key] !== undefined).map((key) => [key, source[key]]);
  return { ...Object.fromEntries(inherited), DO_NOT_TRACK: "1" };
}

export function sandboxMode({ canConfine } = {}) {
  const works = typeof canConfine === "function" ? canConfine() : canConfine;
  return works === true ? { flag: "required", degraded: false } : { flag: "best-effort", degraded: true };
}

// Anything but an explicit best-effort asks for the sandbox.
function sandboxFlag(sandbox) {
  const flag = typeof sandbox === "string" ? sandbox : sandbox?.flag;
  return flag === "best-effort" ? "best-effort" : "required";
}

export function tirionArgs({ mode, model, cwd, timeoutSec = DEFAULT_TIMEOUT_SEC, sandbox, outputSchema, resultFile, denyTools = [], maxModelRequests, format = "result-json" }) {
  if (!mode || !model || !cwd) throw new TypeError("tirion needs a mode, a model and a cwd");
  if (!Number.isFinite(timeoutSec) || timeoutSec <= 0) throw new TypeError("timeoutSec must be a positive number");
  if (maxModelRequests !== undefined && !(Number.isInteger(maxModelRequests) && maxModelRequests > 0)) {
    throw new TypeError("maxModelRequests must be a positive whole number");
  }
  // The officers that use ask mode need no tools at all.
  const denied = new Set(mode === "ask" ? [...denyTools, "*"] : denyTools);
  const args = [
    "--prompt", "-",
    "--mode", mode,
    "--build-provider-profile", "anthropic",
    "--build-base-model", model,
    "--format", format,
    "--prompt-permission-mode", "fail-on-ask",
    "--access", "workspace",
    "--timeout", String(Math.ceil(timeoutSec)),
    "--no-memory-auto-save",
    "--no-subagents",
    "--shell-sandbox", sandboxFlag(sandbox),
  ];
  for (const pattern of denied) args.push("--deny-tool", pattern);
  if (outputSchema !== undefined) {
    args.push("--output-schema", typeof outputSchema === "string" ? outputSchema : JSON.stringify(outputSchema));
  }
  if (resultFile !== undefined) args.push("--result-file", resultFile);
  if (maxModelRequests !== undefined) args.push("--max-model-requests", String(maxModelRequests));
  args.push("-C", cwd);
  return args;
}

function externalSandbox(args) {
  const at = args.indexOf("--shell-sandbox");
  if (at === -1) return [...args, "--shell-sandbox", "external"];
  return args.toSpliced(at + 1, 1, "external");
}

/** Where Tirion keeps its write leases; without it every file edit is refused. */
export const tirionSupportDir = (home) => join(home, "Library/Application Support/Tirion");

function confineOptions({ dir, home, writeFiles }) {
  // Its own sign-in, session and lease files; nothing else under the home folder is opened again.
  const own = [join(home, ".tirion"), tirionSupportDir(home)].filter((path) => existsSync(path));
  return {
    readWrite: [dir, ...own],
    // Tirion opens each folder from / down to its lease folder, and is refused all writes if one is shut.
    openParents: [dir, ...own],
    readOnly: [join(home, "Library/Keychains")].filter((path) => existsSync(path)),
    denyRead: secretDirs(home),
    writeFiles,
    network: true,
  };
}

/** The whole Tirion process under our own profile, so nothing it starts can reach the user's credentials. */
export function confinedTirion({ binary = "tirion", args, dir, home = homedir(), confine = sandboxExec }) {
  const env = tirionEnv({ ...process.env, HOME: home });
  const at = args.indexOf("--result-file");
  const writeFiles = at === -1 ? [] : [args[at + 1]];
  const wrapped = confine(binary, externalSandbox(args), confineOptions({ dir, home, writeFiles }));
  if (!wrapped.confined) return { command: binary, args, env, confined: false };
  return { ...wrapped, env };
}

function parseObject(text) {
  try {
    const value = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

const stringOr = (value, fallback) => (typeof value === "string" ? value : fallback);
const countOr = (value) => (Number.isFinite(value) && value >= 0 ? value : undefined);

const toolFailures = (tools) => ({ errors: countOr(tools?.errors) ?? null, denials: countOr(tools?.denials) ?? null });

function costOf(session) {
  const unpriced = Array.isArray(session?.pricing) && session.pricing.some((price) => price?.accounting_unavailable);
  const micros = countOr(session?.estimated_usd_micros);
  return unpriced || micros === undefined ? null : micros / 1_000_000;
}

// Tirion counts reasoning inside output tokens; Omega wants the two apart.
function usageOf(session) {
  const input = countOr(session?.input_tokens);
  const output = countOr(session?.output_tokens);
  if (input === undefined || output === undefined) return undefined;
  const reasoning = countOr(session.reasoning_output_tokens) ?? 0;
  const cached = countOr(session.cached_input_tokens);
  return {
    inputTokens: input,
    outputTokens: Math.max(0, output - reasoning),
    reasoningTokens: reasoning,
    totalTokens: input + output,
    ...(cached === undefined ? {} : { cacheReadInputTokens: cached }),
  };
}

function failureOf(raw) {
  const succeeded = raw.outcome?.status === "completed" && raw.exit_classification === "success" && raw.exit_code === 0;
  if (succeeded && typeof raw.final_text === "string") return null;
  const fallback = `tirion run did not succeed (status ${raw.outcome?.status}, ${raw.exit_classification}, exit ${raw.exit_code})`;
  return stringOr(raw.error, fallback);
}

export function parseTirionResult(text) {
  const raw = parseObject(text);
  const error = raw ? failureOf(raw) : "tirion did not print a result-json object";
  return {
    ok: error === null,
    text: stringOr(raw?.final_text, ""),
    structured: raw?.structured_output ?? null,
    sessionId: stringOr(raw?.session_id, null),
    costUsd: costOf(raw?.usage?.session),
    model: stringOr(raw?.effective_model, stringOr(raw?.configured_model, null)),
    exitStatus: stringOr(raw?.outcome?.status, null),
    error,
    usage: usageOf(raw?.usage?.session),
    tools: toolFailures(raw?.tools),
    sandboxDegraded: typeof raw?.sandbox_degraded === "boolean" ? raw.sandbox_degraded : null,
  };
}

function ledgerStatus(result) {
  if (result.ok) return "completed";
  if (result.exitStatus === "completed") return "failed";
  return result.exitStatus ?? "unreadable";
}

// Degraded if either the launch or the run says so; unknown on both sides counts as degraded.
function degradedBy(launch, reported) {
  if (launch === true || reported === true) return true;
  return launch !== false && reported !== false;
}

function settle(budget, { task, result, model, status }) {
  budget.record({
    sessionId: result.sessionId,
    task,
    model: result.model ?? model,
    costUsd: result.costUsd,
    status: status ?? ledgerStatus(result),
    sandboxDegraded: result.sandboxDegraded,
  });
  return result;
}

export function recordTirionRun(budget, { task, resultText, sandboxDegraded }) {
  const parsed = parseTirionResult(resultText);
  const result = { ...parsed, sandboxDegraded: degradedBy(sandboxDegraded, parsed.sandboxDegraded) };
  return settle(budget, { task, result });
}

function runTirion(command, args, options) {
  return runProcess(command, args, { ...options, maxOutput: MAX_RESULT_BYTES });
}

function processFailure(outcome) {
  if (outcome.timedOut) return "tirion timed out";
  if (outcome.code === 0) return null;
  const detail = String(outcome.stderr ?? "").trim().slice(-500);
  return `tirion exited with ${outcome.code}: ${detail}`;
}

export function createTirion({ binary = "tirion", budget, run = runTirion, model = "claude-sonnet-5-6", sandbox = { flag: "required", degraded: false } }) {
  async function launch(args, options) {
    try {
      return await run(binary, args, options);
    } catch (error) {
      return { code: null, stdout: "", stderr: error.message, timedOut: false };
    }
  }

  async function call({ prompt, task, mode, cwd, timeoutSec = DEFAULT_TIMEOUT_SEC, outputSchema }) {
    budget.assertCanSpend(budget.headroomFor("ask"));
    const args = tirionArgs({ mode, model, cwd, timeoutSec, sandbox, outputSchema });
    const outcome = await launch(args, {
      cwd,
      env: tirionEnv(),
      stdin: prompt,
      timeoutMs: (timeoutSec + KILL_GRACE_SEC) * 1000,
    });
    const parsed = parseTirionResult(outcome.stdout);
    const failure = processFailure(outcome);
    const result = {
      ...parsed,
      ok: parsed.ok && failure === null,
      // Tirion's own explanation is more use than the exit code when it printed one.
      error: parsed.sessionId === null ? (failure ?? parsed.error) : (parsed.error ?? failure),
      sandboxDegraded: degradedBy(sandbox.degraded, parsed.sandboxDegraded),
    };
    return settle(budget, { task, result, model, status: outcome.timedOut ? "timeout" : undefined });
  }

  return { call, model };
}
