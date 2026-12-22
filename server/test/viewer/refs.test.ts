import { describe, expect, it } from 'vitest'
import { parseInlines } from '../../viewer/src/ui/markdownParse.js'
import { plainRefs, refAt } from '../../viewer/src/ui/refText.js'

describe('references in the texts of the viewer (round 35, D21)', () => {
  it('reads a reference to a stage, step, rule or policy, with braces and quotes in its name', () => {
    expect(refAt('{{step build "write }} \\"tests\\""}} then', 0)).toEqual({ ref: 'step build "write }} \\"tests\\""', length: 35 })
    expect(refAt('{{ github.ref }}', 0)).toBeNull()
  })

  it('makes a link of a reference, and plain text of literal braces', () => {
    expect(parseInlines('Follow {{rule pr naming}}, not \\{{ this }}.')).toEqual([{ type: 'text', text: 'Follow ' }, { type: 'ref', ref: 'rule pr naming' }, { type: 'text', text: ', not {{ this }}.' }])
    expect(parseInlines('`\\{{ x }}`')).toEqual([{ type: 'code', text: '{{ x }}' }])
    expect(plainRefs('Follow {{policy pr}}: \\{{ x }}')).toBe('Follow policy pr: {{ x }}')
  })
})
