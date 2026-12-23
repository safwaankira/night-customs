# House rules (apply to every brief)
Read SPEC.md first. You are one of several builders working in this checkout at the same time: create or edit ONLY the files your brief lists. Do not run git commands that change anything. Do not install packages. Do not touch package.json.
- Node 22.18+, ESM `.mjs`, no build step, no TypeScript, node: builtins plus the exact `@future-agi/*` packages already installed (NEVER `@omega/*`; that name in upstream recipes is wrong here).
- SonarQube's default quality gate must pass: small functions (cognitive complexity under 15), no nested ternaries, no duplicated blocks, no unused variables or imports, no empty catch blocks, no commented-out code, `node:` import prefix, `const` over `let`, optional chaining, `replaceAll`, `Number.parseInt`, no `Math.random`, no regex with super-linear backtracking, top-level await instead of promise chains in entry files. Spawn programs without a shell.
- Export functions with injected dependencies (`now`, `spawn`, `fetch`, `exec`...) so tests need no network, no API key and no sleeping.
- Importing a module must have no side effects. Entry files guard with `if (import.meta.main ?? process.argv[1] === fileURLToPath(import.meta.url))` semantics.
- Tests: `node:test` + `node:assert/strict`, in the test file your brief names, using temp dirs under `os.tmpdir()`. Cover failure paths. Line coverage of your files above 90%.
- Fail closed: when something is unknown, missing or malformed, report failure. Never a silent success.
- Run only your own test file with `node --test test/<file>`; finish when it passes. Comments: sparse, explain why. End with a five-line summary of what you built and anything you could not do.
