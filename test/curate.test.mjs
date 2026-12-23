import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { curate, main } from "../src/curate.mjs";
import { runProcess } from "../src/process.mjs";

let root;
before(async () => {
  root = await mkdtemp(join(tmpdir(), "nc-curate-"));
});
after(() => rm(root, { recursive: true, force: true }));

const entry = (id, extra = {}) => ({
  id, title: "t", body: "b", licence: "MIT", aiEvidence: ["trailer: x"], envWrapper: "env -i", nodeVersion: "24", ...extra,
});

test("excluded ids and envWrapper are dropped, other fields stay, the input is untouched", () => {
  const input = [entry("a"), entry("b")];
  const result = curate(input, [{ id: "a", reason: "r" }]);
  assert.deepEqual(result, [{ id: "b", title: "t", body: "b", licence: "MIT", aiEvidence: ["trailer: x"], nodeVersion: "24" }]);
  assert.equal(input[1].envWrapper, "env -i");
});

test("mentions and addresses go, evidence and package names stay", () => {
  const [result] = curate([entry("a", {
    title: "Fix by @some-one",
    body: "Thanks @alice, @dependabot[bot] and bob.b+x@mail.example.org.\n@carol did it. Uses @scope/name, lodash@4.17.21 and actions/checkout@v4.",
    aiEvidence: [
      "commit c29 trailer: Co-authored-by: Claude Opus 5.5 <noreply@anthropic.com>",
      "trailer: Co-authored-by: app <1+app[bot]@users.noreply.github.com> via @dave",
    ],
  })], []);
  assert.equal(result.title, "Fix by");
  assert.equal(result.body, "Thanks, and.\n did it. Uses @scope/name, lodash@4.17.21 and actions/checkout@v4.");
  assert.deepEqual(result.aiEvidence, [
    "commit c29 trailer: Co-authored-by: Claude Opus 5.5",
    "trailer: Co-authored-by: app via",
  ]);
});

const SPECS = { "o/r": { exclude: "--exclude a.spec.ts", reason: "needs a server" }, _checked: "others read" };

test("a repo with a local server spec gets it excluded and noted, once", () => {
  const input = [
    entry("a", { repo: "o/r", test: "vitest run", notes: "" }),
    entry("b", { repo: "o/r", testCommand: "vitest run", notes: "Old." }),
    entry("c", { repo: "o/other", test: "vitest run" }),
  ];
  const once = curate(input, [], SPECS);
  assert.deepEqual([once[0].test, once[0].notes], ["vitest run --exclude a.spec.ts", "needs a server"]);
  assert.deepEqual([once[1].testCommand, once[1].notes], ["vitest run --exclude a.spec.ts", "Old. needs a server"]);
  assert.deepEqual([once[2].test, once[2].notes], ["vitest run", undefined]);
  assert.deepEqual(curate(once, [], SPECS), once);
});

test("a bad rule or a test command that cannot be changed is refused", () => {
  assert.throws(() => curate([], [], []), /keyed by repo/);
  assert.throws(() => curate([], [], { "o/r": { exclude: "x" } }), /no exclude or no reason/);
  assert.throws(() => curate([entry("a", { repo: "o/r", test: ["vitest"] })], [], SPECS), /no test command text/);
});

test("a missing body stays missing", () => {
  assert.equal(curate([entry("a", { body: null })], [])[0].body, null);
  assert.equal("body" in curate([{ id: "a", title: "t", aiEvidence: [] }], [])[0], false);
});

test("malformed input is refused", () => {
  assert.throws(() => curate({}, []), /array of entries/);
  assert.throws(() => curate([null], []), /array of entries/);
  assert.throws(() => curate([], {}), /excluded list/);
  assert.throws(() => curate([], [{ reason: "r" }]), /excluded list/);
  assert.throws(() => curate([entry("a", { title: 1 })], []), /title/);
  assert.throws(() => curate([entry("a", { aiEvidence: "x" })], []), /aiEvidence/);
  assert.throws(() => curate([entry("a", { aiEvidence: [{}] })], []), /not text/);
  assert.throws(() => curate([entry("a", { body: 3 })], []), /body/);
});

test("main writes the output, prints counts and reports an unknown excluded id", async () => {
  const input = async () => JSON.stringify([entry("a"), entry("b")]);
  const output = join(root, "out", "manifest.json");
  const excludedFile = join(root, "excluded.json");
  await writeFile(excludedFile, JSON.stringify([{ id: "a", reason: "r" }, { id: "zz", reason: "r" }]));
  const lines = [];
  assert.equal(await main([], { input, manifestFile: output, excludedFile, log: (line) => lines.push(line) }), 0);
  assert.deepEqual(JSON.parse(await readFile(output, "utf8")).map(({ id }) => id), ["b"]);
  assert.deepEqual(lines, ["excluded id not in the input: zz", "2 entries read, 1 excluded, 1 written"]);
});

test("main fails without writing on wrong usage or unreadable input", async () => {
  const lines = [];
  const writes = [];
  const options = { log: (line) => lines.push(line), write: (...args) => writes.push(args) };
  assert.equal(await main(["list.json"], options), 2);
  for (const bad of ["", "{", "{}", "[]"]) {
    assert.equal(await main([], { ...options, input: async () => bad }), 1, bad);
  }
  assert.match(lines.join("\n"), /usage.*\ncurate failed/);
  assert.equal(writes.length, 0);
});

test("run as an entry file it reads standard input and leaves the manifest alone when that is empty", async () => {
  const manifest = new URL("../data/manifest.json", import.meta.url);
  const before = await readFile(manifest, "utf8");
  const script = fileURLToPath(new URL("../src/curate.mjs", import.meta.url));
  const result = await runProcess(process.execPath, [script], { stdin: "", timeoutMs: 30_000 });
  assert.equal(result.code, 1, result.stderr);
  assert.match(result.stdout, /curate failed/);
  assert.equal(await readFile(manifest, "utf8"), before);
});
