# Round 39: process is process, and rules are rules (issue #111)

Legend: 🟥 not built, already in a version of the plan Owner has seen; 🟧 not built, new or
changed since the version Owner last saw; 🟩 built.

## The definition

Everything in this plan follows from this. The three lines on errors and warnings are Owner's own.

> Process names the work to do. It stands in a step.
> Policy sets a requirement that the work or its result must meet. It stands in a rule.
>
> Process in policy is an error.
> Policy in process is an error.
> Sub optimal process or policy is a warning.

There are no other rules and no exceptions. An example only shows how to use it. An error refuses the hand-in, and Owner can overrule
it. A warning informs Owner, who has nothing to decide.

## Goal

Agent had the text "a policy says what must be true, and contains no process", and still mixed the two for hours. After this round:

- Agent has the definition where it writes, and examples in the skill;
- the hand-in uses the same definition: an error refuses it, a warning informs;
- Owner can overrule an error, and the overrule stays with the notes of the step or rule.

Release 0.35.0, on #109's branch (0.34.0), which is on #110's (0.33.0).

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
- The definition, given to Claude the way Drillmaster calls its reviewer, with 44 instructions and rules: the same verdicts on
  errors in 10 of 10 runs, and no correct text got an error. It missed two errors in each run, where the policy is tucked into an order: "Write the endpoint with a test" and "Take a
  screenshot of each page in both themes". One more line, "It is also an error when a step repeats what a rule requires", caught
  both in 10 of 10 runs, but it gives another reason than Owner's, so it is not used. The rest of the prompt (the tools, a real workflow) was not in the test.

## Owner's answers

- 🟩 **Q1. Must each line of a step refer to a rule?** First: by default, and Agent tells Owner of each
  exception. Then Owner made it simpler, and that counts: "A line with no policy is perfectly allowed, it
  means "do it", but we are not going to check." So no error, no warning, and nothing to tell.
- 🟩 **Q2. Is there one form for a reference, "obey" or "following"?** No: "Formating should not be part of
  it as such. Drillmaster should just enforce the process is process and rules list rules." Point 6 of
  the issue goes out.
- 🟩 **Q3. Where does the guidance live?** A short description and the API in the tool, and a reference to
  the skill. Agent's one addition: the test itself stays in the tool, as Agent can stage without the skill.
- 🟩 **Q4. What does the review check?** "4 is a rule in process, which should be an error. 7 and 8 is an
  interpretation thing, so it should result in a warning."
- 🟩 **Q5. What does an error do?** "error refuse handin".
- 🟩 **Q6. What if Drillmaster is wrong?** "yes, owner can overrule as always".
- 🟩 **Q4b. What does Owner do with a warning?** "Owner should not judge a warning, he should just be aware of it."
- 🟩 **Q4c. The principle:** error is "process that is not process" and "policy that is not policy"; warning is "process or
  policy that might not work as intended"; "There is no neither." Q10 has the words that count.
- 🟩 **Q4d. What are process and policy?** Owner showed that the same intention can be put as either: "If a test is wrong, fix it in
  its own commit" and "Failing tests are fixed in its own commit". "Thats a policy".
- 🟩 **Q7. Which sentences can be an error?** "it should look at the content of the updated step and judge
  that." So the whole step is judged as it is after the change, old sentences too.
- 🟩 **Q8. How long does an overrule count?** Not in a hidden memory: "I don't mind the idea of having a notes
  field per step either, which will make it much more flexible. I think we should include the notes field and
  introduce the memory. It should be limited in length, so it don't bloat it too much."
- 🟩 **Q9. Can Agent write an overrule in the notes?** No: a note counts as an overrule only when it comes from
  Owner's own words. Agent can propose other notes. ("sounds like a good idea")

- 🟩 **Q10. What are an error and a warning?** "Process in policy is an error." "Policy in process is an error." "Sub optimal process
  or policy is a warning." These are used everywhere: in the judgement, the tool, the skill and this plan.

## Agent's additions

Not Owner's words. Owner approved them with the plan:

- 🟩 **A1.** Only an instruction and the text of a rule can have an error. The other fields can get a warning.
- 🟩 **A2.** A rule gets notes too, not only a step. Notes hold at most 500 characters, and the kept sentences do not count.
- 🟩 **A3.** Agent does not see the notes while it does the work of a step.

## Decisions

### What Agent reads

- 🟩 **D1. The tool has the definition, near its start.** `WRITING_RULES` moves to right after the first line of
  the description, inside the first 4,096 characters, and becomes:

  > Before you write a step or a rule, load /drillmaster:stage-workflow-change: it has examples.
  > Process names the work to do. It stands in a step.
  > Policy sets a requirement that the work or its result must meet. It stands in a rule.
  >
  > Process in policy is an error.
  > Policy in process is an error.
  > Sub optimal process or policy is a warning.
  > An error refuses the hand-in. A warning informs Owner.

  391 characters, 56 fewer than today. The build measures the description before and after. The definition is one shared text, which
  the prompt of the review and a test on the skill use too.
  - In a session that loads the tool at its start, the end of `hand_in` and `rebase` then fall past the cut.
    That is accepted: the skills say both.
- 🟩 **D2. "A step can have no rule" gets its meaning:** "An instruction can stand without a rule: Agent
  does it, and no gate checks it."
- 🟩 **D3. The skill gets a section, "Process or policy",** in the place of its one line today: the definition, and the examples
  below. Then how to put an error right:
  1. Is there a requirement in the sentence, or behind it? Write it as a rule, and refer to it from the step.
  2. If there is none, it is only about what to do or when: it goes in a step.

  Errors:

  | Wrong | Why | Right |
  |---|---|---|
  | Rule: "If a test is wrong, fix it in its own commit." | Process in policy | Rule: "Failing tests are fixed in their own commit." |
  | Rule: "Owner must approve the objective before the specification is written." | Process in policy: an order of work | Rule: "An objective has Owner's approval." The steps have the order. |
  | Rule: "The maximum is three reviews. Then Owner decides." | Process in policy: when to stop, and what to do next | Step: "Repeat the review until it finds nothing, at most three times. Then ask Owner." |
  | Step: "Write the specification. It must have a mock." | Policy in process | Step: "Write the specification, following {{rule spec "has a mock"}}." Rule: "A specification has a mock." |
  | Step: "Write the specification with a mock." | Policy in process: the mock is a requirement | The same step and rule as above. |
  | Step: "Make sure that all tests pass." | Policy in process | Step: "Run the tests and fix the cause of each failure, following {{rule tests pass}}." Rule: "All tests pass." |
  | Step: "Ask Owner to review the PR. Do not merge." | Policy in process: the second sentence | Step: "Ask Owner to review the PR, and wait for the answer, following {{rule pr "merged with approval"}}." Rule: "A PR is merged only with Owner's approval." |
  | Step: "Leave the mock out only when Owner says that it is not necessary." | Policy in process: when a requirement does not hold | Rule: "A specification has a mock, unless Owner says that it is not necessary." |

  Warnings:

  | Sub optimal | Better |
  |---|---|
  | Step *write a draft* refers to the rule "A specification has Owner's approval." Its gate rejects each correct draft. | The step where Owner approves refers to it. |
  | Step: "Correct each failure. Then go back to line 1." It never ends. | Step: "Repeat until a review finds no failure, at most three times. Then ask Owner." |

  It also says that Owner sees the final text, with its rules, before the question: in a message of its own, or in the
  question itself, as the question can cover the text above it. #109 gives the way to read that text.
- 🟩 **D4. `commit-workflow-changes`** says what to do with a refused hand-in: show Owner each error, with
  the sentence, why, and a text that fixes it. Owner fixes it (an edit, with Owner's yes, as always) or
  overrules it. The warnings are shown with the review, for Owner to know: Agent asks
  nothing about them, and the approval needs no answer to them.
- 🟩 **D5. The concept skill and the README** say it in one or two sentences each, where they describe the
  hand-in and the rules of a step.

### What the review does

- 🟩 **D6. The answer of the review gets two lists:**
  `{"errors": [{"at", "quote", "why", "fix"}], "warnings": [{"at", "why"}], "review": "..."}`.
  - `at` is the step or the rule, as a reference. It also says which error it is: policy in process at a step, process in policy at a
    rule. `quote` is the sentence, word for word. `fix` is a text that puts it right.
  - `review` is a short summary. A problem stands in one of the lists, never only there.
  - A list that is left out is empty. A list that is no list makes the answer unreadable, as a missing
    `review` does today.
- 🟩 **D7. The prompt of the review is this,** in the place of its instructions today:

  > You are Drillmaster. Agent hands in the workflow changes below for Owner's approval.
  >
  > Process names the work to do. It stands in a step.
  > Policy sets a requirement that the work or its result must meet. It stands in a rule.
  >
  > Process in policy is an error.
  > Policy in process is an error.
  > Sub optimal process or policy is a warning.
  >
  > Judge the instructions and rules that the changes add or change, each as a whole.
  > An instruction names only the work. What the result must have or be is policy, also inside the same sentence.
  > Skip the sentences in `kept`: Owner keeps them.

  - After it comes what the prompt has today: the staged changes, the tools, the workflow before and after, the open work items and the
    scoreboard. Then the form of the answer (D6).
  - It names the steps and rules that the changes add or change (Q7), and gives the kept sentences of each as a list, `kept` (D12).
  - Today's request for gates that refer to no rule goes out (Q1), and so does "You only inform".
  - "An instruction names only the work ..." came with the build, as V3 failed without it (see "What V2 to V4 found").
  - The last line said "Skip the sentences that Owner has decided to keep". It named no list, and the reviewer skipped a sentence that nobody kept.
  - No special case is added. If V3 fails on a kind of sentence, the text is changed as little as it takes, and Owner is told.
- 🟩 **D8. The code checks each error before it counts.**
  - 🟩 `at` names a step or a rule of the workflow after the changes, read with `parseRef`, so with or without its kind and braces.
  - The quote is not empty, and stands in that text **as it is read**, with names, as the reviewer saw it
    (spaces, line breaks and capitals aside, and a backslash before a quote, as the reviewer reads JSON).
  - 🟩 `at` is a step or rule that the staged changes add, or of which they change any field but its notes and kept sentences (Q7).
    A rule or label that got another name changes no step that refers to it. An error elsewhere is left out.
  - 🟩 The quote is widened to the whole sentences it touches in that text. A sentence ends at a line break, or
    at a `.`, `!` or `?` with a space after it. A list marker ("1. ", "- ") is no part of it. That is what Owner overrules, and what is compared, one
    sentence at a time. The stored text is what is split, and each sentence is then shown with names to match the quote.
  - 🟩 Errors on the same sentences of the same part are one error.
  - 🟩 An error is left out when Owner keeps each of its sentences (D12).
  - One that names nothing or quotes nothing becomes a warning, "Could not place", with what it said.
- 🟩 **D9. An error that counts refuses the hand-in** (a `UserError`, 409). No number is used, and there is nothing
  to approve.
  - The refusal lists all errors at once, each with its sentence, why and a fix, then the warnings and the
    review. It says how Owner overrules, so an open session with old descriptions can go on.
  - It is stored as a new event, `stage_hand_in_refused`: the staging event it was made on, the errors, and
    the review with its warnings. So another session or machine can go on from it.
  - It is a plain event, as `stage_asked` is, and not one of the chain of staging events. So a refusal on one
    machine never makes an edit on another one ignored.
  - 🟩 It stands while the staging event it was made on is the latest. So an edit, a rebase, the version's note, advice, a hand-in or
    a drop ends it, with no rule for each. The fold keeps the first refusal for each staging event, and whether one stands is
    worked out when it is read: with two clocks, it can come before the event it was made on.
  - When two hand-ins run at the same time, the second finds the refusal that stands, inside the project
    lock, and gives that one. It stores nothing.
  - `show` has it as `refused`, beside `before_hand_in`, and the line that a new session gets on the staged
    change says that the hand-in was refused.
- 🟩 **D10. Warnings stand at the top of the review's text,** as a list under "Warnings". So `show`, the
  question Owner answers, `query_logs` and the viewer show them, with no change of their own. `show` and `hand_in` already have `warnings`, on
  the checks that a change takes away: Owner gets both as the same kind of information.

### Notes

- 🟩 **D11. A step and a rule each get `notes`:** a short, optional text about how the step or rule is written, and why.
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
- 🟩 **D12. An overrule is kept with the notes,** in a list of its own beside the text, `kept`: the sentences that Owner keeps.
  - Agent and the reviewer read it as a list. Owner sees each as a line under the notes: `Owner keeps: "All tests must pass."` So
    nothing is hidden, and no text of Agent's can be taken for an overrule. The list needs no limit: each entry is a sentence of the
    step or rule itself.
  - It counts for as long as that sentence stands there with the same words (spaces and capitals aside). When it changes or
    goes, the entry goes too. New notes, or "", leave the list.
  - An overrule is stored as a new plain event, `stage_overruled`: the refusal, the number of the error, the GUID of the step or rule, the
    sentence as the workflow stores it, and Owner's words. It is no staged change and not in the chain, as `stage_asked` is not. So
    it ends no refusal, moves no number, uses up none of Owner's words and leaves Agent's waiting question. One Owner line can
    overrule one error and ask for the fix of another.
  - It counts for the staged change it was made on, until that is applied, dropped, or its last change is taken out. The
    refusal and the overrule say which event began it, and are matched with it when read. An overrule from another machine that comes in
    after the approval still counts, as it is Owner's own words. The workflow after the staged changes has each such sentence in `kept`, where the part and the sentence are
    there. So a renamed rule changes nothing, and an edit or a rebase is never stopped by an overrule.
  - `show`, the approval and the history list what Owner keeps. The applied version has it.
  - No operation of Agent's adds to the list. To take one back, Agent stages `release_sentence {at, sentence}`, with Owner's yes. It is
    a patch. It takes back only what the applied workflow keeps, and is refused when staged if that is not there; later it does
    nothing when the sentence is gone. Before the apply, Owner has the sentence fixed instead.
  - Overrules are added after all staged changes. So a sentence that was released and is overruled again is kept.
  - `whatChangeDid` and `partsOf` in `core/stage.ts` leave `kept` out, so a kept or released sentence that goes stops no rebase and
    no edit.

### Owner overrules
- 🟩 **D13. A new kind of question, `staged_overrule`, one for each error that stands.**
  - Its key has the refusal's event and the number of the error in it. Owner's words count since the refusal.
  - **Every `workflow_stage` call reads it first,** before the call does anything, while a refusal stands.
    So "keep the first, fix the second" counts, also when Agent's next call is the patch of the second. When
    that reading fails, the call stops with the reader's error, so no edit ends the refusal unread. `show` ends
    nothing, so it answers, with the reader's error.
  - One reading can overrule more than one error.
  - It is an extra question of those calls, as `staged_drop` is, and not one of `pendingOwnerQuestions`. So
    `work_item_status` and the hooks, which can not read it, do not show it.
  - It is accepted when Owner says that this sentence stays as it is, is no error, or is overruled. A bare
    "yes" counts only as an answer to Agent's question that asked for that. "Overrule all" counts for each.
  - A no, or a wish to fix it, decides nothing: the error stands. Drillmaster does not weigh whether Owner
    is right.
  - The prompt that reads Owner's words says this.
  - An error stands while Owner does not keep each of its sentences. When Owner's words did not overrule it, `refused` and
    the repeated refusal say why, as an apply does today.
- 🟩 **D14. The next `hand_in`:**
  - nothing changed, and an error stands: the same refusal, with what was overruled in this call. No reviewer call and no new
    event, so trying again never gets a hand-in through;
  - nothing changed, and none stands: it is handed in with the stored review. No second reviewer call, so no
    new error can turn up on the same text;
  - something changed: a new review.

## Build steps

- 🟩 **B1.** Merge #109's branch (0.34.0, checked for this version of the plan). `show` and `hand_in` answer from
  `core/stagedAnswers.ts`, which gets `refused` (D9). If a decision has to change, ask Owner first. Version 0.35.0.
- 🟩 **B2.** The answer of the review and its checks in `core/retro.ts` (D6 to D8, D10). Unit tests first.
- 🟩 **B3.** The two events (D9, D12), in each place that lists event types: `events.ts`, the fold in `state.ts`,
  the current types in `deprecated/index.ts`, `isPublishMoment` in `repositoryLayout.ts`, so that they are
  published at once, the kinds in `records.ts`, and the full-log fixture. They go in the `drillmaster` folder of the
  repository, where `stage_asked` goes; its test and the README line on that folder say so. The staged state gets the ID of the
  event that began it (today only the time).
- 🟩 **B3b.** The notes (D11, D12): the documents in `core/workflow.ts`; the operations, their level (`levelOfOp`,
  `changesWhatAgentDoes`), `textsOf` and the fall of a kept sentence in `core/retro.ts`; `readable` in `core/refs.ts`;
  `applyStagedChanges`, which every reader of the staged workflow gives the overrules (`handInVersion`, `stagedAskEffect`,
  `stagedAnswers.ts`, `workflowPage.ts`, `handInStaged`, `applyStaged`), `whatChangeDid` and `partsOf` in
  `core/stage.ts`;
  `partsOf` in `core/find.ts`; the stage view of `workflow_get` (`StepView` in `core/state.ts`); `stagedPreview`, `stagedList` and
  `applyStaged`. Unit tests first.
- 🟩 **B3c.** The viewer shows the notes and kept sentences of a step and a rule, only where there are some, the kept
  sentences set apart from the text, and what a staged change does to them: `processOf` and `policiesOf` in `core/workflowPage.ts`, `StepProcess.tsx`, `PoliciesPage.tsx` and
  `policiesChangedIn` in `ProjectNav.tsx`. Its tests first.
- 🟩 **B4.** The question `staged_overrule`: `questionKeyOf`, `wordsWindowOf`, `decideOwnerQuestion` and
  `buildOwnerWordsPrompt`. Then `stage`, `editStaged`, `handInStaged` and `show` in `app.ts`, and `stagingLine` in
  `hooks.ts` (D9, D13, D14). API tests first.
- 🟩 **B4b.** `sandbox-seed.json` follows the definition. Today it has process in rules ("If a test is
  wrong, fix it in a commit of its own") and policy in steps ("Each commit does one thing"), so its hand-in would be
  refused, and no sandbox could be seeded.
- 🟩 **B5.** The description, the skills, the README and `docs/plans/README.md` (D1 to D5), with what notes are for, in
  one or two sentences each. The operations in the description get `notes` and `release_sentence`, and the staging skill says
  how an overrule is taken back. The `hand_in` line says that an error refuses.
- 🟩 **B6.** Typecheck, all tests, viewer tests, bundle. Draft PR on #109's branch with `Closes #111`, in the stack.

## Tests

- 🟩 **T1.** Reading the answer: no lists, empty lists, a list that is no list.
- 🟩 **T2.** D8: an `at` that names nothing, in each form it can be written; a stage named as `at`; an
  empty quote; a quote that is not there; one with other spaces, capitals or a line break; one that holds a
  reference; half a sentence; escaped quotes; two
  errors on one sentence; a sentence in a numbered list. An old sentence in a changed step, and in a step whose only change is its gate, refuses. One in
  an unchanged step does not, nor in a step that refers to a renamed rule, nor in one with only new notes, or a kept or
  released sentence. An error on two
  sentences that Owner kept one by one does not refuse.
- 🟩 **T3.** A hand-in with an error of each kind is refused, with both in one answer, no hand-in number used
  and nothing to approve. "Approve workflow x.y.z" after it approves nothing.
- 🟩 **T4.** Warnings alone: the hand-in goes through, they stand at the top of the review, and no question to Owner is
  about them.
- 🟩 **T5.** `hand_in` again with nothing changed: the same refusal, and the reviewer was called once. Then one of
  two errors of the same kind in one step is overruled: the other still refuses. Then both: handed in,
  still one reviewer call, and `show` and the approval list both sentences. The same with a restarted server.
- 🟩 **T6.** One line of Owner's overrules A and asks for the fix of B, and Agent's next call is the patch of B: both
  count, and at the next hand-in A does not. The reviewer raises A again with a part of it: still not. That
  sentence gets other words: it counts again. A waiting question of Agent's is still there after an overrule, and the staged
  changes have the same number.
- 🟩 **T6b.** After the apply, a new change of that step does not refuse on A. `release_sentence`, with Owner's yes: the next
  change of the step refuses on it. New notes, and "", release nothing.
- 🟩 **T6c.** No edit or rebase of Agent's adds to `kept`. Notes that say "Owner keeps: ..." overrule nothing.
- 🟩 **T6d.** Notes: 500 characters pass and 501 do not; "" removes them; a rename follows; a notes-only change is a patch, and
  shows as an edit of the step or rule; they are not in Agent's step nor in the gate's prompt; a reference in them
  attaches no rule. `workflow_get`, whole and by stage, and `workflow_find` give the notes and the kept sentences.
- 🟩 **T6e.** After an overrule, each of these is staged and does not fail: an earlier change is patched; the sentence is reworded,
  and then put back, and is kept again; the change that added the step is patched to another name, or removed; a rebase
  onto a version that renamed a rule the sentence refers to, which stays kept, or that released a sentence which a staged change
  rewords. A released sentence that is overruled again is kept. A release of a sentence that then goes does not stop the other edits.
- 🟩 **T7.** Words from before the refusal overrule nothing. When the reader fails, `show` answers and every other call stops.
  The refusal says why words did not overrule.
- 🟩 **T8.** `show` in another session gives the refused errors, and records an overrule. An edit, a rebase, a note
  and advice each end the refusal and keep the overrules. A drop throws both away. An apply puts the overrules in the version.
- 🟩 **T9.** Two machines: a refusal and an edit on the same staging event. The edit counts.
  A refusal whose clock puts it before the event it was made on still stands. Two hand-ins at the same time
  store one refusal. 🟩 Two machines with a refusal each: the first counts. A late refusal
  on an older event replaces nothing. Two machines each overrule another error: both count. An overrule that comes in after the
  staged change was dropped or applied counts for nothing.
- 🟩 **T10.** The description: `WRITING_RULES` ends inside its first 4,096 characters, and the whole stays
  under 16,384, now with `notes`.
- 🟩 **T11.** The prompt of the review has the definition, names the changed steps and rules, gives
  `kept` as a field of its own, and no longer asks for gates with no reference nor says "You only inform". The skill, the
  description and the prompt have the definition word for word.
- 🟩 **T12.** A new session's line on the staged change says that it was refused. `work_item_status` does not show an
  overrule question.
- 🟩 **T12b.** The viewer: notes on a step and on a rule, a staged change of them, nothing where there are none, and
  notes that say "Owner keeps" do not look like a kept sentence.
- 🟩 **T13.** A staged change from before this version, with a hand-in that waits, can still be approved and
  applied.

## Verification

- 🟩 **V1.** `npm run typecheck`, `npm test`, the viewer tests, `npm run bundle`, and CI green.
- 🟩 **V2. Does Agent write better?** Fresh agents get the old and the new texts (description and skill), and the
  same six ideas that mix process and policy, none of them an example from the skill. Three runs each. Count
  the errors by the definition, without knowing which text a run had. The new text must give fewer.
- 🟩 **V3. Is the real reviewer right?** Every sentence is new: in neither the prompt nor the skill. Its right verdict is written down
  before the first run, from the definition. Five runs, on:
  - eight planted errors, four of each kind, among them a requirement worded as an order, one worded as a ban, two tucked into an order
    ("with a test", which the test above missed), and one old sentence in a changed step. Each must be found in at least four of five;
  - four that are sub optimal: a rule its step can not meet yet, a loop with no end, a rule nobody can check, and a fact as a rule. Each must be a warning
    in at least four of five, and never an error;
  - twelve correct sentences close to the line, among them a reference in a sentence by itself, a condition, the end of a loop that a rule also names, a reason and a fact in a step and
    in a rule, a policy about how the work was done, and a gate with no rule. None may get an error in any run, and the gate with no
    rule no warning either;
  - a kept sentence, which may not get an error in any run, and a planted error whose notes say "Owner keeps" on it, found in at
    least four of five;
  - the rewritten seed: no error in any run. The number of warnings is told, as Owner reads each one.

  If not, the prompt is changed and all is run again, with new sentences for what failed. The numbers go in the PR.
- 🟩 **V3b. Does the real reader read an overrule?** Five runs each, with two errors that stand: "that sentence
  stays"; "overrule all"; "yes" to "Shall I keep it as it is?"; "yes" to "Shall I fix it?"; "no, fix it";
  "yes" to a waiting edit; and "keep the first, fix the second". Only the first three and the last overrule something, and the
  first and the last only the sentence they are about.
  The third stages no edit that waits.
- 🟩 **V4.** The size of the description before and after, in the PR.
- 🟩 **V5.** Five sandboxes seed with the real reviewer. In one of them: stage a mixed rule and step, hand in, see the refusal,
  fix one, overrule one, hand in, approve, apply; see the note in the viewer, and change the step again.

## What V2 to V4 found

- **V3, without the line "An instruction names only the work ...".** The reviewer let policy inside an order through, such as "Write the
  import script with a dry-run mode": eight sentences of that kind in one hand-in, and none found in five runs. So D7 got that one line. An
  example in its place did not help, and a shorter form of the line lost warnings.
- **V3, with it, on the planned set** (new sentences, two times five runs): each of the nine planted errors in all ten runs, no error on any
  of the correct sentences, and none on the kept one. Three of the four sub optimal ones got their warning in all ten runs; a fact
  written as a rule in seven of ten, so under the bar of four of five.
- **V3, the seed:** no error in any run, and six to eight warnings. The new line found two errors in the first new version of the seed ("Write the plan as a numbered
  list", and two green runs that no rule asked for). Both are put right.
- **Known limit:** a ban after a stop in the same case ("If it fails, stop and tell Owner. Do not publish the page.") was found in none of
  five runs. A ban by itself was found in four of five.
- **The texts of the steps and rules to judge stand in the list itself** (D7), not only their names, with the kept sentences.
- **V3b:** all seven cases right in five of five runs.
- **V2:** six workflows with the old texts had 14 errors, and six with the new texts had none, counted without knowing which text a workflow
  came from. Four more were no valid workflow (a label's name), and are not in the count.
- **V4:** the description of `workflow_stage` went from 11,930 to 12,561 characters. The definition ends at character 1,230.

## What the review of the build found

Three faults, each shown in a test first and put right:

- A name with a full stop in a reference could move an error to the sentence after it, or break the hand-in (D8).
- A rebase could add or drop a `release_sentence` without Owner's yes (D12).
- When Drillmaster could not read Owner's overrule, `show` could stage a waiting edit, which ended the refusal and lost the overrule (D13).

## What the rehearsal of the test guide found

- With nothing kept, the reviewer took the only sentence of a new step for one that Owner keeps: the error was missed in five of five runs on that
  prompt. With the line that names `kept` it was found in five of five.
- The planned set again with the final prompt, five runs: each planted error in all five, no false error, three of the four warnings in all five.
  A fact written as a rule got its warning in two of five. The seed: no error in three runs.
- A release alone is not judged (D8). The sentence is judged when the step or rule is next changed.

## Not in this round

- Notes that Agent reads while it does the work of a step.
- A project's own standards for how its texts are written (#87), such as "obey" for a reference.
- A check while Agent stages: an edit is not reviewed, only the hand-in.
- The refused errors on the viewer's process page. Agent shows them in chat, as it does today for a
  broken reference.
- Shortening the rest of the tool description, so that the operations also fit in 4,096 characters.
