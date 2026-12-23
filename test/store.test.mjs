import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createJournal, loadCheckpoint, saveCheckpoint, writeFileAtomic } from "../src/store.mjs";

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), "store-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const states = (journal) => journal.entries().map((entry) => entry.state);
const never = () => assert.fail("must not be called");

test("writeFileAtomic creates directories, replaces content and leaves no temp file", (t) => {
  const path = join(tempDir(t), "a", "b", "file.txt");
  writeFileAtomic(path, "one");
  writeFileAtomic(path, "two");
  assert.equal(readFileSync(path, "utf8"), "two");
  assert.equal(existsSync(`${path}.tmp`), false);
});

test("checkpoints round-trip; absent is null, damaged and unreadable throw", (t) => {
  const dir = tempDir(t);
  assert.equal(loadCheckpoint(dir), null);
  saveCheckpoint(dir, { step: 2 });
  assert.deepEqual(loadCheckpoint(dir), { step: 2 });
  assert.throws(() => saveCheckpoint(dir, undefined), TypeError);
  writeFileSync(join(dir, "checkpoint.json"), '{"step":');
  assert.throws(() => loadCheckpoint(dir), /damaged checkpoint/);
  const other = tempDir(t);
  mkdirSync(join(other, "checkpoint.json"));
  assert.throws(() => loadCheckpoint(other), { code: "EISDIR" });
});

test("once runs an effect a single time, across journal instances", async (t) => {
  const file = join(tempDir(t), "run", "journal.jsonl");
  const journal = createJournal(file, { now: () => new Date("2026-01-01T00:00:00Z") });
  const first = await journal.once("push", async () => ({ sha: "abc", when: new Date(0) }));
  assert.deepEqual(first, { result: { sha: "abc", when: "1970-01-01T00:00:00.000Z" }, reused: false });
  assert.deepEqual(await createJournal(file).once("push", never), { ...first, reused: true });
  assert.deepEqual(states(journal), ["started", "finished"]);
  assert.equal(journal.entries()[0].at, "2026-01-01T00:00:00.000Z");
  assert.deepEqual(await journal.once("void", () => {}), { result: undefined, reused: false });
  assert.deepEqual(await journal.once("void", never), { result: undefined, reused: true });
});

test("a failing effect is recorded, rethrown and can be retried", async (t) => {
  const journal = createJournal(join(tempDir(t), "j.jsonl"));
  const boom = () => {
    throw new Error("boom");
  };
  await assert.rejects(journal.once("k", boom), /boom/);
  assert.deepEqual(states(journal), ["started", "failed"]);
  assert.equal((await journal.once("k", () => 1)).reused, false);
});

test("reconcile settles an effect that was started but never finished", async (t) => {
  const file = join(tempDir(t), "j.jsonl");
  writeFileSync(file, '{"key":"done","state":"started"}\n{"key":"lost","state":"started"}\n');
  const journal = createJournal(file);
  const found = await journal.once("done", never, { reconcile: async () => "remote" });
  assert.deepEqual(found, { result: "remote", reused: true });
  const rerun = await journal.once("lost", () => "ran", { reconcile: async () => undefined });
  assert.deepEqual(rerun, { result: "ran", reused: false });
  assert.equal((await journal.once("fresh", () => 3, { reconcile: never })).result, 3);
});

test("a failing reconcile stops the effect from running", async (t) => {
  const file = join(tempDir(t), "j.jsonl");
  writeFileSync(file, '{"key":"k","state":"started"}\n');
  const reconcile = async () => {
    throw new Error("remote unknown");
  };
  await assert.rejects(createJournal(file).once("k", never, { reconcile }), /remote unknown/);
});

test("a torn last line is ignored and the next append starts on a fresh line", async (t) => {
  const file = join(tempDir(t), "j.jsonl");
  writeFileSync(file, '{"key":"a","state":"finished","result":1}\n{"key":"b","sta');
  const journal = createJournal(file);
  assert.equal(journal.entries().length, 1);
  await journal.once("b", () => 2);
  assert.deepEqual(states(journal), ["finished", "started", "finished"]);
  appendFileSync(file, '{"key":"c","state":"finished"}');
  await journal.once("d", () => 4);
  assert.equal(journal.entries().length, 6);
});

test("a damaged complete line fails closed", async (t) => {
  const file = join(tempDir(t), "j.jsonl");
  writeFileSync(file, "garbage\nnull\n");
  const journal = createJournal(file);
  assert.throws(() => journal.entries(), /damaged journal/);
  await assert.rejects(journal.once("k", never), /damaged journal/);
});
