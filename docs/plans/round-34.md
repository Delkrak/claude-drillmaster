# Round 34: one mechanism for upgrades, so features need no rules for mixed plugin versions (issue #96)

This plan is written in ASD-STE100 (Simplified Technical English). Code names, event names and
field names stay as they are in the code.

Legend: 🟥 not built, already in a version of the plan Owner has seen; 🟧 not built, new or
changed since the version Owner last saw; 🟩 built.

## Summary

Three rules replace the special rules that each plan had to make:

1. **Old data gets a current form, or it becomes deprecated.** This occurs in one place, when the
   log is read. A deprecated record changes nothing, but its information can be found. All other
   code sees only current forms. The stored logs do not change.
2. **The pin is a fence.** After the pin moves, an older plugin cannot read or write the
   Drillmaster repository. Before the pin moves, a newer plugin does no work in the project.
3. **What an older plugin wrote late is old data.** It stays on its machine until the plugin there
   is updated. Then rule 1 applies to it. Until the update, Drillmaster does not work there.

A plan for a new feature then says: "The upgrade transition handles old data and old plugins." The
feature is built for the current form only. It converts old data only where the conversion is
simple and useful. All other old data becomes deprecated.

## Questions and Owner's answers

- 🟥 **Q1. Question:** Does a newer plugin work in a project before the pin moves?
  **Answer:** No. Work is refused until Owner types `/drillmaster:upgrade`. (D6)
- 🟥 **Q2. Question:** What do we do with the old rules of 0.29.0 (round 33)?
  **Answer:** All old data goes into a deprecated class where possible, so new functions are easy to
  build. Backward compatibility of all features is not a priority. The information must be
  retrievable in most cases. (D2, D4)
- 🟥 **Q3. Question:** For how long does Drillmaster read old data?
  **Answer that follows from Q2 (Owner to confirm):** There is no period. Old information stays
  retrievable, because each old record can become deprecated. Old behavior has no support: this
  round removes the legacy folder. A later release can delete any conversion. Its events then
  become deprecated. (D4)
- 🟥 **Q4. Question (for #94):** What happens to a staged change that still waits when Owner upgrades to
  the release of #94? It names rules by number.
  **Answer:** Drop it. It becomes deprecated: it has no effect, and its text stays retrievable. Agent
  can stage it again with Owner. (D2)

## Ideas that we compared

| Idea | Result |
|---|---|
| **Convert when reading** (chosen) | Nothing converted is stored. So an upgrade cannot stop with half the data converted, and the logs stay as written. Late old events use the same path. Cost: the conversion files stay in the code. |
| Convert one time at the upgrade, and store the result | New code still needs the conversion for late events from other machines. It must also rewrite the files of other writers and the branches of open work items, and keep a copy of the old logs. More code, more risk. |
| Store the state at the upgrade, and start from it | The state becomes a stored form that needs conversions too. The pages, the measures and `query_logs` read events, not only the state. |
| Make sure that all work stopped before the pin moves | Drillmaster cannot see a machine that is offline. With the fence, it does not need to. |

## Background

These facts come from the code of 0.29.0. We read the code. We did not run it.

- A plugin refuses to start a server for a pin that is newer than itself (`cannotServeReason`).
- A server that already runs keeps the pin in memory until its next import (each 5 minutes). Until
  then, it can still publish after another machine moved the pin.
- Each publish and each import reads `layout` from the pin file after its fetch. A server refuses a
  layout that is newer than it knows (`refuseNewer`). Plugins that are already released do this too.
- `legacyMigrateEvent` converts events when they enter memory. `publish` writes the events from
  memory. So a publish can write converted events into the repository.
- We ran a test in a scratch copy: two recorded old logs (324 and 826 events), read with the rules
  of today, without the old behavior. No event was ignored. All workflow versions and all delivered
  items were the same, except small details of one item that an old update moved. Without the old
  inputs, eight items lost their labels. Both logs have no open item, so T1 must test open items.

## Decisions

### Old data

- 🟩 **D1. Each event is converted when it enters memory.** `ProjectLog` does this at one place, for a
  load, an import and an append, as it does today with `legacyMigrateEvent`.
  - The fold, the pages, `query_logs`, the measures and the viewer get only converted events.
  - A conversion gets the event and the workflow versions of the log. It does not get the state. So
    each machine gets the same result.
  - It gets each workflow version as it was before this conversion and after it. A conversion can
    change the name of a rule: the old name is found in the first, and the GUID is the same in both.
  - The conversion of a workflow version also gets the converted version before it in the order of the
    fold, as `migrateWorkflow` does today, because GUIDs that are missing come from there.
  - When a workflow version arrives, the log is folded again in full, as today. At that moment, all
    events of older versions, the later workflow versions included, are converted again.
- 🟩 **D2. The deprecated class.** One new event type, `deprecated`, holds each old event that has no
  current form.
  - It has the `id`, `at`, `writer`, session and work item of the event, its old type (`was`), and
    the complete event as it was written (`written`).
  - The fold ignores it, except for a deprecated staging event (next line). The readers that take all
    events of a work item leave it out: the timeline, the measures prompt, `eventsOfWorkItem` and the
    working time.
  - A deprecated staging event keeps its place in the chain of staging events, by its written `base`:
    - If its `base` is the latest staging event, it becomes the latest one. The staged change is
      dropped, Owner's earlier words count as used, and its hand-in number counts. Without this, an
      old "yes" could stage a new change. `workflow_stage show` says that a part was dropped.
    - If not, it has no effect, as today for an event that is late.
  - `query_logs` gets the kind `deprecated`. Agent can find these records by work item, time, old
    type and text. Today, `query_logs` cannot show many old records. It can now. Token hashes, raw
    hook payloads, writers and transcript paths stay out of the answer, as for all records.
  - Drillmaster never stores a `deprecated` event. It exists only in memory.
- 🟩 **D3. The conversions are in `server/src/core/deprecated/`, one small file for each release that
  needs one.** This folder replaces `server/src/core/legacy/`.
  - For each event that an older version wrote, there are three results: it stays the same (most
    events), it gets a current form, or it becomes `deprecated`.
  - The `drillmaster_version` of the event selects its conversions, not the shape of its data. An
    event without a version is from the oldest release. But each conversion must also accept data that
    is already in the new form, because 0.29.0 and older could publish events that were converted.
  - An event from 0.28.0 goes through the conversion of 0.29.0, then of 0.30.0.
  - A conversion that fails, and an unknown event type, give `deprecated`. So one bad old event
    cannot make a project unreadable.
  - A workflow document never becomes `deprecated`, because work items need it. It is converted part by
    part. A part that cannot be converted is left out, and Owner sees a problem that names it.
- 🟩 **D4. The legacy folder and the old behavior are removed.**
  - An old event that stays gets the rules of today. `state.ts` does not ask which version wrote an
    event: `legacyEvent` and its 11 uses are removed.
  - Converted, because it is simple:
    - post mortems in text form;
    - Drillmaster's own post mortems (before 0.24) become `measures_judged`. Without this,
      Drillmaster would judge each old work item again, with model calls;
    - staged changes with `update` or `open_items` (the setting is dropped);
    - old conditions (0.14 and earlier) in a workflow, for example `kind == 'bug'`, become label
      conditions. The current workflow of a project can still have them. This code exists, and moves
      to the new folder.
  - Stays as it is: an old `retrospective_ran` without a summary. It sets when the next retrospective
    is due.
  - Deprecated: `metric_recorded`, `input_set`, `late_measures_judged`, `retrospective_planned`,
    `plan_decided`, `owner_decided`, `complaints_grouped`, `owner_inputs_judged`, `friction_placed`,
    and a staging event with an operation in another old form (`upgradeLegacyOp` is removed). The fold
    cases for them are removed.
  - The refusal of a new call with `update` or `open_items` moves next to the other refusals of old
    calls.
  - **What Owner loses.** Items from before 0.15 have no labels from their inputs. An open item from
    before 0.29.0 can be at a different step: Owner can use a goto. A question that waited for Owner
    before 0.29.0 can be asked again. A hand-in that waited before 0.29.0 is judged by the gate that
    it was handed in for. A staged change that still waits from before labels (0.15) is dropped.
- 🟩 **D10. The logs stay as they were written.** `ProjectLog` keeps the written event next to the
  converted event. `publish` gets the written events, and the state from the log. Today it writes and
  folds the events from memory. The file and the sort key of an event come from the written event.

### Old plugins

- 🟩 **D5. The pin is a fence.** After each fetch, a server compares the pin with its own version. If
  the pin is newer, it does not publish, import or push a workflow. The message says: update the
  plugin.
  - One check after each fetch replaces the separate checks of today. It uses the pin file that was
    just fetched, not the pin in memory. If the pin is not the server's own version, the server writes
    nothing to the repository, except the upgrade itself. Only after this check can `layout` be raised.
  - Each import and the first load put the pin that they read in memory, so D6 applies immediately,
    and a tool call never waits for a fetch. Today an import only deletes the pin from memory.
  - A gate review that runs when the pin moves still stores its result on its machine.
  - 0.29.0 and older do not have this check, but they check `layout`. So this release changes
    `layout` from 2 to 3 (`LAYOUT` and `FIRST_VERSION_OF_LAYOUT`). This is necessary one time only.
  - Events that are stored on that machine wait there. After the plugin update, they are published
    and converted.
  - One publish that fetched before the pin moved can still arrive. Its events are old events, and
    are converted.
- 🟩 **D6. A server works only when the pin is its own version** (Q1).
  - For a different pin, only these calls work: `workflow_get`, `workflow_find`, `work_item_find`,
    `query_logs`, the viewer and the upgrade. All other calls are refused, `work_item_status` and
    `workflow_stage` included, because they can store decisions. The refusal tells what to do:
    type `/drillmaster:upgrade`, or update the plugin.
  - `bringUpToDate` and the measures judge write nothing.
  - The hooks still store traces, tokens and sessions: the upgrade needs Owner's typed command.
    A release may only add fields to these events, because an older plugin on the same machine can
    still read them. A test checks which event types the server can write before the pin moves.
  - The texts of the hooks (session start and prompt reminder) say the same as the refusal. They do not
    tell Agent to start work.
  - Offline, the pin from the last fetch applies. A project without a repository has no pin, and is
    never refused.
- 🟩 **D7. The upgrade is one commit.** `pushPin` writes the new pin and `layout` together.
  - The pin never moves back. `pushPin` checks this again on the pin that it just fetched, in each
    attempt. Today it checks one time, before the attempts, so two upgrades at the same time can move
    the pin back.
  - Stopped before the push: the pin on the remote did not move. Owner types the command again.
  - Stopped after the push: the upgrade is done. The events that wait on the machine are
    published at the next publish, as today.
  - No converted data is stored, so no half conversion is possible.

### Texts

- 🟩 **D8. The README tells Owner how to upgrade safely.** The section "Upgrading" becomes:
  1. Update the plugin in the project folder, and in each worktree that has its own install.
  2. Start a new session there, and type `/drillmaster:upgrade`.
  3. Update the plugin on each other machine. Until then, that machine cannot use the repository.
     Events that are already stored there wait, and are published after the update. A new
     session there is refused until the update. A session that already runs still records on that
     machine.
  - Owner does not need to stop the work on other machines first. If two machines change the same
    work item, the rules of round 33 (D4) decide.
  - The upgrade needs a network connection. After a plugin update without one, no work is possible.
  - The `upgrade` skill and the pin notice say the same.
- 🟩 **D9. The rule for the next plans** goes into `CLAUDE.md` and the README of the folder: "The
  upgrade transition handles old data and old plugins. Build for the current form only. Old data
  that has no simple conversion becomes deprecated. The current workflow and open work items must
  continue to work. A trace, token or session event may only get new fields (D6). Only the
  conversions compare `drillmaster_version`."

## How #94 uses it

#94 adds one conversion file. Its plan (round 35, D16 to D20) decides what the file does. In short:

- Rules get names, and the `rules` list of a step moves into its instruction. Each gate checks the
  same rules as before.
- Each converted version gets a last stage, "migration (please delete)", that no work item does.
- A verdict, a self check and a measure that name a rule get its GUID.
- All old staging events become deprecated, also those of changes that were applied (Q4), because a
  conversion does not see the state. The workflow versions and their reasons stay.

An open work item stays on its step. Owner needs no migration step after `/drillmaster:upgrade`. The
next workflow change stores the workflow in the new form.

## Not in this round

- The work of #94.
- Old tool names and old measure names.
- An automatic plugin update.

## Tests

We write each test before the code that it checks.

- 🟩 **T1. Old logs load.** The recorded log of 0.28.2 and the older recorded run give the same
  workflow versions, delivered and abandoned items, times and measures as in 0.29.0, except what D4
  names. New cases: an open item that waits at a gate, and an open item that an old update moved.
  Each can continue to its delivery. Events that are added one by one, or imported in a different
  order, give the same state.
  - The results of 0.29.0 are saved as a fixture before the build.
  - No delivered item waits to be judged again, the same items are complete, and a retrospective is due
    at the same time.
  - The two logs are from 0.3.0 and 0.28.2. Small written cases cover each conversion between them.
- 🟩 **T2. Logs as written.** A load and a publish of an old log change no line of a repository file.
  No `deprecated` event is stored. The branches of the work items and their merges are the same.
- 🟩 **T3. The three results.** With two test conversions: an event stays, is converted by both, or
  becomes deprecated. A conversion that fails and an unknown type give `deprecated`, and the project
  loads. A workflow version that arrives late converts its events again.
  Data that is already in the new form stays correct. A workflow part that cannot be converted is
  left out, and the problem is shown.
- 🟩 **T9. Retrievable.** Each event of the old logs that became deprecated is found with
  `query_logs`, by work item and by a word from its text.
- 🟩 **T4. Late old events.** Machine A moves the pin. Machine B has the older version and hands in a
  gate offline. B updates its plugin. The hand-in arrives, and both machines have the same state.
- 🟩 **T5. Fence.** A running server with an old pin in memory: after the pin moves, it does not
  publish, import or push a workflow, and it refuses work. A tool call after an import does no fetch.
  (V3 tests the real 0.29.0.)
- 🟩 **T6. Before the pin moves.** Only the calls of D6 work, also when Owner's answer to a gate
  waits. Only the allowed event types are stored. After the upgrade, the refused call works. Offline,
  and without a repository.
- 🟩 **T7. Interrupted upgrade.** A stop before the push: the command again moves the pin. A stop
  after the push: the next server start publishes the events that wait. Two upgrades at
  the same time: the higher version stays.
- 🟩 **T8. A rehearsal of #94.** A test conversion on the recorded log changes the name of a rule, moves
  `rules` into the instruction, changes the name of a label, and adds a last stage that never applies.
  - No item moves, and no line of a repository file changes.
  - A verdict and a self check find their rule, also when its name changed. A label keeps its value.
  - A gate that waits at the upgrade is still judged. An item at the last real step can be delivered.
  - The added stage has the same GUIDs in each version and on each machine.
- 🟩 **T10. Dropped staged changes.** A test conversion makes all staging events deprecated. Nothing is
  staged after it. A "yes" that Owner said before the upgrade does not stage a new change, and a new
  "yes" does. The next hand-in gets a new number. The changes page and the version history are the
  same as before. Also: a chain in which one event is deprecated drops the staged change, and a late
  old staging event does not use up Owner's words.
- 🟩 **T11. Not shown.** A deprecated event on a work item is not in its timeline, its measures prompt or
  its working time, and `query_logs` shows no token hash of it.

## Build order

1. 🟩 The deprecated class, the conversions and the written events: D1, D2, D3, D10, with T2, T3,
   T9, T10 and T11. First, save the results of 0.29.0 for T1.
2. 🟩 Remove the legacy folder and the old behavior: D4, with T1 and T8.
3. 🟩 The fence and the upgrade: D5, D6, D7, with T4 to T7.
4. 🟩 Texts: D8 and D9.
5. 🟥 The next free minor version, the bundle, and the PR that closes #96.

## Verification

- 🟥 **V1.** `npm run typecheck`, `npm test`, the viewer tests if the viewer changed, and
  `npm run bundle` pass. CI is green.
- 🟥 **V2.** In a sandbox: a project made with the 0.29.0 plugin, with an open work item and a staged
  change. Update the plugin. A work item call is refused. Type `/drillmaster:upgrade`. Work continues
  at the same step, and the staged change applies. In a project with an old log, Agent finds a
  deprecated record.
- 🟧 **V3.** With the real 0.29.0 bundle (from git) in a second home, as on a second machine: its server
  runs when the pin moves. It writes nothing more to the repository, and a new session there says that
  the plugin must be updated. After the update, the events that waited are published.
- 🟥 **V4.** A sandbox and a short test guide for Owner.
