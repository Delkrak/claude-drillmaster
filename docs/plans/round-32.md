# Round 32: the Windows CI jobs take 2 to 3 minutes, not 6 to 8; stress runs nightly

Legend: 🟥 not built, already in a version of the plan Owner has seen; 🟧 not built, new or
changed since the version Owner last saw; 🟩 built.

## Summary: what changes for you

- 🟧 **A PR's CI is green in about 3 minutes** instead of 8. The Windows tests run on 4 runners
  at once, each with about a quarter of the suite, and the slowest jobs become the Ubuntu ones
  (about 2 minutes).
- 🟧 **Stress and exhaustive tests run their full counts nightly**, and on demand from the
  Actions tab, not on every PR. Every PR still runs each of them a few times, so the behaviour
  stays covered; the nightly run hunts for the rare failure.
- 🟧 **Windows on Node 22 runs on pushes to main and nightly**, not on PRs. PRs run Windows on
  Node 24, and Ubuntu on Node 22 and 24.
- 🟧 Nothing in `server/src` changes, so no version bump and no new bundle.

## Measurements (main's run 50245184038, Windows, Node 22)

- 🟩 The Windows job is 8 minutes: 50 s to set up, check out, `npm ci`, typecheck and build, and
  7 minutes of vitest (422 s). The runner has 4 cores, so vitest runs 3 files at once.
- 🟩 The test files add up to 1202 s; 10 files are 1007 s of that. Each test of those is a few
  hundred git processes, which cost about 15 times more on Windows than on Linux: the same suite
  is 95 s on Ubuntu, `local-buffer.test.ts` 13.5 s there against 209 s on Windows. So the time is
  real work spread over too few cores, not sleeps; only a few tests repeat or explore on purpose.
- 🟩 Vitest runs the tests of one file one after another, so a file is never faster than the sum
  of its tests: `local-buffer` (209 s), `project-server` (206 s) and `pin-hold` (136 s) bound any
  run, however many runners there are.
- 🟩 Repeat and exploration tests, by their Windows time:
  - `project-server`: a pin reader killed outright, 50 times: 83 s (Windows only)
  - `project-log`: the in-memory log against a fresh fold, 1000 seeds over memory: 36 s, and 60
    seeds over a JSONL file: 9 s
  - `git-repository`: a process killed while it starts git, 20 times: 32 s (Windows only)
  - `daemon-claim`: three servers in every order with up to 3 switches: 21 s
- 🟩 `vitest --shard` splits files by a hash of their path, not by time. On today's times it
  would give 3 runners 184, 674 and 344 s, and 4 runners 109, 181, 570 and 341 s: no use alone.
- 🟩 Locally (32 cores), `local-buffer` and `pin-hold` together are 96 s, each `local-buffer`
  test 9 to 14 s: half the CI time, the same shape.
- 🟧 Not measured yet, to measure in this PR's own runs: whether the temp folder on the runner's
  D: drive (`RUNNER_TEMP`) makes git faster than on C:. A probe branch to measure it first was
  blocked by Claude's permission rules.

## Decisions

- 🟧 **D1. Stress counts depend on one switch.** A new `test/stress.ts` exports
  `repeats(normal, stress)`: the normal count in every run, the stress count when vitest runs in
  stress mode. `npm run test:stress` runs the whole suite in that mode. The counts:
  - pin reader killed: 50 becomes 3 (stress 50)
  - git starter killed: 20 becomes 3 (stress 20)
  - in-memory log seeds: 1000 becomes 100 over memory, 60 becomes 10 over JSONL (stress 1000, 60)
  - three servers claiming: up to 2 switches (stress 3). The 4-switch put-back test and the two-server
    explorations stay as they are.
  How stress mode reaches the tests (vitest's `--mode stress`, read in `vitest.config.ts` and
  passed on as an environment variable) is settled when built, with a test that the switch works.
- 🟧 **D2. The longest files are split**, each into files of about 70 s or less on Windows, with
  their shared setup moved to a helper module beside them. Tests move unchanged:
  - `test/api/local-buffer.test.ts` (8 tests, 209 s) into 3 files
  - `test/unit/project-server.test.ts` (37 tests, 126 s after D1) into 2, along its describes
  - `test/api/pin-hold.test.ts` (10 tests, 136 s) into 2: the pin behind its build, and the move
  - `test/api/log-artifacts.test.ts` (4 tests, 93 s) into 2
  `old-history-publish` (one test, 71 s) stays one test: it is a real check of old histories, not
  a repetition, and 71 s fits in a runner's share.
- 🟧 **D3. Windows runs on 4 runners, split by time.** A small custom vitest sequencer
  (`test/sequencer.ts`) reads `test/durations.json`, each file's Windows time, and
  - shards by greedy bin packing (longest file to the runner with least so far), so each runner
    gets about 260 s of tests, 87 s of vitest with 3 at once;
  - starts the longest files first, also without shards. Vitest's default on a fresh runner
    starts the largest files first by bytes, which isn't the slowest.
  A file not in the table counts as 1 s. `node scripts/test-durations.mjs <reports>` rewrites the
  table from the shards' JSON reports, which every Windows shard uploads; refresh it when a new
  test file gets slow. A stale table only makes the shards less even, never skips a file: the
  sequencer gives every file to exactly one shard, and a test checks that.
- 🟧 **D4. The workflow** (`.github/workflows/ci.yml`):
  - PRs: Ubuntu on Node 22 and 24 as today; Windows on Node 24 in 4 shards.
  - Pushes to main: the same, plus Windows on Node 22 in 4 shards.
  - The Windows shards skip `npm run typecheck`: it doesn't depend on the OS, and Ubuntu runs it.
    They still build (`marketplace-install` runs the built server).
  - Viewer and bundle jobs as today.
- 🟧 **D5. A nightly stress workflow** (`.github/workflows/stress.yml`): at 03:00 UTC and by
  `workflow_dispatch`, `npm run test:stress` on Windows (Node 22 and 24) and Ubuntu (Node 24),
  unsharded; no time limit beyond GitHub's. GitHub mails a failed scheduled run to whoever last
  changed the schedule. A scheduled workflow stops after 60 days without a commit to the
  repository, which this repository doesn't reach.
- 🟧 **D6. The temp folder on D:** (RUNNER_TEMP) for the Windows shards, only if this PR's runs
  show it faster; else left out, and the plan says what was measured.

## Questions for Owner, with recommendations

- 🟧 **Q1. Stress tests nightly, with 2 to 3 runs each per PR (D1)?** Recommended: yes. Each
  behaviour is still checked on every PR; the full counts find rare races, which a nightly run
  finds as well as a PR run would, and which a PR author would otherwise retry past.
- 🟧 **Q2. Windows Node 22 only on main and nightly (D4)?** Recommended: yes. Node 22 and 24
  have differed on Windows only in timing so far, and main's push still runs both before a
  release is cut from it.
- 🟧 **Q3. 4 Windows runners, not 3 (D3)?** Recommended: 4. 3 runners make each about 115 s of
  vitest, so about 3 minutes in all; 4 make it about 2.5. Runners cost nothing on a public
  repository; the jobs list grows by 3 rows.

## Build order

- 🟩 B0. Merge `origin/claude/round30-load-fixes` (#81), keeping main's 0.28.0, with the bundle
  rebuilt; this PR stacks on #81.
- 🟧 B1. `test/stress.ts`, stress mode, `npm run test:stress`, the counts of D1, and a test that
  stress mode reaches the tests.
- 🟧 B2. The splits of D2. Same test names, same count of tests in all (checked by `vitest list`
  before and after).
- 🟧 B3. The sequencer, the durations table and its script (D3), with unit tests: every file in
  exactly one shard, shard totals within the longest file of each other, unknown files counted.
- 🟧 B4. The workflow changes of D4 and D5.
- 🟧 B5. D6, measured in the PR's runs.

## Verification

- 🟧 V1. `npm run typecheck`, `npm test` and `npm run test:stress` green locally on Windows.
- 🟧 V2. The PR's own run: every Windows shard job under 3 minutes, the Ubuntu jobs as before,
  all green; the times put in the PR and in this plan, against the 6 to 8 minutes above.
- 🟧 V3. The four shards together ran every test file once: the count of files and tests in their
  reports equals the unsharded run's.
- 🟧 V4. The stress workflow run once by `workflow_dispatch` on this branch, green, with the full
  counts in its log (50 kills, 1000 seeds).
