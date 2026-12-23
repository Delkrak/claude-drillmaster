# Round 36: an upgrade that stops no work and needs no new session (issue #105)

Legend: 🟥 not built, already in a version of the plan Owner has seen; 🟧 not built, new or
changed since the version Owner last saw; 🟩 built.

## Goal

Owner types `/drillmaster:upgrade` one time, in any open session. Drillmaster gets the new plugin,
starts the new server and moves the project's version. Every other open session on this computer
goes on with its work item. Nobody pauses, reloads or starts a session.

**The idea in one rule: every session uses the build that the project is pinned to.** A session's
Drillmaster connection becomes a thin bridge. It starts the pinned build's own connection program
from the plugin folder on this computer, and passes everything to it. When the pin moves, the bridge
changes to the new build between two calls.

The rule of round 34 (D6) does not change: a server works only when the pin is its own version. The
session comes to the right build, not the other way around.

## Questions and Owner's answers

Owner approved this plan, with the recommended answer to each question.

- 🟩 **Q1. A new plugin is on the computer, but nobody typed the command yet. What does a new session
  do?** Today it replaces the running server and refuses all work, also for the other sessions.
  - **Answer:** it works on the pinned (old) build, and says one time that a newer version waits.
    So a plugin update that comes from elsewhere stops nobody.
  - This changes the effect of round 34's Q1 ("no work until Owner types the command"). The new build
    still does no work before the command. But the session does, with the old build.
- 🟩 **Q2. Another computer still has the old plugin. May the same command fix it?** Today Owner updates
  the plugin there by hand.
  - **Answer:** yes. Owner types `/drillmaster:upgrade` there too. It gets the new plugin, and the
    sessions there go on. Until then that computer is locked out, as now (round 34, D5).
- 🟩 **Q3. The move from 0.31.0 to this release.** Sessions that are open on 0.31.0 have no bridge, so
  they need a new session, one last time. The upgrades after it do not.
  - **Answer:** accepted. The README says so. We found no safe way around it.

## Facts

**We ran these** on Windows 11, in a scratch folder with its own Claude config, plugin installs and
Drillmaster home. The sessions were real Claude Code sessions in the streaming mode that the desktop
app uses, with a scripted stand-in for the model. Claude Code was 2.1.355, and 2.1.354 (the build
inside the desktop app) where it says "desktop build". We did not test inside the desktop app itself.

| Test | Result |
|---|---|
| Update the plugin while a server and a session run on the old version | Works. The old folder stays, and the old processes run on. 1 to 2 seconds, from a local marketplace |
| `claude plugin update` without `marketplace update` before it | Says "already at the latest version", but it is not |
| Update from a worktree that has an install of its own (#7) | Still wrong: "already at the latest version", and the worktree's install stays old. From the main folder it is correct |
| Update from a worktree with no install of its own | Updates the main folder's install |
| `/reload-plugins`, also with `--force` | Loads the new commands and hooks. The Drillmaster connection stays on the old version, and the upgrade says "Nothing to move". This is what Owner saw |
| End the connection, so that Claude Code starts it again | It starts again from the **old** version, also after a reload |
| A prototype of the bridge, two open sessions, one upgrade (also on the desktop build) | Works. Session A upgraded in place in 4 seconds. Session B made its next call on the new version, with nothing typed. No round 34 rule changed |
| The tool list after the change | Claude Code asks for the new list, but the model still got the old descriptions |
| A hook while no server runs | The event is lost, without a message. With an idle server, the gap was 0.2 seconds. With a gate review that runs, it is as long as that review |
| `/clear` and `/compact` in a session | `/clear` gives the session a new id, but its connection keeps the old one. Both run the start hook again |
| `CLAUDE_CODE_EXECPATH` in the connection's environment | Not there. `claude` must be found on the PATH |

**We only read these:**

- In a terminal, `/reload-plugins` also replaces the connection (Claude Code docs). The bridge does not
  need it.
- Claude Code deletes an old plugin folder 14 days or more after the update, and not while a session
  uses it (docs).
- A server that is asked to stop finishes the calls that run. If that takes more than 10 seconds, the
  new server starts beside it. What the old one still stores is seen by the new one (`ProjectLog`
  reads again when the file changed).
- The upgrade looks at the latest prompt of the whole project (`movePin`), so a prompt in another
  session makes it refuse.
- The pin is in no local file. It is in the memory of the server and in the clone, and the clone can
  still show the old pin after a push.
- `drillmaster upgrade`, the terminal command of today, already has the safe order: check, stop the
  server and wait until it ended, push the pin (`upgradeProject`).

## Decisions

### The bridge

- 🟩 **D1. The connection of a session is a bridge.** `cli.js mcp` starts the MCP program of the pinned
  build as a child process, and passes the messages both ways.
  - The builds are in folders side by side: `<plugin cache>/<version>/`. The bridge takes the folder
    whose name is the pin. The pin must be a plain version number, and the folder must hold that
    version of the Drillmaster plugin.
  - The program of today, without the bridge, stays available for the child. The builds before this
    release (0.31.0) have only that program, and work as a child too.
  - The bridge itself answers `drillmaster_upgrade`, and puts its own entry for it in the tool list. An
    old child has an entry that names the old version.
  - The bridge knows as little as possible: MCP messages, the pin, the folders and the upgrade. An old
    bridge must carry every later build, so a test holds its small contract with the child.
  - No such folder (another computer, a `--plugin-dir` session): as today. The session uses its own
    build, and is refused if the pin is a different version.
- 🟩 **D2. The pin gets a small local file,** `pin.json` in the project's folder of the Drillmaster home.
  Every read of the pin from the repository writes it, the read before a server start included
  (`pinnedVersion`), and so do the upgrade and setup. It is replaced as a whole, and never read half.
  - It never goes back to a lower version, as the pin does not. So a slow read cannot undo a newer one.
  - If a build refuses to start because the pin is newer, the bridge and the start hook read the file
    again and choose the build again, one time.
  - If no server runs at the start of a session, the bridge and the start hook first read the pin from the
    repository with their own build. 0.31.0 does not write the file, so without this an old file could
    lock a computer out.
  - The bridge reads it before each tool call. It never waits for the network there.
  - No file yet (a new computer, or only 0.31.0 ran): one read from the repository at the session's
    start, as today. Offline with no clone: its own build.
  - A folder without `.drillmaster`, and a repository without a pin: its own build. After a setup in
    the same session, the file is there and the rule applies.
- 🟩 **D3. The change is between two calls, and loses none.**
  - The new child gets the same start messages as the old one. The old child ends only when it has
    answered all its calls. Calls of subagents can run at the same time.
  - If the new child does not start, the session says why, and the next call tries again.
  - A call that did not reach a server is not lost. The child knows this (the connection was refused),
    and answers the bridge "not sent". The bridge waits for the upgrade, changes the child if the pin
    moved, and sends the call one time more. A call that a server may have received is never sent again.
  - A child of 0.31.0 cannot say "not sent". There the call fails with a message, and Agent repeats it.
    The bridge holds calls during an upgrade (D6), so this is only possible in the moment it starts.
- 🟩 **D4. A session is told one time that it changed.** The first answer after the change says to Agent:
  the version, that work goes on, and that the tool descriptions it has can be older. It asks Agent to
  tell Owner one line: "Drillmaster is now 0.33.0 in this session. `/reload-plugins` also loads its new
  commands; work does not need it."
  - If a later version changes the form of a call, an old form gets an answer with the new form, as
    `refusalOfOldCall` does today. This becomes a rule in `CLAUDE.md`.

### The upgrade command

- 🟩 **D5. Owner's command counts in the session where Owner typed it.** The hooks note it, so it needs no
  server. This also works on a computer where no server can run (D10).
  - The prompt hook sees `/drillmaster:upgrade` as the first word, and writes a note: this session, this
    time. It holds no text of Owner. Owner's next prompt in that session deletes it.
  - The hook before the tool call adds the id of the call to the note of its own session. The bridge
    accepts only a call whose id is in a note. So `/clear` and other sessions do no harm. A call of a
    subagent gets no id in the note.
  - One command is one upgrade. The note goes away when the upgrade is done or there was nothing to move.
    It stays after a failure, so that a new try works.
  - Claude Code does not document the id of the call. If it is missing, the answer says so and gives the
    command for a terminal.
  - Messages that a program put in the session are not Owner's words, and leave the note as it is: a
    system reminder, a task notification, a message of another session. Their exact forms are recorded
    from real sessions first. An unknown form counts as Owner's prompt, so it can only refuse.
  - A program message is never the command, also if it contains it.
- 🟩 **D6. `/drillmaster:upgrade` does all of it.** The bridge does these steps, and says what it did:
  1. Check the note of D5. Nothing is downloaded before this.
  2. Get the plugin: `claude plugin marketplace update`, then `claude plugin update`, in the project's
     folder and with the scope of its install. The program is `DRILLMASTER_CLAUDE` or `claude`.
  3. Read the newest version from the updated marketplace, and look on the disk for its folder. It
     never trusts the text "already at the latest version" (#7).
  4. Run the `upgrade` of that build. It checks that it can read the project's log, as `movePin` does
     today. Then: mark the project as upgrading, stop the server, wait until it ended, push the pin,
     write `pin.json`, remove the mark. The running calls finish first, a gate review too.
  5. Start the new server, check that it is the new version, and change this session's child.
  - While the mark is there, no build from this release on starts a server. The bridge of each session
    holds the calls, and sends them to the new version after it. This protects a 0.31.0 child too.
  - Only one upgrade can make the mark. It names its process and its start time. It does not count when
    that process is gone, or after 10 minutes.
  - The wait is as long as the longest call that runs, and at most 5 minutes. (Tested: Claude Code let a call wait 330 seconds, and took its answer.) After that nothing moves,
    and the next call starts a server of the old version, as after a stop today.
  - A session that starts or is compacted during an upgrade waits at most 20 seconds. Then its hook
    stores the event (D8) and says that an upgrade runs, and what to call after it.
  - An open session of 0.31.0 does not know the mark, and can start an old server during the wait. The
    upgrade stops that one too, until none is left, and only then moves the pin. After the move, the old
    build refuses to start. Today `upgradeProject` gives up here, and a test asserts that ("moves no pin
    when another server took the project over while it waited"). We change both on purpose, and the
    message that asks for "no Claude Code session open".
  - A step that fails before the pin moves leaves all sessions on the old version. After the move, the
    next call starts the new server. The answer names the step and what to do. To type the command
    again is always safe. Two upgrades at the same time: the second waits, and finds it done.
  - `claude` not found: the answer gives the commands for a terminal.
  - A `--plugin-dir` session downloads nothing. It moves the pin to its own version, as today.
  - Another major version: as today, only from a terminal.
- 🟩 **D7. "Nothing to move" is said only when it is true:** the pin is the newest version of the
  marketplace, and this session uses it. The answer names both. If the marketplace could not be
  reached, it says that too.

### Hooks and servers

- 🟩 **D8. A hook event is never lost in the gap.** The gap can be as long as a gate review, so a short
  retry is not enough. When a hook finds no server, it writes the event with its time to a folder of the
  project in the Drillmaster home.
  - Only when the connection was refused. After a timeout the server may have the event already.
  - The server stores these events, in order, at its start and before each hook and each tool call. So
    one that is written late is not left behind.
  - The id of a stored event comes from the name of the file and the type of the event, and a known id is
    skipped. A hook makes at most one event of each type. So a stop in the middle stores nothing two
    times, and leaves nothing out.
  - The hook uses its own build for these files, for the note and for the mark, and the pinned build only
    to start a server. Each file has a format number. A server leaves a file that it does not know, and
    says so.
  - A pinned server of 0.31.0 does not know the folder. Its events wait there, and are stored after the
    upgrade.
  - Secrets are removed before the file is written, with the same function as in the server. The file is
    deleted when it is stored.
- 🟩 **D9. An older or newer plugin never replaces the server of the pin** (Q1). The hooks and the bridge
  use the build of the pin, also when an old session is resumed or compacted after an upgrade.
  - If the pinned build is not on this computer, it is as today: a newer plugin starts its own server,
    which takes no work until the upgrade.
- 🟩 **D10. The fence for other computers stays** (round 34, D5). A computer without the pinned build
  neither writes to the repository nor imports. The refusal says: type `/drillmaster:upgrade` here (Q2).
  - If a still newer version is available at that moment, the command moves the project to it. The
    answer says that the first computer must then type the command too.

### Texts

- 🟩 **D11.** The README section "Upgrading" becomes: type the command; type it on each other computer. It
  names the last step for 0.31.0 (Q3). The `upgrade` skill, the notices of `pins.ts` and the tool's
  description say the same. The terminal commands stay as the way out when `claude` is not found.

## Not in this round

- An upgrade without Owner's command.
- Another major version. It stays as it is today.
- The update of a worktree's own old install (#7). The bridge makes it harmless.

## Tests, written first

- 🟩 **T1. Bridge.** With two builds in a scratch cache: the child is the pinned build; a pin that moves
  changes it before the next call, also when an import of another computer's move brought it; calls
  that run are all answered; the start messages are given again; the tool list is announced; a child
  that cannot start is said, and the next call works. (D1, D3)
- 🟩 **T2. Contract.** The bridge of the committed bundle carries a build of 0.31.0 and a made-up later
  build. A pin such as `../x`, and a folder with another version inside, are refused. The files that the
  hooks of 0.32.0 write (note, event, mark) are kept as fixtures, and each later build reads them.
  (D1, D5, D6, D8)
- 🟩 **T3. The local pin.** No file, no clone, offline, no `.drillmaster`, setup in the session, a
  publish that fails after the pin moved, and a slow read that ends after the move. Also: the file is
  old, another computer moved the pin, and the new plugin was installed by hand: the session works,
  also when the old build is 0.31.0. (D2)
- 🟩 **T4. Owner's words.** The command counts when another session has a newer prompt, when a system
  reminder follows it, after `/clear`, and with no server. It does not count when Owner said something
  else after it in the same session, when only another session typed it, when a message of another
  session contains it, for the call of a subagent, or a second time after an upgrade that is done. (D5)
- 🟩 **T5. Upgrade.** With a stand-in for `claude`: all of D6, each step that fails, a wrong "already at the
  latest version", no `claude`, `--plugin-dir`, a crash that leaves the mark, two upgrades at one time,
  a call that waits more than 5 minutes, a session that starts during the upgrade, and the command typed
  again. No download without Owner's command. (D6, D7)
- 🟩 **T6. Three sessions.** B has a gate review that runs, and C makes a call while the server stops. A
  upgrades. B's review is stored, C's call runs on the new version, B's next hand-in works with the
  same token, and no event is missing or double. Again with an open 0.31.0 session as C, which
  starts an old server during the wait: the upgrade still completes. (D3, D6)
- 🟩 **T7. Gap.** Hooks that fire while no server runs are stored one time, in order, with their own time.
  Also: a file that is written after the server started, a stop halfway in the first
  prompt of a new session, and a secret in a prompt. (D8)
- 🟩 **T8. The pinned build.** A new session on a newer plugin works on the pinned build, and does not
  replace its server. An old session that is resumed or compacted after an upgrade gets the normal
  brief. Without the pinned build it is refused as today. (D9)
- 🟩 **T9. Fence.** The tests of round 34 for other computers pass. On the second computer, with no server
  running, the command lets it work again. (D10)

## Build order

1. 🟩 Hook events in the gap: D8 with T7.
2. 🟩 The local pin, the bridge and the rule of the pinned build: D1 to D4, D9 with T1, T2, T3, T8.
3. 🟩 Owner's note, and the full command: D5, D6, D7, D10 with T4, T5, T6, T9.
4. 🟩 A sandbox that can show an upgrade. `sandbox.mjs` starts Claude with `--plugin-dir`, and there D6
   downloads nothing. The new option makes a sandbox with its own Claude config, a local marketplace and
   two versions, as in our experiment.
5. 🟩 Texts (D11), version 0.32.0, the bundle, and a draft PR that closes #105.
6. 🟩 What the code review found, each with a test where one can show it:
   - The bridge reads a message up to its line feed only. A text with U+2028 lost its call before.
   - A session that opens during an upgrade gets its tool list at once.
   - A waiting hook event that cannot be stored holds nothing else up. It is kept, and named at session start.
   - A second upgrade at the same time finds the first one done, and leaves the new server alone.
   - On Windows the upgrade never runs a `claude.exe` that a project folder brings.
   - It finds the plugin through a linked folder, and updates an install of a repository from that repository.
   - A cancelled call that waits is not made. A build that does not answer in 30 seconds is given up, and
     at a session's start (after 10 seconds, see 7) the bridge's own build opens the session instead.
   - A session start that takes too long keeps its event and says so, before Claude Code ends the hook.
7. 🟩 What the second code review found, each with a test:
   - At a session's start the pinned build has 10 seconds, not 30: Claude Code itself gives up after 30, and
     the bridge's own build must open the session before that.
   - A build that is given up is also ended, 5 seconds later, as one that hangs never sees that its input closed.
   - The bridge's own build, when it stands in for the pinned one, lists its tools without a server. It never
     replaces the server that the other sessions use.
   - When Owner cancels the upgrade call, the next answer still tells that the version changed.
   - A waiting hook event whose file cannot be removed yet is not read again by the same server: later work
     could make it say something wrong.
   - An old lock file that cannot be removed stops the upgrade after 10 seconds, with the file's name.
   - An upgrade reads the pin again also when another one moved it to a different version.
   Not changed: three upgrades at the same moment, with an old lock file, can take each other's lock.

## Verification

- 🟩 **V1.** `npm run typecheck`, `npm test`, `npm run bundle`, and the viewer tests if it changed. CI is
  green.
- 🟩 **V2.** The two-session test of "Facts" again, with the real build and Claude Code: 0.32.0 to a
  made-up 0.33.0, with a gate review that runs in the second session and a third session that works. Then
  compact the second session. Done with three real sessions: the review's verdict was stored, the waiting
  call ran on the new version, and no event was missing or double.
- 🟩 **V3.** The step from the real 0.31.0 to this release: what an open 0.31.0 session says, and that a new
  session goes on with its work item. Done with the real 0.31.0 build, in the tests: its first call after
  the move says "fetch failed", the next one that the pin is newer.
- 🟩 **V4.** A sandbox and a short guide for Owner: an upgrade from an older build with a second session
  open and working, in a terminal. The PR stays a draft until Owner has tested it.
  Done: Owner upgraded in one session while the other started its work item. That call waited, and ran on
  the new version.
- 🟥 **V5.** The same inside the desktop app, also before the PR is ready: the issue asks for it, and we have
  not tested there. It needs a real plugin install, so Owner decides when and where.
