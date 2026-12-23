// node:test reporter: one JSON line per finished leaf test, plus any failure a
// parent, suite or file has of its own.

function originalError(error) {
  const cause = error?.cause;
  return cause !== null && typeof cause === "object" ? cause : error;
}

function describe(data, failed) {
  const error = failed ? data.details?.error : undefined;
  const original = originalError(error);
  return {
    name: data.name,
    ok: !failed,
    skipped: data.skip !== undefined && data.skip !== false,
    todo: data.todo !== undefined && data.todo !== false,
    failureType: error?.failureType ?? null,
    errorName: original?.name ?? null,
    errorCode: original?.code ?? null,
  };
}

function worthReporting(line, data, isParent) {
  if (!line.ok && line.failureType !== "subtestsFailed") return true;
  if (isParent) return false;
  if (data.details?.type !== "suite") return true;
  return !line.ok || line.skipped || line.todo;
}

export default async function* exhibitReporter(source) {
  // Children finish before their parent, so a deeper level seen means "this is a parent".
  const finishedLevels = new Set();
  for await (const { type, data } of source) {
    if (type !== "test:pass" && type !== "test:fail") continue;
    const nesting = data.nesting ?? 0;
    const isParent = finishedLevels.delete(nesting + 1);
    finishedLevels.add(nesting);
    const line = describe(data, type === "test:fail");
    if (worthReporting(line, data, isParent)) yield `${JSON.stringify(line)}\n`;
  }
}
