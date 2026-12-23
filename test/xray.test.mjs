import assert from "node:assert/strict";
import { test } from "node:test";
import { createXrayReader } from "../src/xray.mjs";

const SHA = "a".repeat(40);
const KEY = "owner_project";
const QUERY = { pullRequest: 7, commitSha: SHA, paths: ["exhibits/p1/"] };

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const listing = (sha = SHA) => ({
  pullRequests: [{ key: "7", analysisDate: "2026-01-02T00:00:00+0000", commit: { sha } }],
});
const gate = (status) => ({ projectStatus: { status, conditions: [] } });
const issue = (path, extra = {}) => ({
  component: `${KEY}:${path}`,
  line: 3,
  rule: "js:S1",
  severity: "MAJOR",
  message: "m",
  ...extra,
});
const issuePage = (issues, total = issues.length) => ({ paging: { total }, issues });

function reader(routes = {}) {
  const calls = [];
  const all = {
    list: () => json(listing()),
    status: () => json(gate("OK")),
    search: () => json(issuePage([])),
    ...routes,
  };
  const fetch = async (href, options) => {
    const url = new URL(href);
    calls.push({ url, options });
    const name = url.pathname.split("/").at(-1).replace("project_status", "status");
    return all[name](url);
  };
  return { calls, ...createXrayReader({ projectKey: KEY, fetch }) };
}

test("clean needs the analysis of the commit, an OK gate and no issue on the paths", async () => {
  const x = reader({ search: () => json(issuePage([issue("src/other.mjs"), issue("exhibits/p10/a.mjs"), { component: KEY }])) });
  assert.deepEqual(await x.read(QUERY), {
    status: "clean",
    gate: "OK",
    issues: [],
    reason: null,
    analysedAt: "2026-01-02T00:00:00+0000",
  });
  assert.deepEqual(
    x.calls.map((call) => call.url.pathname),
    ["/api/project_pull_requests/list", "/api/qualitygates/project_status", "/api/issues/search"],
  );
  assert.equal(x.calls[0].url.origin, "https://sonarcloud.io");
  assert.ok(x.calls.every((call) => call.options.signal instanceof AbortSignal));
});

test("issues on a path or below it win over the gate", async () => {
  for (const status of ["OK", "ERROR"]) {
    const x = reader({
      status: () => json(gate(status)),
      search: () => json(issuePage([issue("exhibits/p1/exhibit.test.mjs"), issue("README.md", { line: undefined })])),
    });
    const result = await x.read({ ...QUERY, paths: ["./exhibits/p1", "README.md"] });
    assert.equal(result.status, "issues");
    assert.deepEqual(result.issues[0], {
      path: "exhibits/p1/exhibit.test.mjs",
      line: 3,
      rule: "js:S1",
      severity: "MAJOR",
      message: "m",
    });
    assert.equal(result.issues[1].line, null);
  }
});

test("a failed gate without issues on the paths is gate-failed", async () => {
  const x = reader({ status: () => json(gate("ERROR")) });
  assert.equal((await x.read(QUERY)).status, "gate-failed");
});

test("anything short of an analysis of this commit is not-scanned", async () => {
  const cases = [
    { list: () => json({}, 404) },
    { list: () => json({ pullRequests: [] }) },
    { list: () => json(listing("b".repeat(40))) },
    { list: () => json({ pullRequests: [{ key: "7" }] }) },
    { status: () => json(gate("NONE")) },
    { status: () => json(gate("WARN")) },
    { status: () => json({}) },
  ];
  for (const routes of cases) assert.equal((await reader(routes).read(QUERY)).status, "not-scanned");
});

test("failures and malformed answers are unreachable", async () => {
  const cases = [
    { list: () => Promise.reject(new Error("offline")) },
    { list: () => json({}, 503) },
    { list: () => new Response("<html>") },
    { list: () => json({}) },
    { status: () => json({}, 404) },
    { search: () => json({}) },
    { search: () => json(issuePage([{}])) },
    { search: () => json(issuePage([{ component: "else:a.mjs" }])) },
    { search: () => json(issuePage([], 3)) },
    { search: () => json(issuePage([issue("a")], 5001)) },
    { search: () => json(issuePage([issue("a")], 5000)) },
  ];
  for (const routes of cases) {
    const result = await reader(routes).read(QUERY);
    assert.equal(result.status, "unreachable");
    assert.ok(result.reason);
  }
});

test("all issue pages are read", async () => {
  const x = reader({
    search: (url) => {
      const path = url.searchParams.get("p") === "2" ? "exhibits/p1/x.mjs" : "src/a.mjs";
      return json(issuePage(Array.from({ length: 500 }, () => issue(path)), 1000));
    },
  });
  assert.equal((await x.read(QUERY)).issues.length, 500);
});

test("bad queries and construction are refused", async () => {
  assert.throws(() => createXrayReader(), TypeError);
  const x = reader();
  for (const bad of [{ pullRequest: null }, { commitSha: "" }, { paths: [] }, { paths: [""] }, { paths: [3] }]) {
    await assert.rejects(x.read({ ...QUERY, ...bad }), TypeError);
  }
});

test("waitFor polls until there is an answer, without a trailing sleep", async () => {
  let polls = 0;
  const x = reader({ list: () => json(listing((polls += 1) < 3 ? "old" : SHA)) });
  const slept = [];
  const sleep = async (ms) => slept.push(ms);
  assert.equal((await x.waitFor(QUERY, { sleep })).status, "clean");
  assert.deepEqual(slept, [30_000, 30_000]);

  const never = reader({ list: () => json({}, 500) });
  slept.length = 0;
  assert.equal((await never.waitFor(QUERY, { attempts: 3, delayMs: 5, sleep })).status, "unreachable");
  assert.deepEqual(slept, [5, 5]);
});
