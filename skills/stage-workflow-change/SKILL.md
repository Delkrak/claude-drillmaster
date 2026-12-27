---
name: stage-workflow-change
description: Stages changes to the Drillmaster workflow (its stages, steps, gates, policies, rules, labels) that Owner asks for, one by one, with workflow_stage, at any time and with no retrospective needed. Owner starts from a retrospective's proposal or from Owner's own idea, and watches the workflow after the staged changes on the viewer's process page. It hands nothing in and applies nothing; /drillmaster:commit-workflow-changes does. Use when Owner wants to change the workflow, improve the workflow, add or change a rule or a step, or stage a workflow change. Not for git.
---

# Staging a workflow change

Owner says what to change in the Drillmaster workflow, and you stage it, change by change. Owner
starts from what Owner wants: a proposal Owner read in a retrospective, or Owner's own idea, at any
time. Take your time: a large change is staged over many turns and sessions, not rushed into one
decision. When Owner is happy with it, `/drillmaster:commit-workflow-changes` hands it in and asks
for Owner's approval: this skill never hands in or applies.

**This is about the Drillmaster workflow only, not git.** When Owner says "stage" or "commit" about
files, code or a commit, Owner means git: this skill and `workflow_stage` are not for that. When you
can't tell which Owner means, ask.

**Loading this skill is no yes to any change.** Each change is staged only on Owner's yes to that
change.

**Every Drillmaster text field is markdown.** What you write in a change, a purpose or the workflow
is read as markdown: use paragraphs, lists, `code` for paths, commands and names, and **bold** for
what matters. Names, references and values stay plain.

## Steps

1. **See where it stands:** `workflow_stage({action: "show"})`. There is one staged change per
   project, shared by every machine: carry on with it. It lists each change with its level;
   `show {n}` gives one with its operations. Read the part Owner talks about with
   `workflow_get` or `workflow_find` (`step build "run the tests"`, `rule pr described`), so a change names what it changes.
2. **Stage each change to the Drillmaster workflow as Owner asks for it:**
   `workflow_stage({action: "add", change, purpose, ops})`.
   - **Owner's yes comes first.** Drillmaster stages a change (and patches or removes one) only
     when it finds Owner asking for that change to the Drillmaster workflow, or saying yes to it,
     in Owner's own words. When Owner has not said it, ask: "Do you want to change the Drillmaster
     workflow: <change>?" Never stage a change you thought of yourself before Owner said yes to it.
     When Owner only says what Owner dislikes, propose a concrete change and ask.
   - **A yes stages one change.** A line of Owner's that names several changes, in words or
     by number ("changes 3, 4 and 5", "3 to 5"), stages one edit of each: make those edits one after
     the other, and don't ask again. Put all that changes in one change in one patch: a second edit of
     it needs a new yes. A bare "yes" after you proposed three stages one. Ask about each change on
     its own, or give your ideas as a numbered list, so Owner can name them ("yes, 1 and 3").
   - **The numbers move** when a change is taken out: the ones after it get one lower. Call with the
     number that `show` gives now; Drillmaster reads Owner's line with the numbers of that time.
   - **A refused edit waits as your question.** `workflow_stage show` and the viewer's process page
     show it; ask Owner, and Owner's yes stages it at your next `workflow_stage` call (any action).
     Owner's no ends it.
   - `change`: one line, in Owner's words where you can.
   - `purpose`: the impediment it removes, or the better way it delivers.
   - `ops`: its workflow operations. The tool's description lists them. Each change's operations
     see the workflow as the changes before it leave it.
     - A stage or step that only some work items need gets an `if` on their labels: label names
       joined by `and`, `or`, `not` ("bug", "ui and not build"). `add_label` adds a label with what
       it means; Agent reports it, and Drillmaster checks it.
     - When the project's ticket keys aren't `KEE-2132`, `#12` or `owner/repo#12`,
       `set_key_pattern` sets the project's own key format.
     - A step text can require a redo of earlier steps in a case, in plain words: "If Owner asks
       for a change, redo {{step build "run the tests"}}." Agent then gets the `work_item_redo` call with the step, and
       a Drillmaster gate rejects when the redo was not done.

   - **References.** Every stage, step, policy and rule has a name, and every text of the workflow
     names one as `{{stage build}}`, `{{step build "run the tests"}}`, `{{rule pr described}}` or
     `{{policy pr}}`: a name with a space goes in quotes. The reference follows its part when that is
     renamed or moved. Write `\{{` for braces that are no reference.
   - **A step's text decides which rules its gate checks:** the rules it references, and each rule
     of a policy it references with `{{policy pr}}`. There is no separate list of rules.
   - **Process goes in a step, policy in a rule:** see *Process or policy* below. When Owner's idea
     mixes them, propose a rule and a step. An instruction can stand without a rule: Agent does it,
     and no gate checks it.
   - **Show the final text before you ask.** Owner sees the text you stage, with its rules, in a
     message of its own or in the question itself: the question can cover the text above it.
   - **`notes`** (optional, on a step or a rule, at most 500 characters): how it is written, and why,
     for those who write the workflow. Agent does not see them with the step's work, and no gate
     judges by them: what the work needs goes in the instruction or in a rule.
   - A reference can name a part that a later change adds. The hand-in is refused while a reference
     names nothing or a removed part, or while no step uses a rule. `show` lists what is left to fix.

   Each open work item moves to the new version as soon as it is applied, and stays at its step.
   Drillmaster queues no redo because of a change. To tell open work items which earlier steps they
   can need to do again, stage the redo advice (step 4).

   Owner sees the workflow after the staged changes on the viewer's process page, live: new,
   changed, moved and removed steps are marked, with each step's process and rules.

   **What an edit answers** is short: what it staged (`edited`), and what needs attention.
   - `warnings`: what this edit takes from the checks, such as a rule that a gate no longer checks,
     or a gate that is another. When Owner did not ask for it, tell Owner; if it was a slip, patch
     the change with Owner's yes.
   - `before_hand_in`: what to mend before the hand-in.
   - To show Owner a final text, read it: `workflow_find` or `workflow_get` with
     `version: "staged"` gives the workflow as the staged changes leave it. Never write it from memory.
3. **Keep shaping it:** `workflow_stage({action: "patch", n, patch})` changes staged change n of
   the Drillmaster workflow: `patch` gives only what changes (`change`, `purpose`, `ops`), and the
   rest stays as it is. `remove {n}` takes one out. Each needs Owner's words, as `add` does.
   - Open a change with `show {n}` before you patch or rebase it, when you did not write it in this
     session: `ops` in a patch replace all its operations.
   - An edit that makes a later change point at another stage, step or rule is refused, naming the
     change to fix.
   - `rebase` only moves references when the Drillmaster workflow changed under the staged change
     (another machine applied a version first): `show` says what moved. Give `rebase` the
     operations of each change whose references moved. If a change would do something else on the
     new workflow, the rebase is refused: take that change out and add it again, each with Owner's
     yes.
   - Any edit withdraws a hand-in.
4. **The note and the redo advice.** The note on the version (optional): ask Owner what to expect from the version, or what to
   watch, and stage it in Owner's words: `workflow_stage({action: "note", text})`. There is one
   note per staged change; `text: ""` removes it. It shows with the version's scoreboard on the
   viewer's changes page and in the next retrospective. Starting from a retrospective's proposal,
   `workflow_retrospective({retro_id})` reads that retrospective's analysis and proposals again.
   The note withdraws a hand-in too.
   - **The redo advice** (optional): when a change can make open work items need earlier steps
     again, ask Owner which, and stage it in Owner's words:
     `workflow_stage({action: "advice", text})`. There is one per staged change; `text: ""` removes
     it. The upgrade notice gives it to Agent on each open work item, and Agent decides. It
     withdraws a hand-in too.
5. **When Owner is happy with it**, or says to hand it in or commit it, load
   `/drillmaster:commit-workflow-changes`. Don't call `hand_in` or `apply` from here.

## Process or policy

Process names the work to do. It stands in a step.
Policy sets a requirement that the work or its result must meet. It stands in a rule.

Process in policy is an error.
Policy in process is an error.
Sub optimal process or policy is a warning.

Drillmaster refuses a hand-in with an error. A warning is for Owner to know.

To put an error right:

1. Is there a requirement in the sentence, or behind it? Write it as a rule, and refer to it from
   the step.
2. If there is none, it is only about what to do or when: it goes in a step.

Errors:

| Wrong | Why | Right |
|---|---|---|
| Rule: "If a test is wrong, fix it in its own commit." | Process in policy | Rule: "Failing tests are fixed in their own commit." |
| Rule: "Owner must approve the objective before the specification is written." | Process in policy: an order of work | Rule: "An objective has Owner's approval." The steps have the order. |
| Rule: "The maximum is three reviews. Then Owner decides." | Process in policy: when to stop, and what to do next | Step: "Repeat the review until it finds nothing, at most three times. Then ask Owner." |
| Step: "Write the specification. It must have a mock." | Policy in process | Step: "Write the specification, following `{{rule spec "has a mock"}}`." Rule: "A specification has a mock." |
| Step: "Write the specification with a mock." | Policy in process: the mock is a requirement | The same step and rule as above. |
| Step: "Make sure that all tests pass." | Policy in process | Step: "Run the tests and fix the cause of each failure, following `{{rule tests pass}}`." Rule: "All tests pass." |
| Step: "Ask Owner to review the PR. Do not merge." | Policy in process: the second sentence | Step: "Ask Owner to review the PR, and wait for the answer, following `{{rule pr "merged with approval"}}`." Rule: "A PR is merged only with Owner's approval." |
| Step: "Leave the mock out only when Owner says that it is not necessary." | Policy in process: when a requirement does not hold | Rule: "A specification has a mock, unless Owner says that it is not necessary." |

Warnings:

| Sub optimal | Better |
|---|---|
| Step *write a draft* refers to the rule "A specification has Owner's approval." Its gate rejects each correct draft. | The step where Owner approves refers to it. |
| Step: "Correct each failure. Then go back to line 1." It never ends. | Step: "Repeat until a review finds no failure, at most three times. Then ask Owner." |

**A sentence that Owner keeps.** Owner can overrule an error, and the sentence then stands in `kept`
on its step or rule for as long as it has the same words. Only Owner's own words put it there. To
take one back in the applied workflow, stage `release_sentence {at, sentence}` with Owner's yes. In a
change that is not applied yet, have the sentence fixed instead.

## Dropping it

`workflow_stage({action: "drop"})` throws the staged change away, but only once Owner has said so
in Owner's own words since its last edit.
