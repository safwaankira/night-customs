// Build driver helper: scrub one Tirion result and add a line to the build ledger.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";

const [task, model, raw, exitCode] = process.argv.slice(2);
const scrubbed = readFileSync(raw, "utf8").replaceAll(homedir(), "~");
if (/sk-ant-|gh[opsu]_[A-Za-z0-9]{20}|-----BEGIN/.test(scrubbed)) throw new Error("result looks like it holds a secret; not saved");
const result = JSON.parse(scrubbed);
writeFileSync(`docs/tirion/results/${task}.json`, `${JSON.stringify(result, null, 2)}\n`);
const cost = result.usage?.session?.estimated_usd_micros;
if (!Number.isFinite(cost)) throw new Error("no cost in result");
const line = { at: new Date().toISOString(), task, model, session: result.session_id, costUsd: cost / 1e6, sandboxDegraded: result.sandbox_degraded, exitCode: Number(exitCode) };
appendFileSync("docs/build-ledger.jsonl", `${JSON.stringify(line)}\n`);
const total = readFileSync("docs/build-ledger.jsonl", "utf8").trim().split("\n").reduce((sum, text) => sum + (JSON.parse(text).costUsd ?? 0), 0);
console.log(JSON.stringify(line), `build total $${total.toFixed(3)}`);
