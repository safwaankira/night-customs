import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { pathToFileURL } from "node:url";
import { weighExhibit } from "../src/scales.mjs";
import { fallbackFor, registerResolver, resolve, resolveSync } from "../src/ts-resolver-hooks.mjs";

let root;
before(async () => {
  root = await mkdtemp(join(tmpdir(), "nc-ts-"));
});
after(() => rm(root, { recursive: true, force: true }));

async function tree(name, files) {
  const dir = join(root, name);
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
  }
  return dir;
}

const source = (limit) => ({
  "src/index.ts": [
    "import { Mode } from './mode.js';",
    "import { clamp } from './clamp';",
    "import { unit } from './units';",
    "import { twice } from './math.utils';",
    "import { half } from './half.mjs';",
    // Node keeps an import written without `type`, so a type-only one needs the word.
    "import type { Options } from './types.js';",
    "export function limit(options: Options): string {",
    "  return `${clamp(twice(half(options.size)))}${unit}${Mode.Strict}`;",
    "}",
  ].join("\n"),
  "src/mode.ts": "export enum Mode { Loose, Strict }\n",
  "src/clamp.ts": `export const clamp = (value: number): number => Math.min(value, ${limit});\n`,
  "src/units/index.ts": "export const unit: string = 'px';\n",
  "src/math.utils.ts": "export const twice = (value: number) => value * 2;\n",
  "src/half.mts": "export const half = (value: number) => value / 2;\n",
  "src/types.ts": "export interface Options { size: number }\n",
});

const exhibit = [
  "import assert from 'node:assert/strict';",
  "import { test } from 'node:test';",
  "import { limit } from './src/index.ts';",
  "test('limit', () => assert.equal(limit({ size: 80 }), '80px1'));",
].join("\n");

// A package with no "type" is how some monorepo folders ship their sources.
for (const [name, manifest] of [["a module package", { type: "module" }], ["a package without a type", {}]]) {
  test(`TypeScript sources are weighed in ${name}`, async () => {
    const files = (limit) => ({ ...source(limit), "package.json": JSON.stringify(manifest) });
    const slug = name.replaceAll(" ", "-");
    const baseDir = await tree(`${slug}/base`, files(100));
    const headDir = await tree(`${slug}/head`, files(50));
    const result = await weighExhibit({ source: exhibit, baseDir, headDir, runs: 2 });
    assert.equal(result.accepted, true, `${result.voidReason} ${JSON.stringify(result.base[0])}`);
    assert.deepEqual(result.head[0].failed, ["limit"]);
  });
}

const missing = (code = "ERR_MODULE_NOT_FOUND") => Object.assign(new Error("missing"), { code });

async function layout() {
  const dir = await tree("layout", {
    "a.ts": "", "b.tsx": "", "c.mts": "", "d.js": "", "e.mjs": "", "f/index.js": "", "g.ts": "", "g/index.ts": "",
  });
  const parent = pathToFileURL(join(dir, "main.ts")).href;
  const url = (path) => pathToFileURL(join(dir, path)).href;
  return { dir, parent, url };
}

test("each specifier style maps to its file", async () => {
  const { dir, parent, url } = await layout();
  const cases = [
    ["./a.js", "a.ts"], ["./b.js", "b.tsx"], ["./c.mjs", "c.mts"], ["./d", "d.js"], ["./e", "e.mjs"],
    ["./f", "f/index.js"], ["./g", "g.ts"], ["./g/", "g/index.ts"], [join(dir, "a"), "a.ts"], [url("a.js"), "a.ts"],
  ];
  for (const [specifier, file] of cases) assert.equal(fallbackFor(specifier, parent, missing()), url(file), specifier);
  assert.equal(fallbackFor(".", url("g/x.ts"), missing("ERR_UNSUPPORTED_DIR_IMPORT")), url("g/index.ts"));
  assert.equal(fallbackFor("..", url("g/x/y.ts"), missing("MODULE_NOT_FOUND")), url("g/index.ts"));
});

test("bare names, other errors and unknown files are left alone", async () => {
  const { dir, parent } = await layout();
  for (const specifier of ["a", "node:fs", "left-pad/a", "#a"]) assert.equal(fallbackFor(specifier, parent, missing()), null, specifier);
  assert.equal(fallbackFor("./a.js", parent, missing("ERR_OTHER")), null);
  assert.equal(fallbackFor("./none.js", parent, missing()), null);
  assert.equal(fallbackFor("./a.cjs", parent, missing()), null);
  assert.equal(fallbackFor("./a", "data:text/javascript,", missing()), null);
  assert.equal(fallbackFor(join(dir, "a"), undefined, missing()), pathToFileURL(join(dir, "a.ts")).href);
});

test("both hook forms retry once and otherwise keep the original error", async () => {
  const { parent, url } = await layout();
  const context = { parentURL: parent };
  const next = (specifier) => {
    if (specifier === url("a.ts") || specifier === "./d.js") return { url: specifier };
    throw missing();
  };
  assert.deepEqual(resolveSync("./d.js", context, next), { url: "./d.js" });
  assert.deepEqual(resolveSync("./a.js", context, next), { url: url("a.ts") });
  assert.throws(() => resolveSync("bare", context, next), { code: "ERR_MODULE_NOT_FOUND" });
  const later = async (specifier) => next(specifier);
  assert.deepEqual(await resolve("./d.js", context, later), { url: "./d.js" });
  assert.deepEqual(await resolve("./a.js", context, later), { url: url("a.ts") });
  await assert.rejects(resolve("bare", context, later), { code: "ERR_MODULE_NOT_FOUND" });
});

test("registration prefers registerHooks and falls back to register", () => {
  const seen = [];
  registerResolver({ registerHooks: (hooks) => seen.push(hooks.resolve), register: () => assert.fail("register") });
  registerResolver({ register: (url) => seen.push(url) });
  assert.equal(seen[0], resolveSync);
  assert.match(seen[1], /ts-resolver-hooks\.mjs$/);
});
