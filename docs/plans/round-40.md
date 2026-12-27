# Round 40: the prices of Opus 5.6 and Sonnet 5.6, and two cache reads (issue #116)

Legend: 🟥 not built, already in a version of the plan Owner has seen; 🟧 not built, new or
changed since the version Owner last saw; 🟩 built.

## Goal

The price table has no price for Claude Opus 5.6 and Claude Sonnet 5.6, so a work item that used one has
no known cost. The cache reads of Fable 5.1 and Mythos 5.1 are four times too high. After this round, the
cost of each is right.

Owner ordered this change with these prices, so the plan needs no approval. Release 0.36.0, on #111's
branch (0.35.0).

## Facts, from the price list and the code

- [Anthropic's price list](https://platform.claude.com/docs/en/about-claude/pricing), read on 27 December
  2026, in US dollars per million tokens:

  | Model | Input | Output | Cache read | Write, 5 minutes | Write, 1 hour | Fast mode, input / output |
  |---|---|---|---|---|---|---|
  | Opus 5.6 | 4 | 20 | 0.20 | 5 | 8 | 8 / 40 |
  | Sonnet 5.6 | 2 | 10 | 0.10 | 2.50 | 4 | none listed |
  | Fable 5.1 and Mythos 5.1 | 10 | 50 | 0.25 | 12.50 | 20 | none listed |

  The writes follow the table's rule (1.25x and 2x input), and none of these models has a long-prompt price.
- For a work item, the log holds tokens per model, never a cost. `totalsOf` (`core/tokenViews.ts`),
  `tokenMeasuresOf` (`core/measures.ts`) and the records of `core/records.ts` compute the cost from them
  when it is read, all with `costOfBucket`. So old work items get the right cost with no conversion.
- One text does keep a cost: the summary of a retrospective (`retrospective_ran.summary`), with the
  averages of the cost measures as they were that day. It is a dated report, so it stays as it was
  written. A new retrospective uses the new prices.

## Decisions

- 🟩 **D1. Two new prices** in `MODEL_PRICES` (`server/src/core/prices.ts`): `claude-opus-5-6` (4, 20, 0.20)
  and `claude-sonnet-5-6` (2, 10, 0.10).
- 🟩 **D2. Two corrected cache reads:** `claude-fable-5-1` and `claude-mythos-5-1` get 0.25, not 1.00.
- 🟩 **D3. Nothing else changes:** no other model, no conversion, no change in the viewer.

## Build steps

- 🟩 **B1. Tests first,** in `server/test/unit/transcripts.test.ts`: input, output, cache read and both
  cache writes of each of the four models, and fast mode on Opus 5.6 at twice the standard price.
- 🟩 **B2. The prices** (D1, D2).
- 🟩 **B3. Version 0.36.0** in every file that carries it, and the bundle.

## Verification

- 🟩 **V1.** The new tests fail before B2 and pass after it.
- 🟩 **V2.** `npm run typecheck`, `npm test` and `npm run bundle`.
- 🟩 **V3.** In a sandbox, a work item with known tokens of these models shows the right cost. The code
  from before this round, reading the same log, gives no cost for Opus 5.6 and Sonnet 5.6.
