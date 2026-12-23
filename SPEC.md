# Night Customs

"Anything to declare?" While you sleep, every AI-written pull request goes through customs. Agents look for behaviour changes that the PR's own description never declared, and nothing is seized without proof: one test that passes before the PR and fails after it.

Who it's for: maintainers who must review AI-written PRs. The user (Safwaan) runs it himself.

It never merges, never comments on anyone else's repo, and never pushes anywhere except this repo's own draft PR.

A parcel = one merged, AI-co-authored PR from `data/manifest.json` `{id, repo, prNumber, url, title, body, baseSha, headSha, aiEvidence, licence, install/test commands}`. Fixtures are used until the real manifest arrives.

## Per parcel

One Omega workflow (`defineWorkflow` + `AgentWorkflowRunner`), checkpoint saved to disk after every superstep (write temp, fsync, rename). Steps with outside effects are also journaled with idempotency keys so a killed step never repeats a finished effect.

1. **unpack** (tool): make base and head working copies, install with lifecycle scripts disabled, run the parcel's own test suite on both, with all credentials removed from the environment and a time limit. If base doesn't pass: outcome HELD, reason "could not open the parcel".
2. **desk** (Omega agent "Desk Officer"): sees ONLY title and body, never the diff. Returns strict JSON: the list of behaviour changes the PR declares.
3. **inspect** (Tirion headless as an Omega-supervised subagent via `SubagentSupervisor`/`createShellSubagentProfile`, own time limit, no network, sandboxed): gets base copy, head copy, the diff and the declared list. Writes AT MOST one test file (an "exhibit") plus `claim.json` `{changedBehaviour, before, after}`. "Nothing found" is a normal answer. Code checks that it touched nothing else.
4. **scales** (plain code, no model): runs the exhibit 5 times on base and 5 times on head. Accepts only 5/5 pass on base AND 5/5 fail on head, where the failure is an assertion failure, not an import/syntax/timeout/missing-export error, and the exhibit has no network, clock or random use. Otherwise the exhibit is void.
5. **appeals** (Omega agent "Appeals Officer"): never sees the Inspector's reasoning, only declared list, claim and exhibit. Answers declared | undeclared | unsure, quoting the sentence it relies on; code verifies the quote exists word for word in the PR text, else the answer becomes unsure.
6. **xray** (SonarQube Cloud): accepted exhibits are committed to branch `shift/<date>` of THIS repo under `exhibits/<parcel-id>/`, pushed at most once an hour, and the project's PR analysis and quality gate are read through SonarQube Cloud's public API. Omega reads the issues; any issue on an exhibit goes back to Tirion once or twice for rework, then scales run again. An exhibit that still fails the gate is removed from the branch and its parcel becomes HELD.
7. **stamp** (plain code):
   - GREEN CHANNEL = no accepted exhibit found (say "nothing found", never "safe")
   - DECLARED = proven change that the description did declare
   - SEIZED = proven AND undeclared AND x-ray clean
   - HELD = anything unsure, void, timed out or broken

Rules decide, models never do. Fail closed to HELD.

## Controls

Mixed into the queue and unknown to the agents: 3 empty parcels (head equals base; must never be SEIZED) and 5 planted parcels (small fixture library in `fixtures/`, each with one known undeclared behaviour change). The report prints how many controls were judged correctly. Controls are always labelled as controls in the report and never counted as real finds.

## Shift

`src/shift.mjs` works the queue one parcel at a time inside a window of `--hours` (default 6.2). First looks come before any second look; GREEN parcels are looked at again from a different angle, up to `--looks` (default 4) in total. Looks are paced: each waits for its share of the time left, counted over the looks still due or affordable, and each wait is logged as `pacing` with its reason and next start time. If the looks or the budget run out first, the shift logs that inspection is finished and only watches x-rays until the window closes. `--only` turns pacing off. `runs/<shift-id>/shift.log`: readable timestamped lines (UTC and IST) with a heartbeat at least every 5 minutes; `events.jsonl` is the machine version, each line carrying the hash of the previous one. Spending cap in code (default $18 a shift) read from Tirion's result-json; exceeding it ends the shift cleanly with a report.

`src/watchman.mjs`: starts the shift and restarts it if the process dies.

`src/unplug.mjs`: the pull-the-plug demo, runs a parcel, SIGKILLs the process mid-step, restarts, and prints which steps were reused and that no finished step or push ran twice. `npm run unplug` must work for a judge with NO API key and no network, using recorded agent replies on a fixture parcel, clearly labelled as recorded.

Omega agents get their model through a small Omega model provider that calls `tirion --mode ask` (so there is one model door and one spend ledger); a recorded provider replaces it in tests.

## Morning report

`src/report.mjs` renders `runs/<shift-id>/report.html` (one self-contained file) and `report.md`, built only from `events.jsonl`. Order: one-sentence verdict; what needs you (seized, then held); what went wrong tonight (never hidden, even when empty say so); everything else; controls; cost; restarts. Style: a customs declaration form / seizure notice, stamps in red and green, funny but short.

## Out of scope

Merging, commenting on other repos, repairing PRs.

## Hardening before the first shift

These tighten the rules above and win where they differ.

- The scales use each repo's own test runner. A head failure counts only when it is an assertion with an expected and an actual value; a crash or a missing export never counts, even inside an assertion. The same tests must run on both copies.
- An exhibit is void when it imports something that is not public, or when the PR's own tests expect the new behaviour.
- A description under 40 characters, or only an issue reference, is HELD. Two independent appeals readings must agree. "Undeclared" needs no quote; "declared" does.
- Real parcels, and the Inspector on real parcels, run only when the OS sandbox confines them.
- The x-ray rework is an Omega workflow with an X-ray Officer that has a read-only tool.
- A proven, undeclared change stays HELD until the hourly x-ray answers.
- The Inspector has no shell. A void exhibit goes back to it once.
- Reports and exhibits are neutral about real PRs and name no authors.
