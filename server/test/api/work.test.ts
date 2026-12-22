import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Drillmaster } from '../../src/app.js'
import { listen, type RunningServer } from '../../src/daemon/http.js'
import { seedWorkflow, testPorts, workToolCall, WORKFLOW_3 } from '../helpers.js'

let server: RunningServer
const PROJECT = '/projects/work'

const tool = async (name: string, args: Record<string, unknown>) => {
  const res = await fetch(`${server.url}/tools/call`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ project: PROJECT, ...workToolCall(name, args) }),
  })
  const body = (await res.json()) as { isError?: boolean; content: { text: string }[]; structuredContent?: any }
  return { isError: body.isError === true, value: body.isError ? body.content[0]!.text : body.structuredContent, text: body.content[0]!.text }
}

beforeAll(async () => {
  const ports = testPorts()
  await seedWorkflow(ports, PROJECT, WORKFLOW_3)
  server = await listen(new Drillmaster(ports))
})
afterAll(() => server.close())

describe('a work item through build and review', () => {
  let token: string
  const r = (args: Record<string, unknown>) => tool('work_item_report', { token, ...args })

  it('starts at work step build "run the tests"', async () => {
    const started = await tool('work_item_report', { action: 'start', key: '#7', title: 'the work item under test' })
    expect(started.value).toMatchObject({ stage: 'build', step: 'build "run the tests"' })
    token = started.value.agent_token
    const stage = await tool('workflow_get', { stage: 'build' })
    expect(stage.value.steps[0]).toMatchObject({ step: 'build "run the tests"', gate: 'self', rules: [{ ref: 'test green' }] })
  })

  it('records work reports at the current step', async () => {
    expect((await r({ action: 'report', kind: 'assumption', text: 'CSV uses ; as separator' })).value).toMatchObject({ recorded: 'assumption', stage: 'build', step: 'build "run the tests"' })
    expect((await r({ action: 'report', kind: 'question', text: 'asked Owner about the separator; Owner said ;' })).value).toMatchObject({ recorded: 'question' })
    expect((await r({ action: 'report', kind: 'decision', text: 'Agent chose ;' })).value).toMatch(/A decision report needs `why`/)
  })

  it('sends a failed self check back, then moves on when it passes', async () => {
    const failed = await r({ action: 'gate', step: 'build "run the tests"', self_check_report: [{ rule: 'test green', accepted: false, evidence: '2 tests red' }], text: 'red' })
    expect(failed.value).toMatchObject({ verdict: 'rejected', next: { stage: 'build', step: 'build "run the tests"' } })
    const passed = await r({ action: 'gate', step: 'build "run the tests"', self_check_report: [{ rule: 'test green', accepted: true, evidence: 'all green' }], text: 'green' })
    expect(passed.value).toMatchObject({ verdict: 'accepted', next: { stage: 'build', step: 'build "say what the pull request changes"' } })
    const step2 = await r({ action: 'gate', step: 'build "say what the pull request changes"', self_check_report: [{ rule: 'pr described', accepted: true, evidence: 'PR body has What' }], text: 'adds CSV export' })
    expect(step2.value).toMatchObject({ verdict: 'accepted', next: { stage: 'review', step: 'review "Owner approves"' } })
  })

  it('waits at the Owner gate and refuses delivery meanwhile', async () => {
    const owner = await r({ action: 'gate', step: 'review "Owner approves"', text: 'PR #40' })
    expect(owner.value).toMatchObject({ verdict: 'pending', gate: 'owner' })
    expect((await r({ action: 'deliver' })).value).toMatch(/pending/)
  })

  it('shows status, with the key and title, and what was captured at a step', async () => {
    expect((await tool('work_item_status', { token, last: 2 })).value).toMatch(/work_item_status takes no last now/)
    const status = await tool('work_item_status', { token, step: 'build "run the tests"' })
    expect(status.value).toMatchObject({
      key: '#7',
      title: 'the work item under test',
      status: 'active',
      stage: 'review',
      step: 'review \"Owner approves\"',
      pending_gate: { stage: 'review', step: 'review "Owner approves"', gate: 'owner' },
      rejections: 1,
      reports: 6,
      last_verdict: { accepted: true, stage: 'build', step: 'build "say what the pull request changes"' },
    })
    expect(status.value).not.toHaveProperty('issue')
    expect(status.value.captured.reports.map((x: { type: string }) => x.type)).toEqual(['work_reported', 'work_reported', 'gate_submitted', 'gate_submitted'])
  })

  it('rejects calls without a valid token', async () => {
    expect((await tool('work_item_report', { action: 'report', token: 'nope', kind: 'impediment', text: 'x' })).value).toMatch(/Unknown token/)
  })
})
