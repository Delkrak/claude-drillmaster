# Round 35: everything has a name, and a reference in the text attaches a rule (issue #94)

Legend: 🟥 not built, already in a version of the plan Owner has seen; 🟧 not built, new or
changed since the version Owner last saw; 🟩 built.

Owner approved this plan. It is built on the branch of #96 (round 34, PR #102), which Owner merges
first.

## Goal

- Stages, steps and rules go by **name**. There are no numbers to keep in order.
- A text refers to them with `{{...}}`. Drillmaster **stores the GUID** and **shows the current
  name**, so a rename or a move breaks no text.
- A rule applies to a step **because the step's text references it**. The `rules` list goes away.

Example: "Put the issue in Refinement, following {{rule issue "in refinement"}}."

## How it works today

- A stage and a step have a name, but go by number: `stage 1`, `step 1.2`. A rule has only a number
  that the writer picks: `rule pr 1.1`. All of them have a permanent GUID.
- A step has a `rules` list, kept by hand, apart from its text. The gate, the self check, the skip
  review and the viewer read that list.
- Workflow text is plain characters: "step 2.2" goes wrong when the steps move.
- An operation of a staged change is stored as it was typed, with numbers in it.

## Owner's answers

- 🟥 **Q1.** Numbers or names? **Names, for stages, steps and rules.** A step name is unique in its
  stage, a rule name in its policy.
- 🟥 **Q2.** Broken references? **They can be staged, but not handed in.** The hand-in tells Agent
  what to fix.
- 🟥 **Q3.** Must each step have a rule? **No.**
- 🟥 **Q4.** What are existing rules called? **Their old number, at first.** The upgrade is automatic
  and stops no work. It adds a last stage, "migration (please delete)", that lists all rules.
- 🟥 **Q5.** Mention a rule without attaching it? **No.** The reference is what attaches it.
- 🟥 **Q6.** Attach a whole policy? **Yes**, with `{{policy pr}}`.
- 🟥 **Q7.** Is old text checked? Follows from Q2: the hand-in checks the whole workflow. The upgrade
  makes a workflow that passes.

## Decisions

### Names and references

- 🟥 **D1. The four references.** The first word is the kind, and it is always there in a text:
  - `{{stage <stage>}}` and `{{step <stage> <step>}}`
  - `{{rule <policy> <rule>}}` attaches one rule, `{{policy <policy>}}` all rules of the policy.
  - A name with a space, a quote, a backslash or a brace goes in quotes: `{{step build "write
    tests"}}`. In quotes, `\"` is a quote and `\\` a backslash. One function writes names and one reads
    them, so what Agent reads can always be typed back.
- 🟥 **D2. A name is any text on one line,** without spaces at its ends. A rule's `id` becomes `name`.
  A policy name can have spaces now.
  - Two names that differ only in capitals are refused when an operation adds or renames one. A
    reference matches the exact name first, then without regard to capitals.
  - `change_rule` gets `name`, and a new operation `change_policy` renames a policy. Stages and steps
    can be renamed already.
- 🟥 **D3. References work in** a stage's purpose, a step's instruction, a rule's text and its
  `verified_by`. Only a step's instruction attaches rules. `{{` that is no reference is written
  `\{{`; the refusal of a broken reference says so. (`${{ github.ref }}` is such a text.)
- 🟥 **D4. The GUID is stored: `{{<guid>}}`.** One function shows a text with the names of its workflow
  version. All readers use it: Agent's step, `workflow_get`, `workflow_find`, Drillmaster's prompts,
  the history and the viewer. A GUID can be typed too. No reader shows one.
- 🟥 **D5. Names are what goes in and out of the tools.**
  - In: `step`, `steps`, `stage`, `target_stage`, the rules of a self check, and the filters of
    `query_logs` take the form of D1, with or without the kind word. An old number is refused, and the
    refusal gives the name to use.
  - Out: every answer, prompt, message and page says `step build "write tests"` where it says
    `step 1.2` now. One function gives the name from the workflow version and the GUID.
  - The answer fields `stage` and `step`, which are numbers now, hold names.
  - Drillmaster's answers are read with the same function: `rule`, `redo` and `missing_redo` of a
    verdict, `redo` of Owner's rejection, and `step` of a measure. The last two drop what they cannot
    read without an error today, so each gets its own test.
  - The gate prompt, the labels prompt and the measures prompt contain stored events as JSON. One
    function gives such an event with names, and without GUIDs and positions.
  - "Skip step ..." that Owner says before the step counts when Owner says the whole step name, and
    also the stage name if two stages have a step with that name. Today it needs the number, which
    Owner no longer sees.
  - Inside, the position (`stage`, `step`) stays in the events and the state. Only what people and
    Agent see changes. The built-in step 0.1 keeps its name.

### A step's rules

- 🟥 **D6. One function gives a step's rules from its instruction,** in the order of the text, each
  once. `{{policy pr}}` gives the rules of `pr` in their stored order. Every reader of `step.rules`
  uses it. `rules` in `add_step` and `change_step` is refused, and the answer says to use a reference.
- 🟥 **D7. A step can have no rule.** Its gate then judges the instruction, as it does today for an
  empty list.
- 🟥 **D8. The order comes from the workflow.** Policies, and the rules in each, are listed in the order
  in which the steps first use them. The viewer does not show a rule that no step uses.
- 🟥 **D9. A change of what a gate checks is major,** as today. The level comes from the workflow before
  and after the change: a rule added to `pr` changes the gate of each step with `{{policy pr}}`.
  Staging and the hand-in say it: "step build "write tests": now also checks rule pr naming".
- 🟥 **D10. A step counts as changed when its own rules change,** not when another rule of the same
  policy does. A rename alone does not change the steps that reference the thing.

### Staging and hand-in

- 🟥 **D11. Operations are stored as typed, with names.** They become GUIDs when they are applied, in
  order, so every workflow version holds only GUIDs. Owner and Drillmaster read an edit as it was typed, and
  Owner's yes still belongs to that edit.
  - The target of an operation (`step`, `after`, `rule`) must exist, as today.
  - The GUID of an added part is made from its change, its kind and its name, not from a counter. So an
    edit that puts another new part before it does not change it.
  - The checks of an edit and of a rebase stay, and compare by GUID: a name that would now hit another
    part is refused. They also compare the rules of each step. Without that, a rebase of a new
    instruction can silently drop a rule that another version added.
- 🟥 **D12. A reference in a text that does not resolve can be staged.** It stays as typed, and is tried
  again after each later operation. `workflow_stage show` lists what is still broken.
- 🟥 **D13. The hand-in is refused,** with every place and how to fix it, when:
  - a reference in any text does not resolve, or names something that was removed;
  - a rule is referenced by no step, by its own name or through its policy.
  - The apply checks the same, so no stored version has a broken reference. Only the migration step
    (D17) is not checked: what it lists can be removed, and reads "(removed)" there.
- 🟥 **D14. Agent gets the writing rules before it writes,** in the operations reference of
  `workflow_stage` and in the skill `stage-workflow-change`: a policy says what must be true and
  contains no process; the step gives the order of work and references the rules.
- 🟥 **D15. Drillmaster's review of a hand-in warns** when a rule that the change adds or changes
  contains a process. It informs only: Owner decides.

### The upgrade

It uses the mechanism of round 34 (#96): one conversion file, run when the log is read. No new workflow
version is made, no work item moves, and stored logs do not change.

- 🟧 **D16. The workflow.** Each version that a Drillmaster before this release wrote is converted. The
  `drillmaster_version` of its event decides that, not the shape of the document, so `{{` is also
  escaped in a workflow without rules:
  - `id` becomes `name`: `rule pr 1.1` stays `rule pr 1.1`. The second of two equal names in a stage or
    a policy gets " (2)", and so on. Two stages with one name do too.
  - A step's listed rules become a last line of its instruction: "Policies to follow:
    {{rule pr 1.1}}, {{rule pr 1.2}}". Each gate checks the same rules as before.
  - Each `{{` in an old text becomes `\{{`, so it stays text.
  - A name with spaces at its ends or with a line break is made one trimmed line. The conversion of a
    workflow version must never fail, because work items need it.
- 🟥 **D17. The stage "migration (please delete)".** The conversion adds it as the last stage of each
  converted version that has stages and rules, with one step, "replace old references". A version
  without stages does not get it: there the built-in step 0.1 does the work, and a stage would end it.

  ```
  Do nothing in this step. It lists the old numbers, so that you can replace them in the other texts
  with references. Move each rule that no other step uses to where it belongs, or remove it. Then
  delete this stage.

  policies:
  - pr 1.1: {{rule pr 1.1}}
  - pr 1.2: {{rule pr 1.2}} (used by no other step)

  steps:
  - 1.1: {{step build "write tests"}}
  ```

  - The list of steps is there for the same reason: old texts say "step 1.2" too.
  - After a rename the list shows the old number next to the new name.
  - The stage is in every converted version, not only the newest, because events of a work item can
    point at it. Its GUIDs are made from fixed words, so each machine gets the same.
  - It is no part of the history: the comparison of two versions leaves it out, and so does the page of
    a work item that has no event at it.
  - While it is there, each rule is referenced, and other changes can be handed in. When Agent deletes
    it, D13 names the rules that no step uses.
- 🟧 **D18. No work item does that step.** Its stage has the condition `never`, a new word in
  conditions that is always false. A work item passes the stage by its condition, as with every
  condition that is false, and the answer to Agent does not mention it. In each old version, a label
  with the name `never` gets the first free name of `never_`, `never_2` and so on, also in the conditions
  that use it. A work item keeps its answer to the label, because the answer belongs to the GUID.
  - Rejected: a label that Agent always answers with no. Agent must then answer it for each work item,
    and Drillmaster checks each answer with a model call.
  - Rejected: a normal stage. Each work item is then checked against all rules at the end.
- 🟥 **D19. Old events.** A verdict, a self check and a measure that name "pr 1.1" get the GUID of the
  rule, from the workflow version of the event. If it is not found, the text stays. New events store
  the GUID. So the log, the counts and the history of a rule go on after a rename.
- 🟧 **D20. Every staging event from before the upgrade becomes deprecated** (round 34, Q4). So a staged
  change that waits is dropped, with its hand-in and Owner's yes to it. The text can be found, and
  Agent stages it again with Owner. Changes that were applied stay: they are workflow versions.

### The viewer

- 🟥 **D21. The viewer shows names without numbers,** in the order of the workflow. A reference in a text
  is a link to the stage, step, rule or policy. The policies page has the order of D8, and lists the
  steps that use each rule.

## What this uses from #96

- 🟧 One `Conversion` in `server/src/core/deprecated/`, last in `CONVERSIONS`: it changes the workflow
  versions and the events as the log is read, and gets each version from before and after itself.
- 🟧 The `deprecated` event for the staging events, and `query_logs` that finds them.
- 🟧 The pin as a fence: no older plugin writes after the upgrade, and this one does no work before it.
  So no code here handles mixed versions.

## Not in this release

Conditional policies (#86), a project's own writing standards (#87), moving a rule to another policy,
and references to labels and tool captures. Old plain mentions ("step 2.2") are not converted: Agent
replaces them with the list of D17.

## Build steps

Tests first in each step.

1. 🟥 Merge the branch of #96. Check the plan against it. Freeze a project written by the released version
   as a fixture for T7.
2. 🟥 Names, references, and showing a text: D1 to D4.
3. 🟥 A step's rules from its text, and the order: D6 to D10. The shared fixtures and scripts change
   here (about 40 files hold `rules` lists).
4. 🟥 Staging and hand-in: D11 to D15.
5. 🟥 Names in all tools, prompts and messages: D5.
6. 🟥 The conversion: D16 to D20.
7. 🟥 The viewer: D21.
8. 🟥 The skills, the README, the version, the bundle, and the PR against main that closes #94.

## Tests

- 🟥 **T1. Names.** A name with spaces, quotes, backslashes, braces or `}}` is shown and read back as the
  same thing, in a text and as a tool argument. Each shown text, written back unchanged, stores the
  same.
- 🟥 **T2. Following.** After a rename of a rule, a policy, a step or a stage, and after a move of a step,
  each text and each old event shows the new name. An older version shows its own names.
- 🟥 **T3. Attaching.** A rule in the text, or through its policy, is in the self check, the gate prompt,
  the skip prompt, Owner's question and the viewer. One that is no longer there is in none of them.
  A step with no rule passes its gate. A rule added to a policy is major when a step uses the policy.
- 🟥 **T4. Staging.** A broken reference is staged, and mended by a later change. The hand-in is refused
  for a broken reference, a reference to something removed, and a rule that no step uses, each named.
  A change that adds a rule and its reference together passes. A rule and a step can be removed while
  the migration stage is there. Owner's later yes to a waiting edit stages that edit.
- 🟥 **T5. Edits and rebases.** An edit that puts a new step or rule before others changes no other
  operation. A reference to a part that an edited change adds still works, also when that change is taken
  out and added again. A rebase is refused when an operation would hit another part, and when a new
  instruction would drop a rule that the other version added.
- 🟥 **T6. No numbers.** The answers of all tools, and the prompts and pages, for a workflow with known
  names contain no number of the form "1.2" (versions left out), no number in a `stage` or `step` field,
  and no GUID of a stage, step, rule or policy. Each tool takes a name, and refuses an old number with
  the name to use. Each answer of Drillmaster in D5 is read by name. "Skip step write tests", said in
  advance, counts.
- 🟧 **T7. Upgrade,** on the frozen project with several versions, an open item at a normal step, one at
  the last step, one whose gate waits, a staged change, literal braces, equal names, an unused rule and
  a label `never` that open items answered with yes and with no, and names with spaces at the end.
  Each open item keeps its answer to that label. Also a project with rules and no stages: an open
  item at step 0.1 and a new item both do that step. Each step of each version has the same rules as
  before. No item moves. Each open item can be delivered without doing the migration step. The workflow
  passes D13 at once, and names the unused rule after the stage is deleted. The changes page and the
  page of a delivered item do not show the migration step.
- 🟥 **T8. History.** Rejections before and after a rename count as one rule in the log, the measures and
  the rule's history.

## Verification

- 🟥 **V1.** `npm run typecheck`, `npm test`, the viewer tests and `npm run bundle` pass, and CI is
  green.
- 🟥 **V2.** In a sandbox with the real reviewer: a gate rejects and cites a rule by its name. A rule
  that contains a process gets a warning, and a good rule gets none.
- 🟥 **V3.** In a sandbox project made with the released version and then upgraded: an open work item
  goes on to its delivery. Then Agent gives the rules names, replaces the old mentions, and deletes the
  migration stage.
- 🟥 **V4.** The sandbox and a short test guide for Owner.
