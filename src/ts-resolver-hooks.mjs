// Resolves the specifiers TypeScript repos write but Node does not: a `.js` name
// for a `.ts` file, no extension at all, or a directory. Only ever a fallback.

import * as nodeModule from "node:module";
import { statSync } from "node:fs";
import { extname, isAbsolute } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const RECOVERABLE = new Set(["ERR_MODULE_NOT_FOUND", "ERR_UNSUPPORTED_DIR_IMPORT", "MODULE_NOT_FOUND"]);
const SWAPS = new Map([[".js", [".ts", ".tsx"]], [".mjs", [".mts"]]]);
// Any other suffix, as in `./string.utils`, is part of an extensionless name.
const KNOWN = new Set([".js", ".mjs", ".cjs", ".ts", ".mts", ".cts", ".tsx", ".jsx", ".json", ".node"]);
const APPENDED = [".ts", ".mts", ".js", ".mjs"];
const INDEXES = ["index.ts", "index.js"];

function isFileSpecifier(specifier) {
  return specifier === "." || specifier === ".." || isAbsolute(specifier)
    || ["./", "../", "file:"].some((prefix) => specifier.startsWith(prefix));
}

function withPath(url, pathname) {
  const next = new URL(url);
  next.pathname = pathname;
  return next;
}

function candidates(url) {
  const { pathname } = url;
  const extension = extname(pathname);
  const swapped = (SWAPS.get(extension) ?? []).map((to) => pathname.slice(0, -extension.length) + to);
  const bare = !pathname.endsWith("/") && !KNOWN.has(extension);
  const appended = bare ? APPENDED.map((to) => pathname + to) : [];
  const directory = pathname.endsWith("/") ? pathname : `${pathname}/`;
  const indexes = INDEXES.map((name) => directory + name);
  return [...swapped, ...appended, ...indexes].map((path) => withPath(url, path));
}

function isFile(url) {
  try {
    return statSync(fileURLToPath(url)).isFile();
  } catch {
    // Absent or unreadable: not a candidate, and the original error still stands.
    return false;
  }
}

/** The file URL to try instead, or null when the original failure should stand. */
export function fallbackFor(specifier, parentURL, error) {
  if (!RECOVERABLE.has(error?.code) || !isFileSpecifier(specifier)) return null;
  const parent = parentURL ?? pathToFileURL(`${process.cwd()}/`).href;
  if (!parent.startsWith("file:")) return null;
  const url = isAbsolute(specifier) ? pathToFileURL(specifier) : new URL(specifier, parent);
  return candidates(url).find(isFile)?.href ?? null;
}

export function resolveSync(specifier, context, nextResolve) {
  try {
    return nextResolve(specifier, context);
  } catch (error) {
    const found = fallbackFor(specifier, context.parentURL, error);
    if (!found) throw error;
    return nextResolve(found, context);
  }
}

/** The off-thread form, which `register` picks up by this name. */
export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context);
  } catch (error) {
    const found = fallbackFor(specifier, context.parentURL, error);
    if (!found) throw error;
    return nextResolve(found, context);
  }
}

export function registerResolver(api = nodeModule) {
  if (api.registerHooks) api.registerHooks({ resolve: resolveSync });
  else api.register(import.meta.url);
}
