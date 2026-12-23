import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadManifest } from "../src/manifest.mjs";

let root;
before(async () => {
  root = await mkdtemp(join(tmpdir(), "nc-manifest-"));
});
after(() => rm(root, { recursive: true, force: true }));

const entry = (extra = {}) => ({
  id: "es-toolkit-12",
  repo: "toss/es-toolkit",
  prNumber: 12,
  url: "https://github.com/toss/es-toolkit/pull/12",
  title: "fix: uniq",
  body: "Fixes uniq.",
  baseSha: "a".repeat(40),
  headSha: "B".repeat(40),
  aiEvidence: ["Co-Authored-By trailer"],
  licence: "MIT",
  install: "yarn install --immutable --mode=skip-build",
  test: "yarn vitest run src",
  singleFileTest: "yarn vitest run",
  packageManager: "yarn@4.12.0 (corepack)",
  nodeVersion: "24",
  changedSourceFiles: ["src/array/uniq.ts", 7, null],
  notes: "n",
  ...extra,
});

async function load(content) {
  const file = join(root, "manifest.json");
  await writeFile(file, typeof content === "string" ? content : JSON.stringify(content));
  return loadManifest(file);
}

test("a good entry becomes a parcel the unpacker can read", async () => {
  const { parcels, rejected } = await load([entry({ fixture: { base: "/" }, body: null })]);
  assert.deepEqual(rejected, []);
  const [parcel] = parcels;
  assert.equal(parcel.installCommand, "yarn install --immutable --mode=skip-build");
  assert.equal(parcel.testCommand, "yarn vitest run src");
  assert.equal(parcel.body, "");
  assert.equal(parcel.nodeVersion, "24");
  assert.deepEqual(parcel.changedSourceFiles, ["src/array/uniq.ts"]);
  assert.ok(!("buildCommand" in parcel) && !("install" in parcel) && !("fixture" in parcel));
});

test("a renamed repo keeps its new url", async () => {
  const url = "https://github.com/open-circle/valibot/pull/1676";
  const { parcels, rejected } = await load([entry({ repo: "fabian-hiller/valibot", prNumber: 1676, url })]);
  assert.deepEqual(rejected, []);
  assert.deepEqual([parcels[0].repo, parcels[0].url], ["fabian-hiller/valibot", url]);
});

test("the repository's manifest excludes the local server spec for every cheerio parcel and no other", async () => {
  const { parcels } = await loadManifest(fileURLToPath(new URL("../data/manifest.json", import.meta.url)));
  const cheerio = parcels.filter((parcel) => parcel.repo === "cheeriojs/cheerio");
  const excluded = parcels.filter((parcel) => String(parcel.testCommand).includes("--exclude src/index.spec.ts"));
  assert.equal(cheerio.length, 6);
  assert.deepEqual(excluded, cheerio);
  assert.ok(cheerio.every((parcel) => parcel.notes.includes("the sandbox allows no network")));
});

test("the long command names are accepted too", async () => {
  const { parcels } = await load([entry({
    install: undefined, test: undefined, changedSourceFiles: undefined,
    installCommand: "npm ci", buildCommand: "npm run build", testCommand: ["node", "--test"],
  })]);
  assert.deepEqual([parcels[0].installCommand, parcels[0].buildCommand], ["npm ci", "npm run build"]);
  assert.deepEqual(parcels[0].testCommand, ["node", "--test"]);
  assert.deepEqual(parcels[0].changedSourceFiles, []);
});

test("each fault is rejected with its own reason", async () => {
  const faults = [
    [{ id: undefined }, /id is missing/],
    [{ id: "Bad_Id" }, /id is not/],
    [{ id: `a${"b".repeat(81)}` }, /id is not/],
    [{ repo: "nobody" }, /owner\/name/],
    [{ repo: "a/.." }, /owner\/name/],
    [{ repo: "a/b/c" }, /owner\/name/],
    [{ baseSha: "abc" }, /baseSha/],
    [{ headSha: "g".repeat(40) }, /headSha/],
    [{ title: 3 }, /title/],
    [{ body: 3 }, /body/],
    [{ aiEvidence: [] }, /AI evidence/],
    [{ aiEvidence: "yes" }, /AI evidence/],
    [{ url: "https://github.com/toss/es-toolkit/pull/13" }, /url/],
    [{ prNumber: "12" }, /url/],
    [{ url: "https://example.com/toss/es-toolkit/pull/12" }, /url/],
    [{ url: "https://github.com/../es-toolkit/pull/12" }, /url/],
    [{ url: "https://github.com/toss/es-toolkit/pull/12/files" }, /url/],
    [{ url: undefined }, /url/],
    [{ test: undefined }, /test command/],
    [{ test: "  " }, /test command/],
    [{ test: [] }, /test command/],
  ];
  for (const [extra, reason] of faults) {
    const { parcels, rejected } = await load([entry(extra)]);
    assert.equal(parcels.length, 0, JSON.stringify(extra));
    assert.match(rejected[0].reason, reason, JSON.stringify(extra));
  }
});

test("duplicates and non-objects are rejected, the rest kept", async () => {
  const { parcels, rejected } = await load([entry(), entry(), entry({ id: "x", title: 1 }), entry({ id: "x" }), null, []]);
  assert.deepEqual(parcels.map(({ id }) => id), ["es-toolkit-12"]);
  assert.deepEqual(rejected.map(({ id }) => id), ["es-toolkit-12", "x", "x", null, null]);
  assert.match(rejected[0].reason, /duplicate/);
  assert.match(rejected[2].reason, /duplicate/);
  assert.match(rejected[3].reason, /not an object/);
});

test("a missing file, bad JSON and a non-array throw", async () => {
  await assert.rejects(loadManifest(join(root, "none.json")), { code: "ENOENT" });
  await assert.rejects(load("{oops"), SyntaxError);
  await assert.rejects(load({ parcels: [] }), /not a JSON array/);
});
