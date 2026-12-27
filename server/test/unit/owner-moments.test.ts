import { describe, expect, it } from 'vitest'
import type { DrillmasterEvent, WorkTrace } from '../../src/core/events.js'
import { buildMeasuresPrompt, MAX_CHARACTERS_IN_CALL, measuresCallsOf } from '../../src/core/measuresPrompt.js'
import { AFTER_THE_LAST_STEP, measuredRecordsOf, type OwnerMoment, type ToolCallRecord } from '../../src/core/ownerMoments.js'
import { measureToolCharactersFromEnv } from '../../src/env.js'
import { WORKFLOW_3 } from '../helpers.js'

// What the judge of the measures reads of a work item (round 41, issue #118).

const ITEM = 'wi_1'
const workflow = { ...WORKFLOW_3, measures: [{ name: 'policy friction', short: 'PF', color: 'orange' as const, definition: 'Owner caught what a rule should have caught.', show: true }] }
const [tests, describePr] = workflow.stages[0]!.steps
const [approves] = workflow.stages[1]!.steps
const TESTS = { stage: 1, step: 1, step_guid: tests!.guid }
const DESCRIBE = { stage: 1, step: 2, step_guid: describePr!.guid }
const APPROVES = { stage: 2, step: 1, step_guid: approves!.guid }
const PAST = { stage: null, step: null }
const START = 'mcp__plugin_drillmaster_drillmaster__work_item_start'
const RESUME = 'mcp__plugin_drillmaster_drillmaster__work_item_resume'

/** A log, one event a second, on workflow 3.0.0. */
function logOf(...entries: Record<string, unknown>[]): DrillmasterEvent[] {
  return [{ type: 'project_initialized', dir: '/p', workflow }, ...entries].map((fields, index) => ({ id: `e${index}`, at: new Date(Date.UTC(2026, 11, 1) + index * 1000).toISOString(), workflow_version: '3.0.0', ...fields })) as DrillmasterEvent[]
}
const trace = (hook: string, place: object, fields: object = {}) => ({ type: 'work_trace', session_id: 's1', work_item_id: ITEM, ...place, hook, ...fields })
const says = (prompt: string, place: object = TESTS, fields: object = {}) => trace('UserPromptSubmit', place, { prompt, ...fields })
const agentSays = (agent_message: string, place: object = TESTS, fields: object = {}) => trace('Stop', place, { agent_message, ...fields })
const calls = (tool: string, input: string, place: object = TESTS, fields: object = {}) => trace('PostToolUse', place, { tool, input, ...fields })
const outside = { work_item_id: null, ...PAST }
const takenUp = (tool: string, sessionId = 's1') => [
  trace('PreToolUse', PAST, { work_item_id: null, tool, session_id: sessionId }),
  { type: 'session_bound', session_id: sessionId, work_item_id: ITEM },
  trace('PostToolUse', TESTS, { tool, session_id: sessionId }),
]
const DELIVERED = { type: 'work_item_delivered', work_item_id: ITEM, pr: 'local' }
const verdict = (fields: object = {}) => ({ type: 'gate_verdict', work_item_id: ITEM, ...APPROVES, accepted: false, by: 'owner', why: 'the button is wrong', rule: null, next: TESTS, done: false, ...fields })

const recordsOf = (events: DrillmasterEvent[], toolCalls = false) => measuredRecordsOf(events, ITEM, workflow, { toolCalls })
const momentsOf = (events: DrillmasterEvent[]) => recordsOf(events) as OwnerMoment[]
const wordsOf = (events: DrillmasterEvent[]) => momentsOf(events).map((moment) => moment.owner)

describe('the times Owner spoke on a work item (T1)', () => {
  it('has the prompt that started it and one that resumed it, said before the session was on it, at the step of the take-up', () => {
    const moments = momentsOf(logOf(says('do #1', outside), ...takenUp(START), says('go on with #1', { ...outside, session_id: 's2' }), ...takenUp(RESUME, 's2'), DELIVERED))
    expect(moments.map((moment) => [moment.owner, moment.took_up, moment.stage, moment.step])).toEqual([
      ['do #1', 'start', 1, 'build "run the tests"'],
      ['go on with #1', 'resume', 1, 'build "run the tests"'],
    ])
    expect(moments.every((moment) => moment.may_give_key)).toBe(true)
  })

  it("has Owner's words that started it when a program's prompt came in between", () => {
    const moments = momentsOf(logOf(says('do #1, and do not forget the tests', outside), says('<task-notification>x</task-notification>', outside), ...takenUp(START), DELIVERED))
    expect(moments).toMatchObject([{ owner: 'do #1, and do not forget the tests', took_up: 'start', may_give_key: true, stage: 1 }])
  })

  it('has every prompt Owner typed on it, whatever Agent did next', () => {
    const events = logOf(
      says('you forgot the tests again, make it a rule'),
      calls('mcp__plugin_drillmaster_drillmaster__workflow_stage', '{}'),
      says('stop, this is wrong'),
      { type: 'work_item_stopped', work_item_id: ITEM, session_id: 's1' },
      says('yes, stage it'),
      { type: 'owner_words_judged', judged: [] },
      DELIVERED,
    )
    expect(wordsOf(events)).toEqual(['you forgot the tests again, make it a rule', 'stop, this is wrong', 'yes, stage it'])
  })

  it("leaves out a program's prompt, an answer Agent filled in, and what comes after the delivery", () => {
    const events = logOf(
      says('<task-notification>done</task-notification>'),
      calls('AskUserQuestion', '{}', TESTS, { asked: [{ question: 'Colour?', options: ['red'] }], agent_answers: [{ question: 'Colour?', answer: 'red' }] }),
      says('<system-reminder>\nnote\n</system-reminder>\nuse blue'),
      DELIVERED,
      says('this came later'),
    )
    expect(wordsOf(events)).toEqual(['use blue'])
  })

  it('shows an answer of Owner with the question, its options and the note', () => {
    const [moment] = momentsOf(logOf(calls('AskUserQuestion', '{}', DESCRIBE, { asked: [{ question: 'Which colour?', options: ['red', 'blue'] }], answers: [{ question: 'Which colour?', answer: 'blue', notes: 'dark blue' }] }), DELIVERED))
    expect(moment!.agent).toContain('Which colour?')
    expect(moment!.agent).toContain('red; blue')
    expect(moment!.owner).toContain('blue')
    expect(moment!.owner).toContain('dark blue')
  })

  it("shows Agent's last message in the session since Owner spoke in it, and none when Owner interrupts", () => {
    const events = logOf(
      agentSays('the first'),
      agentSays('the export is done'),
      agentSays('from another session', TESTS, { session_id: 's2' }),
      says('it is not'),
      says('and the header is missing'),
      agentSays('fixed'),
      says('<task-notification>x</task-notification>'),
      says('good'),
      DELIVERED,
    )
    expect(momentsOf(events).map((moment) => moment.agent)).toEqual(['the export is done', undefined, 'fixed'])
  })

  it("puts Owner's rejection with the words it rests on, and shows one without words by itself", () => {
    const events = logOf(says('no, the button is wrong', APPROVES), verdict({ owner_words: 'e1' }), verdict({ why: 'still wrong' }), verdict({ type: 'step_skip_decided', why: 'do not skip it' }), verdict({ accepted: true }), verdict({ by: 'drillmaster' }), DELIVERED)
    const moments = momentsOf(events)
    expect(moments.map((moment) => [moment.event_ids, moment.owner, moment.rejections.map((rejection) => [rejection.what, rejection.why])])).toEqual([
      [['e1', 'e2'], 'no, the button is wrong', [['hand-in', 'the button is wrong']]],
      [['e3'], undefined, [['hand-in', 'still wrong']]],
      [['e4'], undefined, [['skip', 'do not skip it']]],
    ])
  })

  it('shows the words of a rejection said in a session that was not on the work item, once for two rejections', () => {
    const events = logOf(says('reject both', { work_item_id: 'wi_2', ...TESTS }), verdict({ owner_words: 'e1' }), verdict({ owner_words: 'e1', why: 'and this' }), DELIVERED)
    const moments = momentsOf(events)
    expect(moments).toHaveLength(1)
    expect(moments[0]).toMatchObject({ event_ids: ['e1', 'e2', 'e3'], owner: 'reject both', stage: 2, rejections: [{ why: 'the button is wrong' }, { why: 'and this' }] })
  })
})

describe('the stage of what Owner said (T2)', () => {
  it('is that of its step by GUID, by number when it has none, and the last stage after the last step', () => {
    const events = logOf(says('a', APPROVES), says('b', TESTS), says('c', { stage: 2, step: 1 }), says('d', PAST), DELIVERED)
    expect(momentsOf(events).map((moment) => [moment.owner, moment.stage, moment.step])).toEqual([
      ['a', 2, 'review "Owner approves"'],
      ['b', 1, 'build "run the tests"'],
      ['c', 2, 'review "Owner approves"'],
      ['d', 2, AFTER_THE_LAST_STEP],
    ])
  })

  it('is that of the moment before it when its step is gone, or the first stage', () => {
    const gone = { stage: 7, step: 1, step_guid: '00000000-0000-4000-8000-000000000000' }
    expect(momentsOf(logOf(says('a', gone), says('b', APPROVES), says('c', gone), DELIVERED)).map((moment) => moment.stage)).toEqual([1, 2, 2])
  })
})

describe('very long text (T5)', () => {
  const callsOf = (events: DrillmasterEvent[], toolCharacters = 0) => measuresCallsOf(events, ITEM, workflow, { toolCharacters })

  it('splits a stage between two moments, over more calls', () => {
    const events = logOf(...Array.from({ length: 5 }, (_unused, index) => says(`${index}${'x'.repeat(90_000)}`)), DELIVERED)
    const { calls, texts_cut } = callsOf(events)
    expect(texts_cut).toBe(0)
    expect(calls.map((call) => [...call.event_ids])).toEqual([['e1', 'e2', 'e3'], ['e4', 'e5']])
    expect(calls.every((call) => call.stage.n === 1 && call.lines.join('').length <= MAX_CHARACTERS_IN_CALL)).toBe(true)
  })

  it('cuts one very long text in the middle, says so, and keeps the others whole', () => {
    const { calls, texts_cut } = callsOf(logOf(says(`begin${'x'.repeat(1_000_000)}end`), says('you forgot the tests'), DELIVERED))
    expect(texts_cut).toBe(1)
    const text = calls.flatMap((call) => call.lines).join('\n')
    expect(text).toContain('[Drillmaster left out 900008 characters here]')
    expect(text).toContain('"begin')
    expect(text).toContain('end"')
    expect(text).toContain('Owner: "you forgot the tests"')
  })
})

describe("Agent's tool calls, when Owner wants them (T7)", () => {
  const GATE = 'mcp__plugin_drillmaster_drillmaster__work_item_gate'
  const events = logOf(
    trace('PreToolUse', TESTS, { tool: 'Edit', input: '{"file_path":"a.ts"}', tool_use_id: 't1' }),
    calls('Edit', '{"file_path":"a.ts"}', TESTS, { tool_use_id: 't1' }),
    says('you forgot the tests'),
    trace('PostToolUseFailure', TESTS, { tool: 'Bash', input: '{"command":"npm test"}', tool_use_id: 't2' }),
    trace('PreToolUse', TESTS, { tool: 'Read', input: '{"file_path":"b.ts"}', tool_use_id: 't3' }),
    calls('AskUserQuestion', '{}', TESTS, { tool_use_id: 't4', asked: [{ question: 'Q?', options: [] }], answers: [{ question: 'Q?', answer: 'yes' }] }),
    // The hand-in that closes stage build is recorded when the work item is at review already.
    calls(GATE, JSON.stringify({ step: 'build "say what the pull request changes"', text: 'done' }), APPROVES, { tool_use_id: 't5' }),
    calls('Bash', '{"command":"gh pr view"}', APPROVES, { tool_use_id: 't6' }),
    DELIVERED,
    calls('Bash', '{"command":"later"}', PAST),
  )

  it('are each shown once, in order of time, a gate call at the step it names', () => {
    const records = recordsOf(events, true)
    expect(records.map((record) => [record.event_ids[0], record.kind, record.stage])).toEqual([
      ['e2', 'tool', 1],
      ['e3', 'owner', 1],
      ['e4', 'tool', 1],
      ['e5', 'tool', 1],
      ['e6', 'owner', 1],
      ['e7', 'tool', 1],
      ['e8', 'tool', 2],
    ])
    expect(records.filter((record): record is ToolCallRecord => record.kind === 'tool' && record.failed).map((record) => record.tool)).toEqual(['Bash'])
  })

  it('are at the step they began at when a long gate call was cut, and once when the result lost the input', () => {
    const long = `{"text":"${'x'.repeat(2000)}...`
    const records = recordsOf(
      logOf(
        trace('PreToolUse', DESCRIBE, { tool: GATE, input: long, tool_use_id: 't1' }),
        calls(GATE, long, APPROVES, { tool_use_id: 't1' }),
        trace('PreToolUse', APPROVES, { tool: 'ExitPlanMode', input: '{"plan":"x"}', tool_use_id: 't2' }),
        calls('ExitPlanMode', '{}', APPROVES, { tool_use_id: 't2' }),
        DELIVERED,
      ),
      true,
    ) as ToolCallRecord[]
    expect(records.map((record) => [record.event_ids[0], record.stage, record.input.slice(0, 12)])).toEqual([
      ['e2', 1, '{"text":"xxx'],
      ['e4', 2, '{"plan":"x"}'],
    ])
  })

  it('give a call for a stage where Owner said nothing, with their input cut', () => {
    const { calls: judged } = measuresCallsOf(events, ITEM, workflow, { toolCharacters: 10 })
    expect(judged.map((call) => call.stage.name)).toEqual(['build', 'review'])
    expect(judged[1]!.lines).toEqual([expect.stringMatching(/^- e8 \| .* \| review "Owner approves" \| tool call Bash \{"command"\.\.\.$/)])
    expect(judged[0]!.lines.join('\n')).toContain('tool call Bash {"command"... (failed)')
    const prompt = buildMeasuresPrompt({ work_item_id: ITEM, issue: '#1' }, workflow, judged[1]!, [], { toolCharacters: 10 })
    expect(prompt).toContain('at most 10 characters of its input')
  })

  it('are in no call by default', () => {
    const { calls: judged } = measuresCallsOf(events, ITEM, workflow, { toolCharacters: 0 })
    expect(judged.map((call) => call.stage.name)).toEqual(['build'])
    expect(judged[0]!.lines.join('\n')).not.toContain('tool call')
  })
})

describe('the settings of the tool calls (T7)', () => {
  const read = (use?: string, characters?: string) => measureToolCharactersFromEnv({ DRILLMASTER_MEASURE_USE_TOOL_CALLS: use, DRILLMASTER_MEASURE_TOOL_CALL_CHARACTERS: characters })

  it('are off by default, and a wrong value gives the default', () => {
    expect([read(), read('false', '500'), read('yes', '500'), read(undefined, '500'), read('')]).toEqual([0, 0, 0, 0, 0])
    expect([read('true'), read('TRUE', ''), read('true', '2OO'), read('true', '0'), read('true', '-5'), read('true', '1.5')]).toEqual([200, 200, 200, 200, 200, 200])
    expect([read('true', '1'), read('true', '500'), read('true', '9000')]).toEqual([1, 500, 2000])
  })
})

it('names only the events of its own records as those an occurrence may name', () => {
  const events = logOf(says('a'), calls('Edit', '{}') as unknown as WorkTrace & Record<string, unknown>, says('b', APPROVES), DELIVERED)
  expect(measuresCallsOf(events, ITEM, workflow, { toolCharacters: 0 }).calls.map((call) => [...call.event_ids])).toEqual([['e1'], ['e3']])
})
