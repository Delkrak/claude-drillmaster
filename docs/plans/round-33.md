# Round 33: redo, goto and forced workflow upgrade for work items (issue #93)

This plan is written in ASD-STE100 (Simplified Technical English). Code names, event names and
field names stay as they are in the code.

Legend: 🟥 not built, already in a version of the plan Owner has seen; 🟧 not built, new or
changed since the version Owner last saw; 🟩 built.

## Principle

Owner's principle for this round is simplicity.

- Each open work item always uses the newest workflow version.
- An upgrade resets the progress on the active step only.
- Drillmaster keeps all logs.
- Flexibility comes from redo. In extreme cases, it comes from goto.

## Summary: what changes for Owner

- 🟩 **Each open work item uses the newest workflow version.** The item moves to the new version
  immediately. The item stays on its step. A step setting or a change setting does not control
  this.
- 🟩 **An upgrade resets the active step.** A waiting hand-in or skip on that step is withdrawn.
  Agent hands in again with the new text.
- 🟩 **Agent gets an upgrade notice.** The notice shows the new step and the redo advice of the new
  version.
- 🟩 **New tool `work_item_redo`.** Agent puts earlier steps in a queue. The item must do these
  steps before it leaves its step. The stage and the step of the item do not change.
- 🟩 **A gate can reject with a redo.** A Drillmaster gate or an Owner gate can ask for a redo of
  earlier steps.
- 🟩 **New tool `work_item_goto`.** It moves the item to a different step. It needs Owner's
  permission.
- 🟩 **The viewer and the log show all of this.**
- 🟩 **Removed:** the step setting `update` and the change setting `open_items`.

## Questions and Owner's answers

Owner answered all questions on 2026-12-21.

- 🟩 **Q1. Question:** May a workflow change name the steps that open items must redo?
  **Answer:** Each new version gets one free-text field with redo advice. The upgrade notice gives
  this text to Agent. Drillmaster does not put steps in the queue. Drillmaster's review gives no
  warning about this. (D7)
- 🟩 **Q2. Question:** A step that Agent redoes has an Owner gate. Does it come to Owner again?
  **Answer:** Yes. A redo can change the gate type: self is 1, Drillmaster is 2, Owner is 3. Agent
  or Drillmaster can only keep the gate or make it lower. Only Owner's words can make it higher.
  (D8, D10)
- 🟩 **Q3. Question:** Who may remove a step from the redo queue?
  **Answer:** Agent can remove the steps that Agent put in the queue. Drillmaster can remove all
  steps. A Drillmaster gate or an Owner gate can reject with a redo of earlier steps only. A redo
  that Owner asks for in the chat counts as Agent's. (D11, D13)
- 🟩 **Q4. Question:** A hand-in or a skip waits when a new version comes. What happens to it?
  **Answer:** An upgrade resets the active step only. The logs stay. The waiting hand-in or skip
  is withdrawn. Owner's old yes at the active step stays valid. (D3)
- 🟧 **Q5. Question:** The new version removes the step of the item. Where does the item go?
  **Answer (changed after a dry run on real data):** The item goes to the step after the last completed
  step that both versions have. All passes stay. With no such step, the item goes to the first
  step that it has not completed. (D2)
- 🟩 **Q6. Question:** After a goto back, does the item do all the steps from the target again?
  **Answer:** Yes. Owner approves the Owner gates again. (D15)
- 🟩 **Q7. Question:** How does a redo count in the measures?
  **Answer:** It counts on the step that called the redo. That step shows a list of parts of the
  redo part: time, cost, hand-ins and rejections. (D16)
- 🟩 **Q8. Question:** What must Owner's words show for a goto?
  **Answer:** The normal approval process applies, the same as for an abandon. (D15)
- 🟩 **Q9. Question:** Machine A judges a gate with the old text. Machine B moved the item to a new
  version before. Does the verdict count?
  **Answer:** The answer to Q4 makes this question unnecessary. The upgrade withdraws the waiting
  hand-in, so the late verdict has no effect. (D4)
- 🟩 **Q10. Question:** What happens to `back_to`?
  **Answer:** Remove it. A gate uses a redo instead. (D11)
- 🟧 **Q11 and Q13. Question:** The new version removes the own step. Which rule applies?
  **Answer (changed after a dry run on real data):** It is not a goto back. The item does no completed
  step again, and Owner does not approve again. (D2)
- 🟧 **Q12. Question:** After that step, does the item do steps that it passed before?
  **Answer (changed after a dry run on real data):** No. See Q17. (D2)
- 🟧 **Q17. Question:** The step after the last completed common step was already completed, or
  there is no step after it. Where does the item go?
  **Answer:** A. To the first step after that step that the item has not completed. If no such step
  is left, to the first step in the whole workflow that the item has not completed. If the item
  completed all steps, it is ready to deliver. (D2)
- 🟧 **Q18. Question:** The redo queue has steps when the item moves because its own step was
  removed. What happens to the queue?
  **Answer:** The least change: the queue is cleared, as before. (D2)
- 🟩 **Q15. Question:** The new version removes the own step. Does a step that the item completed in
  a redo count as completed?
  **Answer:** Yes. The redo queue is cleared. (D2)
- 🟩 **Q16. Question:** Does a goto also clear the whole redo queue?
  **Answer:** Yes. A goto and a removed own step clear the whole queue. (D15)
- 🟩 **Q14. Question:** The code of the old mechanisms is removed. What does Drillmaster do with old
  events and old workflow documents in existing logs?
  **Answer:** Keep a small reader for them, in one place, clearly marked as legacy: the folder
  `server/src/core/legacy/`. It is made to be removed. Backward compatibility will be removed soon,
  and this is a step in that direction. (D20)

## Background

These facts come from the code of 0.28.2. We read the code. We did not run it.

- Today, an item changes version only in `moveOn` (`work.ts`). `moveOn` calls `updateOnReaching`
  (`updates.ts`) when the item gets to a different step. `work_item_resume` also updates. The apply
  of staged changes (`applyStaged`, `server/src/app.ts`) moves no item.
- `judgeDrillmasterGate` judges a gate outside the project lock. After the review, it compares
  only the stage number and the step number of the waiting gate.
- Events give positions as numbers (`next`), without a GUID. A number identifies a step only
  together with a version. Each event envelope has `workflow_version`.
- The state keeps all workflow versions (`state.versions`).
- Events from a different machine come in by import, later. The fold puts them in time order
  (`compareKeyed`). Staging events wait for the event that they were made on (`inStagingOrder`,
  `state.ts`). The incremental fold (`server/src/projectLog.ts`) does a full fold when such a base
  arrives.
- The abandon flow (#44) reads Owner's words for one call: `itemAbandonQuestion`,
  `readOwnerWords`, and a window in `ownerWords.ts`.
- PR #82 (0.28.2) is merged. This branch starts on it.

## Decisions

A sub-item is part of the item above it. It has the same status square.

### Forced upgrade

- 🟩 **D1. One function, `bringUpToDate`, moves items to the newest version.** It runs inside the
  project lock.
  - It moves each item that is not delivered and not abandoned. A stopped item also moves.
  - For each item on an older version, it writes one `work_item_updated` event.
  - It runs after `workflow_changed`, in the same lock as `applyStaged`.
  - It runs after a load, and after an import that brought events. It runs after the fold of
    these events, full or incremental.
  - It runs before each work item call, and before the start brief of a session.
  - `moveOn` and `resumeWorkItem` do not update items any more.
  - **Upgrade.** Owner stops all work in the project before the upgrade. After the upgrade, no
    older plugin writes events. Issue #96 makes this a general feature.
  - A call that only reads (for example `work_item_find`) now takes the lock. It can write
    `work_item_updated` events. This is correct.
- 🟧 **D2. Where the item goes.** One pure function, `placeItem`, calculates this.
  - The own step is in the new version (same GUID): the item stays on it. The step can have a
    new number.
  - The new version removed the own step: Drillmaster finds the steps that the item completed
    (passed or skipped). It keeps the steps that the new version also has. It takes the last of
    these, in the old order: the anchor. The item goes to the first step after the anchor, in the
    order of the new version, that it has not completed (Q17). If no such step is left, it goes to
    the first step it has not completed. If none is left, it is ready to deliver.
  - A step that the item completed in a redo counts as completed (Q15).
  - All passes and skips stay. Owner does not approve again (Q11). The move clears the whole redo
    queue (Q18).
  - No anchor: the item goes to the first step of the new version that it has not completed.
  - Example: the old version is 1, 2, (3: here), 4, 5. The new version is 5, 1, 4. The item
    completed 1 and 2. The new version has 1 only. The item goes to 4, the step after 1.
  - An item that is ready to deliver stays ready to deliver. Steps that the new version adds are
    not done. The redo advice (D7) can tell Agent to redo them.
  - The built-in step 0.1 (no stages): an item at 0.1 goes to the first step. A new version with
    no stages puts an item that is not finished at 0.1.
  - From the new place, the item skips steps whose `if` is false, as on each move. The
    `work_item_updated` event records these skips. The writer does not write separate
    `step_skip_decided` events for them. A label that is
    not reported stops the item at that step, as today (`waiting_for_labels`).
  - When the active step stays, passed and skipped steps that are still in the new version stay
    passed and skipped. Steps are never sent back, except in the removed-step case above.
- 🟩 **D3. An upgrade resets the active step** (Q4).
  - The active step is the step that the item works on: the head of the redo queue (D9), or else
    the own step of the item.
  - A waiting hand-in or skip on the active step is always withdrawn. This is also true when the
    new version removes the head. This is true also when the
    step did not change.
  - A withdrawn hand-in is not a rejection.
  - Owner's old yes at the active step stays valid. When Agent hands in again, the Owner gate uses
    it, as today.
  - The `work_item_updated` event and the answer to Agent show the withdrawn work.
- 🟩 **D4. Two machines.** The fold has the final decision about the place of an item.
  - The new `work_item_updated` event has: `from_version`, `to_version`,
    `from_step_guid`, `resumes_at` (with the GUID), `kept`, `done`, and the withdrawn work.
  - The fold calls `placeItem` again on the item as the fold has it. The event fields are a
    record of what the writer told Agent. So all machines get the same state from the same log.
  - The fold ignores an update to a version that is not newer than the version of the item.
  - The folds of `gate_submitted` and `step_skip_requested` keep their event id in `pending_gate`
    and `pending_skip`. `gate_verdict` and `step_skip_decided` get the field `submitted_event`.
  - A verdict or a skip decision has an effect only when its `submitted_event` still waits.
    Otherwise the fold records it and changes nothing. An upgrade withdraws waiting work (D3), so
    a late verdict from the old version has no effect (Q9). Old events without `submitted_event`
    fold as today.
  - Events that give a step (`gate_verdict`, `step_skip_decided`, `input_set` that goes back,
    `redo_queued`, `work_item_goto`) also give the GUID of the step from now on. The fold finds the
    step by GUID. An old event without a GUID goes through `legacyStepGuid` (D20).
  - A `gate_submitted`, a `step_skip_requested` or a report can have an envelope version that is
    not the version of the item in the fold. Then the fold records it as withdrawn. Example:
    machine B does not know version 26 yet, and hands in on 25. The update to 26 from machine A
    sorts before the hand-in. The fold withdraws the hand-in, so its verdict has no effect.
  - A `redo_queued` has an effect only when its own-step GUID and its envelope version agree with
    the item in the fold. A condition skip, an `input_set` that goes back, and a goto (by its from
    GUID) have an effect only when their step GUID is the active step (D9). A condition skip with
    `redo: true` has an effect when its step is in the queue. Otherwise the fold records them and
    changes nothing.
  - The fold ignores an update, a redo or a goto on an item that is delivered or abandoned. A
    delivery or an abandon always has an effect.
  - No fold adds a GUID two times to the lists of passed or skipped steps.
  - **Order.** An item event waits in the fold until the `workflow_changed` of its envelope version
    is folded. A `work_item_updated` also waits for the `workflow_changed` of its `to_version`. The
    first version comes from `project_initialized`. This extends `inStagingOrder`. The versions
    are compared with `toSemver`.
  - The incremental fold (`projectLog.ts`) does a full fold when a `workflow_changed` is appended.
  - An event waits only when the log has the `workflow_changed` that it waits for. So the
    incremental fold and `replay` use the same order.
  - The fold ignores an update to a version that the log does not have.
  - After `bringUpToDate`, `known.items` (`server/src/app.ts`) gets its version from the folded
    state.
- 🟩 **D5. Agent gets an upgrade notice.**
  - The state keeps the last version that Agent knows (`told_version`). A start and a resume set
    it. The new event `work_item_update_told` also sets it. Drillmaster writes this event with the
    first tool answer that gives the notice.
  - The notice shows: the old and the new version; the active step in full; the withdrawn work;
    the redo advice (D7) of each version between the old and the new version, in order.
  - `work_item_status` (by token) gives the notice. It takes the lock when it writes the event.
    `workflow_stage` apply gives the notice for the item of its own session.
  - Agent can call a gate, skip, report, redo, goto or deliver before Agent knows the new version.
    Drillmaster refuses this call one time and gives the notice. Drillmaster stores nothing else.
  - A hook also tells Agent. The next prompt or the next finished tool call of the session gets one
    line: "The workflow is now 26.0.0. Call work_item_status." Only a session that holds an item
    with a newer version than its `told_version` gets it. The daemon keeps in memory which session
    got the line for which version. After a restart, the line can come one time more. The line
    does not set `told_version`. Calls of subagents do not get the line.
    The hook payload identifies them by `agent_id` (V3 checks this).
- 🟩 **D6. The old settings are removed.**
  - New calls with `update` on a step or `open_items` on a change are refused. The refusal tells
    why. The tool texts, the skills and the viewer do not show these settings any more.
  - Old workflow documents, versions and events still fold. A staged change from before this
    release still applies. Drillmaster drops the two settings, and the apply answer tells this.
  - `update` does not make a step changed.
  - The prompt of Drillmaster's stage review (`buildStageReviewPrompt`, `retro.ts`) does not ask
    about redo, go through, or open items that will wait (Q1). The answer of `applyStaged` does not
    say that items stay on their old version.
  - The old code is removed. Old events and documents go through the legacy folder (D20).
  - Items on old versions move at the first load or call after the plugin update (D1).
- 🟩 **D7. Redo advice for a version** (Q1).
  - `workflow_stage` gets the action `advice {text}`, the same as the action `note`. It writes a
    staging event. It withdraws a waiting hand-in of the staged changes, as each edit does.
  - `stagedView`, the note of the hand-in, `stage_handed_in` and `workflow_changed.staged` show the
    advice. So Owner sees it before Owner approves.
  - `workflow_changed` stores it. The state keeps it for each version.
  - The upgrade notice gives it to Agent (D5). Agent decides about a redo.
  - Drillmaster does not put steps in a queue because of it.

### Redo

- 🟩 **D8. `work_item_redo({token, steps, why, gate?})`** puts steps in the queue of the item.
  - `steps` names steps or stages, for example "3.2" or "stage 2". A stage means all its steps
    before the item.
  - Agent can put only steps before the own step of the item in the queue. An item that is ready
    to deliver has no own step: Agent can put any step in its queue. Agent can also put a
    step that the item never did, for example a step that an upgrade added.
  - Steps whose `if` is false are not put in the queue. The answer names them.
  - A step that is in the queue is not put in it two times. A step can be done again more than one
    time. The log shows how many times.
  - `gate` is optional. It sets the gate type of the queued steps: self is 1, Drillmaster is 2,
    Owner is 3. It must be equal to or lower than the gate of each step (Q2). Only Owner's words can
    make it higher. Without `gate`, each step uses its own gate.
  - To make the gate higher, the call asks the question `redo_gate`, as a goto does (D15). Its key
    has the item, the GUIDs of the steps, the gate type, and the event where the window starts.
  - The check of the session stages (`refuseOutsideSessionStages`) uses the own step of the item.
  - A hand-in or skip of the own step can wait when Agent calls a redo. The redo withdraws it, as
    an upgrade does (D3). Then the item has only one waiting hand-in at a time.
  - It writes `redo_queued`: the steps (GUID, name and number), the gate, who asked (Agent, or the
    gate verdict of D11), why, and the own step of the item.
  - A redo that Owner asks for in the chat is put in the queue by Agent. It counts as Agent's.
- 🟩 **D9. The queue.** The item does the queue immediately, in the order of the workflow.
  - The state keeps the head as `redo_head` (a GUID). The head stays the head until it is done.
    Then the next head is the first queued step in the order of the workflow.
  - A gate at the head can reject with a redo (D11). Then the first new queued step becomes the
    head. The old head stays in the queue.
  - `item.stage` and `item.step` do not change. A new list, `redo`, keeps the queue.
  - One function, `workingStepOf`, gives the active step: the head, or else the own step.
  - Gates, skips, reports, traces and tool captures use `workingStepOf`. `item.stage` and
    `item.step`, the item list, `at` in `work_item_find` and the target stage of the session use the
    own step.
  - `positions` records the active step. A redo position has `for_step`: the GUID of the own
    step. `lastStepOf` (`state.ts`) ignores redo positions.
  - An item that is ready to deliver has no own step. Then `for_step` is the step from
    `lastStepOf`.
  - Time (`workingTime.ts`) and cost (`tokenBooking.ts`, by `positionAt`) book a redo position on
    `for_step`. The parts of the redo are kept by the redone step (D16). The item page (`wasAt`,
    `workItemPage.ts`) does not count a redo position as a visit of the redone step.
  - The answer shows the redone step in full, then the next step, and at the end the own step
    again.
- 🟩 **D10. Each redone step has its own gate**, with its current text and rules.
  - The gate type is the type from D8. An Owner gate comes to Owner again (Q2). Only words that
    Owner said after the step was queued count. The window of a queued step opens at its queueing
    event or at the event whose fold made it the head (an accepting verdict or skip, or an
    upgrade), at the later of the two. It does not open at the first
    trace (`windowStart`, `ownerWords.ts`). So a yes for one queued step does not count for a
    different queued step.
  - A rejected redo stays at that step.
  - The verdict and skip events get `redo: true`, the GUID of the judged step and
    `submitted_event`. Their fold does not change the stage, the step or `gates_done` of the item.
  - When the verdict or skip accepts, the fold adds the GUID to the passed or skipped list, without
    duplicates (D4). So the step counts as completed (Q15). The fold removes the GUID from the
    queue, if it is still there. It
    sets the next head, and records the next active step in `positions`.
  - A redone gate is a publish moment (`isPublishMoment`), as each gate is.
- 🟩 **D11. A gate can reject with a redo** (Q3).
  - A Drillmaster gate or an Owner gate can reject and give steps to redo. The steps must be before
    the judged step.
  - The verdict is a rejection (`accepted: false`) with the field `redo`. It is never an accept.
  - The fold puts the steps in the queue. The queue entry records the gate type (Drillmaster or
    Owner) as who asked. For these steps, the `gate_verdict` is the queueing event. The D10 window
    and the `redo_remove` key use it.
  - The item stays at the judged step. After the queue, Agent hands in the judged step again.
  - The steps of a gate redo follow the rules of D8 for a false `if` and for steps already in the
    queue. Each step uses its own gate. The verdict does not change the gate type.
  - `back_to` is removed (Q10). A gate never moves the item back. `backToThisOrEarlierStep` and
    the `back_to` field of the gate answer are removed. Old verdicts with an earlier `next` fold as
    today. The review prompt tells the reviewer to use `redo`.
  - The review prompt gives `redo` in the gate answer. `readGateAnswer` (`review.ts`) refuses
    steps that are not before the judged step.
  - At an Owner gate, Drillmaster reads Owner's words. A rejection that names earlier steps is a
    gate redo, and it counts as Owner's. The JSON of the owner-words answer gets `redo` for
    `owner_gate` questions only. `readOwnerWordsAnswer` checks it.
  - Q3 ("a redo that Owner asks for in the chat counts as Agent's") applies only when no Owner
    gate waits.
  - A rejection that names `missing_redo` (D14) needs no rule. `readGateAnswer` allows it.
- 🟩 **D12. The item cannot leave its own step while the queue has steps.** A hand-in or a skip of
  the own step is refused. A delivery is refused. The refusal names the steps in the queue. An item
  that is ready to deliver can also get a redo.
  - When the `if` of the own step becomes false, the item moves on as today. The queue stays.
- 🟩 **D13. How a step leaves the queue** (Q3).
  - Agent calls `work_item_skip` on a queued step. Agent names the step, so it can also remove a
    queued step that is not the head.
  - A step that Agent put in the queue: it leaves immediately. The log records it with the reason.
  - A step that a gate put in the queue: Drillmaster judges the skip. This is also true for steps
    from an Owner gate.
  - Owner's words can also remove a step. The skip asks the question `redo_remove`. Its key has
    the item, the GUID of the step, and the `redo_queued` event. The window starts at that event.
  - A queued step whose `if` becomes false leaves by its condition. Inside the lock, where the
    active step is found (as `judgeCurrentStep` does), Drillmaster writes a `step_skip_decided` by
    condition with `redo: true`. This is true for each queued step, also one that is not the head.
    It leaves at once.
  - A step that a new version removes leaves the queue with the upgrade. This is also true for the
    head. Then the next queued step is the head. Only a removed own step moves the item (D2).
  - A goto, and a new version that removes the own step, clear the whole queue (Q16).
- 🟩 **D14. A step text can require a redo**, for example "If Owner asks for a change, redo step
  3.2". The text stays plain text.
  - When a step text mentions a redo, the step that Agent gets also shows the `work_item_redo`
    call. The `work` skill and the reference for workflow operations tell how to write it.
  - The prompt of the Drillmaster gate lists the steps that were redone since the item last got to
    this step. It tells the reviewer to reject when the text required a redo that was not done.
    That rejection names the missing steps (`missing_redo`). It needs no rule.
  - At an Owner gate, Owner sees the list of redone steps.

### Goto

- 🟩 **D15. `work_item_goto({token, step, why})`** moves the item to a step, back or forward.
  - It needs Owner's permission by the normal approval process (Q8), the same as an abandon. The
    call asks the question `item_goto`. Its key has the item, the GUID of the target, and the event
    where the window starts.
  - Drillmaster reads Owner's words outside the lock. Inside the lock, Drillmaster checks that the
    item has the same step, head and version, and that the target step exists. If not, the answer is
    "The item changed. Call again."
  - Back (Q6): the item does the target step and all steps after it again. Their passes and skips
    are removed. Owner approves the Owner gates again. The window for Owner's words does this: it
    opens after Owner's last decision at the step (`ownerWords.ts`).
  - Forward: the steps between are "passed over". A passed-over step is a step that the item did
    not do because of a goto forward. It is not passed and not skipped. Agent can
    redo them later.
  - The own step is refused. A step whose `if` is false is refused.
  - The waiting hand-in or skip of the active step is withdrawn.
  - The goto clears the whole redo queue (Q16).
  - A target after the target stage of the session is allowed. The session stops there, as today.
  - It writes `work_item_goto`: from, to (with GUIDs), the steps passed over or to do again, the
    cleared queue, why, and Owner's words with their event.
  - `redo_queued` and `work_item_goto` go into `ITEM_MOVES` (`closing.ts`) and into the decisions of
    `work_item_find`. `work_item_update_told` does not.

### Measures, log and viewer

- 🟩 **D16. Measures** (Q7).
  - All redo work counts on the own step that called the redo: time, cost, hand-ins and
    rejections.
  - That step shows a list of parts of the redo part, for each redone step. The item page and the
    measures show this list of parts.
  - A gate that rejects with a redo counts as a rejection.
  - A redo that Agent queues is not a rejection and not friction.
  - The summary of the delivery is the last accepted hand-in that is not a redo.
  - An item counts on the version that it is delivered on, as today.
  - The prompt that judges the measures tells: a redo is planned work, a goto is Owner's
    permission. Neither is an occurrence alone.
- 🟩 **D17. Log and viewer.**
  - `redo_queued`, `work_item_goto` and `work_item_update_told` are item events. `redo_queued`
    and `work_item_goto` are publish moments. `query_logs` gets the kinds `redo_queued` and `goto`
    (group `item`), and `redo` on verdicts and skips.
  - `work_item_status` and `work_item_find` show the version, the queue and the active step.
  - The start brief of a session shows the version and the queue.
  - The item page shows the version. A band shows the queue: which steps, who asked, why, and
    which steps are left.
  - A step before the item that was never done shows why: "passed over by goto", "added in
    26.0.0", or "moved before the item in 26.0.0".
  - The timeline shows each upgrade, redo and goto. A goto shows Owner's words.
- 🟩 **D18. Compare steps by GUID** where the history of an item can cross versions:
  - the test of the waiting gate in `judgeDrillmasterGate`. After the review, it compares the event
    id in `pending_gate` with the id of the judged hand-in (`submitted_event`). A hand-in of the
    same step after an upgrade is a different hand-in. `judgeSkip` does the same. After the lock,
    the answer and `moveOn` use the workflow as it is in the lock;
  - `labelsNeededEvent`;
  - `questionKeyOf` for gates and skips. The keys of `ownerWordsJudged`, `ownerWordsUndecided`
    and `ownerComments` change with it. The fold maps old `owner_words_judged` and
    `owner_commented` events to the new keys through the version of the item at that event.
    `ITEM_QUESTION_KEY` (`records.ts`) reads the GUID and knows `item_goto`;
  - the windows for Owner's words that `questions.ts` makes;
  - the traces that `handInGate` captures, since the item last got to the step;
  - the stage purpose that `buildGatePrompt` reads;
  - the assumptions that an Owner rejection drops, `summaryOf`, the reports and traces of a step in
    `work_item_status`, and the gate calls on the item page (`workItemPage.ts`).
- 🟩 **D19. Texts.** The `work`, `stage-workflow-change`, `commit-workflow-changes` and `concept`
  skills, the README and the tool descriptions tell all this. The part "When the workflow changes
  under you" in the `work` skill is written again.

### Clean-up

- 🟩 **D20. Remove the old code. Keep only the legacy folder** (Q14).
  - Remove the step setting `update`: the schema, the checks, the texts and the viewer parts.
  - Remove the change setting `open_items`: the schema, the checks, the stage review prompt and the
    Changes page.
  - Remove `updateOnReaching`, `openItemsAnswer`, `goThroughSteps` and `levelBetween`.
  - Remove the state fields `goThrough` and `goThroughVersions`.
  - Remove `back_to`: `backToThisOrEarlierStep` and the field in the gate answer (Q10).
  - Remove `owner_gates_for_drillmaster`, `owner_approved_step_guids` and `last_update`. A
    Drillmaster gate never takes the place of an Owner gate any more. Remove the code that uses
    them: `last_update` in `work_item_status` (`server/src/app.ts`); the rewrite of Owner gates in
    `workflowOfWorkItem` and the text `OWNER_APPROVED_ONCE` (`work.ts`); `ownerApprovedOnceLines`
    in the gate prompt (`review.ts`); `went_through` in `describeUpdate` (`work.ts`).
  - Effect on open items: an old update made some Owner gates into Drillmaster gates. These steps
    ask Owner again. This agrees with Q13. A waiting hand-in that waits for a Drillmaster gate on
    such a step is withdrawn by the fold. This is a fold rule for events before 0.29.0. It also
    applies to an item that is already on the newest version.
  - Remove the tests of the removed code.
  - **Old and new events.** An event is new when its `drillmaster_version` is 0.29.0 or later. An
    event without `drillmaster_version` is old. The new rules of D4 (withdrawal by envelope
    version, the wait order) apply only to new events. Old events fold in the old order.
  - **The stored events do not change.** The store and the Drillmaster repository keep each event
    as it was written. So a publish after a load rewrites no existing repository file
    (`filesOfWriter`, `repositoryLayout.ts`), and the workflow files keep their blobs. One
    exception exists today and stays: `migrateEvent` changes `metric_recorded` into `input_set`
    and changes the form of text post mortems.
  - **Old fields stay in old events.** The new code does not read `update`, `open_items`,
    `go_through`, `went_through` or `last_update`. Their types move into the legacy folder, as
    optional fields. The readers (the fold, `records.ts`, `logQuery.ts`, `measures.ts`,
    `find.ts`, `repositoryLayout.ts`, `questions.ts`, `workflowPage.ts`, `render.ts`, and the viewer
    `timeline.ts` and `types.ts`) stop reading them.
  - **All legacy code goes into the folder `server/src/core/legacy/`:**
    - `legacyStepGuid`: finds a missing step GUID in the version of the item in the fold, as
      `stepGuidOfItem` does today. D4 uses it for old events. New events always have GUIDs.
    - `legacyQuestionKey`: maps an old question key with step numbers through the version of the
      item in the fold (D18).
    - `legacyUpdated`: folds an old `work_item_updated` as today.
    - `legacyVerdictNext`: folds an old verdict with an earlier `next` as today.
    - `legacyWithdrawsHandIn`: the `gate_submitted` fold calls it. An old hand-in waits for a
      Drillmaster gate, but the step has an Owner gate in the version of the item. Then the fold
      withdraws it. This also applies to an item that is already on the newest version. The next
      status answer to Agent tells that the hand-in was withdrawn. A state marker shows this. Only
      a hand-in with no verdict after it sets it. A new verdict (with
      `submitted_event`) on it has no effect (D4). An old verdict folds as today: a hand-in that was
      judged before 0.29.0 keeps its result. So only a hand-in that still waits is withdrawn in
      effect.
    - The existing legacy code: `migrateEvent` (`feedback.ts`), `oldConditions.ts`, and the
      conversion of old conditions in `labels.ts` (`convert`, `isOldCondition`, the old part of
      `labelConditionOf` and `inputsReadBy`), with its uses in `retro.ts` and `workflow.ts`.
  - Each call of `migrateEvent` in `projectLog.ts` (`entering`, `sync` and `compareWithStore`)
    imports `legacyMigrateEvent` from the folder.
  - Each name that other code imports from the folder starts with `legacy`. Names that do not,
    for example `comparisonsOf` and the `parseCondition` of `oldConditions.ts`, get the prefix.
    Only names that code outside the folder imports get the prefix. The current `parseCondition`
    (`conditions.ts`) is not legacy and stays.
  - The folder has a `README.md`. It tells what the folder contains, and that it is made to be
    removed. To remove backward compatibility, delete the folder and the imports that start with
    `legacy`.
  - The Changes page does not show `open_items` of old versions.

## Not in this round

- References that stay correct after a renumbering, and the other parts of #94.
- One call that moves many items.
- A goto to "ready to deliver".
- Reopening closed items (#49).

## Tests

We write each test before the code that it checks.

- 🟩 **T1. The real case.** An item is at 2.3 on version 22. The workflow is at 26. A hand-in was
  rejected. The item moves to 26 immediately, at the same step. The gate judges with the text of
  26.
- 🟧 **T2. Placement** (unit test of `placeItem`): a step with a new number; a changed step; a
  removed step, with and without an earlier completed step that both versions have (the item
  goes to the step after it and keeps its passes); old 1, 2, (3) and new 2, 1 (nothing is left,
  the item is ready to deliver); a completed step after the anchor is passed over; old 1,
  2, (3: here), 4 and new 1, 4, 2, 3 (step 4 shows "moved before the item"); a step first done in
  a redo counts as completed; a new version removes
  the head of the queue; a new version removes the own step while the queue has steps; Owner's
  example (old 1, 2, 3, 4, 5; new 5, 1, 4); an item that is ready to deliver with a step added at
  the end; 0.1; more than one version at a time; a false `if` and a label that is not reported at
  the new place.
- 🟩 **T3. Reset of the active step**: a waiting Drillmaster gate, Owner gate and skip are
  withdrawn, also when the step did not change; the new version comes before and during the
  review; Owner's old yes stays valid; a withdrawn hand-in is not a rejection; Agent hands in the
  same step again during the review, and the old verdict has no effect.
- 🟩 **T4. Upgrade notice**: a call before the notice is refused one time; the notice comes one
  time; the advice of each version is in it, in order; a restart between changes nothing; the hook
  line on a prompt and on a finished tool call, one time for each session and version, none for a
  subagent, and none for a session without an item.
- 🟩 **T5. Two machines**: both machines upgrade the same item, and each passes a step before the
  import, in both orders: each machine gets the same state from the merged log; a late verdict
  from the old version has no effect; a goto on one machine and a verdict on the other, in both
  orders; a redo and a goto back, in both orders (a late redo has no effect); a delivery on one
  machine and a redo or an upgrade on the other, in both orders; a machine with a clock that is late
  writes an update that sorts before its version; an update sorts before a hand-in with an old
  envelope version, and the hand-in is withdrawn; the incremental fold gives the same state as
  `replay`.
- 🟩 **T6. Old data**: the recorded full log (events before
  0.29.0) gives the same state as before, except the removed fields. This includes events whose
  envelope version is different from the item version, or missing. Workflows with `update`, and a
  staged change with `open_items`, still apply. Each reader of D20 gets old events in the new form.
  Steps that an old update gave to Drillmaster ask Owner again, and a waiting Drillmaster hand-in on
  such a step is withdrawn, also on an item that is already on the newest version. Old events loaded
  from the store and old events imported before their `workflow_changed` give the same state in the
  incremental fold and in `replay`. A publish after a load of an old log changes no existing
  repository file, except the known change of `migrateEvent`. A Drillmaster hand-in on such a step
  that was accepted before 0.29.0 stays passed, and the item stays where it was. Only the legacy
  folder reads the old forms: a check finds no other use of the removed names, `OWNER_APPROVED_ONCE`
  included.
- 🟩 **T7. Redo**: each refusal of D8; the head and the order; the own stage and step do not
  change; a rejected redo; an Owner gate is asked again, and the old yes does not count; a gate
  override that is lower, equal, and higher (refused without Owner's words); the hand-in, skip
  and delivery of the own step are refused; a queued step whose `if` becomes false; the `if` of
  the own step becomes false with a queue; a queued step in a stage that the session does not
  hold; a redo while a hand-in of the own step waits; a redo on an item that is ready to deliver;
  a yes for one queued step does not count for a different queued step; a queued step that is not
  the head leaves at once when its `if` becomes false; Owner's words make the gate
  higher (`redo_gate`); the time and the cost go to the own step; Owner's words between
  `redo_queued` and the first trace count.
- 🟩 **T8. A gate rejects with a redo**: from a Drillmaster gate and from an Owner gate; a step
  that is not before the judged step is refused; it counts as a rejection; Owner's words at an
  Owner gate name steps; a `missing_redo` rejection without a rule; a redo-reject at the head
  makes the new step the head.
- 🟩 **T9. Leaving the queue**: Agent removes its own step, also one that is not the head;
  Drillmaster judges a step from a gate; Owner's words remove a step (`redo_remove`); a goto clears
  the queue.
- 🟩 **T10. A step text requires a redo**: the gate prompt lists the redone steps; a rejection with
  `missing_redo` and no rule.
- 🟩 **T11. Goto**: back and forward; with a queue, which is cleared; with a waiting hand-in; Owner
  approves again after a goto back; no words; words for a different step; words in a different
  session; words used two times; the item changed while Drillmaster read the words; no reviewer.
- 🟩 **T12. Upgrade advice**: set with `advice`, shown to Owner before the approval, stored, and
  given in the notice; no steps are queued; the stage review prompt does not ask about open items.
- 🟩 **T13. Measures and pages**: the redo work counts on the calling step, with the list of parts;
  time, cost, summary, rejections, `query_logs`, the item page, the timeline and the viewer screens.

## Build order

Each phase ends with the checks of `CLAUDE.md`. All checks must pass.

1. 🟩 PR #82 is merged. The branch is at `origin/main` (0.28.2).
2. 🟩 Forced upgrade: D1 to D4, D6, D18 and D20, with T1 to T3, T5 and T6.
3. 🟩 Upgrade notice and advice: D5 and D7, with T4 and T12.
4. 🟩 Redo: D8 to D14, with T7 to T10.
5. 🟩 Goto: D15, with T11.
6. 🟩 Measures, log, viewer and texts: D16, D17 and D19, with T13.
7. 🟩 Version 0.29.0, the bundle, this plan in green, and the PR that closes #93.

## Verification

- 🟧 **V1.** `npm run typecheck`, `npm test`, the viewer tests and `npm run bundle` pass. CI is
  green.
- 🟧 **V2.** In a sandbox with the real reviewer: an open item gets a new version while its gate
  waits; a gate rejects with a redo; a step text requires a redo, and Agent does not do it, so the
  gate rejects; a goto without and with Owner's words.
- 🟧 **V3.** In the same sandbox with real Claude Code: the hook line gets to Agent after a finished
  tool call. Claude Code shows the PostToolUse `additionalContext` to Agent. A subagent call has
  `agent_id`. If Claude Code does not give the line there, the line comes only with the next
  prompt.
- 🟧 **V4.** A sandbox and a short test guide for Owner: upgrade an open item, do a redo, do a goto.
