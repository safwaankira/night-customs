import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openParcelMemory } from "../src/parcel-memory.mjs";

function file(t) {
  const dir = mkdtempSync(join(tmpdir(), "nc-memory-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "memory.json");
}

const note = (text, repo = "o/r", kind = "void") => ({ repo, kind, text });

test("notes are kept per repo, newest first, without duplicates, at most six", async (t) => {
  const path = file(t);
  const memory = openParcelMemory(path);
  assert.deepEqual(await memory.notesFor("o/r"), []);
  for (let index = 1; index <= 8; index += 1) await memory.remember(note(`reason ${index}`));
  await memory.remember(note("reason 3", "o/r", "convention"));
  await memory.remember(note("elsewhere", "o/other"));
  const expected = ["reason 3", "reason 8", "reason 7", "reason 6", "reason 5", "reason 4"];
  assert.deepEqual(await memory.notesFor("o/r"), expected);
  const reopened = openParcelMemory(path);
  assert.deepEqual(await reopened.notesFor("o/r"), expected);
  assert.deepEqual(await reopened.notesFor("o/other"), ["elsewhere"]);
  assert.equal(await reopened.warning(), null);
  assert.match(readFileSync(path, "utf8"), /workspace/);
});

test("text that is not a short code-made line is rejected", async (t) => {
  const memory = openParcelMemory(file(t));
  const bad = ["", "  ", "a\nb", "a\rb", "ask @alice", "ask `@alice`", "x@mail.com", "x".repeat(201), 5];
  for (const text of bad) await assert.rejects(memory.remember(note(text)), /one line/, String(text));
  await assert.rejects(memory.remember(note("fine", "")), /repository/);
  await assert.rejects(memory.remember(note("fine", "o/r", "gossip")), /unknown note kind/);
  await memory.remember(note("x".repeat(200)));
  assert.equal((await memory.notesFor("o/r")).length, 1);
});

test("a damaged store starts empty, says so and keeps the old file", async (t) => {
  const path = file(t);
  writeFileSync(path, "{ not json");
  const said = [];
  const memory = openParcelMemory(path, { warn: (line) => said.push(line) });
  assert.deepEqual(await memory.notesFor("o/r"), []);
  assert.match(await memory.warning(), /damaged and starts empty/);
  assert.equal(said.length, 1);
  await memory.remember(note("works again"));
  assert.deepEqual(await memory.notesFor("o/r"), ["works again"]);
  const aside = readdirSync(join(path, "..")).find((name) => name.includes(".damaged-"));
  assert.equal(readFileSync(join(path, "..", aside), "utf8"), "{ not json");
});
