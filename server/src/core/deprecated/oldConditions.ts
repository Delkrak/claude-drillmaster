/**
 * The `if` of a work stage or step as Drillmaster wrote it before labels (0.14 and earlier): a
 * condition on the work item's inputs, in the operators of GitHub's expressions. Read only to
 * convert it to labels (`labelConditionOf`). `kind == 'bug'`, `kind != 'bug'`, `kind in ['bug', 'chore']`, joined with
 * `&&`, `||` and `!`, grouped with parentheses. Inputs are named as they are, without a prefix.
 */

export type Condition =
  | { kind: 'compare'; input: string; op: '==' | '!=' | 'in'; values: string[] }
  | { kind: 'not'; operand: Condition }
  | { kind: 'and' | 'or'; left: Condition; right: Condition }

export class InvalidCondition extends Error {}

type Token = { type: 'name' | 'string' | 'symbol'; text: string; at: number }

const SYMBOLS = ['==', '!=', '&&', '||', '!', '(', ')', '[', ']', ',']

function tokenize(text: string): Token[] {
  const tokens: Token[] = []
  let at = 0
  while (at < text.length) {
    const rest = text.slice(at)
    const space = /^\s+/.exec(rest)
    if (space) {
      at += space[0].length
      continue
    }
    const name = /^[A-Za-z_][\w-]*/.exec(rest)
    if (name) {
      tokens.push({ type: 'name', text: name[0], at })
      at += name[0].length
      continue
    }
    const quoted = /^'([^']*)'|^"([^"]*)"/.exec(rest)
    if (quoted) {
      tokens.push({ type: 'string', text: quoted[1] ?? quoted[2]!, at })
      at += quoted[0].length
      continue
    }
    const symbol = SYMBOLS.find((candidate) => rest.startsWith(candidate))
    if (!symbol) throw new InvalidCondition(`"${text}": unexpected "${rest[0]}" at ${at + 1}.`)
    tokens.push({ type: 'symbol', text: symbol, at })
    at += symbol.length
  }
  return tokens
}

export function parseOldCondition(text: string): Condition {
  const tokens = tokenize(text)
  let index = 0
  const fail = (expected: string): never => {
    const token = tokens[index]
    throw new InvalidCondition(`"${text}": expected ${expected} ${token ? `at "${token.text}" (${token.at + 1})` : 'at the end'}.`)
  }
  const peekSymbol = (symbol: string) => tokens[index]?.type === 'symbol' && tokens[index]!.text === symbol
  const takeSymbol = (symbol: string) => (peekSymbol(symbol) ? (index++, true) : false)
  const takeString = () => (tokens[index]?.type === 'string' ? tokens[index++]!.text : fail('a quoted value'))

  const parseOr = (): Condition => {
    let left = parseAnd()
    while (takeSymbol('||')) left = { kind: 'or', left, right: parseAnd() }
    return left
  }
  const parseAnd = (): Condition => {
    let left = parseUnary()
    while (takeSymbol('&&')) left = { kind: 'and', left, right: parseUnary() }
    return left
  }
  const parseUnary = (): Condition => {
    if (takeSymbol('!')) return { kind: 'not', operand: parseUnary() }
    if (takeSymbol('(')) {
      const inner = parseOr()
      if (!takeSymbol(')')) fail('")"')
      return inner
    }
    return parseComparison()
  }
  const parseComparison = (): Condition => {
    const input = tokens[index]?.type === 'name' ? tokens[index++]!.text : fail('an input name')
    if (takeSymbol('==')) return { kind: 'compare', input, op: '==', values: [takeString()] }
    if (takeSymbol('!=')) return { kind: 'compare', input, op: '!=', values: [takeString()] }
    if (tokens[index]?.type === 'name' && tokens[index]!.text === 'in') {
      index++
      if (!takeSymbol('[')) fail('"["')
      const values = [takeString()]
      while (takeSymbol(',')) values.push(takeString())
      if (!takeSymbol(']')) fail('"]"')
      return { kind: 'compare', input, op: 'in', values }
    }
    return fail('==, != or in')
  }

  if (tokens.length === 0) throw new InvalidCondition('A condition is empty.')
  const condition = parseOr()
  if (index < tokens.length) fail('&&, || or the end')
  return condition
}
