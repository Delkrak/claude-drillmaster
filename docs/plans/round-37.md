# Round 37: one line that names several changes by number stages each (issue #110)

Legend: 🟥 not built, already in a version of the plan Owner has seen; 🟧 not built, new or
changed since the version Owner last saw; 🟩 built.

## Goal

Owner writes "Yes, stage the new texts for changes 3, 4, 5 and 6." Agent then makes four patches, and
Drillmaster stages all four. Today it stages the first one and refuses the others.

A bare yes still stages one change, and one mention of a change still accepts one edit of it.

## Facts, from the code and a failing test

- The test "one line that names several changes by number" in `server/test/api/stage.test.ts` gives the
  reader the same answer for each patch: accepted, with the whole line as its quote. Change 4 is staged.
  Changes 5, 3 and 6 are refused: "Owner's words ... already staged "amend "change 4""; they count for
  no other change."
- `placeOfQuote` (`core/stagingWords.ts`) refuses a quote that overlaps words an earlier edit quoted.
  Changes named only by number share their verb, so the first quote takes the whole line.
- `buildOwnerWordsPrompt` (`core/review.ts`) tells the reader the same: another edit only "in other words
  than the ones quoted for the earlier change". So the real reader refuses before the code does. Both
  must change.
- The number of a staged change moves when an earlier one is removed. After "take out 3 and 4" and
  the removal of 3, the old change 4 is number 3, and number 4 is another change.
- An AskUserQuestion line holds Agent's question too ("Stage changes 3, 4 and 5?"), so a number in the
  line is not always Owner's. `own_words` holds only the option Owner chose and Owner's notes. Agent
  wrote the option's text, and Owner chose it.
- Four weak places in today's code would let this change stage too much, or too little. The review found
  them, and each was checked:
  - Digits count as "words that name something". After a first quote "changes 3, 4", the quote "5 and 6"
    is accepted for any change.
  - On an AskUserQuestion line, a quote of Agent's question counts. So one "Yes" can stage two changes.
  - The used words are read before the reader's call, not after it. Two `workflow_stage` calls at the same
    time both stage on one bare yes.
  - An edit has the same key each time. After "remove 3", a second "remove 3" (the old change 4) is never
    read on the same line.

## Questions for Owner

- 🟩 **Q1. Does each number count, or do we keep the limit and correct the texts?**
  - **Recommended:** each number counts. The texts already promise it, and Owner did name each change.
- 🟩 **Q2. Does a range count: "changes 3 to 6", "3-6"?**
  - **Recommended:** yes, each number in it, one time. Else the same problem returns with other words.
    "All of them" and "all four" name no number, so they stage one change, as today. "Change 3 to 5
    retries" is no range: it names change 3 only.
- 🟩 **Q3. Agent lists new ideas as 1, 2 and 3, and Owner writes "yes, 1 and 3". Does it count for both?**
  - **Recommended:** yes, but only when Agent's message just before it shows a list with those numbers.
- 🟩 **Q4. Agent asks with options, and Owner chooses "Yes, stage 3, 4 and 5". Does that name each?**
  - **Recommended:** yes. Owner saw the numbers and chose them. A chosen "Yes" stages one change, also
    when Agent's question named three.

## Decisions

Owner approved this plan, with the recommended answer to each question.

### The rule
- 🟩 **D1. Each number accepts one edit per line.** When Owner's own words name a change by its number (D3),
  the first edit of it on that line counts, also when an earlier edit quoted the same words. A second
  edit of that number on that line is refused, however often Owner wrote the number and whatever the
  quote is. Agent puts all it changes in one patch, or asks again.
  - One exception: an earlier edit that was named in words has used each number that stands inside its
    quote, by its place in the line. A quote that was cut at 200 characters runs to the end of the line, and
    one with an unknown place has used every number.
- 🟩 **D2. The code knows the number of a patch and a remove.** It is the number that the change had when
  Owner said the line. The reader still decides whether Owner accepted the edit, but its quote needs no
  number, and need not be word for word.
  - The staged state keeps each counted removal. From the number now, the code goes back over the
    removals after the line: a removal at or below the number adds one. A change that was staged after the
    line has no number there.
- 🟩 **D3. Where a number names a change.** Digits that stand alone ("3", "#3"), not a part of a word or a
  version ("w3", "2.3", "3/4"), in one of two places:
  - in a list after "change(s)" or "number(s)": "changes 3, 4 and 5", "change 3 and change 4". After the
    singular "change", a later number counts only when a list word, punctuation, the end or an empty word
    (below) follows it: "change 3, 2 retries is enough" names 3 only;
  - in a sentence with only numbers and empty words: "yes, 1 and 3", "take out 3 and 4", "the new texts for
    3 and 4". When it has only numbers ("3 to 5"), it counts only when Agent's question, or Agent's line
    just before, speaks of changes.

  Four terms:
  - **Range:** "3-6", or "3 to 6" and "3 through 6". After the singular "change" only "3-6" is a range.
  - **Empty words:** one list, today's `BARE_WORDS` with number words, "every", "everything", "each", "new",
    "text(s)", "take", "out", "again", "remove", "patch" and "recommended". They name no change. D5 uses the same list.
  - **Sentence:** it ends at a new line, or at ".", "!", "?" or ";" with a space after it. The marker of a
    list item ("3." or "3)") belongs to the item and is no number of a change. A marker stands at the start
    of a line. Later in a line, "3." is a marker only when that line itself starts with one.
  - **List words:** ",", "and" and "&". Not "or": "changes 3 or 4" is no yes to both.
- 🟩 **D3b. A number that Owner excludes names nothing on the whole line.** It is excluded when it stands in a
  sentence with "not", "no", "but", "except", "without", "don't", "skip" or "leave". A range there
  excludes every number in it. So "Stage changes 3 to
  6. Not 5 though." names 3, 4 and 6, and "changes 3 to 6, but not 5" names none: Agent then asks again.
- 🟩 **D4. An add gets its number from the reader,** in a new optional field `number` of its answer. It counts
  only when D3 finds it in Owner's own words, and one of Agent's lines just before shows a list item with
  that number ("3.", "3)", "#3"). The reader is asked for it on every line, not only on a used one. An
  add without it follows the rule for words.
- 🟩 **D5. The rule for words gets stricter,** on a used line:
  - digits and empty words (D3) are no words that name something;
  - after an edit by number, a quote from a sentence that holds a used number counts for nothing more;
  - on an AskUserQuestion line, each question with its answer and note is a line of its own. The first edit
    on an answer counts, when its quote also holds words of that answer's question. A second one on the same answer must be named by Owner's answer or note, not by
    Agent's question or by the words that Drillmaster puts around them.

### So that it holds
- 🟩 **D6. The used words are read again after the reader's call,** inside the project lock, with the number
  too. Four patches at the same time stage four. Two adds at the same time on one yes stage one. When the
  cited line no longer counts, because another call staged an edit on a newer line, the edit stays unread
  and the refusal says that.
- 🟩 **D7. A staged edit is not marked as read.** Its reading is still in the log, marked `staged`. The same edit is then read again when Agent makes it
  again, and D1 decides on it. An old reason why it was not staged is cleared.
- 🟩 **D8. `change_staged` gets one new field, `quote_number`,** for the number it used. The quote and its
  place stay as they are.

### What the reader and Agent read
- 🟩 **D9. The reader is told the same rule.** A used line accepts another edit where it names that change in
  other words, or by a number that no earlier edit used. The "already used" mark adds the number, when
  there is one. For a patch and a remove, each of Owner's lines says "(this change was number 4 when Owner
  said this)", or that it was not staged yet. The prompt says that this number counts, not the one in the
  question's key.
- 🟩 **D10. The refusal says it:** "Owner's line names change 4, and that already staged ...". When the number
  has moved, it adds "(now number 3)".
- 🟩 **D11. The texts say it.** The `workflow_stage` description, the skills `stage-workflow-change` and
  `concept`, and the README (four places say "one yes per change" or "a line that names several"):
  a line that names several changes, in words or by number ("changes 3, 4 and 5", "3 to 5"), stages one
  edit of each. The note after a staged edit says "ask Owner about the next", which sends Agent to ask
  again. It becomes: stage the next change that Owner's line named, or ask Owner.

## Not in this round

- A line whose changes are named in words, where the reader quotes the whole line for the first one. The
  code cannot tell which word names which change.
- Number words ("three", "the third").
- An edit on a newer line of Owner's still ends an older used line, as today. "Change 3 and 4", then a
  yes to something else that is staged first, then change 4: Agent asks again.
- What an edit answers with (issue #109).

## Build order

Tests first in each step.

1. 🟩 `core/stagingWords.ts`: the numbers in Owner's words (D3, D3b), and the rule (D1, D5, D10).
2. 🟩 `core/state.ts`, `core/events.ts`, `core/questions.ts`: the removals and the number at a line (D2), and
   `quote_number` (D8).
3. 🟩 `core/review.ts`: the prompt and the field `number` (D4, D9).
4. 🟩 `app.ts`: the check inside the lock (D6), and the reading of the same edit again (D7).
5. 🟩 Texts (D11), version 0.33.0, the bundle, and a draft PR that closes #110.

## Tests

- 🟩 **T1. By number** (`test/api/stage.test.ts`): the line of the issue stages 4, 5, 3 and 6, each on the same
  quote. So does "changes 3 to 6", and a chosen option that lists them (Q4). It also works when the reader's
  quote is not word for word, and when the line is longer than 200 characters.
- 🟩 **T2. One edit per number:** after that, a second patch of 4 is refused, and a patch of 7 too, on each
  of these quotes: the whole line, "5 and 6", "Yes, stage the new texts".
- 🟩 **T3. Numbers that move:** on "take out 3 and 4", remove 3 and then remove 3 again (the old 4) are staged,
  and the reader was called for both. Remove 4 after remove 3 (the old 5) is refused. A removal before
  the line, and a change added after it, are counted right.
- 🟩 **T4. Adds:** "yes, 1 and 3" after Agent's list stages two. A third add with 1, 2 or no number is refused.
  Without Agent's list, the second one is refused.
- 🟩 **T5. What must stay:** the tests of round 14 pass unchanged. A bare yes stages one change, also when
  Agent's AskUserQuestion named 3, 4 and 5. Three questions that each got a "Yes" still stage three. With
  the first quote "yes", each of these second quotes is refused: "all four", "stage everything", "the new
  texts", "(Recommended)" of a chosen option, and `with the note "please"`.
- 🟩 **T6. At the same time:** two adds on one bare yes stage one. Four patches on the line of the issue stage
  four. Two patches of change 4 stage one. A line that no longer counts gives its own refusal.
- 🟩 **T7. Mixed:** "add a lint step. Stage changes 3 and 4" stages three. An edit in words that quoted a
  number has used it, also after the 200th character.
- 🟩 **T8. Numbers in text** (`test/unit/staging-words.test.ts`): each form of D3 and D3b. And each of these names no
  change by number, or only the first: "change 3 to 5 retries", "move the rule from step 3 to step 4",
  "run it 2 times and wait 3 minutes", "as in issue #3", "changes 3 to 6, but not 5", "all but 3",
  "all the changes but change 3", "change 3, 2 retries is enough", "2.3", "3/4", "1. yes 2. yes 3. no".
  "Yes, stage changes 3 to 6. Not 5 though." does not name 5. "3 to 5" names nothing after "How many
  retries?", and "3 and 4" names both after "Which changes do I stage?".
  "Stage changes 3, 4 and 5. Thanks." names all three.
- 🟩 **T9. The prompt and the texts** (`test/unit/review.test.ts`): the rule, the used number, the number at
  each line. A mark without a number keeps its form. The description and the skill name the number form.

## Verification

- 🟩 **V1.** `npm run typecheck`, `npm test`, `npm run bundle`. CI is green. The viewer does not change.
- 🟩 **V2.** With the real reviewer, each line five times, each time on a new staged change:
  - the line of the issue, with four patches: all four are staged;
  - "changes 3 to 6", and "take out 3 and 4" with two removes: each is staged;
  - "yes, 1 and 3" after a list of three: two adds are staged;
  - a bare "yes" after three proposals, in chat and in AskUserQuestion, and Agent tries all three: one is
    staged;
  - a second patch of a number that is used: refused.

  Done: each line gave the right result five times of five. "Take out 3 and 4 again" failed at first, so
  "again" is an empty word now.
- 🟩 **V3.** A sandbox and a short guide for Owner. The PR stays a draft until Owner has tested it. Done: Owner tested it on
  2026-12-26. Four texts on one yes and "take out 3 and 4" went as planned; "yes, 1 and 3" staged only
  idea 1, as Agent held idea 3 back itself, so two adds on one line rest on V2.
