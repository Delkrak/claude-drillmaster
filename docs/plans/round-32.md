# Round 32: the Windows CI jobs take 2 to 3 minutes, not 6 to 8, with every test kept

Legend: 🟥 not built, already in a version of the plan Owner has seen; 🟧 not built, new or
changed since the version Owner last saw; 🟩 built.

## Summary: what changes for you

- 🟩 **A PR's CI is green in about 2.5 minutes** instead of 6.5 to 8. The Windows tests run on 4
  runners at once, each with about a quarter of the suite by time.
- 🟩 **No test is cut.** Every test runs at its full count on every PR, the 50 and 20 kills
  included. So there is no stress mode, no stress workflow and no nightly run.
- 🟩 **Windows on Node 22 runs on pushes to main only**, not on PRs. PRs run Windows on
  Node 24, and Ubuntu on Node 22 and 24.
- 🟩 A newer push to a PR cancels that PR's run still going.
- 🟩 Nothing in `server/src` changes, so no version bump and no new bundle. No sandbox: the test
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
- 🟩 Runs vary. Main's next run, 50257200413, took 6:34 on both Windows jobs, with 331 and 340 s
  of vitest: the better baseline. In run 50245184038 Node 22 took 8:03, and Node 24's 6:07 is
  too short, as its pin-reader kill test failed early. On PR #82 the two Windows jobs ran
  the same commit with 236 and 336 s of vitest, so the machine matters most.
- 🟩 **Why git is slow here: starting a process is, and Drillmaster starts many.** On Owner's
  machine a `rev-parse` takes about 37 ms, about 18 ms more with a hidden window as the server starts
  it, and 20 to 30 ms more through a Git for Windows wrapper. One traced `pin-hold` test ran 178 git commands,
  170 of them Drillmaster's own. The CI runner uses a wrapper: checkout's log names
  `C:\Program Files\Git\bin\git.exe`.
- 🟩 Locally (32 cores), `local-buffer` and `pin-hold` together are 96 s, each `local-buffer`
  test 9 to 14 s: half the CI time, the same shape.
- 🟩 The git wrapper, the temp folder on another drive, and 4 workers instead of 3: measured on the
  runner, see Results.
- 🟩 **What cutting the kill tests to 3 each would save: 2 to 8 s a job.** Longest vitest time of
  any runner, simulated with D2's splits and D3's packing on three main jobs:

  | Job | 4 runners, 3 kills | 4 runners, all kills | 3 runners, all kills |
  |---|---|---|---|
  | 154966991357 (the slow run) | 107 s | 109 s | 143 s |
  | 155006679207 (Node 24) | 80 s | 88 s | 110 s |
  | 155006679216 (Node 22) | 77 s | 84 s | 105 s |

  A job adds about 30 s of setup to this. The split files are assumed to divide evenly.

## Results

- 🟩 **Before and after.** Slowest Windows job of a run, all runs green:

  | | Before | After |
  |---|---|---|
  | PRs (Node 24) | 6.5 to 8 min | 2:08 to 2:23 (4 runs) |
  | Pushes to main (Node 22 and 24) | about 6.5 min | 2:41 and 2:52 (2 runs) |

- 🟩 **D7, measured on the runner.** Four git-heavy test files, each variant twice in each of 3 PR
  runs (50723254614, 50724231145, 50725806674). The first git on PATH is the wrapper
  `C:\Program Files\Git\bin\git.exe`; the real one is in `ucrt64\bin`, not `mingw64\bin`:

  | Variant | Mean time | Range | Kept |
  |---|---|---|---|
  | default | 59 s | 44 to 79 s | |
  | the real git | 48 s | 39 to 63 s | yes, on PRs (Q6) |
  | temp folder on the other drive | 53 s | 37 to 76 s | no: gains less, not tried with the real git |
  | 4 workers | 60 s | 42 to 79 s | no: gains nothing |

  A `rev-parse` takes 6 to 10 ms less without the wrapper. One test failed in every variant,
  the default too; the job didn't name it. It didn't build first, which is the likely cause.
- 🟩 **Every test runs.** On main's run 50909823735 the 4 shards ran 123 files and passed 350, 268, 356
  and 342 tests: 1316, as many as `vitest list --no-staticParse` gives. 6 more are skipped on Windows.
- 🟩 **What went wrong.** PR #95 was merged without its last commit ever having run in CI, as GitHub
  refused the workflow file. The build was missing (both fixed in PR #97), and two of the split
  test helpers deleted their folder while servers still worked in it (fixed in PR #98).

## Decisions

- 🟩 **D1. The two kill tests keep their full counts, each in a file of its own:** the pin reader
  killed 50 times (60 to 83 s, from `project-server`) and the git starter killed 20 times (31 to
  32 s, from `git-repository`). They only hurt because they sat inside long files. An earlier version
  cut them to 3 on PRs; that would lose most of what they catch to save 2 to 8 s.
  Both now use a clone that earlier tests in their file made. Alone, they would still pass, but
  without testing what they are for: the git starter would run outside a Drillmaster clone, and the
  first pin readers would be killed while cloning. So each first makes its clone with
  `ensureClone()` and asserts `hasClone()`, before its kill loop.
- 🟩 **D2. The longest files are split**, each into files of about 70 s or less on Windows (the pin reader alone is up to 83 s). Tests
  move with their names unchanged:
  - `test/api/local-buffer.test.ts` (8 tests, 209 s) into 3 files. Each test builds its own world.
  - `test/api/pin-hold.test.ts` (10 tests, 136 s) into 2, along its describes. Each test makes its
    own project.
  - `test/api/log-artifacts.test.ts` (4 tests, 93 s) into 2. One world per test.
  - `test/unit/project-server.test.ts` (37 tests, 123 s after D1) into 2, along its describes. Its
    tests share one world from `beforeAll`, and some go by the pin an earlier test left, so this
    split is the one to watch.
  Rules for every split:
  - The shared setup moves to a helper module beside the tests, not named `*.test.ts`. A helper
    registers its `beforeAll`/`afterAll` in each file that imports it; its module state is per
    file because vitest isolates files (the default, kept).
  - Each new file calls `useRepositoryTimeout()` itself where the old file did, a per-file setting.
  - Each new file passes run on its own (`vitest run <file>`), which flushes out an order
    dependency the old file hid; a test that needs another's leftover sets it up itself.
  `old-history-publish` (one test, 71 s) stays one test: it is a real check of old histories, not
  a repetition, and 71 s fits in a runner's share.
- 🟩 **D3. Windows runs on 4 runners, split by time.** A custom vitest sequencer
  (`test/sequencer.ts`, set as `sequence.sequencer`) reads `test/durations.json`, each file's
  Windows time on Node 24, and
  - shards by greedy packing: files longest first, each to the shard with the least time so far.
    Every runner computes the same shards: the key is the path from `server/` with forward
    slashes, ties are broken by that path, the input is sorted before packing, and every runner
    sees the same files (same commit, same filters). A file not in the table counts as 1 s.
  - starts the longest files first, sharded or not.
  The table is short and written by hand: only files over 3 s, about 20, from a CI log. The first
  one is an estimate for the split files, corrected from this PR's runs. A stale table only makes
  the shards less even; it never drops a file, which B3's test proves on the real files.
- 🟩 **D4. The workflow** (`.github/workflows/ci.yml`):
  - PRs: Ubuntu on Node 22 and 24 as today; Windows on Node 24 in 4 shards.
  - Pushes to main: the same, plus Windows on Node 22 in 4 shards, a job of its own with
    `if: github.event_name == 'push'`.
  - Both Windows jobs keep `fail-fast: false`, so one failing shard doesn't stop the others. The
    shard is `${{ matrix.shard }}/${{ strategy.job-total }}`, so the number of shards is
    written in one place and none can be left out. (First written as `strategy.job-index + 1`: GitHub's
    expressions can't add, and it refused the whole file. Fixed in PR #97.) A failed shard is red on its own: no extra job
    collects the results. Main's ruleset requires no check by name, so the new job names block nothing.
  - The Windows shards skip `npm run typecheck`: it doesn't depend on the OS (Ubuntu runs it, and
    Linux is the stricter on import-path case). They keep `npm run build`: tests that open the viewer
    read `dist/viewer`. This plan first said no test needs the build, which was wrong; PR #97 put it
    back. `vitest.config.ts` is outside tsconfig, so its import of the sequencer is checked only by running.
  - `concurrency`: `group: ${{ github.workflow }}-${{ github.event_name == 'pull_request' &&
    github.ref || github.sha }}`, `cancel-in-progress: ${{ github.event_name == 'pull_request' }}`.
    A newer push to a PR cancels its older run; every push to main keeps its own run, so two quick
    merges don't drop the first one's.
    Jobs per run go from 6 to 8 on a PR, 12 on main; the account runs at most 20 at once, and
    stacked PRs updated together queue less with older runs cancelled.
  - Viewer and bundle jobs as today.
- 🟩 **D5** (a stress workflow) is dropped: every test runs on every PR.
- 🟩 **D6. Windows shards are judged on 2 to 3 runs, not one**, since runs vary by up to about 40%.
- 🟩 **D7. Measured first, in this PR's own runs, and kept only if faster:**
  - **The git wrapper**, perhaps the largest cheap gain left. A step logs `where.exe git` and times
    100 `rev-parse` calls each way. If the first git isn't `Git\mingw64\bin`, and that one is
    faster, the Node 24 shards put it first on PATH. The price: most users' git goes through a
    wrapper, and no PR would test that on Windows any more. Main's Node 22 shards keep the
    default, so it is tested after the merge (Q6).
  - **The temp folder** on the runner's other drive (`TEMP` and `TMP` set to `runner.temp` on the
    test step, as a job's `env` can't read it), and **`--maxWorkers=4`**. Both are compared on one
    runner, in one job: the same few git-heavy files, default and changed in turn, at least twice
    each, as two runners can differ by 40%. Round 30's tests that held
    only on a quiet machine argue for care: 4 workers stay only if the shards stay green over D6's runs.
  Fewer git processes in Drillmaster itself is a product change, for its own round.
- 🟩 **D8. The two flaky Windows tests are fixed in PR #82 (0.28.2), not here:** the session-start
  answer in `session-notice.test.ts`, and the "hardlink different from source" in `pinByHand`'s
  clone. When #82 is merged, main is merged in here. 8 other test clones of a local repository
  still hard-link and could meet the same error. None is known to have failed, so they stay as they are.

## Questions for Owner, with recommendations

- 🟩 **Q1** (3 kills per PR, full counts on demand) is dropped: nothing is cut.
- 🟩 **Q2. Windows Node 22 only on pushes to main (D4)?** Recommended: yes. Main's push still
  runs both; a fault only on Windows with Node 22 shows after the merge.
- 🟩 **Q3. 4 Windows runners, not 3 (D3)?** Recommended: 4, for the margin on a slow run. With 4 a
  Windows job takes about 2 minutes, 2:20 on a slow run; with 3, about 2:20, and 2:55 on a slow
  run. Minutes are free on a public repository, and at most 20 jobs run at once.
- 🟩 **Q4** (an issue for a failed nightly run) is dropped with the nightly run.
- 🟩 **Q5** (fix the two flaky Windows tests here) is dropped: PR #82 fixes them.
- 🟩 **Q6. If the runner's real git is faster than its wrapper, use it on PRs (D7)?** Recommended:
  yes, if it saves 10 s or more a job. Main's push still tests through the wrapper.

## Build order

- 🟩 B0. Merge `origin/claude/round30-load-fixes` (#81), then, once #81 was merged, `origin/main`
  (0.28.1). The PR bases on main; no stack.
- 🟩 B1. Open the PR as a draft with the measurements of D7 in its workflow; the results go in this plan.
- 🟩 B2. The splits of D1 and D2. Before and after, on Windows, `vitest list --json
  --no-staticParse` gives the same set of test names, and each new file passes on its own. Without
  that flag the list leaves out both kill tests (50 of 52 tests in their two files).
- 🟩 B3. The sequencer and the durations table (D3). Unit tests: for shards 1 to 4,
  on the real files and the real table and on the same files shuffled, every file is in exactly
  one shard; shard totals are within the longest file of each other; an unknown file counts 1 s.
- 🟩 B4. The workflow changes of D4, and what D7 showed to be faster (the real git, on PRs). The
  measuring job and its script are gone.
- 🟩 B5. The durations table corrected: medians of 6 Windows jobs per shard, from 5 CI runs.

## Verification

- 🟩 V1. `npm run typecheck` and `npm test` green locally on Windows.
- 🟩 V2. The PR's own runs, 2 to 3 of them, all green: every Windows job under 3 minutes, the
  whole run about 2.5 minutes, the Ubuntu jobs as before. The times go in the PR and in this plan,
  against the 6.5 to 8 minutes above.
- 🟩 V3. The shards' passed tests add up to the number `vitest list --no-staticParse` gives on
  Windows, and their files to the number of test files.
- 🟩 V4. After the merge, main's run is green with Node 22's 4 shards in it.
