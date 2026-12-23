import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createPublisher } from "../src/publish.mjs";
import { createJournal } from "../src/store.mjs";

const SLUG = "safwaankira/night-customs";
const REMOTE = `https://github.com/${SLUG}.git`;
const BRANCH = "shift/2026-01-02";
const HOUR = 3_600_000;
const FILES = { "exhibit.test.mjs": "throw new Error('never run');\n", "claim.json": "{}\n" };

const spawn = (command, args, cwd) =>
  new Promise((resolve) => {
    execFile(command, args, { cwd }, (error, stdout, stderr) => {
      resolve({ code: error ? (error.code ?? 1) : 0, stdout, stderr });
    });
  });

function memoryJournal(clock) {
  const lines = [];
  const add = (key, state, result) => lines.push({ key, state, at: new Date(clock.time).toISOString(), result });
  return {
    lines,
    add,
    entries: () => [...lines],
    async once(key, fn, { reconcile } = {}) {
      const mine = lines.filter((line) => line.key === key);
      const done = mine.find((line) => line.state === "finished");
      if (done) return { result: done.result, reused: true };
      if (mine.at(-1)?.state === "started" && reconcile) {
        const found = await reconcile();
        if (found !== undefined) {
          add(key, "finished", found);
          return { result: found, reused: true };
        }
      }
      add(key, "started");
      try {
        const result = await fn();
        add(key, "finished", result);
        return { result, reused: false };
      } catch (error) {
        add(key, "failed");
        throw error;
      }
    },
  };
}

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), "publish-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bare = join(root, "remote.git");
  const repoDir = join(root, "checkout");
  const workDir = join(root, "work");
  const git = async (cwd, ...args) => {
    const result = await spawn("git", args, cwd);
    assert.equal(result.code, 0, result.stderr);
    return result.stdout.trim();
  };
  await git(root, "init", "--bare", "-b", "main", bare);
  await git(root, "init", "-b", "main", repoDir);
  await git(repoDir, "config", "user.name", "Test");
  await git(repoDir, "config", "user.email", "test@example.invalid");
  await writeFile(join(repoDir, "README.md"), "base\n");
  await git(repoDir, "add", ".");
  await git(repoDir, "commit", "-m", "base");
  await git(repoDir, "push", bare, "main");

  const world = { calls: [], prs: [], failPush: false, createOutput: `https://github.com/${SLUG}/pull/4\n` };
  const gh = (args) => {
    if (args[1] === "list") return { code: 0, stdout: JSON.stringify(world.prs), stderr: "" };
    world.prs.push({ number: 4, url: `https://github.com/${SLUG}/pull/4`, isCrossRepository: false });
    return { code: 0, stdout: world.createOutput, stderr: "" };
  };
  const exec = async (command, args, { cwd }) => {
    world.calls.push([command, ...args]);
    if (command === "gh") return gh(args);
    if (world.failPush && args.includes("push")) return { code: 1, stdout: "", stderr: "rejected" };
    return spawn(command, args.map((arg) => (arg === REMOTE ? bare : arg)), cwd);
  };
  const clock = { time: Date.parse("2026-01-02T00:00:00Z") };
  const journal = memoryJournal(clock);
  const options = {
    repoDir,
    workDir,
    remoteUrl: REMOTE,
    repoSlug: SLUG,
    branch: BRANCH,
    journal,
    exec,
    now: () => clock.time,
  };
  const make = (extra) => createPublisher({ ...options, ...extra });
  const remote = (...args) => git(bare, ...args);
  const count = (command, word) => world.calls.filter((call) => call[0] === command && call.includes(word)).length;
  return { root, repoDir, workDir, git, remote, world, clock, journal, make, count, exec };
}

test("the constructor refuses any other target", () => {
  const good = {
    repoDir: "/r",
    workDir: "/w",
    remoteUrl: REMOTE,
    repoSlug: SLUG,
    branch: BRANCH,
    journal: memoryJournal({ time: 0 }),
    exec: () => {},
  };
  assert.ok(createPublisher(good));
  const bad = [
    { repoSlug: "someone/else" },
    { remoteUrl: "https://github.com/someone/else.git" },
    { remoteUrl: `git@github.com:${SLUG}.git` },
    { remoteUrl: `https://github.com.evil.test/${SLUG}` },
    { branch: "main" },
    { branch: "shift/2026-01-02:main" },
    { workDir: "" },
    { exec: null },
    { minPushIntervalMs: Number.NaN },
  ];
  for (const extra of bad) assert.throws(() => createPublisher({ ...good, ...extra }));
});

test("stage, push, one draft PR, hourly limit across a restart, unstage", async (t) => {
  const s = await setup(t);
  const publisher = s.make();
  assert.deepEqual(await publisher.pushIfDue(), { pushed: false, commitSha: null, nextAt: null, pullRequest: null });

  const first = await publisher.stage({ parcelId: "p-1", files: FILES });
  assert.equal(first.reused, false);
  assert.deepEqual(await publisher.stage({ parcelId: "p-1", files: FILES }), { ...first, reused: true });
  assert.equal(await s.git(s.workDir, "log", "-1", "--format=%B"), "exhibit: p-1");
  await assert.rejects(access(join(s.repoDir, "exhibits")));
  assert.equal(await s.git(s.repoDir, "status", "--porcelain"), "");

  const pushed = await publisher.pushIfDue();
  assert.deepEqual(pushed, { pushed: true, commitSha: first.commitSha, nextAt: s.clock.time + HOUR, pullRequest: 4 });
  assert.equal(await s.remote("rev-parse", BRANCH), first.commitSha);
  const create = s.world.calls.find((call) => call[0] === "gh" && call.includes("create"));
  for (const word of ["--draft", SLUG, "main", BRANCH]) assert.ok(create.includes(word));

  const second = await publisher.stage({ parcelId: "p-2", files: { "README.md": "hello\n" } });
  s.clock.time += HOUR - 1;
  const early = await s.make().pushIfDue();
  assert.deepEqual([early.pushed, early.commitSha], [false, first.commitSha]);
  s.clock.time += 1;
  assert.equal((await s.make().pushIfDue()).commitSha, second.commitSha);
  assert.equal((await s.make().pushIfDue()).pushed, false);
  assert.equal(s.count("git", "push"), 2);
  assert.equal(s.count("gh", "create"), 1);
  assert.ok(!s.world.calls.flat().some((arg) => arg.startsWith("--force")));

  const gone = await publisher.unstage("p-1", "failed the gate");
  assert.equal(await s.git(s.workDir, "log", "-1", "--format=%B"), "exhibit: p-1");
  await assert.rejects(access(join(s.workDir, "exhibits", "p-1")));
  assert.deepEqual(await publisher.unstage("p-1", "again"), { ...gone, reused: true });
  await publisher.stage({ parcelId: "p-1", files: FILES });
  await access(join(s.workDir, "exhibits", "p-1", "claim.json"));
  await publisher.stage({ parcelId: "p-1", files: { "claim.json": "{}\n" } });
  await assert.rejects(access(join(s.workDir, "exhibits", "p-1", "exhibit.test.mjs")));
});

test("a push interrupted after it happened is reconciled, not repeated", async (t) => {
  const s = await setup(t);
  const publisher = s.make();
  const { commitSha } = await publisher.stage({ parcelId: "p-1", files: FILES });
  await s.git(s.workDir, "push", join(s.root, "remote.git"), `${commitSha}:refs/heads/${BRANCH}`);
  s.journal.add(`push:${BRANCH}:${commitSha}`, "started");
  const result = await publisher.pushIfDue();
  assert.deepEqual([result.pushed, result.commitSha, result.pullRequest], [false, commitSha, 4]);
  assert.equal(s.count("git", "push"), 0);
});

test("an interrupted push of an older commit still counts towards the hour", async (t) => {
  const s = await setup(t);
  const publisher = s.make();
  await publisher.stage({ parcelId: "p-1", files: FILES });
  s.journal.add(`push:${BRANCH}:${"b".repeat(40)}`, "started");
  const result = await publisher.pushIfDue();
  assert.deepEqual([result.pushed, result.commitSha, result.nextAt], [false, null, s.clock.time + HOUR]);
});

// A real journal and a push that never returns: what a kill leaves behind is a "started" line.
async function killedPush(t, { reached }) {
  const s = await setup(t);
  const journal = createJournal(join(s.root, "journal.jsonl"), { now: () => new Date(s.clock.time) });
  let killed;
  const dead = new Promise((resolve) => {
    killed = resolve;
  });
  const exec = async (command, args, options) => {
    if (!args.includes("push")) return s.exec(command, args, options);
    if (reached) await s.exec(command, args, options);
    killed();
    return new Promise(() => {});
  };
  const { commitSha } = await s.make({ journal }).stage({ parcelId: "p-1", files: FILES });
  s.make({ journal, exec }).pushIfDue();
  await dead;
  return { s, journal, commitSha };
}

test("a kill between the push and its record is reconciled, not pushed again", async (t) => {
  const { s, journal, commitSha } = await killedPush(t, { reached: true });
  const before = s.count("git", "push");
  const result = await s.make({ journal }).pushIfDue();
  assert.deepEqual([result.pushed, result.commitSha, result.pullRequest], [false, commitSha, 4]);
  assert.equal(s.count("git", "push"), before);
  assert.equal(journal.entries().findLast((e) => e.key.startsWith("push:")).state, "finished");
});

test("a push killed before GitHub got it waits for the hour, then goes", async (t) => {
  const { s, journal, commitSha } = await killedPush(t, { reached: false });
  s.clock.time += HOUR - 1;
  const early = await s.make({ journal }).pushIfDue();
  assert.deepEqual([early.pushed, early.commitSha, s.count("git", "push")], [false, null, 0]);
  s.clock.time += 1;
  const due = await s.make({ journal }).pushIfDue();
  assert.deepEqual([due.pushed, due.commitSha], [true, commitSha]);
  assert.equal(await s.remote("rev-parse", BRANCH), commitSha);
});

test("the hour is shared by every branch in the journal", async (t) => {
  for (const state of ["finished", "started"]) {
    const s = await setup(t);
    await s.make().stage({ parcelId: "p-1", files: FILES });
    s.journal.add(`push:shift/2026-01-01:${"c".repeat(40)}`, state);
    s.clock.time += HOUR - 1;
    const early = await s.make().pushIfDue();
    assert.deepEqual([early.pushed, early.commitSha, early.nextAt], [false, null, s.clock.time + 1], state);
    s.clock.time += 1;
    assert.equal((await s.make().pushIfDue()).pushed, true, state);
  }
});

test("failed pushes and PR creation fail loudly and can be retried", async (t) => {
  const s = await setup(t);
  const publisher = s.make();
  await publisher.stage({ parcelId: "p-1", files: FILES });
  s.world.failPush = true;
  await assert.rejects(publisher.pushIfDue(), /rejected/);
  s.world.failPush = false;
  s.world.createOutput = "something odd";
  await assert.rejects(publisher.pushIfDue(), /pull request URL/);
  const retried = await publisher.pushIfDue();
  assert.deepEqual([retried.pushed, retried.pullRequest], [false, 4]);
});

test("an existing remote branch is continued, not overwritten", async (t) => {
  const s = await setup(t);
  await s.git(s.repoDir, "push", join(s.root, "remote.git"), `main:refs/heads/${BRANCH}`);
  await s.make().stage({ parcelId: "p-1", files: FILES });
  assert.equal((await s.make().pushIfDue()).pushed, true);
});

test("bad input and unsafe work directories are refused", async (t) => {
  const s = await setup(t);
  const publisher = s.make();
  const bad = [
    { parcelId: "../x", files: FILES },
    { parcelId: "p", files: { "../evil": "" } },
    { parcelId: "p", files: {} },
    { parcelId: "p", files: [] },
    { parcelId: "p", files: { "claim.json": 1 } },
  ];
  for (const input of bad) await assert.rejects(publisher.stage(input));
  await assert.rejects(publisher.unstage("A", "x"), /invalid parcel id/);
  await assert.rejects(s.make({ workDir: s.repoDir }).stage({ parcelId: "p", files: FILES }), /dedicated/);

  await publisher.stage({ parcelId: "p", files: FILES });
  await mkdir(join(s.root, "outside"));
  await symlink(join(s.root, "outside"), join(s.workDir, "exhibits", "link"));
  await assert.rejects(publisher.stage({ parcelId: "link", files: FILES }), /plain directory/);
  await s.git(s.workDir, "checkout", "-b", "other");
  await assert.rejects(publisher.stage({ parcelId: "p2", files: FILES }), /not shift/);
  assert.equal(await readFile(join(s.repoDir, "README.md"), "utf8"), "base\n");
});
