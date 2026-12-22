import { describe, expect, it } from 'vitest'
import type { DrillmasterEvent } from '../../src/core/events.js'
import { MAX_OWNER_WORDS, namesStepInFull, ownerWordsIn } from '../../src/core/ownerWords.js'
import { OBJECTIVE, testWorkflow } from '../helpers.js'

const at = '2026-12-10T10:00:00Z'
const asEvents = (events: object[]) => events.map((event, i) => ({ id: `e${i}`, at, ...event })) as DrillmasterEvent[]
const trace = (stage: number | null, step: number | null, extra: object, workItemId: string | null = 'wi_1') => ({
  type: 'work_trace',
  session_id: 's1',
  work_item_id: workItemId,
  stage,
  step,
  ...(stage === 2 && step === 6 ? { step_guid: 'g26' } : {}),
  ...extra,
})
const said = (stage: number | null, step: number | null, prompt: string, workItemId?: string | null) => trace(stage, step, { hook: 'UserPromptSubmit', prompt }, workItemId)
const tool = (stage: number, step: number) => trace(stage, step, { hook: 'PostToolUse', tool: 'Bash' })

const gateWindow = { since: 'step' as const, work_item_id: 'wi_1', stage: 2, step: 6, step_guid: 'g26', afterOwnerDecision: true }
const words = (events: object[], window: Parameters<typeof ownerWordsIn>[1] = gateWindow) => ownerWordsIn(asEvents(events), window).filter((line) => line.by === 'owner').map((owner) => owner.words)

describe("Owner's words in a question's window", () => {
  it("reads Owner's prompts and AskUserQuestion answers since the work item reached the step", () => {
    const events = [
      said(2, 5, 'A is the one'),
      tool(2, 6),
      said(2, 6, 'A is good to go'),
      trace(2, 6, { hook: 'PostToolUse', tool: 'AskUserQuestion', answers: [{ question: 'Which spec?', answer: 'A', notes: 'ship it' }] }),
      said(2, 6, 'other work item', 'wi_2'),
    ]
    expect(words(events)).toEqual(['A is good to go', 'In AskUserQuestion "Which spec?", Owner answered "A" with the note "ship it"'])
  })

  it('opens again when the work item comes back to the step, and after Owner decided there', () => {
    expect(words([said(2, 6, 'first time'), tool(2, 5), said(2, 6, 'second time')])).toEqual(['second time'])
    const rejected = { type: 'gate_verdict', work_item_id: 'wi_1', stage: 2, step: 6, step_guid: 'g26', accepted: false, by: 'owner', why: 'no', rule: null, next: { stage: 2, step: 6 }, done: false }
    expect(words([said(2, 6, 'go'), rejected, said(2, 6, 'now go')])).toEqual(['now go'])
    expect(words([said(2, 6, 'go'), rejected, said(2, 6, 'now go')], { ...gateWindow, afterOwnerDecision: false })).toEqual(['go', 'now go'])
  })

  it("puts Agent's message at the end of a turn and Agent's own questions in order with Owner's words", () => {
    const events = [
      trace(2, 6, { hook: 'Stop', agent_message: 'Spec A and B are laid out.' }),
      trace(2, 6, {
        hook: 'PostToolUse',
        tool: 'AskUserQuestion',
        asked: [{ question: 'Which spec?', options: ['A: CSV', 'B: JSON'] }],
        answers: [{ question: 'Which spec?', answer: 'A' }],
      }),
      trace(2, 6, { hook: 'Stop', agent_message: 'Do you approve spec A?' }),
      said(2, 6, 'yes'),
      trace(2, 6, { hook: 'Stop', agent_message: 'Thanks, building it.' }),
    ]
    expect(ownerWordsIn(asEvents(events), gateWindow).map((line) => [line.by, line.words])).toEqual([
      ['agent', 'Spec A and B are laid out.'],
      ['agent', 'Agent asked in AskUserQuestion "Which spec?", with the options: A: CSV; B: JSON'],
      ['owner', 'In AskUserQuestion "Which spec?", Owner answered "A"'],
      ['agent', 'Do you approve spec A?'],
      ['owner', 'yes'],
    ])
  })

  it("keeps Owner's latest lines, each with at most two of Agent's lines before it", () => {
    const turn = (n: number) => [1, 2, 3].map((k) => trace(2, 6, { hook: 'Stop', agent_message: `turn ${n} message ${k}` })).concat([said(2, 6, `answer ${n}`)])
    const lines = ownerWordsIn(asEvents(Array.from({ length: MAX_OWNER_WORDS + 5 }, (_, n) => turn(n)).flat()), gateWindow)
    expect(lines.filter((line) => line.by === 'owner')).toHaveLength(MAX_OWNER_WORDS)
    expect(lines.slice(0, 3).map((line) => line.words)).toEqual(['turn 5 message 2', 'turn 5 message 3', 'answer 5'])
  })

  it('has no words for a step the work item never reached', () => {
    expect(words([said(2, 5, 'A')])).toEqual([])
  })

  it('reads every word on the work item since the start, and every word in any session since a hand-in', () => {
    expect(words([said(null, null, 'start #9, high value'), said(1, 1, 'go on')], { since: 'start', work_item_id: 'wi_1' })).toEqual(['start #9, high value', 'go on'])
    // asEvents numbers them: the hand-in is e1.
    const handIn = { type: 'stage_handed_in', base: null, hand_in: 1, review: '', experiment: {} }
    const elsewhere = { ...said(null, null, 'yes to hand-in 1', 'wi_7'), session_id: 's2' }
    expect(words([said(null, null, 'add lint', null), handIn, elsewhere, said(null, null, 'and keep it', null)], { since: 'event', event: 'e1' })).toEqual(['yes to hand-in 1', 'and keep it'])
  })

  it(`keeps the latest ${MAX_OWNER_WORDS} words`, () => {
    const many = Array.from({ length: MAX_OWNER_WORDS + 5 }, (_, i) => said(2, 6, `w${i}`))
    const read = words(many)
    expect(read).toHaveLength(MAX_OWNER_WORDS)
    expect(read.at(-1)).toBe(`w${MAX_OWNER_WORDS + 4}`)
  })
})

describe("Owner's words for a skip, from the start of the work item (issue #15)", () => {
  // A skip of step 2.6: its window runs from the work item's start, after Owner last decided there.
  const skipWindow = { ...gateWindow, inAdvance: true }
  const ownerLines = (events: object[]) => ownerWordsIn(asEvents([{ type: 'project_initialized', dir: '/p', workflow: NAMED }, ...events]), skipWindow).filter((line) => line.by === 'owner')
  const NAMED = testWorkflow({
    version: '1.0.0',
    objective: OBJECTIVE,
    stages: ['build', 'docs'].map((name, at) => ({ n: at + 1, name, purpose: 'p', steps: [1, 2, 3, 4, 5, 6].map((n) => ({ guid: `g${at + 1}${n}`, n, name: at === 0 && n === 1 ? 'test' : at === 1 && n === 6 ? 'README' : `other ${n}`, instruction: 'i', gate: 'self', report: [] })) })),
    policies: [],
    labels: [],
    experiments: [],
  })
  const refused = { type: 'step_skip_decided', work_item_id: 'wi_1', stage: 2, step: 6, step_guid: 'g26', accepted: false, by: 'owner', why: 'no' }

  it('reads every word on the work item, each with the step it was said at, marking those from before the step as in advance', () => {
    const lines = ownerLines([said(null, null, 'start #9'), said(1, 1, 'skip step 2.6 README'), tool(2, 6), said(2, 6, 'go on'), said(1, 1, 'other work item', 'wi_2')])
    expect(lines.map((line) => [line.words, line.at_step, line.in_advance])).toEqual([
      ['start #9', undefined, true],
      ['skip step 2.6 README', 'build test', true],
      ['go on', 'docs README', undefined],
    ])
  })

  it('marks words from an earlier visit to the step as in advance', () => {
    const lines = ownerLines([tool(2, 6), said(2, 6, 'skip it'), tool(2, 5), tool(2, 6), said(2, 6, 'now')])
    expect(lines.map((line) => [line.words, line.at_step, line.in_advance])).toEqual([
      ['skip it', 'docs README', true],
      ['now', 'docs README', undefined],
    ])
  })

  it("never reads words from before Owner last decided at the step, so an earlier skip can't undo a later no", () => {
    const lines = ownerLines([said(1, 1, 'skip step 2.6 README'), tool(2, 6), refused, tool(2, 6), said(2, 6, 'hm')])
    expect(lines.map((line) => line.words)).toEqual(['hm'])
  })

  it("keeps Owner's own words apart from Agent's question in an AskUserQuestion answer", () => {
    const asked = trace(1, 1, { hook: 'PostToolUse', tool: 'AskUserQuestion', answers: [{ question: 'Skip step 2.6 README later?', answer: 'Yes', notes: 'sure' }] })
    const [line] = ownerLines([asked, tool(2, 6)])
    expect(line).toMatchObject({ words: 'In AskUserQuestion "Skip step 2.6 README later?", Owner answered "Yes" with the note "sure"', own_words: 'Yes sure', in_advance: true })
    expect(ownerLines([said(1, 1, 'skip step 2.6 README')])[0]!.own_words).toBe('skip step 2.6 README')
  })

  it('leaves the window of a gate as it was: words from before its step are not read', () => {
    expect(words([said(1, 1, 'ship it'), tool(2, 6), said(2, 6, 'looks good')])).toEqual(['looks good'])
  })
})

describe('Owner naming a step in full: its whole name, and its stage where two steps share the name', () => {
  it('takes the name as whole words, case and punctuation aside', () => {
    const names = (text: string) => namesStepInFull(text, 'README')
    expect(names('skip step README')).toBe(true)
    expect(names('Skip the readme.')).toBe(true)
    expect(names('README: skip it')).toBe(true)
    expect(names('skip it')).toBe(false)
    expect(names('skip step READMEs')).toBe(false)
  })

  it('needs every word of a longer name, in order', () => {
    expect(namesStepInFull('skip step try it by hand', 'try it by hand')).toBe(true)
    expect(namesStepInFull('Skip step "Try it by hand"!', 'try it by hand')).toBe(true)
    expect(namesStepInFull('skip try it', 'try it by hand')).toBe(false)
    expect(namesStepInFull('skip step testing', 'test')).toBe(false)
    expect(namesStepInFull('skip step 1.1', '')).toBe(false)
  })

  it('needs the stage too when another stage has a step of that name', () => {
    expect(namesStepInFull('skip README', 'README', 'docs')).toBe(false)
    expect(namesStepInFull('skip docs README', 'README', 'docs')).toBe(true)
    expect(namesStepInFull('in docs, skip the README', 'README', 'docs')).toBe(true)
  })
})
