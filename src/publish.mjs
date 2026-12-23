import { createHash } from "node:crypto";
import { lstat, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const REPO_SLUG = "safwaankira/night-customs";
const REMOTE_URLS = new Set([`https://github.com/${REPO_SLUG}`, `https://github.com/${REPO_SLUG}.git`]);
const BRANCH = /^shift\/\d{4}-\d{2}-\d{2}$/;
const PARCEL_ID = /^[a-z0-9][a-z0-9-]{0,80}$/;
const FILE_NAMES = new Set(["exhibit.test.mjs", "claim.json", "README.md"]);
// Hooks could rewrite the message (adding trailers) or run code; signing could hang an unattended shift.
const GIT_SAFE = ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false"];

function checkTarget({ repoSlug, remoteUrl, branch }) {
  if (repoSlug !== REPO_SLUG) throw new Error(`publisher refuses repository ${repoSlug}`);
  if (!REMOTE_URLS.has(remoteUrl)) throw new Error("publisher refuses this remote URL");
  if (typeof branch !== "string" || !BRANCH.test(branch)) throw new Error(`publisher refuses branch ${branch}`);
}

function checkDependencies({ repoDir, workDir, journal, exec, minPushIntervalMs }) {
  if (!repoDir || !workDir) throw new TypeError("publisher needs repoDir and workDir");
  if (!journal?.once || !journal?.entries || !exec) throw new TypeError("publisher needs a journal and exec");
  if (!Number.isFinite(minPushIntervalMs) || minPushIntervalMs < 0) {
    throw new TypeError("publisher needs a valid minPushIntervalMs");
  }
}

function checkParcelId(parcelId) {
  if (typeof parcelId !== "string" || !PARCEL_ID.test(parcelId)) throw new Error(`invalid parcel id: ${parcelId}`);
}

function checkFiles(files) {
  if (!files || typeof files !== "object" || Array.isArray(files)) throw new TypeError("files must map name to text");
  const entries = Object.entries(files);
  if (entries.length === 0) throw new Error("nothing to stage");
  for (const [name, text] of entries) {
    if (!FILE_NAMES.has(name)) throw new Error(`file name not allowed: ${name}`);
    if (typeof text !== "string") throw new TypeError(`file ${name} must be text`);
  }
  return entries.sort(([a], [b]) => a.localeCompare(b));
}

async function statOrNull(path) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

function timeOf(entry) {
  const time = new Date(entry.at).getTime();
  if (Number.isNaN(time)) throw new Error(`journal entry ${entry.key} has no readable time`);
  return time;
}

export function createPublisher({
  repoDir,
  workDir,
  remoteUrl,
  repoSlug,
  branch,
  journal,
  exec,
  now = Date.now,
  minPushIntervalMs = 3_600_000,
} = {}) {
  checkTarget({ repoSlug, remoteUrl, branch });
  checkDependencies({ repoDir, workDir, journal, exec, minPushIntervalMs });
  const parcelPrefix = `parcel:${branch}:`;
  const pushPrefix = "push:";
  const remoteRef = `refs/heads/${branch}`;

  async function run(command, args, cwd) {
    const result = await exec(command, args, { cwd });
    if (result?.code !== 0) {
      throw new Error(`${command} ${args.join(" ")} failed (${result?.code}): ${result?.stderr?.trim()}`);
    }
    return result.stdout.trim();
  }

  const git = (cwd, ...args) => run("git", [...GIT_SAFE, ...args], cwd);
  const head = () => git(workDir, "rev-parse", "HEAD");

  async function remoteTip(ref) {
    const out = await git(repoDir, "ls-remote", remoteUrl, ref);
    return out.split(/\s/)[0] || null;
  }

  async function localBranchExists() {
    const result = await exec("git", ["rev-parse", "--verify", "--quiet", remoteRef], { cwd: repoDir });
    return result?.code === 0;
  }

  async function addWorktree() {
    if (await localBranchExists()) {
      await git(repoDir, "worktree", "add", workDir, branch);
      return;
    }
    // Start from what GitHub has: the local main may hold unpublished work.
    const source = (await remoteTip(remoteRef)) ? remoteRef : "refs/heads/main";
    await git(repoDir, "fetch", "--no-tags", remoteUrl, source);
    await git(repoDir, "worktree", "add", "-b", branch, workDir, "FETCH_HEAD");
  }

  const commonDir = async (cwd) => realpath(await git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"));

  async function ensureWorktree() {
    if (!(await statOrNull(workDir))) await addWorktree();
    // A linked worktree has a .git file; a directory would be somebody's real checkout.
    const marker = await statOrNull(join(workDir, ".git"));
    if (!marker?.isFile()) throw new Error("workDir is not a dedicated git worktree");
    if ((await realpath(workDir)) === (await realpath(repoDir))) throw new Error("workDir is the user's checkout");
    if ((await commonDir(workDir)) !== (await commonDir(repoDir))) throw new Error("workDir belongs to another repo");
    const current = await git(workDir, "symbolic-ref", "HEAD");
    if (current !== remoteRef) throw new Error(`workDir is on ${current}, not ${branch}`);
  }

  async function parcelFolder(parcelId) {
    const root = join(workDir, "exhibits");
    const folder = join(root, parcelId);
    for (const path of [root, folder]) {
      const stat = await statOrNull(path);
      if (stat && !stat.isDirectory()) throw new Error(`${path} is not a plain directory`);
    }
    return folder;
  }

  async function commitFolder(parcelId) {
    const path = `exhibits/${parcelId}`;
    const changed = await git(workDir, "status", "--porcelain", "--ignored", "--", path);
    if (changed) await git(workDir, "commit", "-m", `exhibit: ${parcelId}`, "--", path);
    return head();
  }

  async function writeExhibit(parcelId, entries) {
    const folder = await parcelFolder(parcelId);
    await rm(folder, { recursive: true, force: true });
    await mkdir(folder, { recursive: true });
    for (const [name, text] of entries) await writeFile(join(folder, name), text, { flag: "wx" });
    await git(workDir, "add", "-A", "-f", "--", `exhibits/${parcelId}`);
    return { commitSha: await commitFolder(parcelId) };
  }

  async function removeExhibit(parcelId, reason) {
    const folder = await parcelFolder(parcelId);
    await git(workDir, "rm", "-r", "-q", "-f", "--ignore-unmatch", "--", `exhibits/${parcelId}`);
    await rm(folder, { recursive: true, force: true });
    return { commitSha: await commitFolder(parcelId), reason };
  }

  // The same request as the parcel's latest one reuses its key; anything else gets a new one,
  // so staging after an unstage is not mistaken for work already done.
  function parcelKey(parcelId, action) {
    const prefix = `${parcelPrefix}${parcelId}:`;
    const done = journal.entries().filter((entry) => entry.state === "finished" && entry.key.startsWith(prefix));
    const last = done.at(-1)?.key;
    return last?.endsWith(`:${action}`) ? last : `${prefix}${done.length}:${action}`;
  }

  async function journaledChange(parcelId, action, change) {
    await ensureWorktree();
    const { result, reused } = await journal.once(parcelKey(parcelId, action), change);
    return { commitSha: result.commitSha, reused };
  }

  async function stage({ parcelId, files } = {}) {
    checkParcelId(parcelId);
    const entries = checkFiles(files);
    const digest = createHash("sha256").update(JSON.stringify(entries)).digest("hex");
    return journaledChange(parcelId, `stage:${digest}`, () => writeExhibit(parcelId, entries));
  }

  async function unstage(parcelId, reason) {
    checkParcelId(parcelId);
    return journaledChange(parcelId, "unstage", () => removeExhibit(parcelId, reason ?? null));
  }

  // Finished pushes, plus interrupted ones that may have reached GitHub before the process died.
  function pushHistory() {
    const latest = new Map();
    for (const entry of journal.entries()) {
      if (!entry.key.startsWith(pushPrefix)) continue;
      if (latest.get(entry.key)?.state !== "finished") latest.set(entry.key, entry);
    }
    return [...latest.values()]
      .filter((entry) => entry.state !== "failed")
      .map((entry) => {
        const [, pushedBranch, sha] = entry.key.split(":");
        return { branch: pushedBranch, sha, state: entry.state, at: timeOf(entry) };
      })
      .sort((a, b) => a.at - b.at);
  }

  async function findPullRequest() {
    const out = await run(
      "gh",
      ["pr", "list", "--repo", repoSlug, "--head", branch, "--state", "all", "--json", "number,url,isCrossRepository"],
      workDir,
    );
    const found = JSON.parse(out).find((pr) => pr.isCrossRepository === false);
    return found ? { number: found.number, url: found.url } : undefined;
  }

  async function createPullRequest() {
    const existing = await findPullRequest();
    if (existing) return existing;
    const out = await run(
      "gh",
      [
        ...["pr", "create", "--draft", "--repo", repoSlug, "--base", "main", "--head", branch],
        ...["--title", `Night Customs exhibits: ${branch}`],
        ...["--body", "Exhibits from tonight's shift, up for x-ray. Draft only; not for merging."],
      ],
      workDir,
    );
    const match = /\/pull\/(\d+)$/.exec(out);
    if (!match) throw new Error("gh pr create did not report a pull request URL");
    return { number: Number.parseInt(match[1], 10), url: out.slice(out.lastIndexOf("https://")) };
  }

  async function openPullRequest() {
    const { result } = await journal.once(`pr:${branch}`, createPullRequest, { reconcile: findPullRequest });
    return result.number;
  }

  async function push(sha) {
    const { reused } = await journal.once(
      `${pushPrefix}${branch}:${sha}`,
      async () => {
        await git(workDir, "push", remoteUrl, `${sha}:${remoteRef}`);
        return { commitSha: sha };
      },
      { reconcile: async () => ((await remoteTip(remoteRef)) === sha ? { commitSha: sha } : undefined) },
    );
    return !reused;
  }

  async function report(pushed, commitSha, lastPushAt) {
    const pullRequest = commitSha ? await openPullRequest() : null;
    const nextAt = lastPushAt === null ? null : lastPushAt + minPushIntervalMs;
    return { pushed, commitSha, nextAt, pullRequest };
  }

  async function pushIfDue() {
    const staged = journal.entries().some((e) => e.state === "finished" && e.key.startsWith(parcelPrefix));
    if (!staged) return report(false, null, null);
    await ensureWorktree();
    const sha = await head();
    // Every branch in the journal counts towards the hour; only this one says what GitHub has here.
    const history = pushHistory();
    const own = history.filter((item) => item.branch === branch);
    // An interrupted push that did reach GitHub only needs recording, whatever the hour.
    const interrupted = own.some((item) => item.sha === sha && item.state === "started");
    if (interrupted && (await remoteTip(remoteRef)) === sha) {
      await push(sha);
      return report(false, sha, Number(now()));
    }
    const finished = own.filter((item) => item.state === "finished");
    const lastPushAt = history.at(-1)?.at ?? null;
    const alreadyPushed = finished.some((item) => item.sha === sha);
    const tooSoon = lastPushAt !== null && Number(now()) - lastPushAt < minPushIntervalMs;
    // commitSha is always what GitHub has, never a commit that is still waiting.
    if (alreadyPushed || tooSoon) return report(false, finished.at(-1)?.sha ?? null, lastPushAt);
    const pushed = await push(sha);
    return report(pushed, sha, Number(now()));
  }

  return { stage, unstage, pushIfDue };
}
