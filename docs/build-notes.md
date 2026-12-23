# Build notes: what was not written by Tirion

- SPEC.md, README.md, the briefs in docs/tirion/prompts, the build driver (docs/tirion/run.sh, docs/tirion/ledger.mjs), licence, CI workflow, package.json and .sonarcloud.properties were written by the build driver.
- Everything in src/, bin/, test/ and fixtures/ was written by Tirion.
- Results named `-denied` or `-stopped` are runs that ended early: a refused shell command (T04, T08, T09) or a hung search (T02).
