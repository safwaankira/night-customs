// Program output is a stranger's text that ends up in logs and reports, so it is cleaned before anything keeps it.
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { stripVTControlCharacters } from "node:util";

const TAIL_CHARS = 1200;
const HIDDEN = "[hidden]";
const SECRETS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  // A URL with a user part, which is where basic-auth passwords and tokens sit.
  /(?<![a-z\d+.-])[a-z][a-z\d+.-]*:\/\/[^\s/?#"']*@[^\s"']*/gi,
  // A top level domain of letters keeps versions such as `name@1.2.3`; the lookbehind keeps the scan linear.
  /(?<![\w.+-])[\w.+-]+@(?:[\w-]+\.)+[A-Za-z]{2,}/g,
  /(?<![A-Za-z\d])(?:gh[pousr]_|github_pat_|sk-|xox[abprs]-|AIza|sq[apu]_)[\w-]{8,}/g,
  /(?<![A-Za-z\d])(?:npm_[A-Za-z\d]{20,}|AKIA[A-Z\d]{16})/g,
  /(?<![\w-])eyJ[\w-]+\.[\w-]+\.[\w-]+/g,
];
const AUTH_HEADER = /\b(bearer|basic) +[\w.+/=~-]{12,}/gi;
const ASSIGNED = /((?:api[_-]?key|token|secret|passw(?:or)?d|_auth)["']?\s*[:=]\s*["']?)[^\s"',;[]{6,}/gi;
const LONG_RUN = /[\w+/=-]{32,}/g;

const mixedCase = (text) => /[a-z]/.test(text) && /[A-Z]/.test(text) && /\d/.test(text);

// A long path is not a secret, so a run with slashes needs one part that looks random by itself.
function looksSecret(run) {
  if (!run.includes("/")) return /[A-Za-z]/.test(run) && /\d/.test(run);
  return run.includes("+") || run.split("/").some((part) => part.length >= 16 && mixedCase(part));
}

const literal = (text) => text.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

function realOrSame(path, realpath) {
  try {
    return realpath(path);
  } catch {
    // A home that cannot be resolved has only the one spelling.
    return path;
  }
}

function hideHome(text, home, realpath) {
  const spellings = [...new Set([home, realOrSame(home, realpath)])]
    .filter((path) => path.length > 1)
    .sort((a, b) => b.length - a.length);
  const named = spellings.reduce((left, path) => left.replaceAll(new RegExp(String.raw`${literal(path)}(?![\w.-])`, "g"), "~"), text);
  return named.replaceAll(/\/Users\/[^/\s"'`:()]+/g, "~");
}

export function scrub(text, options) {
  const { home = homedir(), realpath = realpathSync } = options ?? {};
  const plain = hideHome(stripVTControlCharacters(String(text ?? "")), home, realpath);
  return SECRETS.reduce((left, pattern) => left.replaceAll(pattern, HIDDEN), plain)
    .replaceAll(AUTH_HEADER, `$1 ${HIDDEN}`)
    .replaceAll(ASSIGNED, `$1${HIDDEN}`)
    .replaceAll(LONG_RUN, (run) => (looksSecret(run) ? HIDDEN : run));
}

/** The end of what a program said. Scrubbed before it is cut, so no half a secret survives the cut. */
export function outputTail({ stdout, stderr }) {
  return scrub(stderr?.trim() ? stderr : stdout).slice(-TAIL_CHARS);
}
