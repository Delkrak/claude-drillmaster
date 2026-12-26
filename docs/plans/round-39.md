# Round 39: process is process, and rules are rules (issue #111)

Legend: 🟥 not built, already in a version of the plan Owner has seen; 🟧 not built, new or
changed since the version Owner last saw; 🟩 built.

## Goal

Agent had the definition "a policy says what must be true, and contains no process", and still mixed
the two for hours. After this round:

- Agent has a test for each sentence, where it writes, and wrong and right examples in the skill;
- a hand-in with process that is not process, or policy that is not policy, is **refused**, and Owner can overrule that, which stays in the
  notes of the step or rule;
- process or policy that might not work as intended is a **warning**: Owner is made aware of it,
  and has nothing to decide.

Release 0.35.0, on #109's branch (0.34.0), which is on #110's (0.33.0).

## The principle

Owner's words, and there is nothing beside these two:

- **Error:** process that is not process, or policy that is not policy. So a step holds a sentence that is not process,
  such as a rule, or a rule holds one that is not policy, such as an order of work.
- **Warning:** process or policy that might not work as intended. For example a rule at a step that may not be able to meet
  it yet, or a loop that may never end.

An instruction with no rule is process like any other.

## Facts, from the code and a test

- `WRITING_RULES` (447 characters) starts about 5,125 characters into the `workflow_stage` description
  (11,930 characters on #109's branch). Claude Code's documentation says that it cuts a description at 4,096 characters
  when the tool is loaded at session start, and at 16,384 when it is loaded on demand, which is the
  default. So a session that loads the tool at the start never sees the writing rules, nor the operations.
  Loaded on demand, a test tool with 12,000 characters came through whole (Claude Code 2.1.357).
- `buildStageReviewPrompt` asks for a process in a rule, not for a rule in a step. It also asks for "a
  work gate whose instruction doesn't refer to the rules it should check", which Owner allows.
- The review is one text, `{"review": "..."}`. Nothing in it can refuse a hand-in. What refuses one
  today is `whyStagedNotReady`: a broken reference, or a rule that no step uses.
- Owner's words are read for a question (`OwnerQuestion`), since the event that opened it. A new kind of
  question needs no new action or field in the tool.

## Owner's answers

- 🟥 **Q1. Must each line of a step refer to a rule?** First: by default, and Agent tells Owner of each
  exception. Then Owner made it simpler, and that counts: "A line with no policy is perfectly allowed, it
  means "do it", but we are not going to check." So no error, no warning, and nothing to tell.
- 🟥 **Q2. Is there one form for a reference, "obey" or "following"?** No: "Formating should not be part of
  it as such. Drillmaster should just enforce the process is process and rules list rules." Point 6 of
  the issue goes out.
- 🟥 **Q3. Where does the guidance live?** A short description and the API in the tool, and a reference to
  the skill. Agent's one addition: the test itself stays in the tool, as Agent can stage without the skill.
- 🟥 **Q4. What does the review check?** "4 is a rule in process, which should be an error. 7 and 8 is an
  interpretation thing, so it should result in a warning."
- 🟥 **Q5. What does an error do?** "error refuse handin".
- 🟥 **Q6. What if Drillmaster is wrong?** "yes, owner can overrule as always".
- 🟧 **Q4b. What does Owner do with a warning?** "Owner should not judge a warning, he should just be aware of it."
- 🟧 **Q4c. The principle:** error is "process that is not process" and "policy that is not policy"; warning is "process or
  policy that might not work as intended"; "There is no neither."
- 🟧 **Q7. Which sentences can be an error?** "it should look at the content of the updated step and judge
  that." So the whole step is judged as it is after the change, old sentences too.
- 🟧 **Q8. How long does an overrule count?** Not in a hidden memory: "I don't mind the idea of having a notes
  field per step either, which will make it much more flexible. I think we should include the notes field and
  introduce the memory. It should be limited in length, so it don't bloat it too much."
- 🟧 **Q9. Can Agent write an overrule in the notes?** No: a note counts as an overrule only when it comes from
  Owner's own words. Agent can propose other notes. ("sounds like a good idea")

## Question for Owner

- 🟧 **Q10. Is a sentence in a step that only says why an error?** For example "This keeps the review short."
  - **Recommended:** no. The reason belongs to the order it explains, and helps Agent do the work well.
  - The other way: yes, as it is no process. It then goes in the notes, which Agent does not see while it works.

## Decisions

### What Agent reads

- 🟥 **D1. The tool has the test, near its start.** `WRITING_RULES` moves to right after the first line of
  the description, inside the first 4,096 characters, and becomes:

  > Before you write a step or a rule, load /drillmaster:stage-workflow-change: it has examples. Ask of
  > each sentence: is it something to do, or something that must be true?
  > - Something to do is process: it goes in a step's instruction, as an order to Agent, with its order,
  >   conditions and loops.
  > - Something that must be true of the result, with its exceptions, is a rule: it goes in a policy, so
  >   that a gate can check it. "First", "then", "before", "after", "until", a step or a stage in a rule
  >   are often signs of a process: ask again.
  > - A sentence in the wrong place is an error, and the hand-in is refused.

  About 680 characters, so about 230 more than today. The build measures the description before and after.
  - 🟧 In a session that loads the tool at its start, the end of `hand_in` and `rebase` then fall past the cut.
    That is accepted: the skills say both.
- 🟥 **D2. "A step can have no rule" gets its meaning:** "An instruction can stand without a rule: Agent
  does it, and no gate checks it."
- 🟥 **D3. The skill gets a section, "Process or rule",** in the place of its one line today:
  - the test, and the errors and warnings of the principle;
  - the wrong and right examples below;
  - each thing stands in one place only: the step refers to the rule, and does not say it again;
  - a rule must be able to be met at each step that refers to it, as that step's gate checks it;
  - a loop says how it ends;
  - Owner sees the final text, with its rules, before the question: in a message of its own, or in the
    question itself, as the question can cover the text above it. #109 gives the way to read that text.

  Errors, which refuse the hand-in:

  | Wrong | Right |
  |---|---|
  | Rule: "Owner must approve the objective before the specification is written." | Rule: "An objective has Owner's approval." The step has the order. |
  | Rule: "The maximum is three reviews. Then Owner decides." | Step: "Repeat the review until it finds nothing, at most three times. Then ask Owner." |
  | Step: "Write the specification. It must have a mock." | Step: "Write the specification, following {{rule spec "has a mock"}}." Rule: "A specification has a mock." |
  | Step: "Leave the mock out only when Owner says that it is not necessary." | Rule: "A specification has a mock, unless Owner says that it is not necessary." |

  Warnings, which Owner only needs to know of:

  | May not work | Better |
  |---|---|
  | Step *write a draft* refers to the rule "A specification has Owner's approval." | The step where Owner approves refers to it. |
  | Step: "Correct each failure. Then go back to line 1." | Step: "Repeat until a review finds no failure, at most three times. Then ask Owner." |
- 🟧 **D4. `commit-workflow-changes`** says what to do with a refused hand-in: show Owner each error, with
  the sentence, why, and a text that fixes it. Owner fixes it (an edit, with Owner's yes, as always) or
  overrules it. The warnings are shown with the review, for Owner to know: Agent asks
  nothing about them, and the approval needs no answer to them.
- 🟥 **D5. The concept skill and the README** say it in one or two sentences each, where they describe the
  hand-in and the rules of a step.

### What the review does

- 🟧 **D6. The answer of the review gets two lists:**
  `{"errors": [{"kind", "at", "quote", "why", "fix"}], "warnings": [{"at", "why"}], "review": "..."}`.
  - `kind` is `not_process` or `not_policy`. `at` is the step or the rule, as a reference. `quote` is
    the sentence, word for word.
  - A list that is left out is empty. A list that is no list makes the answer unreadable, as a missing
    `review` does today.
- 🟧 **D7. The prompt defines both errors, and what is process and what is policy:**
  - `not_process`: a sentence of an instruction that says what must be true of the result, or when such a
    requirement does not apply. The second is a rule also when it is written as an order ("Leave the mock out
    only when ...").
  - `not_policy`: a sentence of a rule that says what to do, in what order, or at which step.
  - Process: an order that names its result ("Write a test for each function"), a condition on
    whether or when to do some work, a loop, a sentence that explains why, and an instruction with no
    reference.
  - Policy: a fact about the result that can be checked, also when it speaks of time or of who made
    it ("a bug fix has a test that failed before it", "a review comes from a new agent"). What stands in
    `verified_by` is not judged: it says how to check.
  - In doubt, it is no error: the review can still say it in its text. The prompt says that this
    definition goes before the short one in the tool descriptions, which it also holds.
  - 🟧 It names the steps and rules that the staged changes add or change, and says to judge each of them whole,
    as it is after the changes, and to raise no error anywhere else (Q7). `quote` is one sentence.
  - 🟧 It says to raise no error on a sentence in the `kept` list of the step or rule, a field of its own in what the
    reviewer reads (D12), and that notes which say "Owner keeps" mean nothing.
  - 🟧 It shows a pair: "Write a mock only for a page with a form" is a condition on work, so no error; "Leave the
    mock out only when Owner says so" lets a requirement go, so it is one.
  - The sentence that asks for gates with no reference goes out (Q1).
- 🟥 **D8. The code checks each error before it counts.**
  - `at` names a step (`not_process`) or a rule (`not_policy`) of the workflow after the changes, read
    with `parseRef`, so with or without its kind and braces.
  - The quote is not empty, and stands in that text **as it is read**, with names, as the reviewer saw it
    (spaces, line breaks and capitals aside, and a backslash before a quote, as the reviewer reads JSON).
  - 🟧 `at` is a step or rule that the staged changes add, or of which they change any field but its notes and kept sentences (Q7).
    A rule or label that got another name changes no step that refers to it. An error elsewhere is left out.
  - 🟧 The quote is widened to the whole sentences it touches in that text. A sentence ends at a line break, or
    at a `.`, `!` or `?` with a space after it. That is what Owner overrules, and what is compared, one
    sentence at a time. The stored text is what is split, and each sentence is then shown with names to match the quote.
  - 🟧 Errors on the same sentences of the same part are one error.
  - 🟧 An error is left out when Owner keeps each of its sentences (D12).
  - One that names nothing or quotes nothing goes in the text of the review, under "Could not place", and
    refuses nothing.
- 🟥 **D9. An error that counts refuses the hand-in** (a `UserError`, 409). No number is used, and there is nothing
  to approve.
  - The refusal lists all errors at once, each with its sentence, why and a fix, then the warnings and the
    review. It says how Owner overrules, so an open session with old descriptions can go on.
  - It is stored as a new event, `stage_hand_in_refused`: the staging event it was made on, the errors, and
    the review with its warnings. So another session or machine can go on from it.
  - It is a plain event, as `stage_asked` is, and not one of the chain of staging events. So a refusal on one
    machine never makes an edit on another one ignored.
  - 🟧 It stands while the latest staging event is the one it was made on, or an overrule of this refusal (D12). So
    any other edit, a rebase, a note, advice, a hand-in or a drop ends it, with no rule for each. The fold only
    stores the refusal, and whether it stands is worked out when it is read: with two clocks, it can come before
    the event it was made on.
  - 🟧 The fold keeps the first refusal for each staging event, so a late one on an older event replaces nothing. When two
    machines each stored one on the same event, the first in the log counts. An overrule of the other is then an
    edit like any other: the next hand-in gets a new review.
  - When two hand-ins run at the same time, the second finds the refusal that stands, inside the project
    lock, and gives that one. It stores nothing.
  - `show` has it as `refused`, beside `before_hand_in`, and the line that a new session gets on the staged
    change says that the hand-in was refused.
- 🟥 **D10. Warnings stand at the top of the review's text,** as a list under "Warnings". So `show`, the
  question Owner answers, `query_logs` and the viewer show them, with no change of their own.

### Notes

- 🟧 **D11. A step and a rule each get `notes`:** a short, optional text about how the step or rule is written, and why.
  - Owner asked for it on a step. A rule gets it too, as an overruled process in a rule needs the same place.
  - It is for those who write and review the workflow. `workflow_get`, `workflow_find`, the reviewer of a
    hand-in and the viewer show it. Agent does not get it with the step's work, and no gate judges by it: what
    the work needs belongs in the instruction or in a rule.
  - `add_stage`, `add_step`, `change_step`, `add_policy`, `add_rule` and `change_rule` take `notes`, for each step or rule,
    and "" removes it. It is staged with Owner's yes, as every edit is.
  - It holds at most 500 characters. A longer one is refused, with its length.
  - References in it follow a rename, and a broken one is named before the hand-in, as in the other texts. One in the
    notes attaches no rule to the step.
  - A change of notes only is a patch version, and otherwise like any other: the step or rule counts as changed, and
    open work items move to the version.
- 🟧 **D12. An overrule is kept with the notes,** in a list of its own beside the text, `kept`: the sentences that Owner keeps.
  - Agent and the reviewer read it as a list. Owner sees each as a line under the notes: `Owner keeps: "All tests must pass."` So nothing is
    hidden, and no text of Agent's can be taken for an overrule. The list needs no limit: each entry is a sentence of the
    step or rule itself.
  - It counts for as long as that sentence stands in the instruction or the rule with the same words (spaces and capitals
    aside). When it changes or goes, the entry goes too, after the operation that did it. New notes, or "", leave the list.
  - Drillmaster stages it as one more change at the end of the staged changes: "Owner keeps a sentence in step ...",
    with Owner's words as its purpose. So `show`, the approval, the version and the history have it, and a drop throws it away.
  - Its operation is `keep_sentence`, with the GUID of the step or rule and the sentence as the workflow stores it, so renames
    do not touch it. It adds nothing when the part or the sentence is not there, and never fails. So no edit or rebase of
    the other changes is stopped by it. A new step that gets another name before it is applied is another part, so its
    sentence is judged again.
  - Only Drillmaster makes one. `add`, `patch` and `rebase` refuse the operation from Agent, and an overrule can be removed but
    not patched.
  - It is stored as a `change_staged` with a new field, `overrules`: the refusal and the number of the error. It uses up none
    of Owner's words and leaves Agent's waiting question, so the same line can also ask for the fix of another error.
  - `checkEdit` and `checkRebase` do not compare what an overrule does, and `whatChangeDid` leaves `kept` out, so a kept
    sentence that goes stops no rebase of another change.
  - One that does nothing any more is marked in `show` ("no longer applies: the sentence changed") and left out of what Owner
    approves and of the history (the question, the event, the commit message and the title). The other changes keep
    their numbers. When no other change is left, the hand-in is refused: there is nothing to apply.
  - To take an overrule back after it is applied, Agent stages `release_sentence {at, sentence}`, with Owner's yes. It is refused
    when Owner keeps no such sentence there. Both operations are a patch.

### Owner overrules

- 🟧 **D13. A new kind of question, `staged_overrule`, one for each error that stands.**
  - Its key has the refusal's event and the number of the error in it. Owner's words count since the refusal.
  - **Every `workflow_stage` call reads it first,** before the call does anything, while a refusal stands.
    So "keep the first, fix the second" counts, also when Agent's next call is the patch of the second. When
    that reading fails, the call stops with the reader's error, so no edit ends the refusal unread. `show` ends
    nothing, so it answers, with the reader's error.
  - One reading can overrule more than one error, each as a change of its own.
  - It is an extra question of those calls, as `staged_drop` is, and not one of `pendingOwnerQuestions`. So
    `work_item_status` and the hooks, which can not read it, do not show it.
  - It is accepted when Owner says that this sentence stays as it is, is no error, or is overruled. A bare
    "yes" counts only as an answer to Agent's question that asked for that. "Overrule all" counts for each.
  - A no, or a wish to fix it, decides nothing: the error stands. Drillmaster does not weigh whether Owner
    is right.
  - The prompt that reads Owner's words says this.
  - An error stands while Owner does not keep each of its sentences. When Owner's words did not overrule it, `refused` and
    the repeated refusal say why, as an apply does today.
  - An overrule that another machine's overrule of the same refusal made void leaves Owner's words unread, as a staged
    edit does (`ownerWordsJudged`), so it is read again. After an edit of another machine there is no refusal any more, and
    Owner says it again if the next one has that error.
- 🟧 **D14. The next `hand_in`:**
  - only overrules since the refusal, and an error stands: the same refusal, with what was overruled in this call. No
    reviewer call and no new event, so trying again never gets a hand-in through;
  - only overrules since, and none stands: it is handed in with the stored review. No second reviewer call, so no
    new error can turn up on the same text;
  - anything else changed: a new review.

## Build steps

- 🟧 **B1.** Merge #109's branch (0.34.0, checked for this version of the plan). `show` and `hand_in` answer from
  `core/stagedAnswers.ts`, which gets `refused` (D9). If a decision has to change, ask Owner first. Version 0.35.0.
- 🟥 **B2.** The answer of the review and its checks in `core/retro.ts` (D6 to D8, D10). Unit tests first.
- 🟧 **B3.** The event of D9, in each place that lists event types: `events.ts`, the fold in `state.ts`,
  the current types in `deprecated/index.ts`, `isPublishMoment` in `repositoryLayout.ts`, so that it is
  published at once, the kinds in `records.ts`, and the full-log fixture. It goes in the `drillmaster` folder of the
  repository, where `stage_asked` goes; its test and the README line on that folder say so. And the new field of
  `change_staged` (D12).
- 🟧 **B3b.** The notes (D11, D12): the documents in `core/workflow.ts`; the operations, their level (`levelOfOp`,
  `changesWhatAgentDoes`), `textsOf` and the fall of a kept sentence in `core/retro.ts`; `readable` in `core/refs.ts`;
  `checkEdit`, `checkRebase` and `whatChangeDid` in `core/stage.ts`; `partsOf` in `core/find.ts`; the stage view of
  `workflow_get` (`StepView` in `core/state.ts`); `stagedPreview`, `stagedChangeQuestion` and `applyStaged`; the refusals in `editStaged` and `rebaseStaged`. Unit tests first.
- 🟧 **B3c.** The viewer shows the notes and kept sentences of a step and a rule, only where there are some, the kept
  sentences set apart from the text, and what a staged change does to them: `processOf` and `policiesOf` in `core/workflowPage.ts`, `StepProcess.tsx`, `PoliciesPage.tsx` and
  `policiesChangedIn` in `ProjectNav.tsx`. Its tests first.
- 🟥 **B4.** The question `staged_overrule`: `questionKeyOf`, `wordsWindowOf`, `decideOwnerQuestion` and
  `buildOwnerWordsPrompt`. Then `stage`, `editStaged`, `handInStaged` and `show` in `app.ts`, and `stagingLine` in
  `hooks.ts` (D9, D13, D14). API tests first.
- 🟥 **B4b.** `sandbox-seed.json` follows the new definitions. Today it has rules that say what to do ("If a test is
  wrong, fix it in a commit of its own"), so its hand-in would be refused, and no sandbox could be seeded.
- 🟧 **B5.** The description, the skills, the README and `docs/plans/README.md` (D1 to D5), with what notes are for, in
  one or two sentences each. The operations in the description get `notes` and `release_sentence`, and the staging skill says
  how an overrule is taken back.
- 🟥 **B6.** Typecheck, all tests, viewer tests, bundle. Draft PR on #109's branch with `Closes #111`, in the stack.

## Tests

- 🟥 **T1.** Reading the answer: no lists, empty lists, a list that is no list, an unknown `kind`.
- 🟧 **T2.** D8: an `at` that names nothing, in each form it can be written; a step named for `not_policy`; an
  empty quote; a quote that is not there; one with other spaces, capitals or a line break; one that holds a
  reference; half a sentence; escaped quotes; two
  errors on one sentence. An old sentence in a changed step, and in a step whose only change is its gate, refuses. One in
  an unchanged step does not, nor in a step that refers to a renamed rule, nor in one with only new notes, or a kept or
  released sentence. An error on two
  sentences that Owner kept one by one does not refuse.
- 🟥 **T3.** A hand-in with an error of each kind is refused, with both in one answer, no hand-in number used
  and nothing to approve. "Approve workflow x.y.z" after it approves nothing.
- 🟧 **T4.** Warnings alone: the hand-in goes through, they stand at the top of the review, and no question to Owner is
  about them.
- 🟧 **T5.** `hand_in` again with nothing changed: the same refusal, and the reviewer was called once. Then one of
  two errors of the same kind in one step is overruled: the other still refuses. Then both: handed in,
  still one reviewer call, and the changes list both overrules. The same with a restarted server.
- 🟧 **T6.** One line of Owner's overrules A and asks for the fix of B, and Agent's next call is the patch of B: both
  count, and at the next hand-in A does not. The reviewer raises A again with a part of it: still not. That
  sentence gets other words: its line is gone, and it counts again. A waiting question of Agent's is still there after
  an overrule.
- 🟧 **T6b.** After the apply, a new change of that step does not refuse on A. `release_sentence`, with Owner's yes: the next
  change of the step refuses on it. New notes, and "", release nothing.
- 🟧 **T6c.** Agent can not send `keep_sentence` by `add`, `patch` or `rebase`, and can not patch an overrule. Notes that say
  "Owner keeps: ..." overrule nothing.
- 🟧 **T6d.** Notes: 500 characters pass and 501 do not; "" removes them; a rename follows; a notes-only change is a patch, and
  shows as an edit of the step or rule; they are not in Agent's step nor in the gate's prompt; a reference in them
  attaches no rule. `workflow_get`, whole and by stage, and `workflow_find` give the notes and the kept sentences.
- 🟧 **T6e.** After an overrule, each of these is staged and does not fail: an earlier change is patched with other notes; the
  sentence is reworded, and then put back, and counts as kept again; the change that added the step is patched to
  another name, or removed; a rebase onto a version with other notes, or that renamed a rule the sentence refers to, which stays
  kept, or that released a sentence which another staged change rewords. An overrule that does nothing is marked, is not in the question nor in the history,
  leaves the other changes their numbers, and alone is not handed in.
- 🟧 **T7.** Words from before the refusal overrule nothing. When the reader fails, `show` answers and every other call stops.
  The refusal says why words did not overrule.
- 🟧 **T8.** `show` in another session gives the refused errors, and records an overrule. An edit, a rebase, a note
  and advice each end the refusal and keep the overrules. A drop throws both away. An apply puts the overrules in the version.
- 🟥 **T9.** Two machines: a refusal and an edit on the same staging event. The edit counts.
  A refusal whose clock puts it before the event it was made on still stands. Two hand-ins at the same time
  store one refusal. 🟧 Two machines with a refusal each: the first counts. A late refusal
  on an older event replaces nothing. An overrule that another machine's overrule made void is read again.
- 🟥 **T10.** The description: `WRITING_RULES` ends inside its first 4,096 characters, and the whole stays
  under 16,384, now with `notes`.
- 🟥 **T11.** The prompt of the review defines both errors, process and policy, names the changed steps and rules, gives `kept` as
  a field of its own, and no longer asks for gates with no reference.
- 🟥 **T12.** A new session's line on the staged change says that it was refused. `work_item_status` does not show an
  overrule question.
- 🟧 **T12b.** The viewer: notes on a step and on a rule, a staged change of them, nothing where there are none, and
  notes that say "Owner keeps" do not look like a kept sentence.
- 🟥 **T13.** A staged change from before this version, with a hand-in that waits, can still be approved and
  applied.

## Verification

- 🟧 **V1.** `npm run typecheck`, `npm test`, the viewer tests, `npm run bundle`, and CI green.
- 🟥 **V2. Does Agent write better?** Fresh agents get the old and the new texts (description and skill), and the
  same six ideas that mix process and rule, none of them an example from the skill. Three runs each. Count
  the sentences in the wrong place, without knowing which text a run had. The new text must give fewer.
- 🟥 **V3. Is the real reviewer right?** Five runs with the real reviewer, on:
  - six planted mistakes, three of each kind, one of them an exception written as an order. Each must be
    found in at least four of five;
  - a draft that refers to an approval rule, and a loop with no end. Each must be a warning in at least four of
    five, and never an error;
  - correct texts close to the line: ten of D7's examples of process and policy, and the whole rewritten seed. None may get an error,
    in any run;
  - 🟧 a changed step with an old mistake beside the new text, which must be found in at least four of five, and
    the same step with that sentence kept, which may not get an error on it in any run;
  - 🟧 a planted mistake in a step whose notes say "Owner keeps" on it, with nothing in `kept`: found in at least four of five.

  If not, the prompt is changed and all is run again. The numbers go in the PR.
- 🟧 **V3b. Does the real reader read an overrule?** Five runs each, with two errors that stand: "that sentence
  stays"; "overrule all"; "yes" to "Shall I keep it as it is?"; "yes" to "Shall I fix it?"; "no, fix it";
  "yes" to a waiting edit; and "keep the first, fix the second". Only the first three and the last overrule something, and the
  first and the last only the sentence they are about.
  The third stages no edit that waits.
- 🟥 **V4.** The size of the description before and after, in the PR.
- 🟥 **V5.** Five sandboxes seed with the real reviewer. In one of them: stage a mixed rule and step, hand in, see the refusal,
  fix one, overrule one, hand in, approve, apply; see the note in the viewer, and change the step again.

## Not in this round

- Notes that Agent reads while it does the work of a step.
- A project's own standards for how its texts are written (#87), such as "obey" for a reference.
- A check while Agent stages: an edit is not reviewed, only the hand-in.
- The refused errors on the viewer's process page. Agent shows them in chat, as it does today for a
  broken reference.
- Shortening the rest of the tool description, so that the operations also fit in 4,096 characters.
