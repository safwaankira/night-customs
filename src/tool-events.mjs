// What the Inspector's tool calls did, read from `tirion --format jsonl`.
import { posix } from "node:path";

// Anything not listed counts as a write, so an unknown tool can never hide a failure.
const READERS = new Set([
  "read_slice", "grep", "glob", "read_tool_output", "list", "list_dir", "tree_view", "diff_context", "definition_search",
  "symbol_at", "symbol_overview", "symbol_outline", "reference_search", "caller_trace", "callee_trace", "type_hierarchy",
  "code_body_search", "decl_search", "repo_map", "doc_context", "doc_reference_candidates", "change_impact", "load_tool_schema",
]);
const FILE_WRITERS = new Set(["apply_patch", "write_file"]);

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

function parseEvent(line) {
  try {
    const event = JSON.parse(line);
    return isObject(event) && typeof event.type === "string" ? event : null;
  } catch {
    return null;
  }
}

function pathsOf(args) {
  const operations = Array.isArray(args?.operations) ? args.operations : [];
  return [args, ...operations]
    .map((item) => item?.path)
    .filter((path) => typeof path === "string")
    .map((path) => posix.normalize(path));
}

function collect(events) {
  const started = new Map();
  const completed = [];
  for (const { type, data } of events) {
    if (type === "tool_call_started") started.set(data?.call_id, { tool: data?.name, paths: pathsOf(data?.arguments) });
    if (type !== "tool_call_completed") continue;
    const call = started.get(data?.call_id);
    started.delete(data?.call_id);
    completed.push({ tool: data?.tool_name ?? call?.tool, paths: call?.paths ?? [], status: data?.status, error: data?.content?.error });
  }
  // A call with no result may or may not have happened, which is not a success.
  const unfinished = [...started.values()].map((call) => ({ ...call, status: "no result" }));
  return [...completed, ...unfinished];
}

// The Inspector is told it has no shell, so being refused one costs it nothing.
const deniedShell = ({ tool, status, error }) => tool === "shell" && (status !== "Error" || /den(?:y|ied)/i.test(String(error)));

function repairs(failed, later) {
  if (later.status !== "Success" || READERS.has(later.tool)) return false;
  if (failed.tool === "apply_patch") return FILE_WRITERS.has(later.tool);
  return later.paths.some((path) => failed.paths.includes(path));
}

function describe(call, later) {
  const write = !READERS.has(call.tool) && !deniedShell(call);
  return {
    tool: String(call.tool),
    error: typeof call.error === "string" && call.error !== "" ? call.error : `status ${call.status}`,
    write,
    recovered: write && later.some((next) => repairs(call, next)),
  };
}

export function toolFailures(jsonl) {
  const lines = String(jsonl ?? "").split("\n").filter((line) => line.trim() !== "");
  const events = lines.map(parseEvent);
  if (events.length === 0 || events.includes(null)) return { readable: false, failures: [] };
  const calls = collect(events);
  const failures = calls.flatMap((call, at) => (call.status === "Success" ? [] : [describe(call, calls.slice(at + 1))]));
  return { readable: true, failures };
}
