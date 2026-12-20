# Round 33: redo, goto and forced workflow upgrade for work items (issue #93)

Legend: 🟥 not built, already in a version of the plan Owner has seen; 🟧 not built, new or
changed since the version Owner last saw; 🟩 built.

## Summary: what changes for you

- 🟧 **Every open work item follows the newest workflow version**, as soon as it is in force. No
  step setting, change setting or agent decides it. An upgrade never sends work back: the item
  stays on its step.
- 🟧 **Agent is told** when the version changed under it, with its step as it is now, and which
  steps behind it are new or changed. A hand-in written for the old text is not judged by the new.
- 🟧 **New tool `work_item_redo`.** Agent queues steps the item must do before it can leave its
  step. Each is done with its current text and rules, and passes its own gate. The item's own
  stage and step stay as they are.
- 🟧 **New tool `work_item_goto`.** It moves the item to another step, back or forward, only on
  your own words.
- 🟧 **The viewer and the log show it**: the item's version, what is queued, by whom and why, what
  is left, and every goto with your words and the gates it passed over.
- 🟧 **Gone:** the step setting `update` and the change setting `open_items`.

## Questions for Owner

Q1 to Q3 are the three under "Proposed, waiting for Owner's yes" in the issue.

- 🟧 **Q1. May a workflow change name steps that open items must redo?** Drillmaster queues them on
  every open item already past them. Default: none.
  Recommended: yes. Without it, an open item past a new required step never does it, and nobody
  notices. You see the named steps when you approve the version. (D16)
- 🟧 **Q2. Does a redone step with an Owner gate go to you again?**
  Recommended: yes. The work changed since you approved it. (D10)
- 🟧 **Q3. Agent may add to the queue, but only you may take steps out?**
  Recommended: yes. Agent asks with `work_item_skip` on the queued step, and you decide, also when
  the step lets Agent or Drillmaster decide a normal skip. (D12)
- 🟧 **Q4. A hand-in or skip is waiting when the new version comes. What happens to it?**
  Recommended: it stays when its step asks for the same as before. When the step changed, it is
  withdrawn and Agent hands in again by the new text. This also holds for a gate that waits for
  you. (D5)
- 🟧 **Q5. The item's step was removed. Where does it go?** The issue says "the next step in order
  that still exists". When the new version puts a new step in the same place, that reading jumps
  past the replacement.
  Recommended: the item goes to whatever now stands in that place: the new step if there is one,
  else the next old one. In the same way, an item that is ready to deliver does a step added after
  its last one. (D4)
- 🟧 **Q6. After a goto back, are all steps from there done again?**
  Recommended: yes, with their gates, yours included. To repeat only some steps, use redo. (D14)
- 🟧 **Q7. How does a redo count?**
  Recommended: queueing is not a rejection and not friction. Hand-ins, time and cost of the redone
  step count as usual, on that step. If its gate rejects the work, that is a rejection. (D18)
- 🟧 **Q8. How exact must your words be for a goto?** Abandon wants the item named in full. For a
  goto, your words must show the target step: its number (as it was numbered when you said it), its
  name, or a yes to Agent's question that named it.
  Recommended: yes, this looser test. A goto is undone by another goto; an abandon is final. (D15)
- 🟧 **Q9. Two machines, one gate.** Machine A judges a hand-in at a step by the old text, while
  machine B has already moved the item to a new version in which that step changed. When the two
  logs meet, the verdict was given on text Agent no longer has.
  Recommended: the verdict still counts and moves the item on, and the changed step is queued for
  redo, by "workflow 26.0.0". Nothing is lost, and the new text is still checked. The alternative,
  that only the machine that holds the item may move it, leaves items on old versions when that
  machine is off. (D2)

## Background

Read in the code of 0.28.2, not run:

- An item changes version only in `moveOn` (`work.ts`), through `updateOnReaching` (`updates.ts`),
  when it reaches another step, or on `work_item_resume`. `applyStaged` (`app.ts`) moves no item.
- `updateOnReaching` keeps the passed steps that are unchanged and resumes at the first other one,
  which can be behind the item. `stepUnchanged` compares the step, its stage's name and purpose, and
  the whole policies its rules belong to, so a new rule in a policy changes every step using it.
- A Drillmaster gate is judged outside the project lock. `judgeDrillmasterGate` reads the workflow
  before the review, and then tests only the pending gate's stage and step number.
- `nextPosition` counts in numbers, and events carry `next` in numbers, without a GUID. Every event
  envelope carries `workflow_version`: the item's version when it was written. A number means a step
  only together with a version. No workflow operation moves a step, so the steps that two versions
  share always stand in the same order.
- The state keeps every workflow version (`state.versions`), so a fold can read any of them.
- An item's events come from the machine that works on it. Another machine's events arrive by
  import, later, and take their place by time. Two machines can both work on one item.
- The abandon flow (#44) already reads Owner's words for one call: `itemAbandonQuestion`,
  `readOwnerWords`, and a window that marks what was said in sessions on the item.
- PR #82 (0.28.2) is merged, and this branch starts on it. PR #95 (round 32) changes CI only.

## Decisions

Sub-bullets are part of the item they sit under, and carry its square.

### Forced upgrade

- 🟧 **D1. One function brings items up to date**, `bringUpToDate`, inside the project lock. For
  each item that is not delivered or abandoned and is on an older version than the latest, it stores
  one `work_item_updated`. It runs:
  - right after `workflow_changed`, in the same lock as `applyStaged`;
  - after a load and after an import that brought events;
  - before any work item call is handled, and before a session's start brief.
  - A stopped item moves too. `moveOn` and `resumeWorkItem` no longer update anything themselves.
  - Every machine may move every item. D2 makes that safe.
- 🟧 **D2. Two machines can't place one item in two places.** The fold, not the writer, has the last
  word on where an item stands.
  - A pure function, `placeItem(item, from version, to version, labels)`, works out the item's new
    step, `kept`, `done`, what happens to its waiting work (D5), the steps queued for redo (D16),
    and the steps after it whose `if` is false, which it passes as skipped by condition. A label
    that is not reported stops that walk: the item waits at that step (D4).
  - `bringUpToDate` calls it to write `work_item_updated` and to tell Agent. The fold of that event
    calls it again, on the item as the fold has it: its own version (which can differ from the
    event's `from_version`), its position, its passed and skipped lists, its labels and its waiting
    work. The event's fields are a record of what the writer told Agent; the fold's result is what
    counts. Both are the same unless another machine's events came between.
  - An update to a version that is not newer than the item's is ignored by the fold.
  - Every event that carries a step (`gate_verdict.next` and `back_to`, `step_skip_decided.next`,
    `input_set` going back, `work_item_goto`, `redo_queued`) is read in its envelope's
    `workflow_version` and followed by GUID into the item's version. From now on such events also
    carry the step's GUID. A step that is gone is placed by D4. An event without an envelope version
    is read in the item's version, as today.
  - **Stale moves.** A move from another machine is used only when the item still stands where the
    move was made. A verdict or skip decision is used only when the hand-in it judges
    (`submitted_event`) still waits. A condition skip, an `input_set` that goes back and a goto are
    used only when their step GUID is the item's step. Otherwise the event is recorded and moves
    nothing.
  - **Q9, the one exception.** When the fold withdraws waiting work it records why:
    `withdrawn: {event, by: 'update' | 'redo' | 'goto' | 'hand_in'}`. A judgement on work withdrawn
    by an update still counts: it moves the item as it says, and when that leaves the item past the
    judged step, the step is queued for redo, by the first version after the judgement's in which
    the step no longer asks the same. A rejection, a
    `back_to` and a step the new version removed queue nothing. Work withdrawn in any other way (a
    goto, a redo, a newer hand-in) is never moved by a late judgement, so Owner's goto is never
    undone.
  - Q9 applies only while the item's own step is still the judged step and no newer hand-in or
    skip at that step waits or was judged. Then the newer work, made by the new text, is the one
    that counts, and the late judgement is recorded and moves nothing. So Q9 never moves an item
    back. A Q9 move may leave the step while the queue has steps; D11 then holds at the new step.
  - **Closed items.** In the fold, an update, a redo, a goto or a Q9 queueing on an item that is
    delivered or abandoned is recorded and changes nothing. A delivery or abandon always counts in
    the fold, also when another machine's queue or new step came first; the item page shows what
    was left open.
  - **A `next` from an older version.** When a verdict or skip is accepted and its envelope version is
    not the item's, the fold works out `next` itself: the next applying step after the judged step's
    GUID in the item's version, by the same walk as `placeItem` (conditions included). So a step a
    new version put right after it is never jumped over. `back_to` keeps the GUID mapping.
  - Q9 is about the item's own step only. A late verdict on a redo head moves nothing, and the step
    stays queued.
  - **Stale queue entries.** The fold drops a queued GUID that is not behind the item's own step, or
    that a goto makes the item do again anyway; `placeItem` does the same with `redo_steps`. So a
    `redo_queued` from one machine and a goto back from another never leave the item waiting on a
    step ahead of it.
  - No GUID is added twice to the passed, skipped or condition-skipped lists, by any fold.
  - **Order.** The fold folds events by time, and two machines' clocks differ. As staging events
    already wait for the event they were made on (`inStagingOrder`, state.ts), an item event waits
    for the `workflow_changed` of its envelope's version, and a `work_item_updated` also for that of
    its `to_version`; the first version comes from `project_initialized`, which counts as well.
    Versions are compared with `toSemver`, as old envelopes may carry the older
    format. There are no cycles: a version is always made before the events written in it.
  - The incremental fold (`server/src/projectLog.ts`) keeps the same order: the event ids those
    waits name join its `bases`, as a staging base does today, and appending any `workflow_changed`
    forces a full fold, as it is rare and a wait may name a version not yet held. A test with the
    log's check mode on compares it with `replay`.
  - A version the log doesn't have (its `workflow_changed` never arrived): the fold ignores an update
    to it and reads a step event of it in the item's version.
  - **What is promised:** every machine folds the merged log to the same state. Where a Q9 case is
    in it, the order of the events by time decides whether the judged step is queued (update first)
    or kept as passed (verdict first). T5 gives each order its own expected result.
  - The event's own fields (its condition skips, `kept`, waiting work) are a record of what the
    writer told Agent. Pages and records read the state for where the item is and what it passed.
  - After `bringUpToDate`, the version the next events are written under (`known.items` in
  `server/src/app.ts`) is taken from the folded state, not from the event.
- 🟧 **D3. The item stays on its step**, found by GUID, with its new number. `kept` holds every
  passed or skipped step that still exists, changed or not. The upgrade is computed straight from
  the item's version to the latest, however many versions lie between.
  - The new `work_item_updated` carries: `forced: true` (it tells new events from old ones),
    `from_version`, `to_version`, `from_step_guid`, `resumes_at` with the step's GUID, `kept`,
    `done`, the steps skipped by condition, what happened to the waiting hand-in and skip (`kept`
    with the new number, or `withdrawn`), and the steps it queues for redo (D16).
  - Its fold sets what `placeItem` gives (D2). `owner_gates_for_drillmaster` is not added to; the
    GUIDs already there stay, and a redo or goto of such a step removes its GUID (D10).
  - An old `work_item_updated` (without `forced`) folds exactly as today.
- 🟧 **D4. When the step is gone** (Q5): take the nearest step before it, in the old version, that
  still exists; the item goes to the step right after that one in the new version. With none before
  it, the item goes to the first step.
  - An item past its last step: the same, from the last step of the old version that still exists.
    If nothing stands after it, the item stays ready to deliver.
  - The built-in step 0.1 (no stages yet): an item at it goes to the first step. An item past it
    stays ready to deliver.
  - A new version with no stages puts an item that is not finished at 0.1.
  - Steps whose `if` is false are skipped from there on, as on any move.
  - A needed label that is not reported never blocks the upgrade: the item waits for it at its step,
    as today, and Agent is told which label (`waiting_for_labels`).
- 🟧 **D5. A waiting hand-in or skip** (Q4). A step "asks the same" when its instruction, gate,
  report list, skip setting, and the text of its own rules are equal in both versions.
  - Same: the hand-in stays, under the step's new number.
  - Not the same, or gone: it is withdrawn. The `work_item_updated` event says so, and so does the
    answer Agent gets.
  - The folds of `gate_submitted` and `step_skip_requested` store their event id in `pending_gate`
    and `pending_skip`, and `gate_verdict` and `step_skip_decided` name the event they judge
    (`submitted_event`); old events without it fold as today. A judgement is used only when that
    event still waits: in
    `judgeDrillmasterGate` and `judgeSkip` after the review, in `decideOwnerQuestion` (questions.ts)
    and `decideSkip` for Owner's words, and in the folds of `gate_verdict` and `step_skip_decided`.
    Otherwise the answer is `superseded`, with the step as it is now. The one exception is Q9, in
    the fold only.
  - `next` and `back_to` (`readGateAnswer`) are worked out in the item's version at that moment, by
    GUID.
  - A yes Owner already said at the step still counts when Agent hands in again, as today. After a
    redo, a yes said at the own step before the redo no longer counts: the work changed (as Q2).
- 🟧 **D6. Agent is told, and never judged by text it hasn't seen.** The state keeps the version
  Agent was last told (`told_version`): set by a start, a resume, and the new event
  `work_item_update_told`, stored with the first tool answer that carries the notice.
  - The notice says: from and to version; the item's step in full; changes in that step; steps
    behind it that are new or changed, and that they are not done unless queued; what was withdrawn;
    and, for an item the session has finished, that its session is done.
  - `work_item_status` by token gives the notice and the step in full; it takes the lock when it
    stores `work_item_update_told`. So does `workflow_stage` apply, for the item its own session
    holds. The session's start brief shows the version and the queue.
  - A gate, skip, report, redo, goto or deliver call before Agent was told: its step numbers are read
    in the version Agent knows, and followed by GUID. When that step is still the one to do and asks
    the same, the call goes on and its answer carries the notice. Otherwise the call is refused once
    with the notice, and nothing else is stored.
  - A hook also says it early: the session's next prompt, or its next finished tool call, gets one
    line, "the workflow is now 26.0.0, call work_item_status". The line alone doesn't count as told,
    as a hook can be lost. It comes once per session and version. Calls of subagents don't get it:
    the payload names them by `agent_id` (checked in V3). Output on PostToolUse is new in
    `handleHook`; it stays within the 4 s timeout.
- 🟧 **D7. The settings go.** `update` on a step and `open_items` on a change are refused in new
  calls, with a text that says why, and leave the tool texts, the skills and the viewer.
  - Old workflow documents, versions and events still read. A staged change made before this release
    still applies: both settings are dropped, and the apply answer says they were.
  - `update` is left out of new versions and never makes a step count as changed.
  - The Changes page still shows `open_items` for old versions, as history.
  - `updateOnReaching`, `openItemsAnswer`, `goThroughSteps` and `levelBetween` are removed. Old
    `work_item_updated` events fold as they did.
  - Items still on old versions when the plugin is updated move at the first load or call (D1), with
    the rules above. Nothing is sent back.

### Redo

- 🟧 **D8. `work_item_redo({token, steps, why})`** queues steps. `steps` names steps or stages
  ("3.2", "stage 2"). It stores `redo_queued`: the steps by GUID with name and number, by whom
  (Agent, or a workflow version), why, and the step the item is at.
  - Only steps behind the item can be queued, also ones never done there, such as a step added by an
    upgrade. Its own step and later ones are refused: they come anyway.
  - A stage means all its steps behind the item. Steps whose `if` is false are left out and named.
  - A step already queued is not queued twice. A step redone before can be queued again; there is no
    limit, and the log shows how often.
  - The check of the session's stages (`refuseOutsideSessionStages`) goes by the item's own step,
    so a session that holds the item can redo a step of an earlier stage, and a queued step in a
    stage the session doesn't hold never blocks it.
  - A redo withdraws the waiting hand-in or skip of the working step only when the working step
    changes, which in practice means when the queue was empty. A head keeps its waiting work.
- 🟧 **D9. The queue is done at once, in the workflow's order.** The first step of the queue, by
  the workflow's order, is "the head". A step queued later that stands before the head waits until
  the head is done.
  - `item.stage` and `item.step` don't change. A new `redo` list holds the queue, and `redo_head`
    the GUID of the head, as it stays the head while a step before it is queued. One function,
    `workingStepOf`, says which step is worked on now: the head, else the item's own step.
  - Gates, skips, reports, traces, tool captures, time and tokens go by `workingStepOf`. Position,
    the list of items, `at` in `work_item_find` and the session's target stage go by the own step.
  - `positions` records the working step, with a `redo` flag. `positionAt` (state.ts, used by
  `tokenBooking.ts`) books by it; `lastStepOf` (`workingTime.ts`) skips redo positions; the item
  page's `wasAt` counts them.
  - The answer shows the redone step in full, then the next one, and last the item's own step again.
- 🟧 **D10. Each redone step passes its own gate**, with its current instruction and rules.
  - An Owner gate is Owner's again (Q2), also one that an old update had given to Drillmaster: the
    redo removes its GUID from `owner_gates_for_drillmaster`. Only words said after the step was
    queued count.
  - A rejected redo stays at that step. `back_to` is not offered, and is ignored if given.
  - The verdict and skip events carry `redo: true`, and their `next` is the item's own step. Their
    fold leaves the item's stage, step and `gates_done` alone. They carry the judged step's GUID and
    `submitted_event`; when accepted, the fold takes that GUID off the queue only if it is still
    queued (otherwise it records and does nothing), picks the next head, adds its GUID to the passed
    or skipped list only if it isn't there yet, and records the next working step in `positions`,
    with the `redo` flag. A rejection counts as any.
  - A redo gate is a publish moment (`isPublishMoment`), as any gate.
- 🟧 **D11. The item can't leave its step while the queue isn't empty.** Handing in or skipping its
  own step is refused, and so is delivery, naming what is left. An item that is ready to deliver can
  also get a redo.
- 🟧 **D12. Only Owner takes a step out** (Q3). `work_item_skip` on a queued step always waits for
  Owner, whatever the step's `skippable` says. Owner's words count from when the step was queued, in
  sessions on the item: a queued step's window starts at its `redo_queued` event, for skip and gate,
  also when it is not the head. A queued step that a new version removed leaves with the upgrade.
  - A queued step whose `if` became false, for example after `labels_reported`, leaves by its
    condition: wherever the working step is worked out inside the lock (as `judgeCurrentStep` does
    for the own step), a `step_skip_decided` by condition with `redo: true` is stored for it.
  - When the item's own step stops applying while the queue has steps, the item moves on as today;
    the queue stays, and D11 holds at the new step.
- 🟧 **D13. A step's instruction can require a redo**, such as "If Owner asks for a change, redo step
  3.2". The instruction stays plain text.
  - When an instruction mentions a redo, the step Agent gets also shows the `work_item_redo` call.
    The `work` skill and the reference for workflow operations say how to write it.
  - The Drillmaster gate's prompt lists what was redone since the item last reached this step, and
    tells the reviewer to reject when the instruction required a redo that was not done. Such a
    rejection names the missing steps (`missing_redo`) and needs no rule, as no rule may say it.
  - A self gate is checked by Agent alone, as every self gate. At an Owner gate, Owner sees the list
    of redone steps in what Owner decides on.

### Goto

- 🟧 **D14. `work_item_goto({token, step, why})`** moves the item to a step, on Owner's own words.
  - Back (Q6): the target and every step after it are to be done again. Their passes and skips are
    cleared, and an Owner gate among them is Owner's again (its GUID leaves
    `owner_gates_for_drillmaster`).
  - Forward: the steps in between count as passed over, not as passed or skipped. They can be queued
    for redo later.
  - The own step, and a step whose `if` is false, are refused. The waiting hand-in or skip of the
    working step is withdrawn.
  - **The queue:** steps that the goto makes the item do again anyway leave the queue. The others stay
    and are done first.
  - A target past the session's target stage is allowed: the session then stops there, as today.
- 🟧 **D15. Owner's permission** works as for an abandon. The call itself asks the question
  `item_goto`; nothing waits in the state. Its key is `item_goto <item> <target GUID> <event the
  window starts at>`, so words for one goto are never read for another.
  - Words count since the item reached its step (redo positions don't count), or since its last
    goto, in every session. They must
    show the target step (Q8): its number in the version in force when they were said, its name, or a
    yes to Agent's question that named it. The reader gets both the numbers and the name. Said in a
    session not on the item, they must also show the item (`showsItem`).
  - Words that moved the item once are spent. A renumbering by an upgrade does not restart the window.
  - The words are read outside the lock. Inside it, the call checks that the item is still on the same
    step and version and that the target still exists; otherwise it answers "the item changed, call
    again".
  - Without them the call is refused and says what to ask. With no reviewer on, it says so, as abandon
    does.
  - It stores `work_item_goto`: from, to (with GUIDs), steps passed over or to do again, what left
    the queue, why, Owner's words and their event.
  - `redo_queued` and `work_item_goto` join `ITEM_MOVES` (closing.ts) and the decisions of
    `work_item_find`. `work_item_update_told` joins neither.

### A workflow change that names steps to redo

- 🟧 **D16. `redo_steps` on a staged change** (Q1), optional: steps as they are numbered after that
  change. They are turned into GUIDs when the change is staged, so a later change or a rebase of the
  staged list does not move them; `checkEdit` refuses an edit that removes one.
  - A step that doesn't exist is refused.
  - What Owner approves shows them per change (`stagedPreview`, the review prompt, the Changes page,
    `records.ts`). Drillmaster's review names the open items that are past a new or changed step that
    no change names.
  - `workflow_changed` stores the GUIDs, and the state keeps them per version (`redoSteps`, as
    `goThrough` today), so `placeItem` in the fold can add them up. An item that moves over several
    versions gets the steps of all of them, once each: those behind it whose `if` isn't false. The
    queue entry says "workflow 26.0.0" as by whom, and the change as why. The `work_item_updated`
    event carries them.

### Log, viewer and measures

- 🟧 **D17. What can be seen.**
  - Events: `redo_queued`, `work_item_goto` and `work_item_update_told` sit with the item's events.
    `redo_queued` and `work_item_goto` are publish moments. `query_logs` gets the kinds
    `redo_queued` and `goto` (group `item`), and `redo` on verdicts and skips.
  - `work_item_status` and `work_item_find` show the version, the queue and the step being redone.
  - The item page shows the version next to the state. A band shows the queue: what, by whom, why,
    and what is left.
  - A step never done behind the item says why: "passed over by goto", or "added in 26.0.0". Today
    it would read as skipped by its condition.
  - The timeline shows the upgrade, the redo and the goto, the last with Owner's words.
- 🟧 **D18. Measures** (Q7). Nothing new is counted.
  - A redone gate's hand-ins and rejections count as any. Time and tokens go to the redone step.
  - The prompt that judges the measures says that a queued redo is planned work and a goto is Owner's
    permission, and that neither is an occurrence by itself.
  - The delivery's summary is the last accepted hand-in that is not a redo.
  - An item counts on the version it is delivered on, as today. With the forced upgrade that is
    always the newest, also when most of the work was done on an older one.
- 🟧 **D19. Steps are compared by GUID wherever an item's history can cross versions.** Today these
  compare numbers:
  - the pending test in `judgeDrillmasterGate`, and the label check through `labelsNeededEvent`;
  - the question key `questionKeyOf` for gates and skips, which gets the GUID. The keys of
    `ownerWordsJudged`, `ownerWordsUndecided` and `ownerComments` change with it: old
    `owner_words_judged` and `owner_commented` events are mapped to the new keys in the fold, through
    the item's version as the fold has it at that event (not the envelope, which carries the
    project's), so Owner's words are not read twice. `ITEM_QUESTION_KEY` in records.ts, which reads
    the step out of the key, reads the GUID and knows `item_goto`;
  - the traces `handInGate` captures, taken since the item last reached the step;
  - the stage purpose `buildGatePrompt` reads from `stages[stage-1]`;
  - the windows `questions.ts` builds for Owner's words, which get the step's GUID;
  - the assumptions an Owner rejection drops, `summaryOf`, the reports and traces of a step in
    `work_item_status`, and the gate calls on the item page (`workItemPage.ts`).
  - The gate prompt says when the item changed version, and that only the rules it lists count.
- 🟧 **D20. Texts.** The `work`, `stage-workflow-change`, `commit-workflow-changes` and `concept`
  skills, the README and the tool descriptions say all this. "When the workflow changes under you"
  in the `work` skill is written anew.

## Not in this round

References that survive renumbering and anything else of #94; moving several items with one call; a
goto to "ready to deliver"; reopening closed items (#49).

## Tests

Written before the code they check.

- 🟧 **T1. The real case.** An item at 2.3 on version 22, the workflow at 26, a rejected hand-in. The
  item is on 26 at once, at the same step, and the gate judges by 26.
- 🟧 **T2. Placement** (unit, `placeItem`): the step moved number, changed, was removed, was
  replaced, was the first or the last; a finished item with a step added at the end; 0.1; several
  versions at once; a false `if` and an unreported label at the new place. Nothing is ever sent back.
- 🟧 **T3. Waiting work**: a Drillmaster gate, an Owner gate and a skip, each with its step the same,
  changed, removed and renumbered, with the new version landing before and during the review; a gate
  and a skip decided by Owner's words in chat on a queued step and after an upgrade.
- 🟧 **T4. Telling Agent**: an old step number goes to the right step; a changed step is refused once
  and then accepted; the notice comes once; a restart in between changes nothing; the hook line on a
  prompt and on a finished tool call, and none for a subagent.
- 🟧 **T5. Two machines**: both machines upgrade one item, and each passes a step before the import,
  in both orders: each machine folds the merged log to the same state and nothing is undone; a goto
  on one machine against a verdict on the other, in both orders: the goto is never undone; a redo
  against a verdict; a redo against a goto back, in both orders; a redo verdict after the queue
  changed elsewhere; a late Q9 verdict after the item moved on, and while a newer hand-in waits;
  deliver on one machine against a redo or an upgrade on the other, in both orders; a kept hand-in
  judged on the old version with a step inserted after it; the incremental fold equals `replay`; a
  verdict written in the old version lands after the upgrade and moves the item, with the changed
  step queued for redo (Q9); a machine whose clock is behind writes an update that sorts before the
  version it moves to, with Owner's words around it still read in the right window; an import that
  changes the placement also changes the condition skips and the queue.
- 🟧 **T6. Old data**: the recorded full log folds to the same state as before, apart from the removed
  fields, also where an event's envelope version differs from the item's or is missing; workflows
  with `update`, and a staged change with `open_items`, still apply.
- 🟧 **T7. Redo**: each refusal in D8; the head and the order; own step and stage unchanged; a
  rejected redo with a `back_to`; an Owner gate asked again, with the old yes not counting, also one
  in `owner_gates_for_drillmaster`; an old yes at the own step after a redo; skipping a queued step
  that is not the head; own gate, skip and delivery refused; taking out by Owner and not
  by Agent; an upgrade while the queue has steps; a finished item; time and tokens on the redone step;
  a queued step whose `if` turns false; the own step's `if` turning false with a queue; a queued step
  in a stage the session doesn't hold.
- 🟧 **T8. A required redo**: the gate prompt lists what was redone, and a rejection with
  `missing_redo` and no rule reads.
- 🟧 **T9. Goto**: back, forward, with a queue, with a waiting hand-in; no words, words for another
  step, words in another session, words used twice, words with an old number after an upgrade, the
  item moved while the words were read, no reviewer.
- 🟧 **T10. `redo_steps`**: resolved by GUID at staging across later changes and a rebase; an edit
  that removes one refused; queued only on items past them; over several versions; shown to Owner.
- 🟧 **T11. Records, measures and pages**: time, tokens, summary, rejections, `query_logs`, the item
  page, the timeline, and the viewer's screens.

## Build order

Each phase ends with the checks of `CLAUDE.md` green.

1. 🟩 PR #82 is merged; the branch is fast-forwarded to `origin/main` (0.28.2).
2. 🟧 Forced upgrade: D1 to D5, D7, D19, with T1 to T3, T5 and T6.
3. 🟧 Telling Agent: D6, with T4.
4. 🟧 Redo: D8 to D13, with T7 and T8.
5. 🟧 Goto: D14 and D15, with T9.
6. 🟧 `redo_steps`: D16, with T10.
7. 🟧 Log, viewer, measures and texts: D17, D18, D20, with T11.
8. 🟧 Version 0.29.0, the bundle, this plan turned green, and the PR that closes #93.

## Verification

- 🟧 **V1.** `npm run typecheck`, `npm test`, the viewer tests and `npm run bundle`, and green CI.
- 🟧 **V2.** In a sandbox with the real reviewer: an open item that gets a new version while its gate
  waits; a redo required by an instruction, once skipped by Agent to see the gate reject it; a goto
  without and with Owner's words.
- 🟧 **V3.** In the same sandbox with real Claude Code: the hook's line reaches Agent after a finished
  tool call (Claude Code shows PostToolUse `additionalContext` to Agent), and a subagent's call
  carries `agent_id`. If Claude Code doesn't pass the line on there,
  it comes with the next prompt only.
- 🟧 **V4.** A sandbox and a short test guide for Owner: upgrade an open item, do a redo, do a goto.
