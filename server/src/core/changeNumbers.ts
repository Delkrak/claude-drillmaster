import type { OwnerSpan, OwnerWords } from './ownerWords.js'

/**
 * Words that name no change: they only say yes, fill, or could be said of any change (round 37, D3).
 * A sentence of nothing but these and numbers names changes by number; a quote of nothing else names none.
 */
const EMPTY_WORDS = new Set(
  (
    "yes yeah yep yup ya ok okay k sure fine good great nice perfect cool alright right correct agreed agree absolutely definitely " +
    "certainly indeed please pls thanks thank you go ahead on do it that this those these them both all too also and the a an " +
    "of to one ones other others same sounds looks seems like lets let's let us me we i please then now so well sir " +
    "it's that's is are be will would should could can just really very much lot lots love idea ideas suggestion suggestions " +
    "proposal proposals plan change changes changed make made add added stage staged update apply do does done workflow " +
    "drillmaster with in for my your our you it's yes " +
    "two three four five six seven eight nine ten every everything each new text texts take out remove again patch recommended"
  ).split(/\s+/),
)
const isEmptyWord = (word: string) => EMPTY_WORDS.has(word.toLowerCase().replace(/\u2019/g, "'"))

/** Whether words say more than yes: at least one that is no empty word and no bare number. */
export function namesSomething(words: string) {
  return (words.toLowerCase().match(/[\p{L}\p{N}'\u2019]+/gu) ?? []).some((word) => !isEmptyWord(word) && !/^\d+$/.test(word))
}

/** A place where Owner's line names a change by its number: the number, or the range that holds it, and its sentence. */
export interface NumberMention {
  from: number
  to: number
  at: number
  end: number
  sentence: { at: number; end: number }
}

const INTRODUCES = /^(changes?|numbers?)$/i
const SINGULAR = /^(change|number)$/i
const LIST_WORDS = new Set([',', 'and', '&'])
const EXCLUDES = /(?<![\p{L}\p{N}])(not|no|but|except|without|don['\u2019]?t|skip|leave)(?![\p{L}\p{N}])/iu
const SPEAKS_OF_CHANGES = /(?<![\p{L}\p{N}])changes?(?![\p{L}\p{N}])/iu

interface Token {
  text: string
  at: number
  end: number
  kind: 'number' | 'word' | 'mark'
}

/** Words, marks and numbers that stand alone; digits in "w3", "2.3", "3/4" or "3%" are a word. */
function tokensOf(text: string): Token[] {
  return [...text.matchAll(/[\p{L}\p{N}]+(?:['\u2019][\p{L}]+|[./:](?=[\p{L}\p{N}])[\p{L}\p{N}]+|-(?=[\p{L}])[\p{L}\p{N}]+)*%?|[^\s]/gu)].map((match) => {
    const at = match.index
    const number = /^\d+(['\u2019]s)?$/.test(match[0]) && !/[\p{L}][-./:_]$/u.test(text.slice(0, at)) && !/[./:$_]$/.test(text.slice(0, at))
    return { text: match[0], at, end: at + match[0].length, kind: number ? 'number' : /^[\p{L}\p{N}]/u.test(match[0]) ? 'word' : 'mark' }
  })
}

/** The range or number that starts at a token, and the token after it; "3 to 6" is a range only where `spoken` allows it. */
function itemAt(tokens: readonly Token[], start: number, spoken: boolean): { from: number; to: number; at: number; end: number; next: number } | undefined {
  const first = tokens[start]?.text === '#' ? start + 1 : start
  const low = tokens[first]
  if (low?.kind !== 'number') return undefined
  const from = Number.parseInt(low.text, 10)
  const joint = tokens[first + 1]
  const last = tokens[first + 2]?.text === '#' ? first + 3 : first + 2
  const high = tokens[last]
  const to = high?.kind === 'number' ? Number.parseInt(high.text, 10) : 0
  const isTight = joint?.at === low.end && high?.at === joint.end
  const isDash = joint?.text === '-' || joint?.text === '\u2013'
  const isRange = joint && high && to > from && (isDash ? spoken || isTight : spoken && /^(to|through)$/i.test(joint.text))
  return isRange ? { from, to, at: low.at, end: high.end, next: last + 1 } : { from, to: from, at: low.at, end: low.end, next: first + 1 }
}

/** The lists after "change(s)" and "number(s)" in a sentence. */
function introducedNumbers(tokens: readonly Token[]) {
  const found: { from: number; to: number; at: number; end: number }[] = []
  tokens.forEach((token, index) => {
    if (!INTRODUCES.test(token.text)) return
    const singular = SINGULAR.test(token.text)
    let next = index + 1
    for (let item = itemAt(tokens, next, !singular); item; item = itemAt(tokens, next, !singular)) {
      const after = tokens[item.next]
      // "change 3, 2 retries is enough": a later number after the singular that counts something else.
      const countsElse = after?.kind === 'word' && !LIST_WORDS.has(after.text.toLowerCase()) && !isEmptyWord(after.text)
      if (singular && next > index + 1 && countsElse) return
      found.push(item)
      next = item.next
      while (tokens[next] && LIST_WORDS.has(tokens[next]!.text.toLowerCase())) next++
      if (next === item.next) return
    }
  })
  return found
}

/** The numbers of a sentence that has only numbers and empty words; `only` when it has no words of yes or staging. */
function plainNumbers(tokens: readonly Token[]): { only: boolean; items: { from: number; to: number; at: number; end: number }[] } | undefined {
  const words = tokens.filter((token) => token.kind === 'word')
  if (words.some((token) => !isEmptyWord(token.text) && !/^through$/i.test(token.text))) return undefined
  // "change 3 to 5": after the singular, "to" makes no range, so what the second number means is unclear.
  if (tokens.some((token, index) => SINGULAR.test(token.text) && /^(to|through)$/i.test(tokens[index + 2]?.text ?? '') && tokens[index + 3]?.kind === 'number')) return undefined
  // "3 or 4" never comes here ("or" is no empty word); marks other than list marks change nothing.
  const items = []
  for (let index = 0; index < tokens.length; ) {
    const item = itemAt(tokens, index, true)
    if (item) items.push(item)
    index = item?.next ?? index + 1
  }
  return items.length ? { only: words.every((token) => /^(and|to|through)$/i.test(token.text)), items } : undefined
}

/** A text's sentences, with its list markers taken out: each marker starts a sentence, and keeps its number. */
function sentencesOf(text: string): { at: number; end: number; text: string; marker?: number }[] {
  const starts: { at: number; from: number; marker?: number }[] = []
  let lineAt = 0
  for (const line of text.split('\n')) {
    starts.push({ at: lineAt, from: lineAt })
    // Later in a line, "3." is a marker only when the line itself starts with one.
    if (/^\s*\d+[.)](?=\s|$)/.test(line)) {
      for (const marker of line.matchAll(/(?<=^|\s)(\d+)[.)](?=\s|$)/g)) starts.push({ at: lineAt + marker.index, from: lineAt + marker.index + marker[0].length, marker: Number(marker[1]) })
    }
    lineAt += line.length + 1
  }
  return starts.flatMap((start, index) => {
    const end = starts[index + 1]?.at ?? text.length
    const sentences: { at: number; end: number; text: string; marker?: number }[] = []
    let at = start.from
    for (const stop of [...text.slice(start.from, end).matchAll(/[.!?;](?=\s)/g)].map((match) => start.from + match.index + 1).concat(end)) {
      if (stop > at) sentences.push({ at, end: stop, text: text.slice(at, stop), ...(start.marker !== undefined ? { marker: start.marker } : {}) })
      at = stop
    }
    return sentences
  })
}

/** What Owner said in a line, piece by piece: the whole line when it is a chat prompt. */
export const spansOf = (line: OwnerWords): readonly OwnerSpan[] => line.answers ?? [{ at: 0, end: line.words.length, own: [{ at: 0, end: line.words.length }] }]

/**
 * Where Owner's own words in a line name changes by number (round 37, D3), less the numbers Owner
 * excludes in it (D3b). `before`: Agent's lines just before it, which tell what plain numbers answer.
 */
export function numberMentions(line: OwnerWords, before: readonly OwnerWords[]): { of: (n: number) => NumberMention[] } {
  const mentions: NumberMention[] = []
  const excluded: { from: number; to: number }[] = []
  for (const span of spansOf(line)) {
    const asks = span.question ?? before.map((said) => said.words).join('\n')
    for (const own of span.own) {
      for (const sentence of sentencesOf(line.words.slice(own.at, own.end))) {
        const tokens = tokensOf(sentence.text)
        if (EXCLUDES.test(sentence.text)) {
          if (sentence.marker !== undefined) excluded.push({ from: sentence.marker, to: sentence.marker })
          tokens.forEach((_token, index) => {
            const item = itemAt(tokens, index, true)
            if (item) excluded.push(item)
          })
          continue
        }
        const plain = plainNumbers(tokens)
        const items = plain && (!plain.only || SPEAKS_OF_CHANGES.test(asks)) ? plain.items : introducedNumbers(tokens)
        const start = own.at + sentence.at
        for (const item of items) mentions.push({ from: item.from, to: item.to, at: start + item.at, end: start + item.end, sentence: { at: start, end: own.at + sentence.end } })
      }
    }
  }
  const holds = (range: { from: number; to: number }, n: number) => range.from <= n && n <= range.to
  return { of: (n) => (excluded.some((range) => holds(range, n)) ? [] : mentions.filter((mention) => holds(mention, n))) }
}

/** Whether Agent's lines show a list item with this number ("3.", "3)", "#3"): what an add's number points at (D4). */
export function listsNumber(before: readonly OwnerWords[], n: number) {
  const item = new RegExp(`(^|\\n)[ \\t>*_-]*(#${n}(?!\\d)|\\(?${n}[.):])`)
  return before.some((said) => said.by === 'agent' && item.test(said.words))
}
