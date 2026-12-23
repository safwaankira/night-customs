// Vitest (3, 4 and 5) reporter: the same JSON lines as the node:test one, written to NC_REPORT_FILE.
import { writeFileSync } from "node:fs";
import { shorten, showValue } from "./exhibit-reporter.mjs";

// Vitest has often formatted the two values already; formatting a string again would only add quotes.
const valueText = (value) => (typeof value === "string" ? shorten(value) : showValue(value));

function line(file, name, { ok = false, skipped = false, todo = false, failureType = null, error = null } = {}) {
  const detail = error !== null && typeof error === "object" ? error : {};
  const hasExpected = "expected" in detail;
  const hasActual = "actual" in detail;
  return {
    file,
    name,
    ok,
    skipped,
    todo,
    failureType,
    errorName: detail.name ?? null,
    errorCode: detail.code ?? null,
    message: typeof detail.message === "string" ? shorten(detail.message) : null,
    hasExpected,
    hasActual,
    expected: hasExpected ? valueText(detail.expected) : null,
    actual: hasActual ? valueText(detail.actual) : null,
  };
}

function testLines(file, testCase) {
  const name = testCase.fullName ?? testCase.name;
  const { state, errors } = testCase.result();
  const todo = testCase.options?.mode === "todo";
  if (state === "passed") return [line(file, name, { ok: true, todo })];
  if (state === "skipped") return [line(file, name, { ok: true, skipped: true, todo })];
  const failureType = state === "failed" ? "testCodeFailure" : "unfinished";
  const found = errors?.length ? errors : [null];
  return found.map((error) => line(file, name, { failureType, error, todo }));
}

function moduleLines(testModule) {
  const file = testModule.moduleId ?? null;
  const suites = [...(testModule.children.allSuites?.() ?? [])];
  const outside = [testModule, ...suites].flatMap((part) => [...(part.errors?.() ?? [])]);
  return [
    ...[...testModule.children.allTests()].flatMap((testCase) => testLines(file, testCase)),
    ...outside.map((error) => line(file, "night-customs: error outside a test", { failureType: "moduleError", error })),
  ];
}

export function reportLines(testModules = [], unhandledErrors = []) {
  return [
    ...testModules.flatMap(moduleLines),
    ...unhandledErrors.map((error) => line(null, "night-customs: unhandled error", { failureType: "unhandledError", error })),
  ];
}

export default class VitestExhibitReporter {
  onTestRunEnd(testModules, unhandledErrors) {
    const file = process.env.NC_REPORT_FILE;
    if (!file) return;
    const text = reportLines([...testModules], [...(unhandledErrors ?? [])]).map((entry) => `${JSON.stringify(entry)}\n`);
    writeFileSync(file, text.join(""));
  }
}
