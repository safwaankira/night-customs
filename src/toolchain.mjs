// Picks the Node a parcel asks for from what is already installed; nothing is ever downloaded.

import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const MAJOR = /^\s*v?(\d+)/;
const RELEASE = /^v(\d+)\.(\d+)\.(\d+)$/;

function namesIn(root) {
  try {
    return readdirSync(root);
  } catch (error) {
    // An unreadable root offers no Node, so the parcel is refused rather than run on the wrong one.
    if (["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(error.code)) return [];
    throw error;
  }
}

function releasesUnder(root, major) {
  return namesIn(root).flatMap((name) => {
    const numbers = RELEASE.exec(name)?.slice(1).map(Number);
    const binDir = join(root, name, "bin");
    return numbers?.[0] === major && existsSync(join(binDir, "node")) ? [{ binDir, version: name.slice(1), numbers }] : [];
  });
}

const newestFirst = (a, b) => b.numbers[1] - a.numbers[1] || b.numbers[2] - a.numbers[2];
const found = (binDir, version) => ({ binDir, version, ok: true, reason: null });
const missing = (reason) => ({ binDir: null, version: null, ok: false, reason });

export function nodeBinFor(nodeVersion, {
  current = process.versions.node,
  currentBin = dirname(process.execPath),
  roots = [join(homedir(), ".nvm", "versions", "node")],
} = {}) {
  if (nodeVersion === undefined || nodeVersion === null) return found(currentBin, current);
  const digits = MAJOR.exec(String(nodeVersion))?.[1];
  if (!digits) return missing(`cannot read a Node version from "${nodeVersion}"`);
  const major = Number.parseInt(digits, 10);
  if (major === Number.parseInt(current, 10)) return found(currentBin, current);
  const [newest] = roots.flatMap((root) => releasesUnder(root, major)).sort(newestFirst);
  return newest ? found(newest.binDir, newest.version) : missing(`needs Node ${major}, which is not installed`);
}
