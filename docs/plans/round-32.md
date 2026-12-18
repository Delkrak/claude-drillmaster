# Round 32: the Windows CI jobs take 2 to 3 minutes, not 6 to 8; stress runs nightly

Legend: 🟥 not built, already in a version of the plan Owner has seen; 🟧 not built, new or
changed since the version Owner last saw; 🟩 built.

## Summary: what changes for you

- 🟧 **A PR's CI is green in about 2.5 minutes** instead of 8. The Windows tests run on 4 runners
  at once, each with about a quarter of the suite by time, and the slowest jobs become the Ubuntu
  ones (about 2 minutes) and the Windows shards (about 2.5).
- 🟧 **Repeat and exhaustive tests run their full counts nightly**, and on demand from the
  Actions tab, not on every PR. Each PR still runs each of them a few times, and the behaviour
  each guards has a test that fails every time on PRs (see D1). What a PR no longer finds, the
  nightly run finds a day later, after the merge.
- 🟧 **Windows on Node 22 runs on pushes to main and nightly**, not on PRs. PRs run Windows on
  Node 24, and Ubuntu on Node 22 and 24.
- 🟧 A newer push to a PR cancels that PR's run still going.
- 🟧 Nothing in `server/src` changes, so no version bump and no new bundle. No sandbox: the test
  guide is which Actions runs to look at.

## Measurements (main's run 50245184038, Windows, Node 22)

- 🟩 The Windows job is 8 minutes: 50 s to set up, check out, `npm ci`, typecheck and build, and
  7 minutes of vitest (422 s, 3% of it imports). The runner has 4 cores, so vitest runs 3 files at once.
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
  On a fresh runner vitest also starts the largest files by bytes first, not the slowest.
- 🟩 Main's Node 24 Windows job took 6:07 in the same run, Node 22's 8:03: runs vary by about 25%.
- 🟩 Locally (32 cores), `local-buffer` and `pin-hold` together are 96 s, each `local-buffer`
  test 9 to 14 s: half the CI time, the same shape.
- 🟧 Not measured yet, to measure in this PR's own runs (D7): the temp folder on another drive,
  and 4 workers instead of 3. A probe branch to measure them first was blocked by Claude's
  permission rules.

## Decisions

- 🟧 **D1. Repeat counts depend on one switch, stress mode.** A new `test/stress.ts` exports
  `STRESS` and `repeats(normal, stress)`. `vitest.config.ts` becomes the function form
  `defineConfig(({ mode }) => ...)` and passes `mode === 'stress'` on to the tests through
  `test.env` (`DRILLMASTER_TEST_STRESS`). `npm run test:stress` is `vitest run --mode stress`, the
  whole suite. The counts per PR, the full counts in stress mode, and why the PR count is enough:
  - **Pin reader killed** (project-server): 3 per PR, 50 in stress. Round 30 measured the lock
    left behind in 2 of 300 kills under load, so no kill count on a PR catches that race
    reliably: 3 kills catch it about 2% of the time, 50 about 30%. What guards it on every PR is
    the test "reads the remote's pin with a lock a killed git left in the clone", which fails
    every time if the read takes the lock. The 3 kills keep the kill harness itself working.
  - **Git starter killed** (git-repository): 3 per PR, 20 in stress. The regression it guards
    (a detached git) left processes behind in 27 of 40 kills, so 3 kills catch it about 96% of
    the time.
  - **In-memory log seeds** (project-log): 100 over memory and 10 over JSONL per PR, seeds 1 to N
    as today. In stress mode, 1000 and 60 seeds from a random start the run prints, so each
    night tries seeds no run tried before. A failing seed is printed and can be run again.
  - **Three servers claiming** (daemon-claim): every order with up to 2 switches per PR, 3 in
    stress. The exploration is exhaustive and fixed, so the nightly run only catches, a day late,
    a change that breaks only 3-switch orders of three servers. The 4-switch put-back test and the
    two-server explorations stay in every PR: two servers in every order with up to 3 switches,
    and the one 4-switch put-back of three servers. No 3-switch race of three servers is known.
  The tests named "50 times" and "20 times" are renamed to say "several times" and give the count.
- 🟧 **D2. The longest files are split**, each into files of about 70 s or less on Windows. Tests
  move with their names unchanged:
  - `test/api/local-buffer.test.ts` (8 tests, 209 s) into 3 files. Each test builds its own world.
  - `test/api/pin-hold.test.ts` (10 tests, 136 s) into 2, along its describes. Each test makes its
    own project.
  - `test/api/log-artifacts.test.ts` (4 tests, 93 s) into 2. One world per test.
  - `test/unit/project-server.test.ts` (37 tests, 126 s after D1) into 2, along its describes. Its
    tests share one world from `beforeAll`, and some go by the pin an earlier test left, so this
    split is the one to watch.
  Rules for every split:
  - The shared setup moves to a helper module beside the tests, not named `*.test.ts`. A helper
    registers its `beforeAll`/`afterAll` in each file that imports it; its module state is per
    file because vitest isolates files (the default, kept).
  - Each new file calls `useRepositoryTimeout()` itself, a per-file setting.
  - Each new file passes run on its own (`vitest run <file>`), which flushes out an order
    dependency the old file hid; a test that needs another's leftover sets it up itself.
  `old-history-publish` (one test, 71 s) stays one test: it is a real check of old histories, not
  a repetition, and 71 s fits in a runner's share.
- 🟧 **D3. Windows runs on 4 runners, split by time.** A custom vitest sequencer
  (`test/sequencer.ts`, set as `sequence.sequencer`) reads `test/durations.json`, each file's
  Windows time on Node 24, and
  - shards by greedy packing: files longest first, each to the shard with the least time so far.
    Every runner computes the same shards: the key is the path from `server/` with forward
    slashes, ties are broken by that path, the input is sorted before packing, and every runner
    sees the same files (same commit, same filters). A file not in the table counts as 1 s.
  - starts the longest files first, sharded or not.
  `node scripts/test-durations.mjs <report>` rewrites the table from a merged JSON report. The
  first table is an estimate for the split files, refreshed from this PR's run. A stale table only
  makes the shards less even, and never drops a file (D4's check job).
- 🟧 **D4. The workflow** (`.github/workflows/ci.yml`):
  - PRs: Ubuntu on Node 22 and 24 as today; Windows on Node 24 in 4 shards.
  - Pushes to main: the same, plus Windows on Node 22 in 4 shards.
  - The Windows shards skip `npm run typecheck` and `npm run build`. Typecheck doesn't depend on
    the OS (Ubuntu runs it, and Linux is the stricter on import-path case). No test needs the build:
    `marketplace-install`, `session-notice` and `sandbox-script` run the committed bundle,
    `viewer-api` takes built or not, and the rest run `src` through tsx. `vitest.config.ts` is
    outside tsconfig, so its import of the sequencer is checked only by running.
  - Each shard writes vitest's blob report (`--reporter=default --reporter=blob`), uploaded as an
    artifact named by Node version and shard. A last job per Node version, `windows tests (node
    N)`, runs on windows-latest with `needs` on its shards and `if: always()`, so it reports when a
    shard fails too. It downloads the blobs and runs
    `vitest --merge-reports --reporter=default --reporter=json --outputFile=merged.json` (one
    summary for the whole suite) and `vitest list --filesOnly --json`. A small script,
    `scripts/check-shards.mjs`, compares the two as paths from `server/` with forward slashes
    (the blobs hold each runner's absolute paths) and fails on a file missing or run twice;
    `--merge-reports` keeps duplicates, so a file run twice shows.
  - `concurrency`: `group: ${{ github.workflow }}-${{ github.event_name == 'pull_request' &&
    github.ref || github.sha }}`, `cancel-in-progress: ${{ github.event_name == 'pull_request' }}`.
    A newer push to a PR cancels its older run; every push to main keeps its own run, so two quick
    merges don't drop the first one's.
    Jobs per run go from 6 to 9 on a PR, 13 on main; the account runs at most 20 at once, and
    stacked PRs updated together queue less with older runs cancelled.
  - Viewer and bundle jobs as today.
- 🟧 **D5. A nightly stress workflow** (`.github/workflows/stress.yml`): at 03:17 UTC (off the
  hour, when GitHub delays fewer runs) and by `workflow_dispatch`, `npm run test:stress` on
  Windows (Node 22 and 24) and Ubuntu (Node 24), unsharded, with `EXPECT_STRESS=1` set. A test
  checks the switch only when that variable is set: `1` means stress mode must be on, `0` off,
  unset skips (a local `npm run test:stress` sets none). ci.yml's test steps set
  `EXPECT_STRESS=0`, so every PR run proves stress mode is off, and the nightly run that it is on. The schedule and the Actions-tab button only exist once `stress.yml` is on main. On a
  failure GitHub mails whoever last changed the cron line, if their notification settings allow;
  Q4 asks whether the run should also open an issue.
- 🟧 **D6. Windows shards are judged on 2 to 3 runs, not one**, since runs vary by about 25%.
- 🟧 **D7. Measured in this PR's runs, kept only if faster:** the temp folder on the runner's
  other drive (`TEMP` and `TMP` set at job level to `RUNNER_TEMP`, after the log shows which
  drive that is); and `--maxWorkers=4` on the shards. Round 30's tests that held only on a quiet
  machine argue for care with more workers: kept only if the shards stay green over the runs of D6.

## Questions for Owner, with recommendations

- 🟧 **Q1. Repeat tests at their full counts nightly, with 3 runs or a smaller sample per PR (D1)?**
  Recommended: yes. Each behaviour keeps a test that fails every time on every PR. The full counts
  catch rare races at about the same rate nightly as on a PR, where the author would retry past
  them, but they find them after the merge.
- 🟧 **Q2. Windows Node 22 only on main and nightly (D4)?** Recommended: yes. Node 22 and 24
  have differed on Windows only in timing so far, and main's push still runs both.
- 🟧 **Q3. 4 Windows runners, not 3 (D3)?** Recommended: 4. 3 runners make each about 120 to 130
  s of vitest, so about 3 minutes in all; 4 make it about 100 s, about 2.5 minutes. Minutes are
  free on a public repository; a run takes 3 more of the 20 jobs that run at once.
- 🟧 **Q4. A failed nightly run opens an issue (or comments on the open one), labelled
  `nightly-stress`, with the failing tests and the run's link?** Recommended: yes, so a failure is
  not left to a mail. It needs `issues: write` for that workflow's token only.

- 🟧 **Q5. Fold in the two Windows flakes round 30's session found on main?** Owner hasn't
  decided who fixes them; the Dispatcher said they may be added here. Recommended: yes, both
  small and in the tests this round touches:
  - `session-notice.test.ts:137`, "gives the whole session-start answer within the hook's request
    limit": leaves only 1 s for the pin read on a slow runner. Fix the margin at its cause, proven
    by repeated runs under load.
  - The pin-reader kill test failed with "fatal: hardlink different from source" in
    `pinByHand`'s `git clone`: clone with `--no-hardlinks`.

## Build order

- 🟩 B0. Merge `origin/claude/round30-load-fixes` (#81), then, once #81 was merged, `origin/main`
  (0.28.1). The PR bases on main; no stack.
- 🟧 B1. `test/stress.ts`, stress mode in `vitest.config.ts`, `npm run test:stress`, the counts
  and renames of D1, random seeds in stress mode, and the `EXPECT_STRESS` test.
- 🟧 B2. The splits of D2. Before and after, `vitest list --json` gives the same set of test
  names (apart from D1's renames), and each new file passes on its own.
- 🟧 B3. The sequencer, the durations table and its script (D3). Unit tests: for shards 1 to 4,
  on the real files and the real table and on the same files shuffled, every file is in exactly
  one shard; shard totals are within the longest file of each other; an unknown file counts 1 s.
- 🟧 B4. The workflow changes of D4, and `stress.yml` of D5 (and Q4 if yes).
- 🟧 B5. D7, measured in the PR's runs; the durations table refreshed from them.

## Verification

- 🟧 V1. `npm run typecheck`, `npm test` and `npm run test:stress` green locally on Windows.
- 🟧 V2. The PR's own runs, 2 to 3 of them: every Windows shard job under 3 minutes, the Ubuntu
  jobs as before, all green; the times put in the PR and in this plan, against the 6 to 8
  minutes above.
- 🟧 V3. The check job of D4 green: the shards together ran every test file once.
- 🟧 V4. The stress run once on this PR: a `pull_request` trigger added to `stress.yml` for one
  push only and removed in the next commit (a `paths` filter would not limit it: it matches the
  PR's whole diff, so every push would run the 10-minute stress jobs).
  Green, with the full counts in its log (50 kills, 1000 seeds). After the merge, once by
  `gh workflow run stress.yml`, to see the button works on main.
