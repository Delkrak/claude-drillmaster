# Round 41: the measures are judged by stage, from what Owner said (issue #118)

Legend: 🟥 not built, already in a version of the plan Owner has seen; 🟧 not built, new or
changed since the version Owner last saw; 🟩 built.

## Goal

When a work item is delivered, Drillmaster judges the measures that the workflow defines in words, such as Owner's
friction. The judge gets the last 200 events, mostly tool calls, and is told that they are everything. So on a long work
item most of what Owner said is missing, and the number is too low.

After this round the judge gets everything Owner said, one stage at a time, with what Agent said just before it. No
number of events limits it.

Release 0.37.0, on main (0.36.0).

## What Owner decided

- The first version of this plan only made the limit larger. That is not the fix.
- For the measures the judge needs four things: what Owner said or sent back; what Agent said or asked just before it; the
  step Agent was on, with the list of steps; and the definitions of the measures. It needs no tool calls.
- Two settings, as environment variables for this first round, say whether the judge gets the tool calls too, and how many characters of each. The default is no tool calls.
- Work items that are already judged are marked as not comparable, not judged again.
- Owner approved this plan on 27 December 2026.
- It is judged by stage, one call for each.
- This is for the measures only. The gate and skip prompts stay as they are.

The issue asks that the judge also sees Agent's reports, hand-ins and verdicts. With these decisions it does not: if they
led to friction, Owner said so. The PR says this.

## Facts

- `buildMeasuresPrompt` (`server/src/core/retro.ts`) takes `itemEvents.slice(-200)`. Its lines (`eventLine`,
  `core/judgedMeasures.ts`) show neither the step of a trace, nor Agent's messages, nor Owner's answers as such.
- What the judge needs is stored: `prompt`, `answers` and `asked` (the questions with their options), `agent_message` on the Stop trace
  (at most 4,000 characters), and `stage`, `step` and `step_guid` on each trace.
- Owner's prompt that starts or resumes a work item is recorded before the session is bound to it, so its trace does not have the
  item's id. `ownerInputsOf` (`core/ownerInputs.ts`) gives it to the item. The key that Owner answered in a question is found by `ownerKeyCandidatesOf`.
- A prompt can be written by a program (a task notification, a message of another session). `ownersWordsIn`
  (`server/src/ownerCommand.ts`) tells them apart.
- Owner's rejection is a `gate_verdict` or `step_skip_decided` with `by: 'owner'`. When it rests on Owner's words in chat, `owner_words` names their event.

### Measured on 17 real work items

The last 17 delivered in one project, where Agent's messages are recorded. The prices are those of Sonnet 5.6. The tokens are estimated at 2.9 characters each, measured with
one call on this repository's README. The answer is taken as 688 tokens, the median of 18 real measures calls.

| | |
|---|---|
| Times Owner said something or sent work back | 702: 33 for a typical item, at most 128 |
| Of these, in the last 200 events | 114 |
| Stages where Owner spoke | about 4 for each item |
| Tokens of the call for a stage | 12,000 typical, 41,000 at most (today's one call: 61,000 typical) |
| Cost of an item | USD 0.14 on average, 0.27 at most (today's one call: about 0.13) |

With tool calls (D13), a call in each stage, 2.5 characters for each token of a tool call:

| Characters of each tool call | Cost of an item, average / at most | Tokens of the largest stage |
|---|---|---|
| none | 0.14 / 0.27 | 41,000 |
| 200 | 0.28 / 0.50 | 75,000 |
| 2,000, all that is recorded of an input | 0.48 / 0.93 | 155,000 |

## Decisions

### What the judge gets

- 🟩 **D1. A moment** is one time where Owner spoke on the work item, up to its delivery:
  - each prompt that Owner typed whose trace has the item's id, whatever Agent did next, and the prompt that started or resumed the item (`ownerInputsOf`). Not one that a program wrote. It shows only what Owner typed (`ownersWordsIn`, which moves to `core/`).
    The other roles of `ownerInputsOf` are not used: they follow Agent's next call, so "You forgot the tests again, make it a rule" would be lost. The prompt says that talk about changing the workflow is no occurrence, but a correction in it is.
    Before a start or resume only Owner's last prompt belongs to the item, as today. The moment says "this took up the work item", as the same prompt can also be about the item the session leaves, where it is a moment too;
  - Owner's answers to a question of Agent, with Owner's notes. Not answers that Agent filled in itself. An answer that gave the key counts too (`ownerKeyCandidatesOf`);
  - Owner's rejection of a gate or a skip. When `owner_words` names a prompt or an answer that is a moment, it is a line in that moment, and no second one. When it names an event that is no moment, as in a session on another item, the moment shows the words of that event.
- 🟩 **D2. A moment shows** the id of its event, its time, the step Agent was on, what Agent said just before, and Owner's words. What Agent said is:
  - for an answer: the question, with the options;
  - for a prompt: Agent's last message in that session since Owner's prompt before it, or "No message of Agent was recorded since Owner's last words", as when Owner interrupts: Agent's message is recorded only when its turn ends;
  - for a rejection without a moment: the step, and Owner's why.
- 🟩 **D3. The stage of a moment** is the stage of its step, found by the step's GUID in the item's workflow.
  - A trace with no `step_guid` gives its stage by number, in the workflow version of the event.
  - A prompt from before the item was taken up has the step of the trace that took it up. After the last step it is the last stage.
  - A moment whose step is not in the workflow any more goes with the moment before it, or with the first stage. It keeps the name of its step.
- 🟩 **D4. One call for each stage where Owner spoke,** in the order of the workflow. A stage where Owner did not speak has no call, unless tool calls are shown and it has some (D13). If there is nothing to show, each measure is 0 and nothing is asked.
- 🟩 **D5. The prompt of a stage has:** the stage's name; its moments, oldest first; all steps of the workflow, as an earlier step can be the one that should have caught it; the definitions; and what is already counted.
  The text on a key that Owner supplied stays, in the call that has such a moment. The text on redo and goto becomes one line: neither is an occurrence by itself.
- 🟩 **D6. Nothing counts twice.** Each call gets the occurrences counted in all calls before it, also of the same stage (D7): the measure, the step, the time and why. It is told to add only what is new, and not to count again what Owner only repeats.
  After a redo or a goto, a stage can hold words that are later than those of the next stage. So the prompt says that the calls are not in order of time.
- 🟩 **D7. Very long text.** The records of a stage (its moments, and its tool calls when they are shown) are normally one call. If they are more than 300,000 characters, they are split between two records, over more calls.
  One text of more than 100,000 characters, such as a pasted log, is cut in the middle. The prompt says so there, and `measures_judged` records it as `texts_cut: <how many>`. The timeline shows it. None of the 17 items came near this.

### Tool calls, when Owner wants them

- 🟩 **D13. Two settings:**
  - `DRILLMASTER_MEASURE_USE_TOOL_CALLS`: `true` or `false`, default `false`. It decides: when it is `false`, the number does nothing.
  - `DRILLMASTER_MEASURE_TOOL_CALL_CHARACTERS`: a whole number from 1, default 200. Each tool call of the item, up to its delivery, is shown with that many first characters of its input, and `...` when it is cut.
    At most 2,000 characters of an input are recorded, so a larger number counts as 2,000.
  - Any other value gives the default.
  - A finished call is one line: the id of its event, the step, the tool, its input, and "(failed)" when it failed. Its start is left out. The output is not shown. A question that Owner answered is a moment already, and is not shown again.
  - Its stage is found as in D3. A finished gate call is recorded after the item moved on, so its step is the one its input names (`gateCallStep` in `core/records.ts`), or the one it began at when a long input is cut.
  - The tool calls stand between the moments of their stage, in order of time. An occurrence can name one. The prompt says that they are there, and at how many characters they are cut.
  - `measures_judged` records the number as `tool_chars` for each work item whose workflow has measures, with 0 for none, also when Owner said nothing and no reviewer was asked. The timeline and `query_logs` always show it. So a wrong value, which gives the default, can be seen.
  - The variable is set for each machine, so items of one version can be judged differently. When the items of a judged measure, with those of the version before, have different numbers, the scoreboard says it in the line of D10: "judged with different tool call settings: not comparable".
  - `env.ts` reads it, and `daemon/main.ts` gives it to the app as an option. `drillmaster --help` and `README.md` name it. The project's server keeps the environment it started with, so `README.md` says how to end it, for a change to count. There is no command for that: it is the process whose `pid` is in the project's `daemon.json`.

### How it is recorded

- 🟩 **D8. One judgement, as today.** When all calls are answered, their occurrences are put together in one `measures_judged`. If a call fails, the judgement fails as a whole, with `error`, and is tried once more from the start, as today. So no half number is shown.
  Each call is a `reviewer_used` of its own, as each review is, so tokens and cost add up. An occurrence can name only events of the records (moments and tool calls) that its call had. `judged_through` is the last event up to the delivery.
- 🟩 **D9. A measure counts what Owner had to say or send back.** The texts where a measure is defined say so: the setup skill, the concept skill, and the descriptions of `define_measures`, `add_measure` and `change_measure`. `README.md` and `measuresToJudge` ("judged from everything recorded above") change too.
  They say that something Agent did, which Owner did not mention, is counted only when the judge gets tool calls too (D13).
  A workflow can have such a measure already: it falls to about 0 after the upgrade, and that is no improvement, unless the setting of D13 is on. The mark (D10) and the PR say that old and new numbers are not comparable.

### Work items that are already judged

- 🟩 **D10. They are marked, not judged again.** The two numbers do not count the same thing, so each older judgement is marked, also of a short item.
  - A conversion for 0.37.0 (`core/deprecated/before037.ts`) gives an older judgement `last_events: 200`. It skips a failed one, and one with `measured: []`. `measureDeliveredItems` gives the item `judged_from_last_events: true`.
  - The scoreboard says it for each judged measure, and for the version before: "2 of 5 judged in the old way, from the last 200 events: not comparable". It is in `scoreboardLines`, `workflow_get` and the viewer's changes page.
  - So do `work_item_status`, the view `measures` and the record `measures_judged` of `query_logs`, and the tile on the work item's page.
  - "Last 5" and "all" (`workflow_get`, the overview, the measure trends) say how many of their items are marked, and "improved" is not coloured while one is.
  - Counted measures, such as minutes, are never marked.

### Not in this round

- 🟩 **D11. The gate and skip prompts stay as they are.** They need the tool calls.
- 🟩 **D12. The model of the reviewer stays Owner's choice,** as for each review (`DRILLMASTER_REVIEW_MODEL`, else the default of Claude Code). On Opus 5.6 the cost is twice that of Sonnet 5.6, about USD 0.29 for an item.

## Build steps

- 🟩 **B1. Tests first** (see below).
- 🟩 **B2. The moments** (D1 to D3), in `core/ownerMoments.ts`, with what `core/ownerWords.ts` has already: `wordsOfTrace` for answers (it keeps each with its question) and `agentWordsOfTrace`; `ownersWordsIn` for prompts.
- 🟩 **B3. The prompt, the calls and the setting** (D4 to D8, D13), in `core/measuresPrompt.ts` and `judgeMeasures` in `app.ts`. `eventLine` and the limit of 200 go. The tests and `test/viewer/fixtures/judge-measures.ts` that use the old prompt follow.
- 🟩 **B4. The conversion and version 0.37.0** in every file that carries it, together: with the old version, each new judgement would be converted as an old one. `deprecated/README.md` names the new file.
- 🟩 **B5. The mark** (D10) in each reader and the viewer, and the texts (D9).
- 🟩 **B6. The bundle.**

## Tests

- 🟩 **T1. The moments** (unit): the prompt that starts an item and one that resumes it, both recorded before the binding; an answer with its options and note; a rejection with and without `owner_words`; a correction followed by `workflow_stage`, one followed by a stop, and a yes to a staged change, which are all moments; a program's prompt, an answer Agent filled in and words after the delivery, which are none; an interrupted turn; two prompts in a row; two sessions; Agent's message before each.
- 🟩 **T2. The stages** (unit): a redo, a trace with no `step_guid`, a step that is gone, before the first step and after the last one.
- 🟩 **T3. The calls** (api): an item with 600 tool calls and words of Owner in three stages gives three calls, in order. Each has only its own moments, no tool call, and what was counted before. The first correction is in the first one. The judgement has the occurrences of all.
- 🟩 **T4. Failure** (api): the second call fails. Then `error` is recorded with no number, and the next try asks from the first stage again. No words of Owner: no call, and zeros.
- 🟩 **T5. Long text** (unit): a stage over 300,000 characters is two calls with each moment in one of them, and the second has what the first counted. A paste of 1,000,000 characters is cut, said and recorded, and the other moments are whole.
- 🟩 **T6. The mark** (unit, api and viewer): an old judgement, one with no version, one from an old post mortem, a failed one, an empty one and a new one, in each reader of D10. A counted measure has no mark.
- 🟩 **T7. The setting** (unit and api): each of the two not set, right and wrong, a number above 2,000, and a number with the first one off. With 200: a call in a stage where Owner did not speak; a finished call once, a failed one, a call with no result; the cut; an occurrence that names a tool call; a finished gate call that closes a stage, which is in that stage; `tool_chars` in the judgement, 0 by default and then no tool call in any prompt; the scoreboard with different numbers, with the same, and with an item where no reviewer was asked.

## Verification

- 🟩 **V1.** The new tests fail before the build and pass after it.
- 🟩 **V2.** `npm run typecheck`, `npm test`, the viewer tests and `npm run bundle`.
- 🟩 **V3. With the real reviewer:** a made-up work item with 600 tool calls, where Owner corrects Agent once in each of three stages, answers a question, and repeats one correction later. The old prompt and the new one, three times each.
  At least 200 events follow the second correction, so the old prompt misses the first two. One correction interrupts Agent, with no message of Agent before it.
  The new one counts the three corrections, at sensible steps, and counts neither the answer nor the repetition. With Sonnet 5.6 the old prompt found 1 of the 3 each time (USD 0.04, 9 s), and the new one all 3 each time, in 3 calls (USD 0.04, 12 s).
- 🟩 **V4.** A sandbox for Owner with two such delivered work items: one that waits for its judgement, and one judged by 0.36.0, which is marked. A script of this round's own writes them, as `sandboxHistory.ts` does.
- 🟩 **V5. The setting with the real reviewer:** the same work item at 200, with a measure on what Agent did ("Agent edited source files in the stage plan"). It is counted there, and not at `none`. The three corrections are still counted once each. With Sonnet 5.6 it was so in all three runs (USD 0.16, 23 s). The way to end the server that `README.md` gives is tried here.

## Why the old work items are not judged again

To judge them again costs about USD 0.11 each with Sonnet 5.6 (the average of all 54 delivered items of that project; the older ones have less text), for every project that upgrades.
For the older ones, what Agent said is mostly not recorded, so the new numbers would not be reliable either.
