import { describe, expect, it } from 'vitest'
import { Drillmaster } from '../../src/app.js'
import { pendingOwnerQuestions } from '../../src/core/questions.js'
import { ownerAsksToStage, ownerDecides, reviewOf, seedWorkflow, testPorts, WORKFLOW_3 } from '../helpers.js'

/** Round 33, D5 and D7: the upgrade notice (T4) and the redo advice of a version (T12). */

const check = (rule: string) => [{ rule, accepted: true, evidence: 'checked' }]
const textOf = (result: { content: { text?: string }[] }) => result.content[0]!.text ?? ''
const NEW_INSTRUCTION = 'Write the PR description, with a line on the risk. Follow {{rule pr described}}.'

async function project(dir: string, ports = testPorts()) {
  await seedWorkflow(ports, dir, WORKFLOW_3)
  const app = new Drillmaster(ports)
  const started = await app.callTool(dir, 'work_item_start', { key: '#1', title: 'the work item under test', description: 'CSV export' })
  const { agent_token: token, work_item_id: workItemId } = started.structuredContent as { agent_token: string; work_item_id: string }
  await app.hook(dir, 'PostToolUse', { session_id: 's1', tool_name: 'work_item_start', tool_response: started.content })
  return { ...withApp(app, ports, dir, token), app, ports, token, workItemId }
}

/** The calls of a test on one app: a new app over the same ports is a restart. */
function withApp(app: Drillmaster, ports: ReturnType<typeof testPorts>, dir: string, token: string) {
  const stage = async (args: Record<string, unknown>, toolUseId?: string) => {
    const result = await app.callTool(dir, 'workflow_stage', args, toolUseId)
    if (result.isError) throw new Error(`workflow_stage ${String(args.action)}: ${textOf(result)}`)
    return result.structuredContent as Record<string, unknown>
  }
  /** One workflow change with its redo advice, applied in session s1 when `inSession`. */
  const changeWorkflow = async (ops: unknown[], advice?: string, inSession = false) => {
    await ownerAsksToStage(app, dir)
    await stage({ action: 'add', change: 'the change', purpose: 'p', ops })
    if (advice !== undefined) await stage({ action: 'advice', text: advice })
    ports.reviewer.enqueue('stage_review', reviewOf())
    await stage({ action: 'hand_in' })
    await ownerDecides(app, dir, (question) => (question.startsWith('Hand-in ') ? 'Approve' : undefined))
    if (!inSession) return stage({ action: 'apply' })
    await app.hook(dir, 'PreToolUse', { session_id: 's1', tool_name: 'mcp__drillmaster__workflow_stage', tool_input: { action: 'apply' }, tool_use_id: 'tu_apply' })
    return stage({ action: 'apply' }, 'tu_apply')
  }
  const status = async () => (await app.callTool(dir, 'work_item_status', { token })).structuredContent as Record<string, unknown>
  const gate = (step: string, rules: string[], text = 'done') => app.callTool(dir, 'work_item_gate', { token, step, self_check_report: rules.flatMap(check), text })
  const told = async () => (await app.events(dir)).filter((event) => event.type === 'work_item_update_told')
  const context = (answer: { output?: unknown }) => ((answer.output as { hookSpecificOutput?: { additionalContext?: string } } | undefined)?.hookSpecificOutput?.additionalContext ?? '')
  return { stage, changeWorkflow, status, gate, told, context }
}

describe('the upgrade notice (round 33, D5, T4)', () => {
  it('refuses a gate once with the notice before Agent knows the new version, and stores nothing else', async () => {
    const dir = '/projects/notice-refuse'
    const { app, gate, changeWorkflow, told } = await project(dir)
    await changeWorkflow([{ op: 'change_step', step: 'build "run the tests"', instruction: 'Run npm test twice. Follow {{rule test green}}.' }])
    const before = (await app.events(dir)).length
    const refused = await gate('build "run the tests"', ['test green'])
    expect(refused.isError).toBe(true)
    expect(textOf(refused)).toMatch(/work_item_gate is not stored/)
    expect(textOf(refused)).toMatch(/workflow 3\.0\.0 to 3\.1\.0/)
    expect(textOf(refused)).toContain('Run npm test twice.')
    const after = await app.events(dir)
    expect(after.slice(before).map((event) => event.type)).toEqual(['work_item_update_told'])
    expect(await told()).toEqual([expect.objectContaining({ version: '3.1.0' })])
    // The second call goes through.
    expect((await gate('build "run the tests"', ['test green'])).structuredContent).toMatchObject({ verdict: 'accepted', next: { stage: 'build', step: 'build "say what the pull request changes"' } })
  })

  it('refuses a skip, a report and a deliver once each, before Agent knows the version', async () => {
    const dir = '/projects/notice-each-call'
    const { app, token, changeWorkflow } = await project(dir)
    const calls: [string, Record<string, unknown>][] = [
      ['work_item_skip', { token, step: 'build "run the tests"', why: 'not needed' }],
      ['work_item_report', { token, kind: 'assumption', text: 'the CSV has a header' }],
      ['work_item_deliver', { token, post_mortem: { keep: [], change: [] } }],
    ]
    let n = 0
    for (const [tool, args] of calls) {
      n++
      await changeWorkflow([{ op: 'change_step', step: 'build "run the tests"', instruction: `Run npm test ${n} times. Follow {{rule test green}}.` }])
      const refused = await app.callTool(dir, tool, args)
      expect(refused.isError, tool).toBe(true)
      expect(textOf(refused), tool).toMatch(new RegExp(`${tool} is not stored`))
      const again = await app.callTool(dir, tool, args)
      expect(textOf(again), tool).not.toMatch(/is not stored, because the work item moved/)
    }
  })

  it('work_item_status by token gives the notice one time, with the withdrawn hand-in and the active step in full', async () => {
    const dir = '/projects/notice-status'
    const { app, token, gate, status, changeWorkflow, told, workItemId } = await project(dir)
    await gate('build "run the tests"', ['test green'])
    await gate('build "say what the pull request changes"', ['pr described'])
    // An Owner gate waits at 2.1.
    await app.callTool(dir, 'work_item_gate', { token, step: 'review "Owner approves"', text: 'PR #7' })
    await changeWorkflow([{ op: 'change_step', step: 'review "Owner approves"', instruction: 'Ask Owner to review the PR and the risk. Follow {{rule pr described}}.' }])
    // By key, another session reads it without the notice, and Agent is still not told.
    const byKey = (await app.callTool(dir, 'work_item_status', { work_item_id: workItemId })).structuredContent as Record<string, unknown>
    expect(byKey).not.toHaveProperty('upgrade_notice')
    expect(await told()).toEqual([])
    const first = await status()
    expect(first.upgrade_notice).toMatchObject({
      from_version: '3.0.0',
      to_version: '3.1.0',
      withdrawn: { kind: 'gate', stage: 'review', step: 'review "Owner approves"', why: 'update' },
      advice: [],
    })
    const notice = first.upgrade_notice as { active_step: string; text: string }
    expect(notice.active_step).toContain('Ask Owner to review the PR and the risk.')
    expect(notice.text).toMatch(/hand-in of step review "Owner approves" was withdrawn/)
    expect(await told()).toHaveLength(1)
    expect(await status()).not.toHaveProperty('upgrade_notice')
    expect(await told()).toHaveLength(1)
    // Told, a hand-in goes through.
    expect((await app.callTool(dir, 'work_item_gate', { token, step: 'review "Owner approves"', text: 'PR #7' })).structuredContent).toMatchObject({ verdict: 'pending', gate: 'owner' })
  })

  it('gives the advice of each version between, in order, in one notice', async () => {
    const dir = '/projects/notice-advice-order'
    const { changeWorkflow, status } = await project(dir)
    await changeWorkflow([{ op: 'change_step', step: 'build "run the tests"', instruction: 'Run npm test twice. Follow {{rule test green}}.' }], 'Redo 1.1 when the tests ran once only.')
    await changeWorkflow([{ op: 'change_step', step: 'build "say what the pull request changes"', instruction: NEW_INSTRUCTION }])
    await changeWorkflow([{ op: 'change_step', step: 'review "Owner approves"', instruction: 'Ask Owner to review it. Follow {{rule pr described}}.' }], 'Redo 1.2 when the PR has no risk line.')
    const notice = (await status()).upgrade_notice as { from_version: string; to_version: string; advice: unknown[]; text: string }
    expect(notice).toMatchObject({ from_version: '3.0.0', to_version: '3.3.0' })
    expect(notice.advice).toEqual([
      { version: '3.1.0', advice: 'Redo 1.1 when the tests ran once only.' },
      { version: '3.3.0', advice: 'Redo 1.2 when the PR has no risk line.' },
    ])
    expect(notice.text.indexOf('Workflow 3.1.0')).toBeLessThan(notice.text.indexOf('Workflow 3.3.0'))
  })

  it('a restart changes nothing: the notice and the refusal do not come again', async () => {
    const dir = '/projects/notice-restart'
    const { ports, token, changeWorkflow, status } = await project(dir)
    await changeWorkflow([{ op: 'change_step', step: 'build "run the tests"', instruction: 'Run npm test twice. Follow {{rule test green}}.' }])
    expect(await status()).toHaveProperty('upgrade_notice')
    const restarted = new Drillmaster(ports)
    const again = withApp(restarted, ports, dir, token)
    expect(await again.status()).not.toHaveProperty('upgrade_notice')
    expect((await again.gate('build "run the tests"', ['test green'])).structuredContent).toMatchObject({ verdict: 'accepted' })
  })

  it('a restart before the notice still gives it one time', async () => {
    const dir = '/projects/notice-restart-before'
    const { ports, token, changeWorkflow } = await project(dir)
    await changeWorkflow([{ op: 'change_step', step: 'build "run the tests"', instruction: 'Run npm test twice. Follow {{rule test green}}.' }])
    const restarted = withApp(new Drillmaster(ports), ports, dir, token)
    expect(textOf(await restarted.gate('build "run the tests"', ['test green']))).toMatch(/work_item_gate is not stored/)
    expect(await restarted.status()).not.toHaveProperty('upgrade_notice')
  })

  it('apply gives the notice for the work item of its own session', async () => {
    const dir = '/projects/notice-apply'
    const { changeWorkflow, status, told } = await project(dir)
    const applied = await changeWorkflow([{ op: 'change_step', step: 'build "run the tests"', instruction: 'Run npm test twice. Follow {{rule test green}}.' }], 'Nothing to redo.', true)
    expect(applied.upgrade_notice).toMatchObject({ from_version: '3.0.0', to_version: '3.1.0', advice: [{ version: '3.1.0', advice: 'Nothing to redo.' }] })
    expect(await told()).toHaveLength(1)
    expect(await status()).not.toHaveProperty('upgrade_notice')
  })

  it('apply in a session that holds no item gives no notice', async () => {
    const dir = '/projects/notice-apply-other'
    const { changeWorkflow, told } = await project(dir)
    const applied = await changeWorkflow([{ op: 'change_step', step: 'build "run the tests"', instruction: 'Run npm test twice. Follow {{rule test green}}.' }])
    expect(applied).not.toHaveProperty('upgrade_notice')
    expect(await told()).toEqual([])
  })

  it('a start and a resume tell the version: no notice after them', async () => {
    const dir = '/projects/notice-resume'
    const { app, token, workItemId, changeWorkflow } = await project(dir)
    await app.callTool(dir, 'work_item_stop', { token, why: 'Owner needs me elsewhere' })
    await changeWorkflow([{ op: 'change_step', step: 'build "run the tests"', instruction: 'Run npm test twice. Follow {{rule test green}}.' }])
    const resumed = await app.callTool(dir, 'work_item_resume', { work_item_id: workItemId })
    const newToken = (resumed.structuredContent as { agent_token: string }).agent_token
    expect((await app.state(dir)).workItems[workItemId]).toMatchObject({ workflow_version: '3.1.0', told_version: '3.1.0' })
    expect((await app.callTool(dir, 'work_item_status', { token: newToken })).structuredContent).not.toHaveProperty('upgrade_notice')
  })
})

describe('the upgrade line of the hooks (round 33, D5, T4)', () => {
  it('comes on the next prompt and on a finished tool call, one time for each session and version', async () => {
    const dir = '/projects/notice-hook'
    const { app, changeWorkflow, context } = await project(dir)
    const prompt = () => app.hook(dir, 'UserPromptSubmit', { session_id: 's1', prompt: 'go on' })
    const toolDone = (payload: Record<string, unknown> = {}) => app.hook(dir, 'PostToolUse', { session_id: 's1', tool_name: 'Bash', tool_input: { command: 'ls' }, tool_response: { stdout: '' }, ...payload })
    expect(context(await prompt())).not.toMatch(/The workflow is now/)
    await changeWorkflow([{ op: 'change_step', step: 'build "run the tests"', instruction: 'Run npm test twice. Follow {{rule test green}}.' }])
    // A subagent's call never gets it.
    expect(context(await toolDone({ agent_id: 'agent_1', agent_type: 'general-purpose' }))).toBe('')
    expect(context(await toolDone())).toBe('Drillmaster: The workflow is now 3.1.0. Call work_item_status.')
    expect(context(await toolDone())).toBe('')
    expect(context(await prompt())).not.toMatch(/The workflow is now/)
    // The line does not tell Agent: the notice still comes.
    expect((await app.state(dir)).workItems[Object.keys((await app.state(dir)).workItems)[0]!]!.told_version).toBe('3.0.0')
    // A newer version: the line comes again, here on a prompt.
    await changeWorkflow([{ op: 'change_step', step: 'build "run the tests"', instruction: 'Run npm test three times. Follow {{rule test green}}.' }])
    expect(context(await prompt())).toMatch(/Drillmaster: The workflow is now 3\.2\.0\. Call work_item_status\./)
    expect(context(await toolDone())).toBe('')
  })

  it('does not come to a session without an item, nor after Agent got the notice', async () => {
    const dir = '/projects/notice-hook-none'
    const { app, changeWorkflow, status, context } = await project(dir)
    await changeWorkflow([{ op: 'change_step', step: 'build "run the tests"', instruction: 'Run npm test twice. Follow {{rule test green}}.' }])
    expect(context(await app.hook(dir, 'PostToolUse', { session_id: 's2', tool_name: 'Bash', tool_input: {}, tool_response: { stdout: '' } }))).toBe('')
    expect(context(await app.hook(dir, 'UserPromptSubmit', { session_id: 's2', prompt: 'hello' }))).not.toMatch(/The workflow is now/)
    await status()
    expect(context(await app.hook(dir, 'PostToolUse', { session_id: 's1', tool_name: 'Bash', tool_input: {}, tool_response: { stdout: '' } }))).toBe('')
  })

  it('can come one time more after a restart, as it is kept in memory only', async () => {
    const dir = '/projects/notice-hook-restart'
    const { app, ports, changeWorkflow, context } = await project(dir)
    await changeWorkflow([{ op: 'change_step', step: 'build "run the tests"', instruction: 'Run npm test twice. Follow {{rule test green}}.' }])
    const toolDone = (on: Drillmaster) => on.hook(dir, 'PostToolUse', { session_id: 's1', tool_name: 'Bash', tool_input: {}, tool_response: { stdout: '' } })
    expect(context(await toolDone(app))).toMatch(/3\.1\.0/)
    const restarted = new Drillmaster(ports)
    expect(context(await toolDone(restarted))).toMatch(/3\.1\.0/)
    expect(context(await toolDone(restarted))).toBe('')
  })
})

describe('the redo advice of a version (round 33, D7, T12)', () => {
  it('is refused with nothing staged, stages, withdraws a hand-in, and "" removes it', async () => {
    const dir = '/projects/advice-stage'
    const { app, ports, stage } = await project(dir)
    const refused = await app.callTool(dir, 'workflow_stage', { action: 'advice', text: 'x' })
    expect(textOf(refused)).toMatch(/Nothing is staged: the redo advice goes with the staged change/)
    await ownerAsksToStage(app, dir)
    await stage({ action: 'add', change: 'c', purpose: 'p', ops: [{ op: 'change_step', step: 'build "run the tests"', instruction: 'Run npm test twice. Follow {{rule test green}}.' }] })
    ports.reviewer.enqueue('stage_review', reviewOf())
    await stage({ action: 'hand_in' })
    expect((await app.state(dir)).staged!.hand_in).not.toBeNull()
    const advised = await stage({ action: 'advice', text: 'Redo 1.1 for items that ran the tests once.' })
    expect(advised).toEqual({ redo_advice: 'Redo 1.1 for items that ran the tests once.', after_version: expect.any(String), note: 'Hand-in 1 is withdrawn.' })
    expect(await stage({ action: 'show' })).toMatchObject({ redo_advice: 'Redo 1.1 for items that ran the tests once.', hand_in: null })
    await stage({ action: 'advice', text: '' })
    expect((await app.state(dir)).staged!).not.toHaveProperty('advice')
    expect((await app.events(dir)).filter((event) => event.type === 'stage_advised')).toHaveLength(2)
  })

  it('is shown to Owner before the approval, stored with the version, given in the notice, and queues no step', async () => {
    const dir = '/projects/advice-flow'
    const { app, ports, stage, status, workItemId } = await project(dir)
    const ADVICE = 'Redo 1.1 when the tests ran once only.'
    await ownerAsksToStage(app, dir)
    await stage({ action: 'add', change: 'c', purpose: 'p', ops: [{ op: 'change_step', step: 'build "run the tests"', instruction: 'Run npm test twice. Follow {{rule test green}}.' }] })
    await stage({ action: 'advice', text: ADVICE })
    ports.reviewer.enqueue('stage_review', reviewOf())
    const handedIn = await stage({ action: 'hand_in' })
    expect(handedIn).toMatchObject({ redo_advice: ADVICE, note: expect.stringMatching(/the redo advice for open work items/) })
    expect((await app.events(dir)).find((event) => event.type === 'stage_handed_in')).toMatchObject({ advice: ADVICE })
    // Owner's question on the hand-in shows the advice.
    const question = pendingOwnerQuestions(await app.state(dir)).find((waiting) => waiting.kind === 'staged_change')!
    expect(question.decides_on).toContain(ADVICE)
    // Drillmaster's review is not asked about it, nor about open items.
    const reviewPrompt = ports.reviewer.requests.filter((request) => request.kind === 'stage_review').at(-1)!.prompt
    expect(reviewPrompt).not.toContain(ADVICE)
    // The part of the prompt that is not the tool contracts asks nothing about redo or open items.
    const ownPart = reviewPrompt.replace(/Drillmaster's tools, and what each accepts[\s\S]*?\n\n/, '')
    expect(ownPart).not.toMatch(/redo|go through|open_items|items that will wait|stay on their old version/i)
    await ownerDecides(app, dir, (text) => (text.startsWith('Hand-in ') ? 'Approve' : undefined))
    const applied = await stage({ action: 'apply' })
    expect(applied).toMatchObject({ workflow_version: '3.1.0', redo_advice: ADVICE })
    expect((await app.events(dir)).find((event) => event.type === 'workflow_changed' && event.workflow.version === '3.1.0')).toMatchObject({ staged: { advice: ADVICE } })
    const state = await app.state(dir)
    expect(state.redoAdvice).toEqual({ '3.1.0': ADVICE })
    // Drillmaster queues nothing: the item stays on its step.
    expect(state.workItems[workItemId]).toMatchObject({ workflow_version: '3.1.0', stage: 1, step: 1 })
    expect((await status()).upgrade_notice).toMatchObject({ advice: [{ version: '3.1.0', advice: ADVICE }] })
    // The log shows it.
    const logged = await app.callTool(dir, 'query_logs', { kinds: ['stage_advised', 'workflow_version'] })
    expect(textOf(logged)).toContain(ADVICE)
  })
})
