// Folders named on a command line are written to, so they must stay inside a known folder.
import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";

// lstat, not exists: a dangling link is something there, and realpath then throws on it.
function followLinks(path) {
  if (lstatSync(path, { throwIfNoEntry: false })) return realpathSync(path);
  const parent = dirname(path);
  return parent === path ? path : join(followLinks(parent), basename(path));
}

/** The real path of `path` (taken from `root`); throws unless it is strictly inside `root`. */
export function insideFolder(root, path) {
  const base = followLinks(resolve(root));
  const target = followLinks(resolve(root, path));
  if (!target.startsWith(base + sep)) throw new Error(`${path} is not inside ${root}`);
  return target;
}
