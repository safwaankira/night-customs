# Night Customs

**Finds behaviour changes that an AI-written pull request's description doesn't mention, and proves each one with a test that passes before the PR and fails after it.**

## Try it in 10 seconds, no key

```sh
npm ci --ignore-scripts && npm run unplug
```

It runs one fixture parcel with **recorded** agent replies, kills the process in the middle of a step, starts it again, and shows that no finished step or push ran twice. Pick the moment with `npm run unplug -- --at inspect`.

## The first shift

6 h 06 min unattended on 23 December 2026: [report](runs/2026-12-23-114440/report.md), [log](runs/2026-12-23-114440/shift.log)

| Real pull requests | Seized | Declared | Nothing found | Held | Hidden test cases judged correctly | Model cost |
| --- | --- | --- | --- | --- | --- | --- |
| 43 | 12 | 8 | 2 | 21 | 8 of 8 | $10.47 |

1 h 42 min of that was inspection. The rest was logged waiting, because the shift is paced.

**The strongest find:** [zod #6387](https://github.com/colinhacks/zod/pull/6387) declares that it parses data with reference cycles. The description doesn't mention that one invalid object used twice in a list now gets wrong error paths:

| | Error paths |
| --- | --- |
| Before the PR | `kids.0.v` and `kids.1.v` |
| After the PR | `kids.1.0.v` and `kids.1.0.v` |

We ran it again by hand on both commits. Zod corrected the paths four days later, before the next release.

**What went wrong:** the report says nothing did, because it only counts crashes and restarts. These notes were written by hand the same night.

- Four PRs never opened. Two es-toolkit copies failed their own timing tests, and two hono copies needed a Bun version we don't handle.
- Four inspections ended with a blocked file write, so they were held instead of passed.
- Most of the 12 finds are narrow edge cases. For zod #6420, the description covers part of the change.

## The crew

A parcel is one merged, AI-co-authored PR.

| Step | Who | Sees | Hands on |
| --- | --- | --- | --- |
| Unpack | code, [workcopy](src/workcopy.mjs) | the repo before and after the PR | two copies; the one before the PR must pass its own tests |
| Desk Officer | Omega agent, [desk](src/desk.mjs) | title and description only | what the PR declares |
| Inspector | Tirion, supervised by Omega, [inspect](src/inspect.mjs) | both copies, the diff, the declared list | one test (the exhibit) and a claim, or nothing |
| Scales | code, [scales](src/scales.mjs) | the exhibit | 5/5 passes before and 5/5 assertion failures after, in the repo's own test runner, or void |
| Appeals Officer, twice | Omega agent, [appeals](src/appeals.mjs) | the description, the claim, the exhibit, the PR's own test changes | declared, undeclared or unsure; two readings must agree |
| X-ray Officer | Omega agent with a read-only tool, [xray-officer](src/xray-officer.mjs) | SonarQube Cloud's issues on the exhibit | a rework note for the Inspector, or removal |
| Stamp | code, [stamp](src/stamp.mjs) | the facts above | GREEN CHANNEL (nothing found), DECLARED, SEIZED or HELD |

Models suggest, rules decide. Anything unsure, broken or not x-rayed is HELD.

## How Tirion, Omega and SonarQube work together

- **Omega** runs each parcel as a [workflow](src/parcel-workflow.mjs) that saves a checkpoint after every step, runs the x-ray rework as [a second one](src/xray-workflow.mjs), and keeps [short notes per repo](src/parcel-memory.mjs) for later parcels.
- **Tirion** is the Inspector, and also the [one door](src/tirion.mjs) every Omega agent's model call goes through, so there is one [spend ledger](src/budget.mjs).
- **SonarQube Cloud** scans every exhibit on this repo's own draft PR. The [reader](src/xray.mjs) accepts only an analysis of the exact commit, with a passing gate and no issues on the exhibit.
- Eight [controls](fixtures/controls.json) are mixed into every shift: five planted changes and three empty PRs. The agents are not told, and the report shows how many were judged correctly.

## Run a shift

You need macOS, Node 22.18 or later, Tirion with an `anthropic` key (`tirion auth set anthropic`), and `gh`.

```sh
npm run preflight            # checks this machine, one line per check
npm run shift -- --publish   # 6.2 hours, $18 cap
```

The shift is paced. Its looks take about two to three hours of work, and the spending cap does not buy more, so the waits between them are spread over the whole window. That gives the hourly pushes and x-rays time to come back while there is still time for a rework. Every wait is logged as `pacing` with its reason and the next start time, and the report shows inspection time and pacing time separately. If the looks or the money run out early, the shift says so and only watches x-rays until the window closes. A single parcel (`--only <id>`) is not paced.

Without `--publish` nothing leaves the machine, and proven finds stay HELD because they were never x-rayed. Each shift writes `runs/<shift-id>/` with `report.html`, `report.md`, `shift.log`, and `events.jsonl`, where every line carries the hash of the one before it.

## Safety limits

- It never merges, never comments, and [pushes only](src/publish.mjs) to a draft PR in this repo, at most once an hour.
- Code from other repos runs only inside the macOS sandbox, with no credentials in its environment, no reading of [secret folders](src/process.mjs) and no network during tests. Install scripts are off. No sandbox means HELD.
- Spending is checked before every paid call, with a fixed margin kept free. The last call can still end slightly over the cap.
- It [stops cleanly](src/housekeeping.mjs) when the disk runs low.

## Honest limits

- GREEN CHANNEL means nothing was found. It does not mean there is nothing there.
- The Inspector's own process can still read Tirion's sign-in, which it needs to work. It has no shell, and Tirion's file tools refuse reads outside the inspection folder.
- A find is an open question for a maintainer, not a verdict on anyone's work.
- It only knows the repos in [data/runners.json](data/runners.json), and may import only the files allowed there: the public entry points and, in some repos, small utility files.
- The Appeals Officer reads the title, description and test changes, not linked issues or review comments. Check those before acting on a find.
- It prefers to miss a change over reporting a doubtful one. Changes that show up as a crash or a missing export are not reported.
- The parcel list, [data/manifest.json](data/manifest.json), is 43 merged PRs from six JavaScript and TypeScript libraries, picked for this run, so it says nothing about AI-written PRs in general.

## How it was built

Tirion wrote the code and tests from the [briefs](docs/tirion/prompts); its [results](docs/tirion/results) and the [cost of each run](docs/build-ledger.jsonl) are here, and [build notes](docs/build-notes.md) list what it did not write.

AI tools used besides Tirion: Claude (Claude Code), for the spec, briefs, review and build scripts.

`npm test` runs the tests. The rules in full are in [SPEC.md](SPEC.md). MIT licence.
