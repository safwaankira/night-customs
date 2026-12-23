import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { openEventLog } from "../src/eventlog.mjs";
import { renderHtml } from "../src/report-html.mjs";
import { escapeMd, renderMarkdown } from "../src/report-md.mjs";
import { buildReportModel, githubUrl } from "../src/report-model.mjs";
import { main, newestShiftDir, renderShift } from "../src/report.mjs";

const OK = { ok: true, count: 1, brokenAt: null };
const event = (type, data = {}) => ({ type, data });
const started = (extra = {}) =>
  event("shift.started", { shiftId: "s-1", hours: 6, capUsd: 18, mode: "live", ...extra });
const finished = event("shift.finished", { reason: "queue ended", totalUsd: 1.5 });

const parcel = (id, outcome, extra = {}) => ({
  id,
  title: `Title ${id}`,
  repo: "o/r",
  url: `https://github.com/o/r/pull/${id}`,
  pass: 1,
  outcome,
  reason: `reason ${id}`,
  claim: { changedBehaviour: "rounding", before: "up", after: "down" },
  quote: "",
  exhibitFile: `exhibits/${id}/x.test.mjs`,
  costUsd: 0.5,
  control: null,
  ...extra,
});
const stamped = (id, outcome, extra) => event("parcel.stamped", parcel(id, outcome, extra));
const night = (...middle) => buildReportModel([started(), ...middle, finished], OK);
const ids = (list) => list.map((item) => item.id);

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), "report-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeLog(dir, events) {
  const file = join(dir, "events.jsonl");
  const log = openEventLog(file, { now: () => new Date("2026-12-23T00:00:00Z") });
  for (const { type, data } of events) log.append(type, data);
  return file;
}

const everything = () => [
  started({ mode: "recorded", sandboxDegraded: true }),
  event("parcel.started", { id: "a", pass: 1 }),
  stamped("a", "SEIZED"),
  stamped("b", "HELD"),
  stamped("c", "DECLARED", { quote: "we round down" }),
  stamped("d", "GREEN CHANNEL"),
  stamped("k1", "SEIZED", { control: "planted", controlCorrect: true }),
  stamped("k2", "SEIZED", { control: "empty", controlCorrect: true }),
  event("parcel.started", { id: "lost" }),
  event("shift.restarted"),
  event("parcel.resumed", { id: "a", reused: ["unpack", "desk"] }),
  event("parcel.resumed", { id: "k1", reused: [] }),
  event("incident", { where: "xray", message: "timed out" }),
  event("budget.exceeded", { totalUsd: 19, capUsd: 18 }),
  event("log.repaired"),
  event("something.new", { id: "zzz" }),
  event("shift.finished", { reason: "budget", totalUsd: 19 }),
];

test("a night with everything sorts parcels and gathers what went wrong", () => {
  const model = buildReportModel(everything(), OK);
  assert.equal(model.verdict, "1 parcel seized, 1 held, 1 declared, 1 through the green channel.");
  assert.deepEqual(ids(model.seized), ["a"]);
  assert.deepEqual(ids(model.held), ["b"]);
  assert.deepEqual(ids(model.rest), ["c", "d"]);
  const wrong = model.wrong.join("\n");
  for (const part of [/Incident at xray: timed out/, /Budget stop/, /repaired/, /degraded/, /Control k2/, /lost was opened/]) {
    assert.match(wrong, part);
  }
  assert.doesNotMatch(wrong, /k1|clocked|chain/);
  assert.equal(model.restarts.count, 1);
  assert.deepEqual(model.restarts.resumed.map((entry) => entry.id), ["a", "a control parcel"]);
  assert.equal(model.cost.totalUsd, 19);
  assert.equal(model.meta.recorded, true);
});

test("controls stay in their own section and out of the verdict", () => {
  const model = night(
    stamped("k1", "SEIZED", { control: "planted", controlCorrect: true }),
    stamped("k2", "GREEN CHANNEL", { control: "empty", controlCorrect: true }),
    event("parcel.restamped", parcel("k1", "HELD", { controlCorrect: false })),
  );
  assert.equal(model.verdict, "No real parcels tonight, only controls.");
  assert.deepEqual([model.seized, model.held, model.rest], [[], [], []]);
  assert.deepEqual([model.controls.correct, model.controls.total], [1, 2]);
  assert.match(renderMarkdown(model), /Control \\\(planted\\\), judged wrongly/);
  assert.match(renderHtml(model), /Control \(empty\), judged correctly/);
});

test("a planted control held by the x-ray alone is waiting, not wrong", () => {
  const planted = { control: "planted", controlCorrect: false };
  const model = night(
    stamped("k1", "HELD", { ...planted, reason: "x-ray: not-scanned" }),
    stamped("k2", "HELD", { ...planted, reason: "the desk gave no readable answer" }),
  );
  assert.deepEqual([model.controls.correct, model.controls.waiting, model.controls.total], [0, 1, 2]);
  assert.doesNotMatch(model.wrong.join(), /k1/);
  assert.match(model.wrong.join(), /k2/);
  for (const text of [renderHtml(model), renderMarkdown(model)]) {
    assert.match(text, /1 proven, waiting for an x-ray\./);
  }
});

test("real PRs are described neutrally, without mentions, with their licence", () => {
  const model = night(
    stamped("a", "SEIZED", {
      title: "Thanks @alice",
      licence: "MIT",
      claim: { changedBehaviour: "introduces a bug", before: "Rounds up.", after: "Sloppy. Rounds down." },
    }),
    stamped("b", "HELD", { reason: "This is a mistake by @bob.", quote: "" }),
  );
  assert.equal(model.held[0].reason, "see events.jsonl");
  for (const text of [renderHtml(model), renderMarkdown(model)]) {
    assert.doesNotMatch(text, /@alice|@bob|introduces a bug|Sloppy|traveller/);
    assert.match(text, /open questions for a maintainer, not verdicts/);
    assert.match(text, /Behaviour change the description doesn/);
    assert.match(text, /nothing on this/);
    assert.match(text, /Licence.*MIT/);
    assert.match(text, /Rounds down\./);
  }
});

test("later passes replace a stamp unless they are green; restamps always do", () => {
  const model = night(
    stamped("a", "HELD"),
    stamped("a", "GREEN CHANNEL", { pass: 2 }),
    stamped("b", "GREEN CHANNEL"),
    stamped("b", "SEIZED", { pass: 2 }),
    stamped("c", "SEIZED"),
    event("parcel.restamped", parcel("c", "GREEN CHANNEL")),
  );
  assert.deepEqual([ids(model.held), ids(model.seized), ids(model.rest)], [["a"], ["b"], ["c"]]);
});

test("unprovable or unknown stamps are held or reported", () => {
  const model = night(
    stamped("a", "SEIZED", { exhibitFile: null }),
    stamped("b", "FINE"),
    stamped(undefined, "SEIZED"),
  );
  assert.deepEqual(ids(model.held), ["a", "b"]);
  assert.equal(model.seized.length, 0);
  assert.equal(model.wrong.length, 3);
});

test("an empty night says so and reports a quiet shift honestly", () => {
  const model = night();
  assert.equal(model.verdict, "No parcels tonight, neither real ones nor controls.");
  assert.deepEqual(model.wrong, []);
  for (const text of [renderHtml(model), renderMarkdown(model)]) {
    assert.match(text, /Nothing went wrong that we noticed\./);
    assert.doesNotMatch(text, /RECORDED REPLIES/);
  }
});

test("a missing shift.finished, also after a restart, is reported", () => {
  for (const events of [[started(), stamped("a", "HELD")], [started(), finished, event("shift.restarted")]]) {
    const model = buildReportModel(events, OK);
    assert.match(model.wrong.join(), /never clocked out/);
  }
  assert.equal(buildReportModel([started(), stamped("a", "HELD")], OK).cost.totalUsd, 0.5);
});

test("a missing start, unknown mode or missing chain result fails closed", () => {
  assert.match(buildReportModel([finished]).wrong.join(), /chain is broken.*no record of the shift/);
  const odd = buildReportModel([started({ mode: "?" }), finished], OK);
  assert.match(odd.wrong.join(), /whether its replies were live/);
});

test("hostile values are escaped and only GitHub urls are linked", () => {
  const hostile = "<script>alert(1)</script> | [x](javascript:alert(1))\n# boo";
  const model = night(
    stamped("a", "SEIZED", {
      title: hostile,
      url: "javascript:alert(1)",
      quote: hostile,
      claim: { changedBehaviour: hostile, before: hostile, after: "https://evil.example www.evil.example" },
    }),
    stamped("b", "HELD", { url: 'https://github.com/o/r/pull/1)"<x>' }),
    event("incident", { where: hostile, message: hostile }),
  );
  const html = renderHtml(model);
  const md = renderMarkdown(model);
  assert.doesNotMatch(html, /<script|href="javascript|<x>/i);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(md, /<script|\]\(javascript|\n# boo|https:\/\/evil|www\.evil|<x>/i);
  assert.match(md, /&lt;script&gt;.*\\\|/);
  assert.match(md, /\[Open the PR\]\(https:\/\/github\.com\/o\/r\/pull\/1%29%22%3Cx%3E\)/);
  assert.equal(githubUrl("https://github.com.evil.example/x"), null);
  assert.equal(escapeMd("1. item"), "1\\. item");
  assert.equal(escapeMd("- item"), "\\- item");
});

test("a parcel that would not open shows its step, exit code and neutral, inert tail", () => {
  const tail = "<script>x</script>\n```\nthanks @alice\nthis is a bug";
  const failure = { side: "after", step: "fetch", code: 128, timedOut: false, tail };
  const model = night(
    stamped("a", "HELD", { failure }),
    stamped("b", "HELD", { failure: { side: "before", step: "test", code: null, timedOut: true, tail: "" } }),
  );
  const html = renderHtml(model);
  const md = renderMarkdown(model);
  assert.match(html, /fetch step of the after copy.*128/);
  assert.match(html, /<pre><code>&lt;script&gt;/);
  assert.match(md, /````text\n<script>x<\/script>\n```\nthanks\n\[line left out, see events\.jsonl\]\n````/);
  for (const text of [html, md]) {
    assert.doesNotMatch(text, /@alice|a bug/);
    assert.match(text, /timed out/);
  }
  assert.doesNotMatch(html, /<script/);
});

test("both formats keep the section order, notices and form rules", () => {
  const model = buildReportModel(everything(), OK);
  const marks = [
    "RECORDED REPLIES", model.verdict, "What needs you", "Behaviour change the description doesn", "Held: Title b",
    "What went wrong tonight", "Everything else", ">Controls<", ">Cost<", ">Restarts<",
  ];
  const html = renderHtml(model);
  const md = renderMarkdown(model);
  const inOrder = (text, list) => {
    const at = list.map((mark) => text.indexOf(mark));
    assert.ok(at.every((position, i) => position > (at[i - 1] ?? -1)), `${at}`);
  };
  inOrder(html, marks);
  inOrder(md, marks.map((mark) => mark.replace(/^>(.*)<$/, "## $1")));
  for (const text of [html, md]) {
    assert.doesNotMatch(text, /\bsafe\b/i);
    assert.match(text, /5\/5 pass on base, 5\/5 fail on head/);
    assert.match(text, /nothing found/);
    assert.match(text, /we round down/);
  }
  assert.doesNotMatch(html, /<script|<link|<img|@import|url\(|gradient/i);
  for (const word of ["SEIZED", "HELD", "GREEN CHANNEL", "DECLARED"]) {
    assert.ok(html.includes(`aria-label="Stamp: ${word}"`));
  }
});

test("the report shows active, pacing and watching time, counting each look once", () => {
  const model = night(
    stamped("a", "HELD", { durationMs: 3_900_000 }),
    event("parcel.restamped", parcel("a", "HELD", { durationMs: 3_900_000 })),
    stamped("a", "GREEN CHANNEL", { pass: 2, durationMs: 60_000 }),
    event("pacing", { reason: "spreading 2 looks over the shift" }),
    event("pacing.finished", { durationMs: 7_200_000 }),
    event("watch.finished", { durationMs: 300_000 }),
  );
  for (const text of [renderHtml(model), renderMarkdown(model)]) {
    assert.match(text, /Active inspection time.*1 h 06 min/);
    assert.match(text, /Pacing time.*2 h 00 min/);
    assert.match(text, /Watching x-rays only.*0 h 05 min/);
    assert.match(text, /pacing time is waiting, not work/);
  }
  const old = night(stamped("a", "HELD"));
  assert.match(renderMarkdown(old), /Pacing time: 0 h 00 min/);
  assert.doesNotMatch(renderHtml(old), /spread over the shift/);
});

test("renderShift writes both files from the event log", (t) => {
  const dir = tempDir(t);
  writeLog(dir, everything());
  const paths = renderShift(dir);
  assert.match(readFileSync(paths.html, "utf8"), /Form number<\/dt><dd>s-1/);
  assert.doesNotMatch(readFileSync(paths.md, "utf8"), /hash chain/);
});

test("a broken, damaged, torn or empty log still reports the broken chain", (t) => {
  const tamper = (text) => text.replace("Title a", "Title z");
  const damage = (text) => `${text}not json\n`;
  const torn = (text) => `${text}{"seq":`;
  for (const change of [tamper, damage, torn, () => ""]) {
    const dir = tempDir(t);
    const file = writeLog(dir, [started(), stamped("a", "HELD"), finished]);
    writeFileSync(file, change(readFileSync(file, "utf8")));
    assert.match(readFileSync(renderShift(dir).md, "utf8"), /hash chain is broken/);
  }
});

test("main picks the newest run and fails loudly without one", (t) => {
  const runsDir = tempDir(t);
  const lines = [];
  const io = { runsDir, print: (line) => lines.push(line), fail: (line) => lines.push(line) };
  assert.equal(main([], io), 1);
  assert.throws(() => newestShiftDir(join(runsDir, "absent")), /no shift folders/);
  for (const [name, time] of [["b-old", 1000], ["a-new", 2000]]) {
    const file = writeLog(join(runsDir, name), [started(), finished]);
    utimesSync(file, time, time);
  }
  assert.equal(main([], io), 0);
  assert.match(lines.at(-1), /a-new/);
  mkdirSync(join(runsDir, "no-log"));
  assert.equal(main([], io), 0);
  assert.match(lines.at(-1), /a-new/);
  assert.equal(main(["no-log"], io), 1);
  assert.match(lines.at(-1), /no event log/);
  assert.equal(main(["b-old"], io), 0);
  assert.match(lines.at(-1), /b-old/);
  for (const id of ["nope", "../b-old", join(runsDir, "b-old")]) {
    assert.equal(main([id], io), 1, id);
    assert.match(lines.at(-1), /no such run folder/);
  }
});

test("the entry file refuses a path", (t) => {
  const dir = tempDir(t);
  writeLog(dir, [started(), finished]);
  const script = fileURLToPath(new URL("../src/report.mjs", import.meta.url));
  const run = spawnSync(process.execPath, [script, dir], { encoding: "utf8" });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /no such run folder/);
});
