# Build notes: what was not written by Tirion

- SPEC.md, README.md, the briefs in docs/tirion/prompts, the build driver (docs/tirion/run.sh, docs/tirion/ledger.mjs), licence, CI workflow, package.json and .sonarcloud.properties were written by the build driver.
- Everything in src/, bin/, test/ and fixtures/ was written by Tirion, except where a line below says otherwise.
- Results named `-denied` or `-stopped` are runs that ended early: a refused shell command or a hung search.
- data/runners.json: exhibit names changed from .ts to .js by hand (one word per entry, plus the one name in test/inspect.test.mjs that quotes it): zod also type-checks .ts exhibits, .js works everywhere.
- T16b (Haiku) ended half done at exit 1; T18 finished it. T19 came from the review: a catch that turns a crash into a constant could have passed as a clean assertion failure.
- In the build session the macOS sandbox cannot start, so confinement was tested with fakes only and real parcels were HELD. `npm run preflight` proves it on the machine that runs the shift.
- scripts/night.sh, scripts/night-decide.mjs, test/night-decide.test.mjs and the results file that scripts/trial3.sh writes were written by the build driver (Claude), not Tirion.
- scripts/trial3.sh: `--looks 1` was added by the build driver, as were the README and SPEC lines on pacing.
