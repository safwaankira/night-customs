import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { FIXTURE_RUNNER, isPublic, runnerFor } from "../src/runners.mjs";

const root = mkdtempSync(join(tmpdir(), "nc-runners-"));
after(() => rmSync(root, { recursive: true, force: true }));

test("every configured repo has a usable runner", () => {
  const repos = [
    "toss/es-toolkit", "fabian-hiller/valibot", "open-circle/valibot", "colinhacks/zod", "cheeriojs/cheerio",
    "honojs/hono", "markedjs/marked",
  ];
  for (const repo of repos) {
    const { ok, runner, reason } = runnerFor({ repo });
    assert.deepEqual([ok, reason, runner.fixture], [true, null, false], repo);
  }
});

test("a fixture gets the built-in runner; an unknown repo gets none", () => {
  assert.equal(runnerFor({ fixture: { base: "x" } }).runner, FIXTURE_RUNNER);
  for (const parcel of [{ repo: "a/b" }, { repo: "toString" }, {}, undefined]) {
    assert.deepEqual(runnerFor(parcel), { ok: false, runner: null, reason: "no test runner is configured for this repo" });
  }
});

test("an unreadable or malformed table is refused", () => {
  const file = join(root, "runners.json");
  assert.match(runnerFor({ repo: "a/b" }, { file }).reason, /cannot be read/);
  writeFileSync(file, JSON.stringify({ "a/b": { kind: "jest" } }));
  assert.match(runnerFor({ repo: "a/b" }, { file }).reason, /malformed/);
  writeFileSync(file, "null");
  assert.equal(runnerFor({ repo: "a/b" }, { file }).ok, false);
});

test("public means a listed file outside every internal or test folder", () => {
  const { runner } = runnerFor({ repo: "toss/es-toolkit" });
  for (const path of ["src/index.ts", "src/compat/index.ts", "src/array/uniq.ts"]) assert.equal(isPublic(runner, path), true, path);
  const private_ = [
    "src/_internal/index.ts", "src/internal/index.ts", "src/test/index.ts", "src/compat/_internal/x.ts",
    "src/array/deep/uniq.ts", "src/array/uniq.js", "src/../index.ts", "index.ts", "", undefined,
  ];
  for (const path of private_) assert.equal(isPublic(runner, path), false, String(path));
  assert.equal(isPublic(undefined, "src/index.ts"), false);
});
