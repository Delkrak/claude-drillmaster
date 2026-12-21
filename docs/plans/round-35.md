# Round 35: rules get titles, and step text decides which rules apply (issue #94)

Legend: 🟥 not built, already in a version of the plan Owner has seen; 🟧 not built, new or
changed since the version Owner last saw; 🟩 built.

Building starts when #96 is merged and Owner approves this plan.

## Goal

Two golden rules, in Owner's words: "Policies cannot contain a process", and "each step must
specify what policy it should follow".

- A **policy** says what must be true of a work item. Each of its rules has a **title**.
- A **step's instruction** gives the order of the work, and names the rules to follow:
  "Put the issue in Refinement, following {{issue in refinement}}." Here `issue` is the policy and
  "in refinement" is the title of the rule.
- Naming a rule in the instruction is what makes the gate check it. The `rules` list goes away.

## How it works today

- A rule has an `id` that the writer picks ("1.1"), a text and `verified_by`. Its GUID is permanent.
- A step has a `rules` list of names such as "pr 1.1", kept by hand, apart from its instruction.
  The gate, the self check, the skip review and the viewer all read that list.
- Workflow text is plain characters. "Step 2.2" in a text goes wrong when the steps move.
- Drillmaster's review of a hand-in (`buildStageReviewPrompt`) knows neither golden rule.

## Questions for Owner

Q1 to Q3 are the points that the issue lists as waiting for Owner's yes. "Yes to Q1 to Q3" is enough.

- 🟧 **Q1. Do titles replace rule numbers completely?** Recommended: yes. No automatic numbers.
  Cost: a rule is named by its title everywhere, so a title must be unique in its policy.
- 🟧 **Q2. Is a broken reference, or a step that names no rule, refused, and is "this policy contains
  a process" a warning?** Recommended: yes. The warning is in Drillmaster's review, which Owner reads
  before the approval. Cost: the warning needs a model's judgment, so it can be wrong or miss one.
- 🟧 **Q3. Is one rule per step enough, not one on every line?** Recommended: yes. A step can name
  several. Cost: Drillmaster does not see that one line of a long step follows no policy.
- 🟧 **Q4. Who writes the titles of the rules that exist?** Recommended: the old number stays as the
  title ("1.1") until Agent proposes a better one and Owner approves it, as a normal workflow change.
  Cost: a project shows numbers until Owner makes that change. In return, the upgrade needs no
  decision from Owner, and no title is invented.
- 🟧 **Q5. Can an instruction name a rule without adding it to the step?** Recommended: no. Each
  `{{...}}` in an instruction adds its rule. To only mention a rule, write its name in plain words.
  Cost: a plain mention does not follow a rename.
- 🟧 **Q6. Does `{{pr}}` alone add every rule of the policy?** Recommended: no, it is refused, and the
  answer lists the rules of `pr`. A gate then never gets a new rule because somebody added one to the
  policy. Cost: a step that follows a whole policy names each of its rules.
- 🟧 **Q7. Is existing text checked at once, or only when it is changed?** Recommended: only when it
  is changed. An old step with no rule keeps working, and each hand-in names such steps in one line.
  Cost: old text can break the golden rules for a long time. Checking all at once would block each
  small change until the whole workflow is rewritten.

## Decisions

These follow the recommendations above.

**Titles and references**

- 🟧 **D1. The rule's `id` becomes `title`.** A title is unique in its policy without regard to case,
  one line of at most 60 characters, with no comma and no braces (verdicts join names with a comma).
  This is checked only for a title that an operation adds or changes, so an odd old id blocks
  nothing. `change_rule` gets `title`, so a rename is a normal change. The full name is
  "pr boyscout rule": the first word is the policy, the rest is the title.
- 🟧 **D2. What a reference can name.** `{{pr boyscout rule}}` a rule, `{{step 1.2}}` a step,
  `{{stage 2}}` a stage. An exact match wins, then a match without regard to case and extra spaces;
  more than one match is refused, with the names. If a policy has the name `step`, `stage` or `rule`,
  write `{{rule step 1.1}}`.
- 🟧 **D3. Where references work:** a step's instruction, a stage's purpose, a rule's text and its
  `verified_by`. Only the instruction adds rules to a step.
- 🟧 **D4. The GUID is stored, the current name is shown.** Applying a change turns
  `{{pr boyscout rule}}` into `{{<guid>}}`. One function gives a workflow version back with the names
  of that version, and each reader uses it: Agent's step, `workflow_get`, `workflow_find`, all of
  Drillmaster's prompts, the history and the viewer. Agent sees the braces. What the function shows
  always resolves back to the same GUID, so text that Agent reads and writes back stays right.
- 🟧 **D5. Refused, with the reason and the places:** a reference to nothing; a rule, step or stage
  removed while text still names it. Both are checked against the workflow right after the operation,
  with its new step numbers: the steps of a new stage can name each other, and a rule is added before
  the text that names it. Literal braces are written `\{{`, which the refusal says. Agent reads them
  as `\{{` too, and the viewer shows `{{`.

**A step's rules**

- 🟧 **D6. One function gives a step's rules from its instruction,** in the order the text names them,
  each once. Every place that reads `step.rules` uses it. `rules` in `add_step` and `change_step` is
  refused, and the answer says to name the rule in the instruction. A rule named in a self check or in
  Drillmaster's verdict is matched as in D2, with or without braces, and stored by its full name.
  Otherwise "Boyscout rule" for "boyscout rule" makes a review fail.
- 🟧 **D7. A step must name a rule.** This is checked for each added step and each changed
  instruction, whatever the gate is. The built-in step 0.1 has no rules, and stays as it is.
- 🟧 **D8. A change of a step's rules stays a major version.** Today the `rules` field makes it major.
  Now one function gives the level of each change from its operations and the workflow before and
  after it, and every place that shows or sets a level uses it.
- 🟧 **D9. Staging says what the gates gain and lose.** `workflow_stage show`, Agent's question that
  waits for Owner, and the hand-in give a line per step: "step 1.2: now checks pr boyscout rule; no
  longer checks pr 1.3". The viewer marks the same, matched by GUID, so a rename is not shown as one
  rule removed and one added. A new title alone marks the rule as changed, not each step that uses
  its policy.
- 🟧 **D10. The checks of an edit and of a rebase also compare what the texts name** (`checkEdit`,
  `whatChangeDid`). Without this, a typed `{{step 1.2}}` can silently point at another step after an
  earlier change moves the steps, and a rebase can silently drop a rule another version added. A part
  that the staged change itself adds is compared by its name, because its GUID can change with an
  edit: a rule by its full name, a step or a stage by its name in words, not by its number.

**Writing rules**

- 🟧 **D11. Agent gets the writing rules before it writes:** in the operations reference of
  `workflow_stage` and in the skill `stage-workflow-change`, with the example from the goal.
- 🟧 **D12. Drillmaster's review warns.** For the rules and steps that the staged change adds or
  changes, the review says which rule contains a process and which instruction gives no order of
  work, each by name. It informs only: Owner decides. Drillmaster's code, not the model, adds one line
  that names the old steps with no rule.

**History and the viewer**

- 🟧 **D13. Old and new verdicts are read the same way.** Each event already has the workflow version it
  was made on. That version and the rule's name give the GUID, so events do not change. The log filter,
  the counts per rule and the rule's history match by GUID and show the current title. So the
  rejections of "pr 1.1" and of its later title count as one rule. If a name was used for two rules,
  the rule that has it now wins in a filter. An old event without a version uses the version its work
  item was on at that point in the log.
- 🟧 **D14. The viewer** shows a title where it shows a number now, and makes each reference in a text
  a link to the rule, step or stage. The policies page still lists the steps that check a rule.

**Migration**

- 🟧 **D15. What the old data becomes.** The same conversion for every workflow version:
  - `id` becomes `title`, unchanged. If a policy has the same id twice, the steps name the first rule,
    as today, and the second gets the title "1.1 (2)".
  - A step's listed rules become one last line of its instruction: "Policies to follow:
    {{pr 1.1}}, {{pr 1.2}}." Every listed rule gets there, so no gate stops checking a rule.
  - A step with no listed rules gets no line. Each `{{` in an old text becomes `\{{`, so it stays text.
- 🟧 **D16. The conversion makes no new workflow version.** The gates check the same rules with the
  same names, so no open work item is reset.
- 🟧 **D17. A staged change from before still applies.** Its `rules` field sets the last line of D15,
  its `instruction` keeps that line, and an `id` becomes a title. Each `{{` in its
  texts becomes `\{{`, as in D15. It is not refused by D7. It keeps its level, so an approved hand-in makes the version that Owner approved.
- 🟧 **D18. A question of Agent that waits for Owner's yes to an old edit ends at the upgrade.** Agent
  asks again. Otherwise a yes after the upgrade stores an old edit as a new one, and rules get lost.

## What #94 needs from #96 (open until its plan is approved)

This plan makes no rules for mixed plugin versions. #96 decides where and when D15, D17 and D18 run:
once at the upgrade, or at each read. #94 needs these four things:

- 🟧 **N1.** A place for one conversion of all workflow versions and the staged change, and for ending
  the waiting question. The other events need no conversion.
- 🟧 **N2.** A sure way to tell old data from new. A new document has no `rules`, which is not enough.
- 🟧 **N3.** No older plugin reads or writes the project after the upgrade. This one matters most: an
  older plugin reads a step without `rules` as a step with no rules, and its gate checks nothing.
- 🟧 **N4.** An upgrade while a gate waits for its verdict must not lose the hand-in.

## Not in this release

Conditional policies (#86), a project's own writing standards (#87), renaming a policy and moving a
rule to another policy (neither exists today; the stored GUIDs allow both later), and references to
labels. Drillmaster does not warn about a plain "step 2.2" in a text.

## Build steps

Tests first in each step.

1. 🟧 Merge main with #96, and fill in N1 to N4 from its plan.
2. 🟧 Titles and references: D1 to D5.
3. 🟧 A step's rules from its text: D6 to D8. First the shared test fixtures and seed scripts: about 40
   files under `server/test` and `server/scripts` hold `rules` lists. A project written by 0.29.0 is
   frozen as a fixture for T6 before that.
4. 🟧 The conversion: D15 to D18.
5. 🟧 Staging, writing rules and review: D9 to D12.
6. 🟧 Log, measures, history and viewer: D13 and D14.
7. 🟧 The skills (`concept`, `work`, `stage-workflow-change`), the README, the version, the bundle,
   and the PR against main that closes #94.

## Tests

- 🟧 **T1.** A reference survives a rename of the rule and a move of the step, and an older version
  still shows its own names. Each text that is shown, written back unchanged, stores the same: also
  with literal braces, a policy named `step`, and policies `pr` and `PR`.
- 🟧 **T2.** Refused with a clear reason: a reference to nothing, `{{pr}}` alone, a step with no rule,
  the `rules` field, a double title, and the removal of a rule, step or stage that text names.
- 🟧 **T3.** A rule named in the instruction is in the self check, the gate prompt, the skip prompt,
  the Owner question and the viewer. A rule no longer named is in none of them. A verdict that cites
  the rule with braces or other capitals counts.
- 🟧 **T4.** An instruction that adds or drops a rule is major, and one that does not is minor. The
  staged view names what each gate gains and loses.
- 🟧 **T5.** An edit or a rebase that would make a text name another step or rule is refused. A new
  stage whose steps name each other gets its own steps. An edit that adds one more new rule before
  another is not refused. One that puts a new step before a step that a later text names is refused.
- 🟧 **T6.** Migration, on the frozen 0.29.0 project with several versions, an open item, a waiting
  gate, a staged change, a waiting question, literal braces (also in the staged change) and old verdicts: for every step of every
  version, the rules after the conversion equal the listed rules before it. The staged change applies
  with the same effect and the same version.
- 🟧 **T7.** Rejections before and after a rename count as one rule in the log, the measures and the
  rule's history, also for an old verdict without a workflow version.
- 🟧 **T8.** The review prompt has both golden rules, and names the changed rules and steps. The hand-in
  names the old steps with no rule.

## Verification

- 🟧 **V1.** `npm run typecheck`, `npm test`, the viewer tests and `npm run bundle` pass, and CI is
  green.
- 🟧 **V2.** In a sandbox with the real reviewer: a rule that contains a process gets a warning in the
  review, and a good rule gets none. A gate rejects and cites a rule by its title.
- 🟧 **V3.** In a sandbox project made with 0.29.0 and then upgraded: the same rules at each gate, and
  then a staged change that gives titles and puts the references into the sentences.
- 🟧 **V4.** The sandbox and a short test guide for Owner.
