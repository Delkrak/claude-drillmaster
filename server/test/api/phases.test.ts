import { describe, expect, it } from 'vitest'
import { Drillmaster } from '../../src/app.js'
import { folderKey } from '../../src/adapters/projects.js'
import { FINDINGS, ownerDecides, seedWorkflow, stageAndApply, testPorts, WORKFLOW_3, testWorkflow } from '../helpers.js'

const check = (rule: string) => [{ rule, accepted: true, evidence: 'checked' }]
const textOf = (result: { content: { text?: string }[] }) => result.content[0]!.text ?? ''

/** WORKFLOW_3, where Owner's review (2.1) is done in a later session. */
const PHASED = testWorkflow(structuredClone(WORKFLOW_3))

async function project(dir: string) {
  const ports = testPorts()
  await seedWorkflow(ports, dir, PHASED)
  const app = new Drillmaster(ports)
  const tool = (name: string, args: Record<string, unknown>) => app.callTool(dir, name, args)
  const takeUp = async (name: 'work_item_start' | 'work_item_resume', args: Record<string, unknown>, session: string) => {
    const result = await tool(name, args)
    await app.hook(dir, 'PostToolUse', { session_id: session, tool_name: `mcp__plugin_drillmaster_drillmaster__${name}`, tool_response: result.content })
    return result
  }
  return { app, ports, tool, takeUp }
}

describe('a work item in phases, one session each', () => {
  it('works up to its target stage, stops after it, and goes on in a later session, by key', async () => {
    const { app, tool, takeUp } = await project('/projects/phases')
    const capture = await takeUp('work_item_start', { key: '#4', title: 'the work item under test', description: 'CSV export', target_stage: 'build' }, 'monday')
    expect(textOf(capture)).toContain('This session works on stage build, and stops when the last of them is done.')
    const { agent_token: mondayToken, work_item_id: workItemId } = capture.structuredContent as { agent_token: string; work_item_id: string }
    await tool('work_item_gate', { token: mondayToken, step: 'build "run the tests"', self_check_report: check('test green'), text: 'green' })
    const lastOfStage = await tool('work_item_gate', { token: mondayToken, step: 'build "say what the pull request changes"', self_check_report: check('pr described'), text: 'PR #4' })
    expect(lastOfStage.structuredContent).toMatchObject({ verdict: 'accepted', session_done: true, next: { stage: 'review', step: 'review "Owner approves"' } })
    expect(textOf(lastOfStage)).toContain("**This session's stages are done.**")
    expect(textOf(lastOfStage)).not.toContain('## Work step review "Owner approves"')
    expect(textOf(await tool('work_item_gate', { token: mondayToken, step: 'review "Owner approves"', text: 'PR #4' }))).toMatch(/in a stage this session doesn't work on; it works on stage build/)

    expect(textOf(lastOfStage)).toContain('A later session takes it up with `work_item_resume`, by key #4, or by the work item id wi_1.')
    const review = await takeUp('work_item_resume', { key: '#4', target_stage: 'review' }, 'thursday')
    const { agent_token: thursdayToken } = review.structuredContent as { agent_token: string }
    expect(thursdayToken).not.toBe(mondayToken)
    expect(review.structuredContent).toMatchObject({ key: '#4', title: 'the work item under test' })
    expect(textOf(review)).toContain('# Work item wi_1 resumed: #4: the work item under test')
    expect(textOf(review)).toContain('## Work step Owner approves')
    expect(textOf(await tool('work_item_status', { token: mondayToken }))).toMatch(/Unknown token/)
    expect((await app.state('/projects/phases')).workItems[workItemId]).toMatchObject({ sessions: ['monday', 'thursday'], resumed: 1 })

    expect((await tool('work_item_gate', { token: thursdayToken, step: 'review "Owner approves"', text: 'PR #4' })).structuredContent).toMatchObject({ verdict: 'pending', gate: 'owner' })
    expect(await ownerDecides(app, '/projects/phases', () => 'Approve', 'thursday')).toMatch(/Every work gate has passed/)
  })

  it('resumes on the newest version, which the item moved to when it was applied, on its own step (round 33, D1)', async () => {
    const { ports, tool, takeUp, app } = await project('/projects/phases-update')
    const capture = await takeUp('work_item_start', { key: '#5', title: 'the work item under test', description: 'JSON export', target_stage: 'build' }, 'monday')
    const { agent_token: token } = capture.structuredContent as { agent_token: string }
    await tool('work_item_gate', { token, step: 'build "run the tests"', self_check_report: check('test green'), text: 'green' })
    await tool('work_item_gate', { token, step: 'build "say what the pull request changes"', self_check_report: check('pr described'), text: 'PR #5' })

    ports.reviewer.enqueue('retrospective', FINDINGS)
    await tool('workflow_retrospective', {})
    await stageAndApply(app, ports.reviewer, '/projects/phases-update', [{ change: 'email the stakeholders', ops: [{ op: 'add_step', stage: 'build', step: { name: 'send email', instruction: 'Email them.', gate: 'self', report: [] } }] }], { sessionId: 'wednesday' })

    const resumed = await takeUp('work_item_resume', { key: '#5', target_stage: 'review' }, 'thursday')
    expect(resumed.structuredContent).toMatchObject({ workflow_version: '4.0.0', stage: 'review', step: 'review "Owner approves"', session_done: false })
    expect(resumed.structuredContent).not.toHaveProperty('update')
    expect(textOf(resumed)).not.toContain('**The work item updated')
    expect(textOf(resumed)).toContain('This session works on every stage, and stops when the last of them is done.')
    expect(textOf(resumed)).toContain('## Work step Owner approves')
  })

  it('refuses a target stage that is not there, or that names several stages, and a resume whose target is behind the work item', async () => {
    const { tool } = await project('/projects/phases-refused')
    expect(textOf(await tool('work_item_start', { key: '#6', title: 'the work item under test', description: 'd', target_stage: '9' }))).toBe('There is no stage 9 in workflow 3.0.0. The stages are build, review.')
    expect(textOf(await tool('work_item_start', { key: '#6', title: 'the work item under test', description: 'd', target_stage: 'deploy' }))).toBe('There is no stage deploy in workflow 3.0.0. The stages are build, review.')
    const started = await tool('work_item_start', { key: '#6', title: 'the work item under test', description: 'd', target_stage: 'build' })
    const { agent_token: token } = started.structuredContent as { agent_token: string }
    await tool('work_item_gate', { token, step: 'build "run the tests"', self_check_report: check('test green'), text: 'green' })
    await tool('work_item_gate', { token, step: 'build "say what the pull request changes"', self_check_report: check('pr described'), text: 'PR #6' })
    expect(textOf(await tool('work_item_resume', { key: '#6', target_stage: 'build' }))).toBe('The work item is already at stage review, past stage build: name its stage or a later one as target_stage, or leave it out.')
    expect((await tool('work_item_resume', { key: '#6', target_stage: 'review' })).isError).toBeUndefined()
  })

  it('resumes by key, compared without case, or by work item id, exactly one of them, and only an open work item', async () => {
    const { tool, ports } = await project('/projects/phases-resume')
    const started = await tool('work_item_start', { key: 'KEE-7', title: 'CSV export', description: 'd' })
    const { work_item_id: workItemId } = started.structuredContent as { work_item_id: string }
    expect(textOf(await tool('work_item_resume', { key: 'kee-7' }))).toContain(`# Work item ${workItemId} resumed: KEE-7: CSV export`)
    expect(textOf(await tool('work_item_resume', { work_item_id: workItemId }))).toContain(`# Work item ${workItemId} resumed`)
    const neither = textOf(await tool('work_item_resume', {}))
    expect(neither).toMatch(/exactly one of `key` and `work_item_id`/)
    expect(textOf(await tool('work_item_resume', { key: 'KEE-7', work_item_id: workItemId }))).toBe(neither)
    const missing = textOf(await tool('work_item_resume', { key: 'KEE-404' }))
    expect(missing).toMatch(/^No open work item has key KEE-404\.\nThe open work items:\n- wi_1 KEE-7 "CSV export", at step build "run the tests"\n/)
    // A key is never format-checked on resume: a key that is no key is only not found.
    expect(textOf(await tool('work_item_resume', { key: 'not a key' }))).toMatch(/^No open work item has key not a key\./)
    expect(textOf(await tool('work_item_resume', { work_item_id: 'wi_404' }))).toMatch(/^There is no work item wi_404\.\nThe open work items:/)
    // A key matching several open work items, as work items started before keys can: listed, to resume by id.
    for (const [id, issue] of [['wi_old1', '#9 one'], ['wi_old2', '#9: two']] as const) {
      await ports.store.append(folderKey('/projects/phases-resume'), { id: `ev_${id}`, at: '2026-11-02T00:00:00Z', type: 'work_item_started', work_item_id: id, issue, workflow_version: '3.0.0', token_hash: 'h', stage: 1, step: 1 })
    }
    expect(textOf(await tool('work_item_resume', { key: '#9' }))).toBe(
      ['Several open work items have key #9, so it doesn\'t tell which to resume:', '- wi_old1 #9 "one", at step build "run the tests"', '- wi_old2 #9 "two", at step build "run the tests"', 'Resume one of them by its work item id instead.'].join('\n'),
    )
    for (const text of [missing, neither]) expect(text).not.toMatch(/work_item_id\\?"?\s*:/)
  })
})
