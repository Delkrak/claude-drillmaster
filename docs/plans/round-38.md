# Round 38: answers about the staged change are short, and Agent opens what it needs (issue #109)

Legend: 🟥 not built, already in a version of the plan Owner has seen; 🟧 not built, new or
changed since the version Owner last saw; 🟩 built.

## Goal

Owner shapes a workflow change with Agent over many edits. Today each accepted edit gives Agent the
whole staged change back, every text of it, though Agent just wrote the one part that changed. In one
real session 23 edits gave back 567,248 characters.

**The one rule: answers are short, and Agent opens what it needs.** Each call does one thing, much
like git:

| Agent wants to | It calls | It gets |
|---|---|---|
| Make a change | `add`, `patch`, `remove` | staged or not and why, its number and level, the version, what is broken, and warnings |
| See what is staged | `show` | the list of changes, and where the hand-in stands |
| Look at one change | `show {n}` | that change, exactly as it was staged |
| See the result | `workflow_find`, `workflow_get` with `version: "staged"` | the workflow as if it was committed |
| Ask for Owner's approval | `hand_in` | the review, the list, and the warnings |

Drillmaster writes no summary of what a change does. Agent reads the real thing.

Release 0.34.0, on #110's branch (0.33.0). #111 comes on top (0.35.0).

## Measured

In characters of the answer's text. "Today" is 0.32.0. "Proposed" is a prototype, on a made-up staged
change of 5 small changes, so it is a guide only; the build measures the real answers (V2).

| Call | Today | Proposed |
|---|---|---|
| `add`, the 5th change | 3,487 | 417 |
| `patch` | 3,633 | 457 |
| `remove` | 3,106 | 479 |
| `add` that leaves an unused rule | 3,736 | 673 |
| `note` | 3,378 | 114 |
| `show` | 3,264 | 1,030 |
| `show {n}` | not possible | 841 |
| one step with `version: "staged"` | not possible | 2,811 |
| one stage with `version: "staged"` | not possible | 4,707 |
| `hand_in` | 5,228 | 2,257 |

With 10 changes of 1,500 to 2,000 characters, today: `add` 20,628, `show` 20,334, `hand_in` 26,950, and
all 10 `add` calls together 116,351.

**The build, measured (V2).** The fixture of T2, ten changes of about 1,900 characters each, on 0.33.0
(#110's branch) and on 0.34.0:

| Call | 0.33.0 | 0.34.0 |
|---|---|---|
| `add`, the 1st change | 2,835 | 501 |
| `add`, the 10th change | 22,886 | 499 |
| all 10 `add` calls | 128,514 | 4,998 |
| `patch` | 22,611 | 511 |
| `remove` | 20,503 | 562 |
| `note` | 22,240 | 68 |
| `show` | 22,126 | 4,750 |
| `show {n}` | not possible | 1,712 |
| one step with `version: "staged"` | not possible | 1,980 |
| `hand_in` | 26,717 | 5,556 |

## What Owner decided

- Agent reads final texts with `version: "staged"`, in the two tools that already read the workflow.
- At a hand-in, Agent shows Owner the short list in chat, and any full text when Owner asks.
- What waits for Owner is only the question, without the changes, the note and the review again.
- Simple, transparent tools: no summary of a change by Drillmaster, and a short hand-in too.
- A gate that stops checking a rule is a warning.
- An edit says the level of its change.

**What this gives up:**

- Issue #109 asks that an edit says which rules each gate checks now. It warns only of the rules a gate no
  longer checks: for the rest, Agent reads the step with `version: "staged"`, which lists them.
- At a hand-in, Agent does not have every full text in front of it. A new session must open a change
  before it explains it to Owner. The skill says so (D8), and nothing enforces it.

## Decisions

### The answers

- 🟩 **D1. `add`, `patch` and `remove` answer in short:**
  - `edited`: a row `{edit, n, change, level}` for each edit staged during the call. It is a list
    because Owner's yes to Agent's waiting question can stage that edit in the same call. The rows are
    found by following the staging events of the call. `edit` is the action Agent called: `patch`, not
    the stored `amend`. `n` is where the change stands after the call; for a change that is out after
    it, the number it had just before it went, and no `level`.
  - `changes` (how many are staged), `after_version`, `decided_in_chat`, and the note.
  - Only when there: `warnings` that this call brought (D5), `before_hand_in` (whole, as
    today), `workflow_moved` (`from`, `to` and what to do, without the list of what moved),
    `dropped_in_upgrade`, and `does_not_apply` when the staged changes no longer apply (then without
    `after_version` and `warnings`, and with `?` as the level). An edit can leave that behind: it is
    checked before the same call stages Agent's waiting question.
  - The note keeps #110's sentence: a yes stages one change, so stage the next change that Owner's line
    named, or ask Owner about it. After a `remove` with changes behind it, it says instead that each later
    change now has one number less.
  - `decided_in_chat` names the parts that a patch changed (its line, its purpose, its operations), and
    does not repeat their texts, as it does today. The question that Owner and the reader get keeps
    the full words, as a yes is a yes to all of it.
  - A withdrawn hand-in is said once, in `decided_in_chat` or in the note.
  - After the last change is taken out: `staged: null`, as today, with the `edited` row.
  - Not in it: the purpose, the operations, the other changes, and an empty `hand_in`.
  - A refusal stays as it is.
- 🟩 **D2. `note`, `advice` and `rebase` answer in short too:** `version_note`, `redo_advice` or
  `rebased` (the numbers of the changes whose operations were rewritten), then `after_version` and what
  D1 gives only when there. They have `edited` and
  `decided_in_chat` when the call staged the waiting question. The note says when a hand-in was
  withdrawn. A rebase with nothing to do writes no event, so a hand-in stands, and the note says that
  nothing changed.
- 🟩 **D3. `show` gives the list:** per change `n`, its line, its purpose and its level. Then `staged_on`,
  `after_version`, `level`, `version_note`, `redo_advice`, `hand_in`, and what D1 gives only when there, with
  the list of what moved. Also as today: the edits of other machines that were ignored.
  - Agent's own waiting question is there whole, with its operations: nothing else holds that edit.
    This is the only difference from `hand_in` (D5), which has it as one line that names the edit,
    without texts.
  - All the `warnings` (D5) are there, also before a hand-in. So a new session can ask Owner about a
    hand-in that waits.
  - Nothing staged: `staged: null`, with the waiting question if there is one, as today.
  - One line at the end says how to read more: `show {n}`, and `version: "staged"`. A session that was
    open before the upgrade learns it there.
- 🟩 **D4. `show {n}` gives one change as it was staged:** `n`, its line, purpose, level and `ops`. No
  more, except `decided_in_chat` when the call decided something.
  - It reads Owner's words first, as `show` does. `n` counts after that.
  - An `n` that is not there is refused, as in `patch`.
  - When the staged changes do not apply, the level is `?`, as today, and the operations are still
    there: no edit is accepted then, so Agent drops the staged change and stages it again from them.
- 🟩 **D5. `hand_in` answers with the hand-in first** (`n`, `version`, `review`, `decided`: the same form, which
  the sandbox script and the skills read). Then the rest of D3, with Agent's waiting question as one line,
  and the note. One function makes both answers.
  - `warnings`: one line for each check or decision that the staged changes take away or alter, compared
    with the version they are staged on. It is the one thing Drillmaster works out, as a change's
    operations show only the new text and the new value:
    - a gate that no longer checks a rule: `step build "run the tests": no longer checks rule tests "run
      green"`. The line is the one `gateChanges` makes, without what the gate now also checks: that is no
      loss;
    - a `gate`, `if` or `skippable` of a stage or step that is another, old and new: `step plan "agree the
      plan": gate owner -> self`;
    - a step that is taken out, with the gate it had: `step deliver "Owner reviews the PR": taken out, its
      gate was owner`.
  - `show` and `hand_in` give all of them. An edit gives those it brought, so Agent hears of a slip at
    once (D8). A warning stops nothing.
  - What an edit brought is told by what was lost, not by the text: the GUID of the stage or step, with
    the GUID of the rule, or the field and its new value, or that it is taken out. So a step that only
    got another name brings none, and a gate that got one of two lost rules back brings none. For this,
    `gateChanges` also returns the lost rules.
  - Labels in an `if` are matched by GUID too (`withLabelsByGuid`, shared for stages), so a rename gives
    no line. A new step gives none. Without any, the key is left out.
- 🟩 **D6. What waits for Owner (`waiting_for_owner`)** has only each question's `header` and `question`, and
  `still_waiting_because` when Owner's words did not decide it, in `show` and `hand_in`. Its `decides_on`
  repeats the changes, the note and the review. The reviewer that reads Owner's words still gets it,
  and so do the answers about work items.

### Reading the result

- 🟩 **D7. `workflow_find` and `workflow_get` take `version: "staged"`:** the workflow as the staged changes
  leave it, in the same form as a committed version, with `staged: true` and `staged_on`.
  - One function in `core/stagedAnswers.ts` finds the workflow for a `version`, for both tools: nothing given, a
    number, or `"staged"`. `app.ts` gives what it finds to `viewWorkflow` and `findWorkflowParts`.
  - Nothing staged, or changes that do not apply: refused, and it says which. A workflow that is not
    ready for a hand-in yet, for example with a broken reference, is not refused: that is normal while
    Owner shapes a change.
  - The workflow moved under the staged change: it reads the changes on the version they were staged
    on, and says `workflow_moved`. So Agent can read while it prepares the rebase.
  - A version that is not there, but is the one the staged change makes: the refusal names
    `version: "staged"`.
  - `workflow_find` finds stages, steps, policies, rules, labels and captures. The objective, the
    measures and the key pattern are in `workflow_get`. Its `scoreboard` is `null`, as nothing ran on
    that version.
  - Agent's waiting question is not in it: it is not staged.
  - They still only read: no words of Owner, and no event.

### What Agent is told

- 🟩 **D8. The descriptions and the skills** say the one rule, in few words. `n` is also for `show`.
  - `stage-workflow-change`: Agent opens a change with `show {n}` before it patches or rebases one that
    it did not write in this session. It reads a final text with `version: "staged"` before it shows it
    to Owner, and never writes it from memory. When an edit brings a warning that Owner did not ask for,
    Agent tells Owner, and patches the change with Owner's yes if it was a slip.
  - `commit-workflow-changes`: Agent shows Owner the list, each warning, the note,
    the redo advice and the review. It opens each change that it did not write in this session before it
    explains it. It shows a full text in chat when Owner asks. It always does so for a change to a label,
    the objective or a tool capture, and names a removed rule that no step used: the process page does
    not show those as changed.
- 🟩 **D9. A session that was open before the upgrade works on.** No call gets another form: `show` and
  every edit are called as before, and only the answers are shorter. `n` and `version` are in the old
  input schemas already, so `show {n}` and `"staged"` pass there too.
- 🟩 **D10. The README** says it in the tool table and in steps 13 and 14.

## Build steps

- 🟩 **B1.** Merge #110's branch. Check the plan against what it changed: the note of an edit, the
  description, the skill, and how many edits one call can stage (D1, T3). If a decision has to change,
  ask Owner first. Version 0.34.0.
- 🟩 **B2.** `warnings` in `core/stage.ts`, unit tests first (D5).
- 🟩 **B3.** The answers in `app.ts` (D1 to D6), API tests first.
- 🟩 **B4.** `version: "staged"` (D7), API tests first.
- 🟩 **B5.** Descriptions, skills, README, `docs/plans/README.md` (D8 to D10).
- 🟩 **B6.** Typecheck, all tests, bundle. Draft PR on #110's branch with `Closes #109`, in the stack.
  It says what this round leaves out of the issue.

## Tests

- 🟩 **T1.** `add`, `patch` and `remove` on a staged change of 10: the answer has the edited change's row, and
  no change's purpose or operations, and no other change's line. One patch gives a long new purpose. The
  `edit` of a patch is `patch`, and `level` is the change's own.
- 🟩 **T2.** The size, on 10 large changes as a fixture in `server/test/fixtures`: each edit of the
  fixture, which brings no warning, is under 1,000 characters, and the 10th `add` is no longer than the
  first by more than 100. `show` and `hand_in` hold no `ops`, apart from a waiting question on `show`.
- 🟩 **T3.** An `add` whose call also stages Agent's waiting question: two rows, each with its right `n`. The
  same with a waiting `remove` that moves the numbers, with a waiting patch of a change that the call
  takes out, and with `note` as the call. Also a waiting `add` that changes a step which the call takes
  out: the answer has both rows and `does_not_apply`.
- 🟩 **T4.** `remove` of the last change; `remove` of an earlier one says that the later ones have one number
  less. An edit, a note, advice and a rebase each say once that they withdrew a hand-in, and say
  nothing of it when there was none.
- 🟩 **T5.** `before_hand_in` is in the answer of the edit that breaks something, and gone after the edit that
  mends it. `workflow_moved` is in an edit without the list, and in `show` with it.
- 🟩 **T6.** `note`, `advice` and `rebase`: their short answers. A rebase with nothing to do keeps the hand-in.
- 🟩 **T7.** `show`, `show {n}`, `show {n: 99}`; both forms record Owner's answer. `show` with nothing
  staged and a waiting question. Staged changes that do not apply: `show`, `show {n}` with its
  operations, and `note`.
- 🟩 **T8.** `warnings`: an instruction that drops a rule, and one that drops a policy; a gate, an `if` and a
  `skippable` changed on a step, and an `if` on a stage; one set for the first time, and one taken away;
  a step taken out. None for a rule that a gate now also checks, a new step or a renamed
  label, or for a gate changed and changed back. An edit gives only its own: none for a new name of a step that
  lost a rule before, and none when it brings back one of two lost rules, which `show` then has no more.
- 🟩 **T9.** `hand_in`: the hand-in comes first, the review and the note are in it once, and a waiting question
  is one line. `show` gives the same with the waiting question whole, and `still_waiting_because` when Owner's
  words did not decide it.
- 🟩 **T10.** `"staged"` in both tools: a step, stage, rule and policy after two changes to it; the
  objective and a measure in `workflow_get`; on workflow 0.0.0; with a broken reference; nothing staged;
  does not apply; moved, also when another version has the same number; the hint on the version it makes;
  it writes no event.
- 🟩 **T11.** The tests that read the old answers (`stage`, `retro`, `retro-light`, `upgrade-notice`,
  `names`, `owner-chat`, and the unit tests `find` and `state`) read the new form, and still check what
  they checked.
- 🟩 **T12.** The input schemas of 0.32.0 have `n` as an integer and `version` as a string, so the calls of
  D9 pass in a session with the old descriptions.

## Verification

- 🟩 **V1.** `npm run typecheck`, `npm test`, `npm run bundle`, and CI green. No viewer code
  changes, so the viewer tests run in CI only.
- 🟩 **V2.** The fixture of T2 measured on #110's branch and on this one: the real sizes go in this plan and
  in the PR.
- 🟩 **V3.** A sandbox with `--seed --reviewer claude`: stage a new step, a gate change from `owner` to
  `self`, a label's new meaning and an instruction that drops a rule. Patch one, read a final text, hand
  in, approve, apply. Look at each answer, and at whether Agent tells Owner of the warnings. Then hand
  in, and ask Owner from a new session.

## Not in this round

- How many changes one line of Owner's stages (#110), and what the skill says of process and
  policy (#111).
- The size of the tool description itself.
- What a waiting question says it would do, on `show` and on the process page (`stagedAskEffect`). It is
  silent on a stage's `if`, a label and a measure, and does not say old and new for a gate. That is
  worth an issue of its own.
- An edit by another machine between the call and its answer: the answer shows the staged change as
  it is after both, as today.
