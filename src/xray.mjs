import { setTimeout as delay } from "node:timers/promises";

const REQUEST_TIMEOUT_MS = 15_000;
const PAGE_SIZE = 500;
const MAX_PAGES = 10;
const RETRYABLE = new Set(["not-scanned", "unreachable"]);

// Carries a final verdict out of any depth of the read, so no step can fall through to "clean".
class XrayStop extends Error {
  constructor(status, reason, details = {}) {
    super(reason);
    this.status = status;
    this.details = details;
  }
}

const unreachable = (reason) => new XrayStop("unreachable", reason);
const notScanned = (reason, details) => new XrayStop("not-scanned", reason, details);

function answer(status, { gate = null, issues = [], reason = null, analysedAt = null } = {}) {
  return { status, gate, issues, reason, analysedAt };
}

function normalisePath(path) {
  let clean = typeof path === "string" ? path : "";
  if (clean.startsWith("./")) clean = clean.slice(2);
  while (clean.endsWith("/")) clean = clean.slice(0, -1);
  if (!clean) throw new TypeError("x-ray paths must be non-empty strings");
  return clean;
}

function checkQuery({ pullRequest, commitSha, paths }) {
  if (!/^[1-9]\d*$/.test(String(pullRequest))) throw new TypeError("x-ray needs a pull request number");
  if (typeof commitSha !== "string" || !commitSha) throw new TypeError("x-ray needs a commit sha");
  // With nothing to look at, "no issue on paths" would be vacuously true.
  if (!Array.isArray(paths) || paths.length === 0) throw new TypeError("x-ray needs at least one path");
  return { pullRequest: String(pullRequest), commitSha, paths: paths.map(normalisePath) };
}

function toIssue(raw, prefix) {
  const component = raw?.component;
  if (typeof component !== "string") throw unreachable("SonarQube Cloud sent an issue without a component");
  // The project itself as a component has no file path.
  if (component === prefix.slice(0, -1)) return null;
  if (!component.startsWith(prefix)) throw unreachable("SonarQube Cloud sent an issue of another project");
  return {
    path: component.slice(prefix.length),
    line: raw.line ?? null,
    rule: raw.rule ?? null,
    severity: raw.severity ?? null,
    message: raw.message ?? "",
  };
}

const isOnPaths = (issue, paths) => paths.some((path) => issue.path === path || issue.path.startsWith(`${path}/`));

export function createXrayReader({ projectKey, fetch = globalThis.fetch, baseUrl = "https://sonarcloud.io" } = {}) {
  if (typeof projectKey !== "string" || !projectKey) throw new TypeError("x-ray needs a projectKey");

  async function getJson(path, params, { missing } = {}) {
    const url = new URL(path, baseUrl);
    url.search = new URLSearchParams(params).toString();
    let response;
    try {
      response = await fetch(url.href, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (error) {
      throw unreachable(`request to ${path} failed: ${error?.message ?? error}`);
    }
    if (response.status === 404 && missing) throw notScanned(missing);
    if (!response.ok) throw unreachable(`${path} answered HTTP ${response.status}`);
    try {
      return await response.json();
    } catch (error) {
      throw unreachable(`${path} sent bad JSON: ${error?.message ?? error}`);
    }
  }

  async function findAnalysis({ pullRequest, commitSha }) {
    const body = await getJson(
      "/api/project_pull_requests/list",
      { project: projectKey },
      { missing: "SonarQube Cloud does not know this project" },
    );
    if (!Array.isArray(body?.pullRequests)) throw unreachable("the pull request list is malformed");
    const found = body.pullRequests.find((entry) => String(entry?.key) === pullRequest);
    if (!found) throw notScanned("the pull request has no analysis yet");
    if (found.commit?.sha !== commitSha) throw notScanned("the analysis is not of this commit");
    return found.analysisDate ?? null;
  }

  async function readGate(pullRequest, analysedAt) {
    const body = await getJson("/api/qualitygates/project_status", { projectKey, pullRequest });
    const gate = body?.projectStatus?.status;
    if (gate !== "OK" && gate !== "ERROR") {
      throw notScanned("no quality gate result yet", { gate: gate ?? null, analysedAt });
    }
    return gate;
  }

  async function readIssuePage(pullRequest, page) {
    const body = await getJson("/api/issues/search", {
      componentKeys: projectKey,
      pullRequest,
      resolved: "false",
      ps: String(PAGE_SIZE),
      p: String(page),
    });
    const total = body?.paging?.total;
    if (!Number.isInteger(total) || !Array.isArray(body.issues)) throw unreachable("the issue list is malformed");
    return { total, issues: body.issues };
  }

  async function readIssues(pullRequest) {
    const all = [];
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const { total, issues } = await readIssuePage(pullRequest, page);
      all.push(...issues);
      if (total > PAGE_SIZE * MAX_PAGES) break;
      if (all.length >= total) return all;
      if (issues.length === 0) break;
    }
    throw unreachable("the issue list could not be read completely");
  }

  async function inspect(query) {
    const analysedAt = await findAnalysis(query);
    const gate = await readGate(query.pullRequest, analysedAt);
    const prefix = `${projectKey}:`;
    const issues = (await readIssues(query.pullRequest))
      .map((raw) => toIssue(raw, prefix))
      .filter((issue) => issue && isOnPaths(issue, query.paths));
    const seen = { gate, issues, analysedAt };
    if (issues.length > 0) return answer("issues", { ...seen, reason: `${issues.length} issue(s) on the exhibit` });
    if (gate === "ERROR") return answer("gate-failed", { ...seen, reason: "the quality gate failed" });
    return answer("clean", seen);
  }

  async function read(query) {
    const checked = checkQuery(query);
    try {
      return await inspect(checked);
    } catch (error) {
      if (!(error instanceof XrayStop)) throw error;
      return answer(error.status, { ...error.details, reason: error.message });
    }
  }

  async function waitFor(query, { attempts = 20, delayMs = 30_000, sleep = delay } = {}) {
    let result = await read(query);
    for (let tried = 1; tried < attempts && RETRYABLE.has(result.status); tried += 1) {
      await sleep(delayMs);
      result = await read(query);
    }
    return result;
  }

  return { read, waitFor };
}
