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

/** Where a reference leads, by how it is written; undefined where the page knows no such part. */
export type RefHref = (ref: string) => string | undefined
