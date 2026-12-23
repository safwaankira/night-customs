// Stands in for the tirion binary. The prompt picks the behaviour with a FAKE:<kind> marker.
// Without --prompt it does nothing, so a test runner that picks this file up is unharmed.
import { readdirSync } from "node:fs";
import { text } from "node:stream/consumers";

function resultJson(overrides) {
  return JSON.stringify({
    schema_version: 1,
    session_id: "sess_fake",
    outcome: { status: "completed" },
    exit_code: 0,
    exit_classification: "success",
    final_text: "",
    usage: { session: { input_tokens: 100, output_tokens: 30, reasoning_output_tokens: 10, cached_input_tokens: 40, estimated_usd_micros: 250_000 } },
    effective_model: "fake-model",
    sandbox_degraded: false,
    ...overrides,
  });
}

if (process.argv.includes("--prompt")) {
  const prompt = await text(process.stdin);
  if (prompt.includes("FAKE:hang")) {
    setInterval(() => {}, 1000);
  } else if (prompt.includes("FAKE:garbage")) {
    process.stdout.write("this is not json {");
  } else if (prompt.includes("FAKE:fail")) {
    process.stdout.write(resultJson({ outcome: { status: "failed" }, exit_code: 1, exit_classification: "permission_fail", error: "permission refused" }));
    process.exitCode = 1;
  } else {
    const seen = { args: process.argv.slice(2), cwd: process.cwd(), files: readdirSync("."), env: Object.keys(process.env), prompt };
    process.stdout.write(resultJson({ final_text: JSON.stringify(seen) }));
  }
}
