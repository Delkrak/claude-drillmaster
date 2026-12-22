import { describe, expect, it } from 'vitest'
import type { DrillmasterEvent, GateSubmitted, StepSkipRequested, WorkTrace } from '../../src/core/events.js'
import { buildGatePrompt, buildLabelsPrompt, buildSkipPrompt } from '../../src/core/review.js'
import { foldState } from '../../src/core/state.js'
import { WORKFLOW_DM } from '../helpers.js'

const at = '2026-12-21T10:00:00Z'
const MAX_TRACES_BEFORE = 120
const submission: GateSubmitted = { id: 'g1', at, type: 'gate_submitted', work_item_id: 'wi_1', stage: 1, step: 2, gate: 'drillmaster', self_check: [], text: 'done' }
const skip: StepSkipRequested = { id: 'k1', at, type: 'step_skip_requested', work_item_id: 'wi_1', stage: 1, step: 2, decided_by: 'drillmaster', why: 'not needed' }

const trace = (id: string, hook: string, call?: string, more: Partial<WorkTrace> = {}): WorkTrace => ({
  id, at, type: 'work_trace', session_id: 's1', work_item_id: 'wi_1', stage: 1, step: 2, hook,
  ...(call ? { tool: 'Bash', input: '{"command":"npm test"}', tool_use_id: call } : {}),
  ...more,
})
const finished = (call: string, more: Partial<WorkTrace> = {}) => [
  trace(`pre_${call}`, 'PreToolUse', call, more),
  trace(`post_${call}`, 'PostToolUse', call, { error: false, output: `result of ${call}`, ...more }),
]

/** The three prompts that show work traces, over the same traces. */
function promptsOver(traces: WorkTrace[]): [string, string][] {
  const events: DrillmasterEvent[] = [
    { id: 'e0', at, type: 'project_initialized', dir: '/p', workflow: WORKFLOW_DM },
    { id: 's', at, type: 'work_item_started', work_item_id: 'wi_1', issue: '#7', workflow_version: '1.0.0', token_hash: 'h', stage: 1, step: 2 },
    ...traces,
  ]
  const item = foldState(events).workItems.wi_1!
  return [
    ['gate', buildGatePrompt(WORKFLOW_DM, item, submission, events)],
    ['skip', buildSkipPrompt(WORKFLOW_DM, item, skip, events)],
    ['redo skip', buildSkipPrompt(WORKFLOW_DM, item, { ...skip, redo: true }, events)],
    ['labels', buildLabelsPrompt({ workflows: [WORKFLOW_DM], workItemId: 'wi_1', name: 'n', description: 'd', at: { stage: 1, step: 2 }, labels: [], itemEvents: events, records: [] })],
  ]
}
const traceLines = (prompt: string) => prompt.split('\n').filter((line) => /^- (pre|post|t)_/.test(line))
const inEveryPrompt = (traces: WorkTrace[], check: (prompt: string, name: string) => void) => promptsOver(traces).forEach(([name, prompt]) => check(prompt, name))

describe('the work traces in the gate, skip and label prompts (issue #91)', () => {
  it('shows a finished call once, with its input and its result, and the id of the trace left out', () => {
    inEveryPrompt(finished('a'), (prompt, name) => {
      expect(traceLines(prompt), name).toEqual([`- post_a (call pre_a) ${at} PostToolUse Bash {"command":"npm test"}`])
      expect(prompt, name).toContain('result of a')
      expect(prompt.match(/npm test/g), name).toHaveLength(1)
    })
  })

  it('shows a failed call once too', () => {
    const failed = [trace('pre_a', 'PreToolUse', 'a'), trace('post_a', 'PostToolUseFailure', 'a', { error: true, exit_code: 1 })]
    inEveryPrompt(failed, (prompt, name) => {
      expect(traceLines(prompt), name).toHaveLength(1)
      expect(prompt, name).toContain('PostToolUseFailure Bash {"command":"npm test"} (error) exit 1')
    })
  })

  it('keeps a call without a result', () => {
    inEveryPrompt([...finished('a'), trace('pre_b', 'PreToolUse', 'b')], (prompt, name) => {
      expect(traceLines(prompt), name).toHaveLength(2)
      expect(prompt, name).toContain(`- pre_b ${at} PreToolUse Bash {"command":"npm test"}`)
    })
  })

  it('shows two identical commands in a row both, also when they ran at the same time', () => {
    const [preA, postA] = finished('a')
    const [preB, postB] = finished('b')
    for (const traces of [[preA!, postA!, preB!, postB!], [preA!, preB!, postB!, postA!]]) {
      inEveryPrompt(traces, (prompt, name) => {
        expect(traceLines(prompt), name).toHaveLength(2)
        expect(prompt, name).toContain('post_a (call pre_a)')
        expect(prompt, name).toContain('post_b (call pre_b)')
      })
    }
  })

  it('never matches calls by anything but their id: not without one, nor across sessions', () => {
    const old = [trace('pre_a', 'PreToolUse', 'a'), trace('post_a', 'PostToolUse', 'a')].map(({ tool_use_id: _, ...rest }) => rest)
    inEveryPrompt(old, (prompt, name) => expect(traceLines(prompt), name).toHaveLength(2))
    const elsewhere = [trace('pre_a', 'PreToolUse', 'a'), trace('post_a', 'PostToolUse', 'a', { session_id: 's2' })]
    inEveryPrompt(elsewhere, (prompt, name) => expect(traceLines(prompt), name).toHaveLength(2))
  })

  it('keeps the call when its result has no input to show', () => {
    inEveryPrompt([trace('pre_a', 'PreToolUse', 'a'), trace('post_a', 'PostToolUse', 'a', { input: undefined })], (prompt, name) => expect(traceLines(prompt), name).toHaveLength(2))
  })

  it('keeps the start of a call whose result does not hold its input, as a plan has it', () => {
    const plan = { tool: 'ExitPlanMode' }
    for (const input of ['{}', '{"planWasEdited":false}']) {
      const traces = [trace('pre_a', 'PreToolUse', 'a', { ...plan, input: '{"plan":"# The plan Owner saw"}' }), trace('post_a', 'PostToolUse', 'a', { ...plan, input, output: 'approved' })]
      inEveryPrompt(traces, (prompt, name) => {
        expect(traceLines(prompt), name).toEqual([
          `- pre_a ${at} PreToolUse ExitPlanMode {"plan":"# The plan Owner saw"}`,
          `- post_a (call pre_a) ${at} PostToolUse ExitPlanMode ${input}`,
        ])
      })
    }
  })

  it('shows a call once when its result holds its input and more, in any order, also when cut', () => {
    const start = '{"questions":["Ship?"],"n":{"a":1,"b":2}}'
    const long = `{"questions":["${'x'.repeat(1970)}"]}`
    const pairs: [string, string][] = [
      [start, '{"questions":["Ship?"],"n":{"a":1,"b":2},"answers":{"Ship?":"yes"}}'],
      [start, '{"n":{"b":2,"a":1},"answers":{"Ship?":"yes"},"questions":["Ship?"]}'],
      [long, `${long.slice(0, -1)},"answers":{"Ship?":"yes"}}`.slice(0, 2000) + '...'],
      [`{"plan":"${'x'.repeat(3000)}`.slice(0, 2000) + '...', `{"plan":"${'x'.repeat(3000)}`.slice(0, 2000) + '...'],
    ]
    for (const [before, after] of pairs) {
      inEveryPrompt([trace('pre_a', 'PreToolUse', 'a', { input: before }), trace('post_a', 'PostToolUse', 'a', { input: after })], (prompt, name) => expect(traceLines(prompt), name).toHaveLength(1))
    }
  })

  it('shows every action the last 120 traces held before, whatever they are', () => {
    const calls = Array.from({ length: 200 }, (_, n) => (n % 7 === 0 ? [trace(`pre_${n}`, 'PreToolUse', `${n}`)] : n % 11 === 0 ? [trace(`t_${n}`, 'UserPromptSubmit', undefined, { prompt: 'go on' })] : finished(`${n}`))).flat()
    // One trace more puts the cut between a call and its result.
    for (const traces of [calls, [...calls, trace('t_last', 'Stop')]]) {
      const actionOf = (id: string) => id.replace(/^[a-z]+_/, '')
      const before = new Set(traces.slice(-MAX_TRACES_BEFORE).map((shown) => actionOf(shown.id)))
      inEveryPrompt(traces, (prompt, name) => {
        const shown = traceLines(prompt).map((line) => actionOf(line.split(' ')[1]!))
        expect(new Set(shown), name).toEqual(before)
        expect(shown.length, name).toBe(before.size)
      })
    }
  })

  it('counts the gate prompt in the lines it shows, not in the traces left out', () => {
    const [[, gate]] = promptsOver([...finished('a'), ...finished('b')]) as [[string, string]]
    expect(gate).toContain('Work traces (2 of 2, most recent last')
  })

  it("says when Agent filled in a question's answers itself, which only the trace left out showed", () => {
    const asked = { tool: 'AskUserQuestion', input: '{"answers":{"Ship?":"yes"}}' }
    const agentAnswers = [{ question: 'Ship?', answer: 'yes' }]
    const byAgent = [trace('pre_a', 'PreToolUse', 'a', { ...asked, agent_answers: agentAnswers }), trace('post_a', 'PostToolUse', 'a', { ...asked, agent_answers: agentAnswers })]
    inEveryPrompt(byAgent, (prompt, name) => expect(prompt, name).toContain('(Agent filled in the answers, not Owner)'))
    inEveryPrompt([trace('pre_a', 'PreToolUse', 'a', asked), trace('post_a', 'PostToolUse', 'a', { ...asked, answers: agentAnswers })], (prompt, name) => expect(prompt, name).not.toContain('Agent filled in'))
  })
})
