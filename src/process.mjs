import { spawn, spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";
const PASSED_THROUGH = ["PATH", "LANG", "TMPDIR"];
const ALWAYS_WRITABLE = ["/private/tmp", "/private/var/folders", "/dev"];
const SECRET_PATHS = [".ssh", ".aws", ".gnupg", ".config", ".netrc", ".npmrc", ".git-credentials", ".docker", ".tirion", "Library/Keychains", ".claude"];
const DRAIN_MS = 500;

/** An allowlist, so a credential added to the parent env later cannot leak by default. */
export function scrubbedEnv(homeDir, extra = {}) {
  const inherited = PASSED_THROUGH.filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]]);
  return {
    ...Object.fromEntries(inherited),
    HOME: homeDir,
    CI: "1",
    npm_config_ignore_scripts: "true",
    npm_config_audit: "false",
    npm_config_fund: "false",
    ...extra,
  };
}

/** Credential locations under the real home that untrusted code has no reason to read. */
export function secretDirs(home = homedir()) {
  return SECRET_PATHS.map((name) => join(home, name)).filter((path) => existsSync(path));
}

function collector(limit) {
  const chunks = [];
  let size = 0;
  return {
    add(chunk) {
      const part = chunk.subarray(0, Math.max(0, limit - size));
      size += part.length;
      if (part.length > 0) chunks.push(part);
    },
    text: () => Buffer.concat(chunks).toString("utf8"),
  };
}

function killGroup(child) {
  if (!child.pid) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch (error) {
    // ESRCH: the group already ended. EPERM: macOS reports it for a group of zombies.
    if (error.code !== "ESRCH" && error.code !== "EPERM") throw error;
  }
}

function ignoreBrokenPipe() {
  // A child may exit without reading its stdin; its exit status already tells the story.
}

function supervise(child, { timeoutMs, stdin, maxOutput }, done) {
  const out = collector(maxOutput);
  const err = collector(maxOutput);
  let timedOut = false;
  let spawnError = "";
  let drain;
  const onTimeout = () => {
    timedOut = true;
    killGroup(child);
  };
  const timer = timeoutMs ? setTimeout(onTimeout, timeoutMs) : undefined;
  child.stdout.on("data", (chunk) => out.add(chunk));
  child.stderr.on("data", (chunk) => err.add(chunk));
  child.stdin.on("error", ignoreBrokenPipe);
  child.stdin.end(stdin ?? "");
  child.on("error", (error) => {
    spawnError = error.message;
  });
  child.on("exit", () => {
    clearTimeout(timer);
    killGroup(child);
    // A grandchild that left the group could hold the pipes open for ever.
    drain = setTimeout(() => {
      child.stdout.destroy();
      child.stderr.destroy();
    }, DRAIN_MS);
  });
  child.on("close", (code, signal) => {
    clearTimeout(timer);
    clearTimeout(drain);
    done({ code: spawnError ? null : code, signal, timedOut, stdout: out.text(), stderr: spawnError || err.text() });
  });
}

/** Runs a program without a shell in its own process group. Resolves for every outcome. */
export function runProcess(command, args = [], { cwd, env, timeoutMs, stdin, maxOutput = 200_000 } = {}) {
  const started = performance.now();
  return new Promise((resolve) => {
    const done = (result) => resolve({ ...result, durationMs: Math.round(performance.now() - started) });
    try {
      const child = spawn(command, args, { cwd, env, detached: true, stdio: ["pipe", "pipe", "pipe"] });
      supervise(child, { timeoutMs, stdin, maxOutput }, done);
    } catch (error) {
      done({ code: null, signal: null, timedOut: false, stdout: "", stderr: error.message });
    }
  });
}

let probed;

/** True when sandbox-exec really applies a profile here; it fails inside another sandbox. */
export function canConfine() {
  probed ??= process.platform === "darwin"
    && spawnSync(SANDBOX_EXEC, ["-p", "(version 1)(allow default)", "/usr/bin/true"], { stdio: "ignore", timeout: 10_000 }).status === 0;
  return probed;
}

function quote(path) {
  return `"${path.replaceAll("\\", "\\\\").replaceAll('"', String.raw`\"`)}"`;
}

function subpaths(paths) {
  return paths.map((path) => `(subpath ${quote(path)})`).join(" ");
}

function ancestors(path) {
  const found = [];
  for (let current = dirname(path); current !== dirname(current); current = dirname(current)) found.push(current);
  return found;
}

function profile(writable, hidden, network) {
  const rules = ["(version 1)", "(allow default)"];
  if (!network) rules.push("(deny network*)");
  rules.push("(deny file-write*)", `(allow file-write* ${subpaths([...writable, ...ALWAYS_WRITABLE])})`);
  // A rule with no filter would match every file, so empty lists add nothing.
  if (hidden.length > 0) rules.push(`(deny file-read* ${subpaths(hidden)})`);
  if (hidden.length > 0 && writable.length > 0) {
    // Path resolution has to stat the parents of a readable dir that sits inside a hidden one.
    const parents = [...new Set(writable.flatMap(ancestors))].map((path) => `(literal ${quote(path)})`);
    rules.push(`(allow file-read-metadata ${parents.join(" ")})`, `(allow file-read* ${subpaths(writable)})`);
  }
  return rules.join("\n");
}

/** `network: true` is only for dependency installs, which must reach a registry. */
export function confine(command, args, { readWrite = [], denyRead = [], available = canConfine(), network = false } = {}) {
  if (!available) return { command, args, confined: false };
  const real = (paths) => paths.map((path) => realpathSync(path));
  const text = profile(real(readWrite), real(denyRead), network);
  return { command: SANDBOX_EXEC, args: ["-p", text, command, ...args], confined: true };
}
