/**
 * The sentences of an instruction or a rule (round 39, D8): what an error of a hand-in names, and what
 * Owner overrules. A sentence ends at a line break, or at a `.`, `!` or `?` with a space after it. A list
 * marker is no part of it.
 */
export function sentencesOf(text: string): string[] {
  return text
    .split(/\r?\n/)
    .flatMap((line) => withoutMarker(line).split(/(?<=[.!?])\s+/))
    .map((sentence) => sentence.trim())
    .filter(Boolean)
}

const withoutMarker = (line: string) => line.trim().replace(/^(?:[-*+]|\d+[.)])\s+/, '')

/** A text as it is compared: spaces, line breaks and capitals aside, and without its list markers. */
export const comparable = (text: string) => sentencesOf(text).join(' ').replace(/\s+/g, ' ').toLowerCase()

/** Whether the text has this sentence, with the same words. */
export const hasSentence = (text: string, sentence: string) => sentencesOf(text).some((candidate) => comparable(candidate) === comparable(sentence))

/** The sentences Owner keeps that still stand in the text, each once (round 39, D12). */
export const stillKept = (text: string, kept: readonly string[]) =>
  kept.filter((sentence, index) => hasSentence(text, sentence) && kept.findIndex((candidate) => comparable(candidate) === comparable(sentence)) === index)

/** The sentences, by their places, that a quote of their text touches; none when the text does not have the quote. */
export function sentencesTouched(asRead: readonly string[], quote: string): number[] {
  const sentences = asRead.map(comparable)
  const wanted = comparable(quote.replace(/\\"/g, '"'))
  if (!wanted) return []
  const whole = sentences.indexOf(wanted)
  if (whole >= 0) return [whole]
  const start = sentences.join(' ').indexOf(wanted)
  if (start < 0) return []
  let at = 0
  return sentences.flatMap((sentence, index) => {
    const from = at
    at += sentence.length + 1
    return from < start + wanted.length && from + sentence.length > start ? [index] : []
  })
}
