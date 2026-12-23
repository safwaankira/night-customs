# Night Customs

"Anything to declare?" While you sleep, every AI-written pull request goes through customs. Agents look for behaviour changes that the PR's own description never declared. Nothing is seized without proof: one test that passes before the PR and fails after it.

It is for maintainers who have to review AI-written PRs. It never merges, never comments on anyone else's repo, and only ever pushes to this repo's own draft PR.

## See it work, no key needed

```sh
npm ci --ignore-scripts
npm run unplug
```

This runs one fixture parcel with **recorded** agent replies, SIGKILLs the process in the middle of a step, starts it again, and shows which steps were reused. It exits non-zero if any finished step or push ran twice. Try `npm run unplug -- --at inspect`.

## What happens to a parcel

| Step | Who | What |
| --- | --- | --- |
| unpack | code | base and head copies, install without scripts, run the repo's own tests on both |
| desk | Omega agent | reads the title and description only, lists what the PR declares |
| inspect | Tirion, supervised by Omega | reads both copies, may write one test (the exhibit) and a claim |
| scales | code | runs the exhibit 5 times on each copy; needs 5/5 passes on base and 5/5 assertion failures on head |
| appeals | Omega agent | was it declared? Its quote must be in the PR text word for word |
| x-ray | SonarQube Cloud | the exhibit goes to a draft PR here and must come back with no issues and a passing gate |
| stamp | code | GREEN CHANNEL (nothing found), DECLARED, SEIZED or HELD |

Rules decide the stamp, models never do. Anything unsure, broken or not scanned is HELD.

Three empty and five planted parcels are mixed into every shift. The agents are not told, and the report says how many were judged correctly.

## Run a shift

Needs Node 22.18 or later, Tirion (Sonar's coding agent CLI) signed in with an `anthropic` key (`tirion auth set anthropic`), and a parcel list in `data/manifest.json`.

```sh
gh auth switch -u safwaankira          # the account that can push the draft PR
npm run shift -- --publish             # 6.25 hours, $18 cap
```

Without `--publish` nothing leaves the machine, and proven finds stay HELD because they were never x-rayed. Other flags: `--hours`, `--cap`, `--only <parcel id>`, `--shift-id`.

Each shift writes `runs/<shift-id>/`: `report.html`, `report.md`, `shift.log`, and `events.jsonl`, where every line carries the hash of the one before it.

## How it was built

Tirion wrote the code and tests from the briefs in [docs/tirion/prompts](docs/tirion/prompts). Its result files are in [docs/tirion/results](docs/tirion/results) and the cost of each run is in [docs/build-ledger.jsonl](docs/build-ledger.jsonl). The agents run on [Omega](https://github.com/future-agi/omega).

```sh
npm test
npm run coverage
```

MIT licence. The rules in full: [SPEC.md](SPEC.md).
