# Round 39: process is process, and rules are rules (issue #111)

Legend: 🟥 not built, already in a version of the plan Owner has seen; 🟧 not built, new or
changed since the version Owner last saw; 🟩 built.

## Goal

Agent had the definition "a policy says what must be true, and contains no process", and still mixed
the two for hours. After this round:

- Agent has a test for each sentence, where it writes, and wrong and right examples in the skill;
- a hand-in with a sentence in the wrong place is **refused**, and Owner can overrule that;
- what may not work, but is in the right place, is a **warning**, and Owner judges it.

Release 0.35.0, on #109's branch (0.34.0), which is on #110's (0.33.0).

## The principle

- **Error: something in the wrong place.** It breaks the definition, whatever the context. There are
  two, and they mirror each other: a rule in a step, and a process in a rule.
- **Warning: the right thing in the right place that may not work.** That depends on how one reads the
  workflow. There are two: a rule at a step that may not be able to meet it yet, and a loop that may
  never end.
- **Neither: an instruction with no rule.** It means "do it", with no expectation, and nothing checks it.

## Facts, from the code and a test

- `WRITING_RULES` (447 characters) starts about 4,570 characters into the `workflow_stage` description
  (11,379 characters). Claude Code's documentation says that it cuts a description at 4,096 characters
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

- 🟧 **Q1. Must each line of a step refer to a rule?** First: by default, and Agent tells Owner of each
  exception. Then Owner made it simpler, and that counts: "A line with no policy is perfectly allowed, it
  means "do it", but we are not going to check." So no error, no warning, and nothing to tell.
- 🟧 **Q2. Is there one form for a reference, "obey" or "following"?** No: "Formating should not be part of
  it as such. Drillmaster should just enforce the process is process and rules list rules." Point 6 of
  the issue goes out.
- 🟧 **Q3. Where does the guidance live?** A short description and the API in the tool, and a reference to
  the skill. Agent's one addition: the test itself stays in the tool, as Agent can stage without the skill.
- 🟧 **Q4. What does the review check?** "4 is a rule in process, which should be an error. 7 and 8 is an
  interpretation thing, so it should result in a warning."
- 🟧 **Q5. What does an error do?** "error refuse handin".
- 🟧 **Q6. What if Drillmaster is wrong?** "yes, owner can overrule as always".

## Questions for Owner

- 🟧 **Q7. Which sentences can be an error?**
  - **Recommended:** only a sentence that the staged changes write: it was not in that step or rule before.
    An old mistake never stops a change that did not make it. One effect: when a step is split, or taken out
    and added again, its old sentences count as new.
  - The other ways: each sentence of a step or rule that is changed, so one new word makes Agent clean the whole
    text; or the whole workflow, so the next hand-in of a project stops until all of it is clean.
- 🟧 **Q8. How long does an overrule count?**
  - **Recommended:** for that sentence, until the staged change is applied or dropped. A hand-in after other
    edits does not ask again.
  - The other way: for one hand-in only.

## Decisions

### What Agent reads

- 🟧 **D1. The tool has the test, near its start.** `WRITING_RULES` moves to right after the first line of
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
- 🟧 **D2. "A step can have no rule" gets its meaning:** "An instruction can stand without a rule: Agent
  does it, and no gate checks it."
- 🟧 **D3. The skill gets a section, "Process or rule",** in the place of its one line today:
  - the test, and the two errors and two warnings of the principle;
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

  Warnings, which Owner judges:

  | May not work | Better |
  |---|---|
  | Step *write a draft* refers to the rule "A specification has Owner's approval." | The step where Owner approves refers to it. |
  | Step: "Correct each failure. Then go back to line 1." | Step: "Repeat until a review finds no failure, at most three times. Then ask Owner." |
- 🟧 **D4. `commit-workflow-changes`** says what to do with a refused hand-in: show Owner each error, with
  the sentence, why, and a text that fixes it. Owner fixes it (an edit, with Owner's yes, as always) or
  overrules it. The warnings are shown with the review.
- 🟧 **D5. The concept skill and the README** say it in one or two sentences each, where they describe the
  hand-in and the rules of a step.

### What the review does

- 🟧 **D6. The answer of the review gets two lists:**
  `{"errors": [{"kind", "at", "quote", "why", "fix"}], "warnings": [{"at", "why"}], "review": "..."}`.
  - `kind` is `rule_in_step` or `process_in_rule`. `at` is the step or the rule, as a reference. `quote` is
    the sentence, word for word.
  - A list that is left out is empty. A list that is no list makes the answer unreadable, as a missing
    `review` does today.
- 🟧 **D7. The prompt defines both errors, and what is none:**
  - `rule_in_step`: a sentence of an instruction that says what must be true of the result, or when such a
    requirement does not apply. The second is a rule also when it is written as an order ("Leave the mock out
    only when ...").
  - `process_in_rule`: a sentence of a rule that says what to do, in what order, or at which step.
  - None, in a step: an order that names its result ("Write a test for each function"), a condition on
    whether or when to do some work, a loop, a sentence that explains why, and an instruction with no
    reference.
  - None, in a rule: a fact about the result that can be checked, also when it speaks of time or of who made
    it ("a bug fix has a test that failed before it", "a review comes from a new agent"). Nothing in
    `verified_by` is an error: it says how to check.
  - In doubt, it is no error: the review can still say it in its text. The prompt says that this
    definition goes before the short one in the tool descriptions, which it also holds.
  - It gives each changed step and rule with its text before and after, and says to raise errors only on what
    the text after adds (Q7). The check of D8 decides.
  - The sentence that asks for gates with no reference goes out (Q1).
- 🟧 **D8. The code checks each error before it counts.**
  - `at` names a step (`rule_in_step`) or a rule (`process_in_rule`) of the workflow after the changes, read
    with `parseRef`, so with or without its kind and braces.
  - The quote is not empty, and stands in that text **as it is read**, with names, as the reviewer saw it
    (spaces, line breaks and capitals aside).
  - The sentence is new: it does not stand in that text before the staged changes. Both texts are compared
    with the names after the changes, so a renamed rule makes no sentence new.
  - An error on an old sentence is left out. One that names nothing or quotes nothing goes in the text of the
    review, under "Could not place", and refuses nothing.
- 🟧 **D9. An error that counts refuses the hand-in** (a `UserError`, 409). No number is used, and there is nothing
  to approve.
  - The refusal lists all errors at once, each with its sentence, why and a fix, then the warnings and the
    review. It says how Owner overrules, so an open session with old descriptions can go on.
  - It is stored as a new event, `stage_hand_in_refused`: the staging event it was made on, the errors, the
    review with its warnings, and the version it would make. So another session or machine can go on from it.
  - It is a plain event, as `stage_asked` is, and not one of the chain of staging events. So a refusal on one
    machine never makes an edit on another one ignored.
  - It stands while the staging event it was made on is the latest. So an edit, a rebase, a note, advice,
    a hand-in or a drop ends it, with no rule for each. The fold only stores the refusal, and whether it stands
    is worked out when it is read: with two clocks, it can come before the event it was made on.
  - When two hand-ins run at the same time, the second finds the refusal that stands, inside the project
    lock, and gives that one. It stores nothing.
  - `show` has it as `refused`, beside `before_hand_in`, and the line that a new session gets on the staged
    change says that the hand-in was refused.
- 🟧 **D10. Warnings stand at the top of the review's text,** as a list under "Warnings". So `show`, the
  question Owner answers, `query_logs` and the viewer show them, with no change of their own.

### Owner overrules

- 🟧 **D11. A new kind of question, `staged_overrule`, one for each error that stands.**
  - Its key has the refusal's event and the number of the error in it. Owner's words count since the refusal.
  - **Every `workflow_stage` call reads it first,** before the call does anything, while a refusal stands.
    So "keep the first, fix the second" counts, also when Agent's next call is the patch of the second. When
    that reading fails, the call stops with the reader's error, so no edit ends the refusal unread.
  - It is an extra question of those calls, as `staged_drop` is, and not one of `pendingOwnerQuestions`. So
    `work_item_status` and the hooks, which can not read it, do not show it.
  - It is accepted when Owner says that this sentence stays as it is, is no error, or is overruled. A bare
    "yes" counts only as an answer to Agent's question that asked for that. "Overrule all" counts for each.
  - A no, or a wish to fix it, decides nothing: the error stands. Drillmaster does not weigh whether Owner
    is right.
  - The prompt that reads Owner's words says this. #110 changes the same prompt, for edits only.
- 🟧 **D12. It is stored as a new plain event, `stage_overruled`,** with the kind, the sentence, where it stood, and
  Owner's words. It counts for **that sentence** and kind, until nothing is staged any more: applied, dropped, or its
  last change taken out (Q8).
  - A later error is the same one when its kind is the same and one of the two quotes holds the other. So a
    second mistake in the same step still refuses, and a renamed step asks nothing again. A sentence that got
    more words can match too, so D14 never hides one.
- 🟧 **D13. The next `hand_in`:**
  - nothing changed, and an error stands: the same refusal, with what was overruled in this call. No reviewer
    call and no new event, so trying again never gets a hand-in through;
  - nothing changed, and every error is overruled: it is handed in with the stored review. No second reviewer
    call, so no new error can turn up on the same text;
  - something changed: a new review. The prompt lists what Owner overruled and says not to raise it, and the
    code leaves out an error that is the same one (D12).
- 🟧 **D14. The review that is handed in says what Owner overruled,** in one line each, so that the approval
  and the history show it. When the sentence reads otherwise now, the line shows it as it is now beside the
  one Owner overruled.

## Build steps

- 🟧 **B1.** Merge #109's branch. Check the plan against it: the answers of `hand_in` and `show` (D9), the
  skills (D3, D4) and the description (D1). If a decision has to change, ask Owner first. Version 0.35.0.
- 🟧 **B2.** The answer of the review and its checks in `core/retro.ts` (D6 to D8, D10). Unit tests first.
- 🟧 **B3.** The two events (D9, D12), in each place that lists event types: `events.ts`, the fold in `state.ts`,
  the current types in `deprecated/index.ts`, `isPublishMoment` in `repositoryLayout.ts`, so that they are
  published at once, the kinds in `records.ts`, and the full-log fixture. They go in the `drillmaster` folder of the
  repository, where `stage_asked` goes; its test and the README line on that folder say so.
- 🟧 **B4.** The question `staged_overrule`: `questionKeyOf`, `wordsWindowOf`, `decideOwnerQuestion` and
  `buildOwnerWordsPrompt`. Then `stage`, `editStaged`, `handInStaged` and `show` in `app.ts`, and `stagingLine` in
  `hooks.ts` (D9, D11, D13, D14). API tests first.
- 🟧 **B4b.** `sandbox-seed.json` follows the new definitions. Today it has rules that say what to do ("If a test is
  wrong, fix it in a commit of its own"), so its hand-in would be refused, and no sandbox could be seeded.
- 🟧 **B5.** The description, the skills, the README and `docs/plans/README.md` (D1 to D5).
- 🟧 **B6.** Typecheck, all tests, bundle. Draft PR on #109's branch with `Closes #111`, in the stack.

## Tests

- 🟧 **T1.** Reading the answer: no lists, empty lists, a list that is no list, an unknown `kind`.
- 🟧 **T2.** D8: an `at` that names nothing, in each form it can be written; a step named for `process_in_rule`; an
  empty quote; a quote that is not there; one with other spaces, capitals or a line break; one that holds a
  reference; an old sentence in a changed text; a step whose only change is its gate, or a rule it refers to
  that got another name. Only a true error on a new sentence refuses.
- 🟧 **T3.** A hand-in with an error of each kind is refused, with both in one answer, no hand-in number used
  and nothing to approve. "Approve workflow x.y.z" after it approves nothing.
- 🟧 **T4.** Warnings alone: the hand-in goes through, and they stand at the top of the review.
- 🟧 **T5.** `hand_in` again with nothing changed: the same refusal, and the reviewer was called once. Then one of
  two errors of the same kind in one step is overruled: the other still refuses. Then both: handed in,
  still one reviewer call, and the review says what was overruled. The same with a restarted server.
- 🟧 **T6.** One line of Owner's overrules A and asks for the fix of B, and Agent's next call is the patch of B: at
  the next hand-in A does not count. The reviewer raises A again with a longer quote: still not. That
  sentence gets other words: it counts again. It gets "and a title" at its end: it does not refuse, and
  the review shows the new sentence.
- 🟧 **T7.** Words from before the refusal overrule nothing.
- 🟧 **T8.** `show` in another session gives the refused errors, and records an overrule. An edit, a rebase, a note
  and advice each end the refusal and keep the overrules. A drop, an apply and taking out the last change end both.
- 🟧 **T9.** Two machines: a refusal and an edit on the same staging event. The edit counts.
  A refusal whose clock puts it before the event it was made on still stands. Two hand-ins at the same time
  store one refusal.
- 🟧 **T10.** The description: `WRITING_RULES` ends inside its first 4,096 characters, and the whole stays
  under 16,384.
- 🟧 **T11.** The prompt of the review defines both errors and what is none, gives the texts before and after and what
  Owner overruled, and no longer asks for gates with no reference.
- 🟧 **T12.** A new session's line on the staged change says that it was refused. `work_item_status` does not show an
  overrule question.
- 🟧 **T13.** A staged change from before this version, with a hand-in that waits, can still be approved and
  applied.

## Verification

- 🟧 **V1.** `npm run typecheck`, `npm test`, `npm run bundle`, and CI green. No viewer code changes, so the
  viewer tests run in CI only.
- 🟧 **V2. Does Agent write better?** Fresh agents get the old and the new texts (description and skill), and the
  same six ideas that mix process and rule, none of them an example from the skill. Three runs each. Count
  the sentences in the wrong place, without knowing which text a run had. The new text must give fewer.
- 🟧 **V3. Is the real reviewer right?** Five runs with the real reviewer, on:
  - six planted mistakes, three of each kind, one of them an exception written as an order. Each must be
    found in at least four of five;
  - a draft that refers to an approval rule, and a loop with no end. Each must be a warning in at least four of
    five, and never an error;
  - correct texts close to the line: ten of D7's "None", and the whole rewritten seed. None may get an error,
    in any run.

  If not, the prompt is changed and all is run again. The numbers go in the PR.
- 🟧 **V3b. Does the real reader read an overrule?** Five runs each, with two errors that stand: "that sentence
  stays"; "overrule all"; "yes" to "Shall I keep it as it is?"; "yes" to "Shall I fix it?"; "no, fix it"; and
  "yes" to a waiting edit. Only the first three overrule something, and the first only the sentence it is about.
  The third stages no edit that waits.
- 🟧 **V4.** The size of the description before and after, in the PR.
- 🟧 **V5.** Five sandboxes seed with the real reviewer. In one of them: stage a mixed rule and step, hand in, see the refusal,
  fix one, overrule one, hand in, approve, apply.

## Not in this round

- A project's own standards for how its texts are written (#87), such as "obey" for a reference.
- A check while Agent stages: an edit is not reviewed, only the hand-in.
- The refused errors on the viewer's process page. Agent shows them in chat, as it does today for a
  broken reference.
- Shortening the rest of the tool description, so that the operations also fit in 4,096 characters.
