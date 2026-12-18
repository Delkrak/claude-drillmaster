# Round 32: the Windows CI jobs take 2 to 3 minutes, not 6 to 8; long repeat runs are on demand

Legend: 🟥 not built, already in a version of the plan Owner has seen; 🟧 not built, new or
changed since the version Owner last saw; 🟩 built.

## Summary: what changes for you

- 🟧 **A PR's CI is green in about 3 minutes** instead of 6.5 to 8. The Windows tests run on 4
  runners at once, each with about a quarter of the suite by time: about 2.5 minutes each. A
  short Ubuntu job then checks that they ran every file, about 20 s.
- 🟧 **Two repeat tests run 3 times per PR instead of 50 and 20.** Their full counts run on
  demand only: from the Actions tab, or locally with `npm run test:stress`. There is no nightly
  run (Owner: "no nightly"). The seeded and exhaustive tests stay at full count on every PR.
- 🟧 **Windows on Node 22 runs on pushes to main only**, not on PRs. PRs run Windows on
  Node 24, and Ubuntu on Node 22 and 24.
- 🟥 A newer push to a PR cancels that PR's run still going.
- 🟥 Nothing in `server/src` changes, so no version bump and no new bundle. No sandbox: the test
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
- 🟧 Runs vary. Main's next run, 50257200413, took 6:34 on both Windows jobs, with 331 and 340 s
  of vitest: the better baseline. In run 50245184038 Node 22 took 8:03, and Node 24's 6:07 is
  too short, as its pin-reader kill test failed early. The shard estimates use the slow 422 s run.
- 🟧 **Why git is slow here: starting a process is, and Drillmaster starts many.** On Owner's
  machine a `rev-parse` takes 36 ms, 54 with a hidden window as the server starts it, and about
  30 ms more through a Git for Windows wrapper. One traced `pin-hold` test ran 178 git commands,
  170 of them Drillmaster's own. The CI runner uses a wrapper: checkout's log names
  `C:\Program Files\Git\bin\git.exe`.
- 🟩 Locally (32 cores), `local-buffer` and `pin-hold` together are 96 s, each `local-buffer`
  test 9 to 14 s: half the CI time, the same shape.
- 🟧 Not measured on the runner yet, to measure in this PR's own runs (D7): the git wrapper, the
  temp folder on another drive, and 4 workers instead of 3.

## Decisions

- 🟧 **D1. Repeat counts depend on one switch, stress mode.** A new `test/stress.ts` exports
  `repeats(normal, stress)`. `vitest.config.ts` becomes the function form
  `defineConfig(({ mode }) => ...)` and passes `mode === 'stress'` on to the tests through
  `test.env` (`DRILLMASTER_TEST_STRESS`). `npm run test:stress` is `vitest run --mode stress` on
  the two files that use it and the `EXPECT_STRESS` test. Only the two random kill tests get shorter:
  - **Pin reader killed** (project-server): 3 per PR, 50 in stress. Round 30 measured the lock
    left behind in 2 of 300 kills under load, so 3 kills catch that race about 2% of the time and
    50 about 30%. What guards it on every PR is the test "reads the remote's pin with a lock a
    killed git left in the clone", which fails every time if the read takes the lock. The 3 kills
    keep the kill test itself working.
  - **Git starter killed** (git-repository): 3 per PR, 20 in stress. The regression it guards
    (a detached git) left processes behind in 27 of 40 kills, so 3 kills catch it about 96% of
    the time.
  With no nightly run nothing runs the full counts by itself: run them before merging a change
  to how the server starts git or reads the pin. A comment beside both tests says so. The
  every-time test covers only main's lock: a lock left elsewhere in the clone is caught only by
  the kill test.
  Kept at full count on every PR: the in-memory log's 1000 and 60 seeds (project-log) and the
  three servers' orders with up to 3 switches (daemon-claim). They give the same answer each
  time, so a cut would lose what only they cover. They are about 66 s of test time, about 5 s
  of a run over 12 workers, in files of 49 and 33 s.
  Both tests' names carry the count `repeats()` gave, so the log shows it.
- 🟥 **D2. The longest files are split**, each into files of about 70 s or less on Windows. Tests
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
- 🟥 **D3. Windows runs on 4 runners, split by time.** A custom vitest sequencer
  (`test/sequencer.ts`, set as `sequence.sequencer`) reads `test/durations.json`, each file's
  Windows time on Node 24, and
  - shards by greedy packing: files longest first, each to the shard with the least time so far.
    Every runner computes the same shards: the key is the path from `server/` with forward
    slashes, ties are broken by that path, the input is sorted before packing, and every runner
    sees the same files (same commit, same filters). A file not in the table counts as 1 s.
  - starts the longest files first, sharded or not.
  `node scripts/test-durations.mjs <reports>` rewrites the table from the 4 shard reports. The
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
  - Each shard writes a JSON report beside the normal log (`--reporter=default
    --reporter=json --outputFile=shard-report-<node>-<shard>.json`), uploaded as an artifact of
    that name with `if: ${{ !cancelled() }}`, so also when a test failed. Node 24 and Node 22 are
    separate shard jobs, so each has its own result. A last job per Node version, `windows tests (node N)`, runs on Ubuntu with `needs` on
    its shards and `if: always()`. It needs no `npm ci`: `node scripts/check-shards.mjs` reads the
    4 reports and compares their files, as paths from `server/` with forward slashes, with the
    commit's `test/**/*.test.ts`. It fails on a file missing or run twice, on a report missing,
    and unless `needs.<shards>.result` is `success`: a report can say success when the run
    failed on an unhandled error. The script uses only Node's own modules. The reports' names are in `.gitignore`.
  - `concurrency`: `group: ${{ github.workflow }}-${{ github.event_name == 'pull_request' &&
    github.ref || github.sha }}`, `cancel-in-progress: ${{ github.event_name == 'pull_request' }}`.
    A newer push to a PR cancels its older run; every push to main keeps its own run, so two quick
    merges don't drop the first one's.
    Jobs per run go from 6 to 9 on a PR, 14 on main; the account runs at most 20 at once, and
    stacked PRs updated together queue less with older runs cancelled.
  - Viewer and bundle jobs as today.
- 🟧 **D5. A stress workflow, on demand only** (`.github/workflows/stress.yml`): by
  `workflow_dispatch`, with no schedule, `npm run test:stress` on Windows (Node 22 and 24; both
  tests are Windows only), with `EXPECT_STRESS=1` set. A test checks the switch only when that
  variable is set: `1` means stress mode must be on, `0` off, unset skips. `ci.yml` sets
  `EXPECT_STRESS=0`, so PR runs prove stress mode is off. The button in the Actions tab only
  exists once `stress.yml` is on main.
- 🟥 **D6. Windows shards are judged on 2 to 3 runs, not one**, since runs vary by about 25%.
- 🟧 **D7. Measured in this PR's runs, kept only if faster:**
  - **The git wrapper.** A step logs `where.exe git` and times 100 `rev-parse` calls each way. If the
    first git isn't `Git\mingw64\bin`, and that one is faster, the Node 24 shards put it first on
    PATH. Users' git usually goes through a wrapper, which adds a process to the tree the
    kill and timeout tests work on, so `stress.yml` and main's Node 22 shards keep the default.
  - **The temp folder** on the runner's other drive (`TEMP` and `TMP` set to `RUNNER_TEMP`, after
    the log shows which drive that is), and **`--maxWorkers=4`**. Each is compared side by side
    with the default in one run, as the variation between runs would hide a small gain: the
    temp folder by summed test time, the workers by vitest's wall time. Round 30's tests that held
    only on a quiet machine argue for care: 4 workers stay only if the shards stay green over D6's runs.
  Fewer git processes in Drillmaster itself is a product change, for its own round.
- 🟧 **D8. Two flaky Windows tests are fixed (if Q5 is yes):**
  - **The session-start answer** (`session-notice.test.ts:137`) holds the read for 4 s of the
    server's 5 s wait, so a slow runner has 1 s for the rest. It will hold the read until the
    answer has arrived instead, so the server waits its full 5 s whatever the runner's speed
    (released in a `finally`), and assert that the whole answer still comes within the hook's
    10 s, without the notice, and that the server got one session-start request. That a read in time gives the notice is
    the test above it. Renamed to fit.
  - **"hardlink different from source"** failed main's Node 24 job in run 50245184038, in
    `pinByHand`'s `git clone` (`helpers.ts:286`). It and the 8 other test clones of a local
    repository get `--no-hardlinks`. The server's own clone (`gitRepository.ts:178`) can meet the
    same with a local remote; that is product code, left for its own round.

## Questions for Owner, with recommendations

- 🟧 **Q1. The two kill tests run 3 times per PR, and their full counts on demand only (D1)?**
  Recommended: yes.
- 🟧 **Q2. Windows Node 22 only on pushes to main (D4)?** Recommended: yes. Main's push still
  runs both; a fault only on Windows with Node 22 shows after the merge.
- 🟧 **Q3. 4 Windows runners, not 3 (D3)?** Recommended: 4. 3 runners make each about 120 to 130
  s of vitest, so about 3 minutes a job; 4 make it about 100 s, about 2.5 minutes a job. Minutes are
  free on a public repository; a run takes 3 more of the 20 jobs that run at once.
- 🟧 **Q4** (an issue for a failed nightly run) is dropped with the nightly run.
- 🟧 **Q5. Fix the two flaky Windows tests here (D8)?** The Dispatcher said they may be added.
  Recommended: yes, both are small and in tests this round touches.

## Build order

- 🟩 B0. Merge `origin/claude/round30-load-fixes` (#81), then, once #81 was merged, `origin/main`
  (0.28.1). The PR bases on main; no stack.
- 🟧 B1. `test/stress.ts`, stress mode in `vitest.config.ts`, `npm run test:stress`, the counts
  and renames of D1, and the `EXPECT_STRESS` test.
- 🟥 B2. The splits of D2. Before and after, `vitest list --json` gives the same set of test
  names (apart from D1's renames), and each new file passes on its own.
- 🟥 B3. The sequencer, the durations table and its script (D3). Unit tests: for shards 1 to 4,
  on the real files and the real table and on the same files shuffled, every file is in exactly
  one shard; shard totals are within the longest file of each other; an unknown file counts 1 s.
- 🟧 B4. The workflow changes of D4, and `stress.yml` of D5.
- 🟧 B5. D8, if Q5 is yes.
- 🟧 B6. D7, measured in the PR's runs; the durations table refreshed from them.

## Verification

- 🟥 V1. `npm run typecheck`, `npm test` and `npm run test:stress` green locally on Windows.
- 🟧 V2. The PR's own runs, 2 to 3 of them, all green: every Windows shard job under 3 minutes,
  the whole run from start to last job about 3 minutes, the Ubuntu jobs as before. The times go
  in the PR and in this plan, against the 6.5 to 8 minutes above.
- 🟥 V3. The check job of D4 green: the shards together ran every test file once.
- 🟧 V4. The stress run once on this PR: a `pull_request` trigger added to `stress.yml` for one
  push only and removed in the next commit (a `paths` filter would not limit it: it matches the
  PR's whole diff, so every push would run the stress jobs).
  Green, with the full counts in its log (50 and 20 kills). After the merge, once by
  `gh workflow run stress.yml`, to see the button works on main.
- 🟧 V5. The two tests of D8 pass 20 times each on Windows with other test files running beside
  them, with the count and the load noted here.
