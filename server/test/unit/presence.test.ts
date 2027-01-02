import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { presenceAfter, presenceAfterRan, presencePayload, stateNow, type Presence } from '../../src/core/presence.js'

// What a session does, from its hook events alone (round 42, issue #120).
const at = (second: number) => new Date(Date.parse('2027-01-02T10:00:00Z') + second * 1000).toISOString()
type Step = [event: string, payload?: Record<string, unknown>] | { ran: string }

/** The presence after these events of session s1, one second apart. */
const after = (...steps: Step[]) =>
  steps.reduce<Presence>((presence, step, second) => ('ran' in step ? presenceAfterRan(presence, 's1', step.ran) : presenceAfter(presence, step[0], { session_id: 's1', ...step[1] }, at(second))), {})
const shown = (presence: Presence, { decision = null as string | null, second = 60 } = {}) => {
  const { state, why } = stateNow(presence.s1!, decision, at(second))
  return why ? `${state}: ${why}` : state
}
const nowOf = (...steps: Step[]) => shown(after(...steps))

const prompt: Step = ['UserPromptSubmit', { prompt: 'go' }]
const pre = (id: string, tool = 'Bash', more: Record<string, unknown> = {}): Step => ['PreToolUse', { tool_use_id: id, tool_name: tool, tool_input: { command: id }, ...more }]
const post = (id: string, more: Record<string, unknown> = {}): Step => ['PostToolUse', { tool_use_id: id, ...more }]
const asks = (command: string, more: Record<string, unknown> = {}): Step => ['PermissionRequest', { tool_name: 'Bash', tool_input: { command }, ...more }]
const batch = (...ids: string[]): Step => ['PostToolBatch', { tool_calls: ids.map((id) => ({ tool_use_id: id })) }]
const stop = (...background: string[]): Step => ['Stop', { background_tasks: background.map((id) => ({ id, type: 'subagent', status: 'running' })) }]
const sub = { agent_id: 'a1' }
const PERMISSION = 'needs_you: wants permission for Bash'

describe('what a session does', () => {
  it.each<[string, Step[], string]>([
    ['works after a prompt', [prompt], 'working'],
    ['works during a call', [prompt, pre('t1')], 'working'],
    ['needs Owner while a question is open', [prompt, pre('q', 'AskUserQuestion')], 'needs_you: asks a question'],
    ['needs Owner while a plan waits', [prompt, pre('q', 'ExitPlanMode')], 'needs_you: has a plan for you to approve'],
    ['needs Owner while a permission prompt is open', [prompt, pre('t1'), asks('t1')], PERMISSION],
    ['works once the question is answered', [prompt, pre('q', 'AskUserQuestion'), post('q')], 'working'],
    ['ended its turn', [prompt, stop()], 'ended'],
    ['waits for background work', [prompt, stop('a1')], 'background'],
    ['ended its turn by an interrupt', [prompt, pre('t1'), asks('t1'), ['Interrupt', { reason: 'permission_denied' }]], 'ended'],
    ['ended its turn by a failure', [prompt, pre('t1'), ['StopFailure']], 'ended'],
    ['ended its turn when it starts', [['SessionStart', { source: 'startup' }]], 'ended'],
    ['says a question, not a permission, for the prompt of a question', [prompt, pre('q', 'AskUserQuestion'), ['PermissionRequest', { tool_name: 'AskUserQuestion', tool_input: { command: 'q' } }]], 'needs_you: asks a question'],
    ['names a tool of an MCP server as people do', [prompt, pre('m', 'mcp__files__write'), ['PermissionRequest', { tool_name: 'mcp__files__write', tool_input: { command: 'm' } }]], 'needs_you: wants permission for write (files)'],
  ])('%s', (_what, steps, expected) => expect(nowOf(...steps)).toBe(expected))

  it('is unknown when a working agent is not heard for 10 minutes, but a waiting one still waits', () => {
    expect(shown(after(prompt), { second: 599 })).toBe('working')
    expect(shown(after(prompt), { second: 600 })).toBe('unknown')
    expect(shown(after(prompt, stop()), { second: 6000 })).toBe('ended')
    expect(shown(after(prompt, pre('q', 'AskUserQuestion')), { second: 6000 })).toBe('needs_you: asks a question')
  })

  it('counts a decision only once the turn has ended, also with background work and its events', () => {
    const decision = 'Owner gate'
    expect(shown(after(prompt), { decision })).toBe('working')
    expect(shown(after(prompt, stop()), { decision })).toBe('needs_you: Owner gate')
    expect(shown(after(prompt, stop('a1'), pre('t1', 'Bash', sub), post('t1', sub)), { decision })).toBe('needs_you: Owner gate')
  })

  it('says since when: the longest wait first, and the end of the turn for a decision', () => {
    const presence = after(prompt, pre('t1'), pre('t2'), asks('t2'), asks('t1'), ['Notification'])
    expect(stateNow(presence.s1!, null, at(60)).since).toBe(at(3))
    expect(stateNow(after(prompt, pre('t1'), stop()).s1!, 'Owner gate', at(60)).since).toBe(at(2))
  })
})

describe('calls at the same time', () => {
  it('one that ends does not close the one that waits', () => {
    expect(nowOf(prompt, pre('t1'), pre('t2'), asks('t1'), post('t2'))).toBe(PERMISSION)
    expect(nowOf(prompt, pre('t1'), pre('t2'), asks('t1'), post('t1'))).toBe('working')
  })

  it('a prompt whose input was changed is about the latest call of that tool', () => {
    const presence = after(prompt, pre('t1'), pre('t2'), asks('changed'))
    expect(presence.s1!.calls.filter((call) => call.waits).map((call) => call.id)).toEqual(['t2'])
  })

  it('a prompt heard after its call ended counts for nothing', () => {
    expect(nowOf(prompt, pre('t1'), post('t1'), asks('t1'))).toBe('working')
  })

  it('a refused call is closed by its batch, which alone names it', () => {
    expect(nowOf(prompt, pre('t1'), asks('t1'), batch('t1'))).toBe('working')
  })
})

describe('a call that was allowed', () => {
  it('waits no more while it still runs', () => {
    const presence = after(prompt, pre('t1'), asks('t1'), { ran: 't1' })
    expect(shown(presence)).toBe('working')
    expect(presence.s1!.calls).toHaveLength(1)
  })

  it('does not wait when its prompt is heard late', () => {
    expect(nowOf(prompt, pre('t1'), { ran: 't1' }, asks('t1'))).toBe('working')
  })

  it('does not hide the prompt of an equal call, nor gives its late prompt to another', () => {
    const equal = { tool_input: { command: 'same' } }
    expect(nowOf(prompt, pre('t1', 'Bash', equal), pre('t2', 'Bash', equal), { ran: 't1' }, asks('same'))).toBe(PERMISSION)
    expect(nowOf(prompt, pre('t1', 'Bash', equal), pre('t2', 'Bash', equal), asks('same'), asks('same'), { ran: 't1' })).toBe(PERMISSION)
    expect(nowOf(prompt, pre('t1'), pre('t2'), { ran: 't1' }, asks('t1'))).toBe('working')
  })

  it('of an unknown session or id changes nothing', () => {
    const presence = after(prompt)
    expect(presenceAfterRan(presence, 's1', 'nope')).toBe(presence)
    expect(presenceAfterRan(presence, 's2', 't1')).toBe(presence)
  })
})

describe('subagents', () => {
  const agentCall = pre('agent', 'Agent')

  it('one that waits counts while the main agent works, and after its turn', () => {
    expect(nowOf(prompt, pre('t1', 'Bash', sub), asks('t1', sub))).toBe(PERMISSION)
    expect(nowOf(prompt, pre('t1', 'Bash', sub), asks('t1', sub), stop('a1'))).toBe(PERMISSION)
  })

  it('does not change what the main agent does', () => {
    expect(nowOf(prompt, stop('a1'), pre('t1', 'Bash', sub), post('t1', sub))).toBe('background')
  })

  it('keeps its prompt when Owner says something to the main agent', () => {
    expect(nowOf(prompt, pre('t1', 'Bash', sub), asks('t1', sub), prompt)).toBe(PERMISSION)
  })

  it('leaves nothing open when it stops, or when a Stop no longer lists it', () => {
    expect(nowOf(prompt, pre('t1', 'Bash', sub), asks('t1', sub), ['SubagentStop', sub])).toBe('working')
    expect(nowOf(prompt, pre('t1', 'Bash', sub), asks('t1', sub), stop())).toBe('ended')
    // An older Claude Code does not list them: nothing is known, so nothing is closed.
    expect(nowOf(prompt, pre('t1', 'Bash', sub), asks('t1', sub), ['Stop'])).toBe(PERMISSION)
  })

  it('in the foreground ends with the turn Owner stops; in the background it still waits', () => {
    const waits = [pre('t1', 'Bash', sub), asks('t1', sub)]
    expect(nowOf(prompt, agentCall, ...waits, ['Interrupt'])).toBe('ended')
    expect(nowOf(prompt, agentCall, post('agent'), ...waits, ['Interrupt'])).toBe(PERMISSION)
    // Moved to the background while it waited: its Agent call ended.
    expect(nowOf(prompt, agentCall, ...waits, post('agent'), ['Interrupt'])).toBe(PERMISSION)
  })
})

describe('a session that starts, ends or comes back', () => {
  const question = pre('q', 'AskUserQuestion')

  it('asks nothing any more when it crashed with a question open and is resumed', () => {
    expect(nowOf(prompt, question, ['SessionStart', { source: 'resume' }])).toBe('ended')
    expect(nowOf(prompt, pre('t1', 'Bash', sub), asks('t1', sub), ['SessionStart', { source: 'resume' }])).toBe('ended')
  })

  it('goes on with its turn through a compact', () => {
    expect(nowOf(prompt, ['SessionStart', { source: 'compact' }])).toBe('working')
    expect(nowOf(prompt, pre('t1', 'Bash', sub), asks('t1', sub), ['SessionStart', { source: 'compact' }])).toBe(PERMISSION)
  })

  it('is gone once it ended, whatever comes late, until it is used again', () => {
    expect(after(prompt, question, ['SessionEnd', { reason: 'clear' }]).s1).toMatchObject({ gone: true, calls: [] })
    expect(after(prompt, ['SessionEnd'], post('t1')).s1).toMatchObject({ gone: true })
    expect(after(prompt, ['SessionEnd'], prompt).s1).not.toHaveProperty('gone')
    expect(after(['SessionEnd'])).toEqual({})
  })
})

describe('events that come late', () => {
  it('a result after the turn ended does not make the agent work', () => {
    expect(nowOf(prompt, pre('t1'), ['Interrupt'], ['PostToolUseFailure', { tool_use_id: 't1', is_interrupt: true }])).toBe('ended')
  })

  it('a prompt older than the end of the turn does not either', () => {
    const presence = presenceAfter(after(prompt, pre('t1'), stop()), 'UserPromptSubmit', { session_id: 's1' }, at(-5))
    expect(shown(presence)).toBe('ended')
    expect(presence.s1!.last_heard).toBe(at(2))
  })
})

describe('the recorded payloads', () => {
  const recorded = (name: string) => {
    const { event, payload } = JSON.parse(readFileSync(new URL(`../hooks/fixtures/recorded-${name}.json`, import.meta.url), 'utf8')) as { event: string; payload: Record<string, unknown> }
    return [event, { ...payload, session_id: 's1' }] as [string, Record<string, unknown>]
  }

  it('of a question, a refused permission and a failed turn', () => {
    const question = recorded('pretooluse-askuserquestion')
    expect(nowOf(prompt, question, recorded('permissionrequest-askuserquestion'))).toBe('needs_you: asks a question')
    const request = recorded('permissionrequest-bash')
    const refused = recorded('posttoolbatch-refused')
    const [{ tool_use_id, tool_input }] = refused[1].tool_calls as [{ tool_use_id: string; tool_input: unknown }]
    const call: Step = ['PreToolUse', { tool_use_id, tool_name: 'Bash', tool_input }]
    expect(nowOf(prompt, pre('other'), call, request)).toBe(PERMISSION)
    expect(nowOf(prompt, call, request, refused)).toBe('working')
    expect(nowOf(prompt, call, request, recorded('interrupt-permission'))).toBe('ended')
    expect(nowOf(prompt, recorded('stopfailure'))).toBe('ended')
  })

  it('are sent and kept without what was asked and answered, and mean the same', () => {
    for (const name of ['permissionrequest-bash', 'permissionrequest-subagent', 'posttoolbatch-refused', 'interrupt-permission', 'stopfailure']) {
      const [event, payload] = recorded(name)
      const sent = presencePayload(payload)
      expect(JSON.stringify(sent)).not.toMatch(/TRIAL|echo|trial|home/)
      const call: Step = ['PreToolUse', { ...(payload.agent_id ? { agent_id: payload.agent_id } : {}), tool_use_id: 't1', tool_name: 'Bash', tool_input: payload.tool_input ?? {} }]
      const other: Step = ['PreToolUse', { ...(payload.agent_id ? { agent_id: payload.agent_id } : {}), tool_use_id: 't2', tool_name: 'Bash', tool_input: {} }]
      expect(after(prompt, call, other, [event, sent])).toEqual(after(prompt, call, other, [event, payload]))
    }
  })

  it('hold nothing of their input in what presence keeps', () => {
    expect(JSON.stringify(after(prompt, recorded('pretooluse-askuserquestion')))).not.toContain('Trial')
  })
})
