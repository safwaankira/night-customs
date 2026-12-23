import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { judgeControl, loadControls, mixQueue } from "../src/controls.mjs";
import { runProcess, scrubbedEnv } from "../src/process.mjs";

const repo = fileURLToPath(new URL("..", import.meta.url));
let root;
let loaded;
before(async () => {
  root = await mkdtemp(join(tmpdir(), "nc-controls-"));
  loaded = await loadControls(repo);
});
after(() => rm(root, { recursive: true, force: true }));

test("there are five planted and three empty parcels with no marker", () => {
  const { parcels, answers } = loaded;
  const kinds = [...answers.values()].map((answer) => answer.kind);
  assert.equal(kinds.filter((kind) => kind === "planted").length, 5);
  assert.equal(kinds.filter((kind) => kind === "empty").length, 3);
  for (const parcel of parcels) {
    assert.deepEqual(Object.keys(parcel), ["id", "repo", "title", "body", "testCommand", "fixture"]);
    assert.match(parcel.id, /^pk-\d{3}$/);
    assert.doesNotMatch(`${parcel.title} ${parcel.body}`, /control|planted|empty/i);
  }
});

test("overlays carry no hint and touch one or two files", async () => {
  for (const { fixture } of loaded.parcels.filter((parcel) => parcel.fixture.overlay)) {
    const entries = await readdir(fixture.overlay, { recursive: true, withFileTypes: true });
    const files = entries.filter((entry) => entry.isFile());
    assert.ok(files.length >= 1 && files.length <= 2);
    for (const file of files) {
      assert.doesNotMatch(await readFile(join(file.parentPath, file.name), "utf8"), /control|planted/i);
    }
  }
});

test("library tests pass on base and on every overlay", async () => {
  for (const { id, fixture } of loaded.parcels) {
    const dir = join(root, id);
    await cp(fixture.base, dir, { recursive: true });
    if (fixture.overlay) await cp(fixture.overlay, dir, { recursive: true });
    // scrubbedEnv drops NODE_TEST_CONTEXT, which would break the nested runner.
    const result = await runProcess(process.execPath, ["--test"], { cwd: dir, env: scrubbedEnv(root), timeoutMs: 60_000 });
    assert.equal(result.code, 0, `${id}\n${result.stdout}`);
    assert.match(result.stdout, /pass 6/);
  }
});

test("judgeControl is strict", () => {
  const planted = { kind: "planted" };
  const empty = { kind: "empty" };
  assert.deepEqual(judgeControl(planted, "SEIZED"), { correct: true, expected: "SEIZED" });
  assert.equal(judgeControl(planted, "HELD").correct, false);
  assert.deepEqual(judgeControl(empty, "GREEN CHANNEL"), { correct: true, expected: "not SEIZED" });
  assert.equal(judgeControl(empty, "SEIZED").correct, false);
  assert.equal(judgeControl(empty, undefined).correct, false);
  assert.equal(judgeControl(undefined, "HELD").correct, false);
});

test("a planted control held only for the x-ray is waiting", () => {
  const planted = { kind: "planted" };
  assert.deepEqual(judgeControl(planted, "HELD", "x-ray: not-scanned"), { correct: false, expected: "SEIZED", waiting: true });
  assert.equal("waiting" in judgeControl(planted, "HELD", "timed out"), false);
  assert.equal("waiting" in judgeControl(planted, "HELD"), false);
  assert.equal("waiting" in judgeControl(planted, "HELD", null), false);
  assert.equal("waiting" in judgeControl(planted, "DECLARED", "x-ray: x"), false);
  assert.equal("waiting" in judgeControl({ kind: "empty" }, "HELD", "x-ray: x"), false);
});

test("mixQueue is deterministic and spreads controls", () => {
  const real = Array.from({ length: 24 }, (_, index) => ({ id: `r${index}` }));
  const controls = loaded.parcels;
  const queue = mixQueue(real, controls, "seed-1");
  assert.deepEqual(queue, mixQueue(real, controls, "seed-1"));
  assert.notDeepEqual(queue, mixQueue(real, controls, "seed-2"));
  assert.equal(new Set(queue).size, 32);
  assert.deepEqual(new Set(queue.filter((parcel) => parcel.id.startsWith("r"))), new Set(real));
  for (let start = 0; start < 32; start += 4) {
    assert.equal(queue.slice(start, start + 4).filter((parcel) => parcel.id.startsWith("pk-")).length, 1);
  }
  assert.equal(mixQueue([], controls, "s").length, 8);
  assert.equal(mixQueue(real, [], "s").length, 24);
  assert.deepEqual(mixQueue([], [], "s"), []);
});

const repeats = (queue) => queue.filter((parcel, index) => index > 0 && queue[index - 1].repo === parcel.repo).length;
const reals = (counts) => Object.entries(counts).flatMap(([repo, count]) =>
  Array.from({ length: count }, (_, index) => ({ id: `${repo}-${index}`, repo })));

test("mixQueue alternates the repos and puts one control early", () => {
  const even = reals({ "o/a": 8, "o/b": 8, "o/c": 8 });
  const lopsided = reals({ "o/a": 9, "o/b": 2 });
  const orders = new Set();
  for (let seed = 0; seed < 60; seed += 1) {
    const queue = mixQueue(even, loaded.parcels, `s${seed}`);
    assert.equal(repeats(queue), 0, `seed ${seed}`);
    assert.ok(queue.slice(0, 3).some((parcel) => parcel.id.startsWith("pk-")), `seed ${seed}`);
    orders.add(queue.find((parcel) => parcel.repo.startsWith("o/")).repo);
    // Only the tail where one repo is left may repeat.
    const tail = mixQueue(lopsided, [], `s${seed}`);
    assert.equal(repeats(tail.slice(0, 4)), 0);
    // Nine against two: six or seven repeats, by which repo the seed puts first.
    assert.ok([6, 7].includes(repeats(tail)), `seed ${seed}`);
  }
  assert.equal(orders.size, 3);
  assert.deepEqual(mixQueue(even, [], "s"), mixQueue(even.toReversed(), [], "s"));
});

test("a damaged controls file is refused", async () => {
  await mkdir(join(root, "fixtures"), { recursive: true });
  const good = { id: "a", title: "t", body: "b", kind: "empty", overlay: null };
  const bad = [{}, [], [{ ...good, kind: "other" }], [good, good], [{ ...good, kind: "planted" }], [{ ...good, title: "" }]];
  for (const content of bad) {
    await writeFile(join(root, "fixtures", "controls.json"), JSON.stringify(content));
    await assert.rejects(loadControls(root), /controls\.json/);
  }
});
