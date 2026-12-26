import { listsNumber, namesSomething, numberMentions, spansOf } from './changeNumbers.js'
import { MAX_QUOTE_LENGTH, type OwnerWords, type UsedQuote } from './ownerWords.js'

export { namesSomething } from './changeNumbers.js'

/** A staged edit's claim on an Owner line, as the reader gave it. */
export interface StagingClaim {
  quote: string
  /** Whether the quote is word for word in the line. */
  verbatim: boolean
  /** An add: the number by which the reader says Owner named it, from Agent's list. */
  number?: number
  /** A patch or a remove: the change's number now. The line itself gives its number then. */
  numberNow?: number
}

type Place = { at: number; number?: number } | { why: string }
type Stretch = { at: number; end: number }

const overlap = (one: Stretch, other: Stretch) => one.at < other.end && other.at < one.end

/** The stretch of the line an earlier edit quoted: a cut quote runs to the line's end, an unknown place is the whole line. */
const stretchOf = (line: OwnerWords, used: UsedQuote): Stretch =>
  used.at < 0 ? { at: 0, end: line.words.length } : { at: used.at, end: used.quote.length >= MAX_QUOTE_LENGTH ? line.words.length : used.at + used.quote.length }

/**
 * Where a staged edit stands in the Owner line it cites, or why it does not count there. On a line
 * no staged edit used, it stands where its quote is found. On a used line it counts in two ways:
 * the line names the change by a number no earlier edit used (round 37, D1), or the quote names it in
 * words of its own (round 14). So a line that names several changes stages one edit of each, and a yes stages one.
 */
export function placeOfEdit(line: OwnerWords, before: readonly OwnerWords[], claim: StagingClaim): Place {
  const at = claim.verbatim ? Math.max(0, line.words.indexOf(claim.quote)) : -1
  const mentions = numberMentions(line, before)
  const isStaged = claim.numberNow !== undefined
  const number = isStaged ? (line.change_number ?? undefined) : claim.number !== undefined && listsNumber(before, claim.number) ? claim.number : undefined
  const named = number === undefined ? [] : mentions.of(number)
  if (number !== undefined && named.length) {
    const earlier = line.used?.find((used) => (used.number !== undefined ? used.number === number : named.some((mention) => overlap(mention, stretchOf(line, used)))))
    if (!earlier) return { at, number }
    const now = isStaged && claim.numberNow !== number ? ` (now number ${claim.numberNow})` : ''
    return { why: `Owner's line names change ${number}${now}, and that already staged "${earlier.change}"; one line stages one edit of a change it names by number.` }
  }
  return line.used ? placeOfWords(line, line.used, claim, (n) => mentions.of(n).map((mention) => mention.sentence)) : { at }
}

/** Where an edit that no number names stands on a used line: its quote must name it, in words no earlier edit used. */
function placeOfWords(line: OwnerWords, used: readonly UsedQuote[], { quote, verbatim }: StagingClaim, sentencesNaming: (n: number) => Stretch[]): Place {
  // A line read for an earlier staged edit that it did not cite is used up too: it counts only where it names this change.
  const staged = used.length ? used.map((earlier) => `"${earlier.change}"`).join(', ') : 'another change'
  if (!verbatim) return { why: `Owner's line was already used to stage ${staged}, and the words given for this edit are not in it word for word.` }
  const taken = used.flatMap((earlier) => [stretchOf(line, earlier), ...(earlier.number !== undefined ? sentencesNaming(earlier.number) : [])])
  let isNamed = false
  for (let at = line.words.indexOf(quote); at >= 0; at = line.words.indexOf(quote, at + 1)) {
    const place = { at, end: at + quote.length }
    if (!namesInPlace(line, used, place)) continue
    isNamed = true
    if (!taken.some((stretch) => overlap(stretch, place))) return { at }
  }
  return isNamed
    ? { why: `Owner's words "${quote}" already staged ${staged}; they count for no other change.` }
    : { why: `Owner's "${quote}" was already used to stage ${staged}; a yes stages one change, so Owner must name this one.` }
}

/**
 * Whether the words at a place name a change. In answers to AskUserQuestion each answer is a line
 * of its own (D5): the first edit on it is named by its question, a later one only by what Owner
 * answered or noted.
 */
function namesInPlace(line: OwnerWords, used: readonly UsedQuote[], place: Stretch) {
  if (!line.answers) return namesSomething(line.words.slice(place.at, place.end))
  const answer = spansOf(line).find((span) => span.at <= place.at && place.end <= span.end)
  if (!answer) return false
  const within = (stretch: Stretch) => (overlap(stretch, place) ? line.words.slice(Math.max(stretch.at, place.at), Math.min(stretch.end, place.end)) : '')
  const own = answer.own.map(within).join(' ')
  if (namesSomething(own)) return true
  const isFirst = !used.some((earlier) => overlap(stretchOf(line, earlier), answer))
  return isFirst && own.trim() !== '' && answer.question_at !== undefined && namesSomething(within(answer.question_at))
}
