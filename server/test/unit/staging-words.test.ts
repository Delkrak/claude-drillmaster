import { readFileSync } from 'node:fs'
import { WRITING_RULES } from '../../src/core/retro.js'
import { describe, expect, it } from 'vitest'
import type { OwnerWords } from '../../src/core/ownerWords.js'
import { numberMentions } from '../../src/core/changeNumbers.js'
import { answersOfTrace, wordsOfTrace } from '../../src/core/ownerWords.js'
import { namesSomething, placeOfEdit } from '../../src/core/stagingWords.js'

/** An edit that no number names: only its quote. */
const placeOfQuote = (line: OwnerWords, quote: string, verbatim: boolean) => placeOfEdit(line, [], { quote, verbatim })
const LINE = 'add a lint step, tighten the review rules and run the tests twice'
const line = (used: OwnerWords['used'] = undefined): OwnerWords => ({ event_id: 'w1', at: 't', by: 'owner', words: LINE, ...(used ? { used } : {}) })
const LINT = { change: 'lint', quote: 'add a lint step', at: 0 }
const REVIEW = { change: 'review', quote: 'tighten the review rules', at: LINE.indexOf('tighten') }

describe('a quote on an Owner line a staged edit already used', () => {
  it('stands where it is on a fresh line, or nowhere (-1, using the whole line up) when it is not word for word', () => {
    expect(placeOfQuote(line(), 'tighten the review rules', true)).toEqual({ at: REVIEW.at })
    expect(placeOfQuote(line(), LINE, false)).toEqual({ at: -1 })
  })

  it('stages each change a line names, one by one', () => {
    expect(placeOfQuote(line([LINT]), 'tighten the review rules', true)).toEqual({ at: REVIEW.at })
    expect(placeOfQuote(line([LINT, REVIEW]), 'run the tests twice', true)).toEqual({ at: LINE.indexOf('run') })
  })

  it("refuses an earlier edit's words, or them with a word more, on the line", () => {
    expect(placeOfQuote(line([LINT, REVIEW]), 'add a lint step', true)).toMatchObject({ why: expect.stringContaining('count for no other change') })
    expect(placeOfQuote(line([LINT, REVIEW]), 'add a lint step,', true)).toMatchObject({ why: expect.stringContaining('count for no other change') })
    expect(placeOfQuote(line([LINT]), 'the review rules and run', true)).toEqual({ at: LINE.indexOf('the review') })
    expect(placeOfQuote(line([LINT, REVIEW]), 'the review rules and run', true)).toMatchObject({ why: expect.any(String) })
  })

  it('refuses words that are not in the line word for word, and a bare yes', () => {
    expect(placeOfQuote(line([LINT]), 'tighten review', false)).toMatchObject({ why: expect.stringContaining('not in it word for word') })
    const yes: OwnerWords = { event_id: 'w2', at: 't', by: 'owner', words: 'yes please, go ahead', used: [{ change: 'lint', quote: 'yes', at: 0 }] }
    expect(placeOfQuote(yes, 'please, go ahead', true)).toMatchObject({ why: expect.stringContaining('a yes stages one change') })
  })

  it('blocks the whole line when where an earlier quote stands is not known', () => {
    expect(placeOfQuote(line([{ ...LINT, at: -1 }]), 'tighten the review rules', true)).toMatchObject({ why: expect.any(String) })
  })

  it('tells a yes from words that name something', () => {
    for (const bare of ['yes', 'sounds good', 'yes please, go ahead', 'ok do it', 'and the other one too', 'both of them']) expect(namesSomething(bare)).toBe(false)
    for (const named of ['tighten the review rules', 'yes, the lint step', 'add B']) expect(namesSomething(named)).toBe(true)
  })
})

describe('a yes already spent', () => {
  it('counts on a line read for an earlier edit, though not cited, only where it names this change', () => {
    const read = { event_id: 'w0', at: 't', by: 'owner' as const, words: 'sure, add the lint step', used: [] }
    expect(placeOfQuote(read, 'sure', true)).toHaveProperty('why')
    expect(placeOfQuote(read, 'add the lint step', true)).toEqual({ at: 6 })
  })

  it('takes words any change could be said with for no name', () => {
    for (const quote of ['make that change', 'yes, stage it with the workflow', 'I love that idea', 'sounds like a good change to make']) expect([quote, namesSomething(quote)]).toEqual([quote, false])
    expect(namesSomething('run the tests twice')).toBe(true)
  })
})

const owner = (words: string): OwnerWords => ({ event_id: 'w1', at: 't', by: 'owner', words })
const agent = (words: string): OwnerWords => ({ event_id: 'a1', at: 't', by: 'agent', words })
/** An Owner line of AskUserQuestion answers. */
const answered = (...answers: { question: string; answer: string; notes?: string }[]): OwnerWords => {
  const trace = { hook: 'PostToolUse', answers } as never
  return { ...owner(wordsOfTrace(trace)!), answers: answersOfTrace(trace)! }
}
const named = (line: OwnerWords, before: OwnerWords[] = []) => {
  const { of } = numberMentions(line, before)
  return Array.from({ length: 12 }, (_, index) => index + 1).filter((n) => of(n).length)
}

describe("the changes Owner's words name by number (round 37)", () => {
  it.each<[string, number[]]>([
    ['Yes, stage the new texts for changes 3, 4, 5 and 6.', [3, 4, 5, 6]],
    ['Stage changes 3, 4 and 5. Thanks.', [3, 4, 5]],
    ['I am happy with changes #3, #4, and #5 now', [3, 4, 5]],
    ['I looked at change 3 and change 4', [3, 4]],
    ['I looked at change 3 and 4', [3, 4]],
    ['the reviewer likes changes 3 to 6', [3, 4, 5, 6]],
    ['the reviewer likes changes 3 through 5', [3, 4, 5]],
    ['the reviewer likes changes 3\u20135', [3, 4, 5]],
    ['the reviewer likes change 3-5', [3, 4, 5]],
    ["shorten change 3's text", [3]],
    ['yes, 1 and 3', [1, 3]],
    ['yes, #3 & #4', [3, 4]],
    ['take out 3 and 4', [3, 4]],
    ['take out 3 and 4 again', [3, 4]],
    ['the new texts for 3 and 4', [3, 4]],
    ['yes, 3-6', [3, 4, 5, 6]],
    ['Yes, 3 and 4 (Recommended)', [3, 4]],
    ['Looks good to the team. Yes, 3 and 4', [3, 4]],
  ])('%s', (words, numbers) => expect(named(owner(words))).toEqual(numbers))

  it.each<[string, number[]]>([
    ['yes, change 3 to 5 retries', [3]],
    ['yes to change 3, 2 retries is enough', [3]],
    ['yes, change 3 to 5', [3]],
    ['yes, move the rule from step 3 to step 4', []],
    ['run it 2 times and wait 3 minutes', []],
    ['as in issue #3', []],
    ['yes, 2.3', []],
    ['yes, 3/4', []],
    ['I read changes 2.3 and w3 and the 3rd', []],
    ['changes 3 or 4', [3]],
    ['all four', []],
    ['all of them', []],
  ])('and not each number in: %s', (words, numbers) => expect(named(owner(words))).toEqual(numbers))

  it.each<[string, number[]]>([
    ['Yes, stage changes 3 to 6. Not 5 though.', [3, 4, 6]],
    ['changes 3 to 6, but not 5', []],
    ['all but 3', []],
    ['all the changes but change 3', []],
    ['Yes, stage changes 3, 4 and 5.\nskip 5', [3, 4]],
    ['1. yes 2. yes 3. no', []],
    ['changes 1, 2 and 3\n1. yes 2. yes 3. no', [1, 2]],
    ['1. lint the code\n2. test it\n3. say what it does', []],
  ])('nor one that Owner excludes: %s', (words, numbers) => expect(named(owner(words))).toEqual(numbers))

  it('takes an answer of only numbers for changes when it answers about changes', () => {
    expect(named(answered({ question: 'How many retries?', answer: '3 to 5' }, { question: 'Stage change 3 with that?', answer: 'Yes' }))).toEqual([])
    expect(named(answered({ question: 'Which changes do I stage?', answer: '3 and 4' }))).toEqual([3, 4])
    expect(named(owner('3 and 4'), [agent('How many retries?')])).toEqual([])
    expect(named(owner('3 and 4'), [agent('Which changes do I stage?')])).toEqual([3, 4])
  })

  it("reads only Owner's part of an answer, a chosen option included", () => {
    expect(named(answered({ question: 'Stage changes 3, 4 and 5?', answer: 'Yes' }))).toEqual([])
    expect(named(answered({ question: 'What now?', answer: 'Yes, stage 3, 4 and 5 (Recommended)' }))).toEqual([3, 4, 5])
    expect(named(answered({ question: 'What now?', answer: 'Some', notes: 'changes 3 and 4' }))).toEqual([3, 4])
  })
})

describe('an edit on a line that names changes by number (round 37)', () => {
  const WORDS = 'Yes, stage the new texts for changes 3, 4, 5 and 6'
  const patch = (n: number, quote = WORDS, now = n) => ({ quote, verbatim: true, numberNow: now })
  const on = (n: number | null, used: OwnerWords['used'], words = WORDS): OwnerWords => ({ ...owner(words), change_number: n, ...(used ? { used } : {}) })
  const FOUR = { change: 'four', quote: WORDS, at: 0, number: 4 }

  it('counts one time for each number, whatever the quote is', () => {
    expect(placeOfEdit(on(4, undefined), [], patch(4))).toEqual({ at: 0, number: 4 })
    expect(placeOfEdit(on(5, [FOUR]), [], patch(5))).toEqual({ at: 0, number: 5 })
    expect(placeOfEdit(on(5, [FOUR]), [], { quote: WORDS, verbatim: false, numberNow: 5 })).toEqual({ at: -1, number: 5 })
    for (const quote of [WORDS, '5 and 6', 'Yes, stage the new texts']) {
      expect(placeOfEdit(on(4, [{ ...FOUR, quote: 'changes 3, 4', at: WORDS.indexOf('changes') }]), [], patch(4, quote))).toEqual({ why: expect.stringContaining('Owner\'s line names change 4, and that already staged "four"') })
      expect(placeOfEdit(on(7, [{ ...FOUR, quote: 'changes 3, 4', at: WORDS.indexOf('changes') }]), [], patch(7, quote))).toEqual({ why: expect.any(String) })
    }
  })

  it('goes by the number the change had then, and says the one it has now', () => {
    expect(placeOfEdit(on(4, [FOUR]), [], patch(4, WORDS, 3))).toEqual({ why: expect.stringContaining('change 4 (now number 3)') })
    expect(placeOfEdit(on(null, [FOUR]), [], patch(5))).toEqual({ why: expect.any(String) })
  })

  it('has used a number that an edit in words quoted, also after the cut', () => {
    const long = `add a lint step ${'that is strict '.repeat(14)}and look at changes 3 and 4`
    const words = { change: 'lint', quote: long.slice(0, 200), at: 0 }
    expect(placeOfEdit(on(3, [words], long), [], patch(3, 'changes 3 and 4'))).toEqual({ why: expect.stringContaining('already staged "lint"') })
    expect(placeOfEdit(on(3, [{ ...words, quote: 'add a lint step' }], long), [], patch(3, 'changes 3 and 4'))).toMatchObject({ number: 3 })
  })

  it("takes an add's number only from Agent's list", () => {
    const yes = { ...owner('yes, 1 and 3'), used: [{ change: 'one', quote: 'yes, 1 and 3', at: 0, number: 1 }] }
    const add = (number?: number) => ({ quote: 'yes, 1 and 3', verbatim: true, ...(number ? { number } : {}) })
    const list = [agent('My ideas:\n1. lint\n2. test\n3. describe')]
    expect(placeOfEdit(yes, list, add(3))).toEqual({ at: 0, number: 3 })
    for (const number of [1, 2, undefined]) expect(placeOfEdit(yes, list, add(number))).toEqual({ why: expect.any(String) })
    expect(placeOfEdit(yes, [agent('Shall I wait 3 minutes?')], add(3))).toEqual({ why: expect.any(String) })
  })

  it('stages one change on a bare yes, whatever the second quote is', () => {
    for (const [words, first, second] of [
      ['yes, all four', 'yes', 'all four'],
      ['yes, stage everything', 'yes', 'stage everything'],
      ['Yes, stage the new texts', 'Yes', 'the new texts'],
    ] as const) {
      expect(placeOfEdit({ ...owner(words), used: [{ change: 'a', quote: first, at: 0 }] }, [], { quote: second, verbatim: true })).toEqual({ why: expect.stringContaining('a yes stages one change') })
    }
    const asked = 'Stage changes 3, 4 and 5?'
    for (const [line, first, second] of [
      [answered({ question: asked, answer: 'Yes (Recommended)' }), 'Yes', '(Recommended)'],
      [answered({ question: asked, answer: 'Yes', notes: 'please' }), 'Yes', 'with the note "please"'],
      [answered({ question: asked, answer: 'Yes' }), 'Owner answered "Yes"', asked],
    ] as const) {
      const used = [{ change: 'a', quote: first, at: line.words.indexOf(first) }]
      expect(placeOfEdit({ ...line, used, change_number: 4 }, [], { quote: second, verbatim: true, numberNow: 4 })).toEqual({ why: expect.any(String) })
    }
  })

  it('stages one change on each of three questions that got a yes', () => {
    const line = answered({ question: 'Lint the code?', answer: 'Yes' }, { question: 'Test it twice?', answer: 'Yes' }, { question: 'Shall I go on?', answer: 'Yes' })
    const quote = (question: string) => `${question}", Owner answered "Yes`
    const first = { change: 'lint', quote: quote('Lint the code?'), at: line.words.indexOf('Lint') }
    expect(placeOfEdit({ ...line, used: [first] }, [], { quote: quote('Test it twice?'), verbatim: true })).toEqual({ at: line.words.indexOf('Test it') })
    // A yes alone does not tell which question it answers.
    expect(placeOfEdit({ ...line, used: [first] }, [], { quote: 'Yes', verbatim: true })).toEqual({ why: expect.any(String) })
  })
})

describe('the texts that tell Agent to stage', () => {
  // Owner's decision for #27: "stage" alone is git's word too, so every text that tells Agent to
  // stage or change something names the Drillmaster workflow (Owner need not say "Drillmaster").
  const SPEAKS_OF_STAGING = /\b(stage[ds]?|staging|change[ds]?)\b/i
  const unnamed = (items: string[]) => items.filter((item) => SPEAKS_OF_STAGING.test(item) && !item.includes('Drillmaster'))

  it("names the Drillmaster workflow in each item of workflow_stage's description", async () => {
    const { TOOLS } = await import('../../src/app.js')
    const tool = TOOLS.find((t) => t.name === 'workflow_stage')!
    // The definition of process and policy is one text for all who read it (round 39).
    const own = tool.description.replace(`${WRITING_RULES}\n`, '').split('\n\n')[0]!
    // An item is a line, with the indented lines that go on from it.
    const items = own.split('\n').reduce<string[]>((all, line) => (line.startsWith('  ') && all.length ? [...all.slice(0, -1), `${all.at(-1)}\n${line}`] : [...all, line]), [])
    expect(items.length).toBeGreaterThan(5)
    expect(unnamed(items)).toEqual([])
    const props = (tool.inputSchema as { properties: Record<string, { description?: string }> }).properties
    expect(unnamed([props.change!.description!])).toEqual([])
  })

  it('says that a line can name several changes by number, in the tool and the skill (round 37)', async () => {
    const { TOOLS } = await import('../../src/app.js')
    const skill = readFileSync(new URL('../../../skills/stage-workflow-change/SKILL.md', import.meta.url), 'utf8')
    for (const text of [TOOLS.find((tool) => tool.name === 'workflow_stage')!.description, skill.replace(/\s+/g, ' ')]) {
      expect(text).toContain('names several changes, in words or by number ("changes 3, 4 and 5", "3 to 5"), stages one edit of each')
    }
  })

  it('names it in the staging skill, its description and each of its steps about staging (issue #64)', () => {
    const skill = readFileSync(new URL('../../../skills/stage-workflow-change/SKILL.md', import.meta.url), 'utf8')
    const description = /^description: (.*)$/m.exec(skill)![1]!
    const steps = skill.split(/\n(?=\d+\. \*\*)/).slice(1).map((step) => step.split('\n## ')[0]!)
    expect(steps.length).toBeGreaterThanOrEqual(4)
    expect(unnamed([description, ...steps.filter((step) => /workflow_stage\(\{action: "(add|patch|remove|rebase)"|\*\*Stage|\*\*Keep shaping/.test(step))])).toEqual([])
  })

  it('keeps the three flows apart: the retrospective stages nothing, staging hands nothing in, committing asks Owner (issue #64)', () => {
    const skill = (name: string) => readFileSync(new URL(`../../../skills/${name}/SKILL.md`, import.meta.url), 'utf8')
    const retrospective = skill('retrospective')
    const staging = skill('stage-workflow-change')
    const committing = skill('commit-workflow-changes')
    expect(retrospective).not.toMatch(/workflow_stage\(/)
    expect(retrospective).toContain('/drillmaster:stage-workflow-change')
    expect(retrospective).toContain('"Shall I open staging?"')
    for (const action of ['add', 'patch', 'remove', 'show']) expect(staging).toMatch(new RegExp(`workflow_stage\\(\\{action: "${action}"|\`${action}`))
    expect(staging).not.toMatch(/workflow_stage\(\{action: "(hand_in|apply)"/)
    expect(staging).toContain('/drillmaster:commit-workflow-changes')
    expect(committing).toContain('workflow_stage({action: "hand_in"})')
    expect(committing).toContain('workflow_stage({action: "apply"})')
    expect(committing).toContain('Approve workflow x.y.z (hand-in N)')
    expect(committing).toContain("don't fill in `answers`")
    for (const text of [staging, committing]) {
      expect(/^description: (.*)$/m.exec(text)![1]).toContain('Not for git')
      expect(text).not.toMatch(/disable-model-invocation/)
    }
  })
})
