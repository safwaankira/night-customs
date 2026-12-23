// Text from a command line never becomes part of a path: it is only compared with names already on disk.
import { existsSync, readdirSync } from "node:fs";

/** The entry's own name of the real folder in `root` called `name`, or null. Links are not folders here. */
export function pickFolder(root, name) {
  if (!existsSync(root)) return null;
  const entry = readdirSync(root, { withFileTypes: true }).find((item) => item.isDirectory() && item.name === name);
  return entry?.name ?? null;
}
