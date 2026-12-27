# Round 41: the measures judge sees the whole work item (issue #118)

Legend: 🟥 not built, already in a version of the plan Owner has seen; 🟧 not built, new or
changed since the version Owner last saw; 🟩 built.

## Goal

When a work item is delivered, Drillmaster judges the workflow's measures on it, such as Owner's friction.
The judge gets only the last 200 events, and is told that they are everything. So the friction of a long work
item is too low, and what is counted falls on the last steps.

After this round:

- the judge sees all of Owner's words, Agent's reports, hand-ins and verdicts, from the start on. Only when these alone are
  more than a prompt can hold are long texts cut: first those over 20,000 characters, also Owner's, and after that Owner's words last (D5);
- when something is left out, the prompt says so, the judgement records it, and the scoreboard shows it.

Release 0.37.0, on main (0.36.0).

## Facts, from the code

- `buildMeasuresPrompt` (`server/src/core/retro.ts`) takes `itemEvents.slice(-200)`, under the line "Everything
  recorded for the work item, oldest first".
- A finished tool call is two events, `PreToolUse` and `PostToolUse`, both with the input of the call, up to
  2,000 characters each. So 200 events are about 100 calls or fewer.
- Owner's words are in traces too: `prompt` (chat) and `answers` (AskUserQuestion). So a limit on all traces would
  cut Owner's words. `eventLine` (`core/judgedMeasures.ts`) shows no `answers`: the judge sees them only when they
  fall inside the first 2,000 characters of the call's input. `prompt` is stored with no limit.
- `withoutFinishedCalls` (`core/review.ts`) already leaves out the `PreToolUse` of a call whose result repeats its
  input. It is private to that file.
- Owner's prompt that starts or resumes a work item is recorded before the session is bound to the item, so its trace does
  not carry the item's id (`core/hooks.ts`). `ownerInputsOf` (`core/ownerInputs.ts`) gives it to the item, but the judge sees it
  only as a place where Owner may have given the key, cut at 1,000 characters.
- A hand-in that is refused is stored as no `gate_submitted`. Its text is only in the trace of the tool call.
- `measures_judged` holds `measured`, `judged_through` and `error`. The judgements in a Drillmaster post mortem
  from before 0.24 become `measures_judged` when they are read (`core/deprecated/before029.ts`). That prompt had
  the same limit of 200.
- `left_out` is taken: on `ItemMeasures` and on the scoreboard it counts the items with no value, by reason.
- The reviewer is `claude -p` with Owner's own model, unless `DRILLMASTER_REVIEW_MODEL` names one.
  A prompt that is too long for the model fails, and after two failures the item stays unjudged.

### Measured sizes

Made-up work items, in thousands of characters. Six in ten inputs have 80 to 260 characters, the others up to 2,000.
"New" is each call once, its input cut at 200, and no bookkeeping fields (D1 to D3).

| Tool calls | Owner's prompts / reports / hand-ins | Today: last 200 events | All events, as today's lines | New | New, with no tool calls |
|---|---|---|---|---|---|
| 100 | 8 / 6 / 8 | 145 | 171 | 65 | 42 |
| 600 | 40 / 30 / 25 | 135 | 894 | 267 | 130 |
| 1,500 | 80 / 60 / 40 | 134 | 2,132 | 569 | 227 |
| 3,000 | 150 / 100 / 80 | 134 | 4,242 | 1,117 | 435 |

So a work item with 600 calls, as in the issue, fits whole in 300,000 characters.

One real call: 256,490 characters were 102,000 tokens on Opus 5.6, thus 2.5 characters for each token. It was
read in 3 seconds. A limit of 300,000 characters is about 120,000 tokens, which fits a model with 200,000. It costs at
most about USD 0.48 on Opus 5.6. Today a long item costs about USD 0.21, and a short one gets cheaper.

## Decisions

### What the judge gets

- 🟧 **D1. Two groups of records,** in one list, oldest first.
  - *Kept*: each event that is no trace; each trace with Owner's words (`prompt` or `answers`); Owner's prompts that started or
    resumed the item (`ownerInputsOf`), and the answers that gave its key; and each failed call of a Drillmaster tool (`error`, or
    `PostToolUseFailure`), with its input as recorded and "(failed)", as a refused hand-in is only there. Their ids are valid in the judge's answer. A refusal that the hook could not see is a tool call like
    the others: that is accepted.
  - A prompt that a program wrote (a task notification, a message of another session) is kept, but it is not Owner's words, and its line says "A program wrote:" in the place of "Owner:". `ownersWordsIn` tells
    them apart, and Owner's line shows only what Owner typed, without the reminders the app put before it. It moves from `ownerCommand.ts` to `core/`, and stays as it is.
  - *Tool calls*: each other trace of a tool. A finished call is shown once: `withoutFinishedCalls`, which `review.ts` exports, runs over all traces of the item before they are split.
  - A trace with no tool and no words of Owner (Stop, SessionStart and so on) is a line with only an id
    today. It is not shown, and does not count as left out.
- 🟧 **D2. Owner's answers are in their line:** for each answer the question, the options Agent gave (each at most 100 characters), the answer and Owner's note, in the
  place of the input. A call where Agent filled in the answers itself says so, as the gate's prompt does. It is a tool call, not Owner's words.
- 🟧 **D3. Shorter lines.** In this prompt only, the input of a tool call is cut at 200 characters, with `...`, and the prompt says it. This is the same for each work item, so
  it does not count as left out. The other events lose their bookkeeping fields: `workflow_version`, `drillmaster_version`, `writer`, `session_id`, `owner_session_id` and `token_hash`.
- 🟧 **D4. The limit is 300,000 characters of records,** not a number of events.
  - When all fits, nothing is left out.
  - When it does not, tool calls are left out: the most that fit are shown, taken at **even places in the order of the calls**. So no stage loses more than another.
- 🟧 **D5. When the kept records alone are more than 250,000 characters,** long texts inside them are cut in the middle: the first and the last part stay, with
  `...[N characters left out]...` between. The other 50,000 are for tool calls.
  - One length is used for all texts, the largest at which they fit. So only the longest texts are cut, and no kept record is left out.
  - It goes in three steps, and stops at the first that is enough: all texts, to no less than 20,000 characters each, so that one huge paste costs the other records nothing;
    then the texts that are not Owner's words, to no less than 500; then Owner's words, to no less than 100. The limit of a step stays in force in the next one.
  - If they do not fit even then, the prompt is sent as it is, and a failure is recorded as today.
- 🟧 **D6. The prompt says what it has.** The line "Everything recorded for the work item, oldest first" becomes:
  "What is recorded for the work item, from its start, oldest first. A finished tool call is one line, and its input is cut at 200 characters." Then, only when it holds:
  - "N of M tool calls are left out, evenly over the work item. No other record is left out."
  - "N long records are cut in the middle, where it says so."

### What is recorded and shown

- 🟧 **D7. `measures_judged` gets a new field, `records_left_out: {tool_calls, shortened}`,** only when something was left out: how many tool calls, and how many kept records were cut.
  `buildMeasuresPrompt` returns it with the prompt.
- 🟧 **D8. One flag for all readers:** `measureDeliveredItems` gives an item `judged_on_part: true` when its judgement did not have all its records. Shown as "judged on a part of the records, so possibly too low".
  The mark goes only with judged measures, never with counted ones (minutes, tool calls, tokens), and only with items that have a value for them. It is shown by:
  - the scoreboard: each judged measure, and the version before it, get `judged_on_part`, the number of such items. It is in `scoreboardLines` (the retrospective's summary, the review of a staged change), in `workflow_get`, and on the changes page, in the closed row's tip too;
  - `query_logs`: the rows of the view `measures`, and `records_left_out` or `last_events` on the record `measures_judged`. The description of the tool and the retrospective skill say what they mean;
  - `work_item_status`, in `history.measures`;
  - the averages "last 5" and "all" (`workflow_get`, and the viewer's overview and measure trends): how many items of each. "Improved" is not coloured when one of them has such an item;
  - the work item's page: the tile of each measure, and the timeline. It says what was left out, and for an old judgement only when the item is marked.

  On its own `last_events: 200` does not mean that records were missed, and the description says so. Not marked: the splits by label, and the small counts of occurrences on the process page and in the list of work items.

### Work items that are already judged (question 1)

- 🟧 **D9. They are marked, not judged again.**
  - A conversion for 0.37.0 (`core/deprecated/before037.ts`) gives each older judgement `last_events: 200`: the judge read only the last 200 events.
    It leaves out a failed judgement, and one with `measured: []`, as no reviewer was asked. No code outside that folder knows about versions.
  - Such a judgement is on a part of the records when the work item has more events than that, up to `judged_through` (or up to the judgement, when that event is not found).
    `measureDeliveredItems` counts them for all items in one pass, without the token records, as the old prompt did.
  - The old prompt also counted the label checks from before the start, and very old logs have events that are now `deprecated`. These are not counted, so an item that is one or two events over the limit can go unmarked. That is accepted.
  - The stored log does not change, and no review is run.

### Not in this round

- 🟧 **D10. The gate and skip prompts stay as they are** (question 2). They show the last 120 traces.
- 🟧 **D11. Agent's chat messages are not added** (question 4). The judge does not see them today either.

## Build steps

- 🟧 **B1. Tests first** (see below).
- 🟧 **B2. The prompt** (D1 to D6), in a file of its own, `core/measuresPrompt.ts`, as `retro.ts` is long. The workflow versions of the log are read once, not once for each line as today.
  The other callers follow: five test files and `test/viewer/fixtures/judge-measures.ts`.
- 🟧 **B3. The field** (D7), the conversion (D9) and version 0.37.0 in every file that carries it, together: with the old version, each new judgement would be converted as an old one. `deprecated/README.md` names the new file.
- 🟧 **B4. The readers** (D8), with the viewer, the description of `query_logs` and the retrospective skill.
- 🟧 **B5. The bundle.**

## Tests

- 🟧 **T1. The prompt** (unit), on a made-up work item with 600 calls:
  - Owner's prompt that started it, recorded before the binding, and one that resumed it, are in it, whole. So are an early answer, report, hand-in and verdict, and the text of a refused hand-in;
  - an answer is there, with its options, also when the questions are longer than 2,000 characters, and its `PreToolUse` is not;
  - a finished call is one line, and its input is cut at 200;
  - a program's prompt is not shown as Owner's words, and a failed hand-in says that it failed;
  - a short work item has no line about something left out.
- 🟧 **T2. The limits** (unit): with 3,000 calls the records are at most 300,000 characters. Each quarter of the calls loses the same share, within one call.
  The numbers in the prompt and in `records_left_out` agree with what is missing. A pasted text of 1,000,000 characters is cut in the middle, and each other record is whole. With many long hand-ins, they and the programs' prompts are cut before Owner's words.
- 🟧 **T3. The judgement** (api): a delivery of a long item records `records_left_out`, a short one has no such field, and an occurrence can name the prompt that started the item.
- 🟧 **T4. The conversion** (unit): an old judgement of an item with 201 events is on a part, one with 200 is not. Also an event with no version, one with `error`, one with `measured: []`, an old Drillmaster post mortem, and a new judgement.
- 🟧 **T5. The readers** (unit and api): each one in D8, the version before on the scoreboard, and a counted measure of a marked item, which has no mark.
- 🟧 **T6. Speed** (unit): a log with many judged items is read once for the marks, not once for each item.
- 🟧 **T7. The viewer**: the changes page, the overview, the trends, the tile and the timeline.

## Verification

- 🟧 **V1.** The new tests fail before the build and pass after it.
- 🟧 **V2.** `npm run typecheck`, `npm test`, the viewer tests and `npm run bundle`.
- 🟧 **V3. With the real reviewer:** a made-up work item with 600 calls, where Owner corrects Agent three times early and once late. The old prompt and the new one, three times each.
  The new one must count the early corrections each time, on early steps. Then one with 3,000 calls, at the limit, three times: the early corrections are counted, and each call ends within the 180 seconds it has.
  The tokens and the time of each call go in this plan.
- 🟧 **V4.** A sandbox for Owner with two delivered work items of 600 calls: one that waits for its judgement, and one judged by 0.36.0, which is marked. A script of this round's own writes them into the sandbox's events, as `sandboxHistory.ts` does.

## Questions for Owner

1. Work items that are already judged: mark them (D9), judge them again, or leave them?
   Recommendation: mark them. It costs nothing, and the numbers of old versions are then read with care. To judge them again costs one review each.
2. The gate and skip prompts: in this round, or left out (D10)?
   Recommendation: leave them out. The gate prompt says what it leaves out, and no wrong rejection has been seen.
3. A very long work item, with more than about 1,500 tool calls: is it right that its longest texts are cut in the middle (D5)?
   A text over 20,000 characters is cut first, also one of Owner's, such as a pasted log. After that, Owner's words are cut last.
   Recommendation: yes. The other way is to judge it in parts, which costs more reviews and can count one thing twice.
4. Agent's chat messages, so that the judge can see what a short "no, not like that" is about: in this round, or left out (D11)?
   Recommendation: leave them out, as an issue of its own. They change what the judge counts, and this round is about records that were lost.
