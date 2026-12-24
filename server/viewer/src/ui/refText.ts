// How a reference stands in the texts of a workflow (round 35): `{{step build "write tests"}}`.

/** Braces in a quoted name don't end a reference. */
const REF = /^\{\{((?:stage|step|rule|policy)\s(?:[^"}]|"(?:[^"\\]|\\.)*"|\}(?!\}))*)\}\}/

/** The reference that starts at a place in a text, if one does: what it names, and its length. */
export function refAt(text: string, at: number): { ref: string; length: number } | null {
  const found = text.startsWith('{{', at) ? REF.exec(text.slice(at)) : null
  return found ? { ref: found[1]!.trim(), length: found[0].length } : null
}

/** A text where no link can be, such as a diff or code: each reference without its braces, and `\{{` as `{{`. */
export function plainRefs(text: string): string {
  let written = ''
  let at = 0
  while (at < text.length) {
    if (text.startsWith('\\{{', at)) {
      written += '{{'
      at += 3
      continue
    }
    const found = refAt(text, at)
    written += found ? found.ref : text[at]!
    at += found ? found.length : 1
  }
  return written
}

export type RefKind = 'stage' | 'step' | 'rule' | 'policy'

export interface ParsedRef {
  kind: RefKind
  parts: string[]
}

/** Parse a reference body (`rule owner approval`, `step build "write tests"`) into its kind and unquoted name parts. */
export function parseRef(ref: string): ParsedRef | null {
  const spaceIdx = ref.indexOf(' ')
  if (spaceIdx <= 0) return null
  const kind = ref.slice(0, spaceIdx)
  if (kind !== 'stage' && kind !== 'step' && kind !== 'rule' && kind !== 'policy') return null
  const rest = ref.slice(spaceIdx + 1)
  const parts: string[] = []
  let i = 0
  while (i < rest.length) {
    while (i < rest.length && /\s/.test(rest[i]!)) i++
    if (i >= rest.length) break
    if (rest[i] === '"') {
      i++
      let token = ''
      while (i < rest.length && rest[i] !== '"') {
        if (rest[i] === '\\' && i + 1 < rest.length) {
          token += rest[i + 1]!
          i += 2
        } else {
          token += rest[i]!
          i++
        }
      }
      if (i < rest.length && rest[i] === '"') i++
      parts.push(token)
    } else {
      const start = i
      while (i < rest.length && !/\s/.test(rest[i]!)) i++
      parts.push(rest.slice(start, i))
    }
  }
  return parts.length > 0 ? { kind, parts } : null
}

/** Where a reference leads, by how it is written; undefined where the page knows no such part. */
export type RefHref = (ref: string) => string | undefined
