import { describe, expect, it } from 'vitest'
import { Drillmaster } from '../../src/app.js'
import { folderKey } from '../../src/adapters/projects.js'
import type { ReviewRequest } from '../../src/ports.js'
import { pendingOwnerQuestions } from '../../src/core/questions.js'
import { type WorkflowDocument } from '../../src/core/workflow.js'
import { VERSION } from '../../src/version.js'
import { workItemPageView } from '../../src/core/workItemPage.js'
import { workItemView } from '../../src/core/views.js'
import type { WorkItemTimelineEvent } from '../../viewer/src/types.js'
import { buildTimeline } from '../../viewer/src/views/item/timeline.js'
import { FINDINGS, ownerDecides, seedWorkflow, stageAndApply, testPorts, WORKFLOW_3, testWorkflow } from '../helpers.js'

const check = (rule: string) => [{ rule, accepted: true, evidence: 'checked' }]
const textOf = (result: { content: { text?: string }[] }) => result.content[0]!.text ?? ''

/** WORKFLOW_3 with any changes to its steps. */
const workflowWith = (extra: (workflow: WorkflowDocument) => void = () => {}) => {
  const workflow = structuredClone(WORKFLOW_3)
  extra(workflow)
  return testWorkflow(workflow)
}

/** WORKFLOW_3 where step build "say what the pull request changes" has a Drillmaster gate. */
const drillmasterAt12 = () =>
  workflowWith((draft) => {
    draft.stages[0]!.steps[1]!.gate = 'drillmaster'
  })

async function project(dir: string, workflow: WorkflowDocument, script: Record<string, unknown[]> = {}) {
  const ports = testPorts(script)
  await seedWorkflow(ports, dir, workflow)
  const app = new Drillmaster(ports)
  const started = await app.callTool(dir, 'work_item_start', { key: '#1', title: 'the work item under test', description: 'CSV export' })
  const { agent_token: token, work_item_id: workItemId } = started.structuredContent as { agent_token: string; work_item_id: string }
  await app.hook(dir, 'PostToolUse', { session_id: 's1', tool_name: 'work_item_start', tool_response: started.content })
  const item = async () => (await app.state(dir)).workItems[workItemId]!
  const gate = (step: string, rules: string[], text = 'done') => app.callTool(dir, 'work_item_gate', { token, step, self_check_report: rules.flatMap(check), text })
  const changeWorkflow = async (ops: unknown[]) => {
    ports.reviewer.enqueue('retrospective', FINDINGS)
    await app.callTool(dir, 'workflow_retrospective', {})
    return (await stageAndApply(app, ports.reviewer, dir, [{ change: 'the change', ops }])).structuredContent as { workflow_version: string; note?: string }
  }
  const status = async () => (await app.callTool(dir, 'work_item_status', { token })).structuredContent as Record<string, unknown>
  /** Holds Drillmaster's gate reviews until `release` is called, so a test can act during one. */
  const holdGateReviews = () => {
    let release!: () => void
    const released = new Promise<void>((resolve) => (release = resolve))
    let started!: () => void
    const reviewStarted = new Promise<void>((resolve) => (started = resolve))
    const review = ports.reviewer.review.bind(ports.reviewer)
    ports.reviewer.review = async (request: ReviewRequest) => {
      if (request.kind === 'gate') {
        started()
        await released
      }
      return review(request)
    }
    return { reviewStarted, release }
  }
  return { app, ports, token, workItemId, item, gate, changeWorkflow, status, holdGateReviews }
}

const askedOwner = async (app: Drillmaster, dir: string) => pendingOwnerQuestions(await app.state(dir)).map((question) => question.question)

const emailStep = { name: 'send email to stakeholder', instruction: 'Email the stakeholders what is coming.', gate: 'self', report: [] }
const NEW_INSTRUCTION = 'Write the PR description, with a line on the risk. Follow {{rule pr described}}.'

describe('versions on every event', () => {
  it('stamps each event with the workflow and Drillmaster versions it was made under', async () => {
    const { app } = await project('/projects/versions', WORKFLOW_3)
    const started = (await app.events('/projects/versions')).find((event) => event.type === 'work_item_started')!
    expect(started).toMatchObject({ workflow_version: '3.0.0', drillmaster_version: VERSION })
  })
})

describe('the forced upgrade (round 33, D1 and D2)', () => {
  it('T1: moves an item with a rejected hand-in to the newest version at once, at the same step, and the gate judges with its text', async () => {
    const dir = '/projects/real-case'
    const { app, ports, gate, changeWorkflow, item, status } = await project(dir, drillmasterAt12(), { gate: [{ accepted: false, rule: 'pr described', why: 'The PR says nothing.' }] })
    await gate('build "run the tests"', ['test green'])
    expect((await gate('build "say what the pull request changes"', ['pr described'])).structuredContent).toMatchObject({ verdict: 'rejected', next: { stage: 'build', step: 'build "say what the pull request changes"' } })
    // Several versions come while the item waits at 1.2.
    const first = await changeWorkflow([{ op: 'add_step', stage: 'build', after: '0', step: emailStep }])
    expect(first).toMatchObject({ workflow_version: '4.0.0', note: expect.stringMatching(/moved to workflow 4\.0\.0, each on its step/) })
    expect(await item()).toMatchObject({ workflow_version: '4.0.0', stage: 1, step: 3 })
    await changeWorkflow([{ op: 'change_step', step: 'build "say what the pull request changes"', instruction: NEW_INSTRUCTION }])
    expect(await item()).toMatchObject({ workflow_version: '4.1.0', stage: 1, step: 3, pending_gate: null })
    const updates = (await app.events(dir)).filter((event) => event.type === 'work_item_updated')
    expect(updates.map((event) => [event.from_version, event.to_version])).toEqual([
      ['3.0.0', '4.0.0'],
      ['4.0.0', '4.1.0'],
    ])
    // Agent reads the upgrade notice of both versions at once (round 33, D5).
    expect((await status()).upgrade_notice).toMatchObject({ from_version: '3.0.0', to_version: '4.1.0' })
    ports.reviewer.enqueue('gate', { accepted: true, rule: null, why: 'The PR names the risk.' })
    expect((await gate('build "say what the pull request changes"', ['pr described'])).structuredContent).toMatchObject({ verdict: 'accepted', next: { stage: 'review', step: 'review "Owner approves"' } })
    const prompts = ports.reviewer.requests.filter((request) => request.kind === 'gate').map((request) => request.prompt)
    expect(prompts[1]).toContain(NEW_INSTRUCTION)
  })

  it('keeps the steps the item passed, and does not send it back for a step added behind it', async () => {
    const { gate, changeWorkflow, item, status } = await project('/projects/added', WORKFLOW_3)
    await gate('build "run the tests"', ['test green'])
    await changeWorkflow([{ op: 'add_step', stage: 'build', after: '0', step: emailStep }])
    expect(await item()).toMatchObject({ workflow_version: '4.0.0', stage: 1, step: 3 })
    expect(await status()).toMatchObject({ passed_steps: ['build "run the tests"'] })
  })

  it('moves a stopped item, and leaves a delivered one on its version', async () => {
    const dir = '/projects/stopped'
    const { app, token, changeWorkflow, item } = await project(dir, WORKFLOW_3)
    await app.callTool(dir, 'work_item_stop', { token, why: 'Owner needs me on other work' })
    await changeWorkflow([{ op: 'change_step', step: 'build "run the tests"', instruction: 'Run npm test twice. Follow {{rule test green}}.' }])
    expect(await item()).toMatchObject({ status: 'active', held_by: null, workflow_version: '3.1.0', stage: 1, step: 1 })
  })

  it('places an item whose own step the new version removes on the step after the last step it completed that both versions have, and keeps its passes', async () => {
    const { gate, changeWorkflow, item } = await project('/projects/removed', WORKFLOW_3)
    await gate('build "run the tests"', ['test green'])
    const passed = (await item()).passed_step_guids
    await changeWorkflow([{ op: 'remove_step', step: 'build "say what the pull request changes"' }])
    expect(await item()).toMatchObject({ workflow_version: '4.0.0', stage: 2, step: 1, passed_step_guids: passed })
  })

  it('refuses a staged change that names open_items or a step setting update, and nothing is stored', async () => {
    const dir = '/projects/removed-settings'
    const { app } = await project(dir, WORKFLOW_3)
    const before = (await app.events(dir)).length
    const withOpenItems = await app.callTool(dir, 'workflow_stage', { action: 'add', change: 'c', purpose: 'p', ops: [], open_items: 'redo' })
    expect(withOpenItems.isError).toBe(true)
    expect(textOf(withOpenItems)).toMatch(/`open_items` was removed in Drillmaster 0\.29\.0/)
    const withUpdate = await app.callTool(dir, 'workflow_stage', { action: 'add', change: 'c', purpose: 'p', ops: [{ op: 'add_step', stage: 'build', step: { ...emailStep, update: 'minor' } }] })
    expect(textOf(withUpdate)).toMatch(/`update` was removed in Drillmaster 0\.29\.0/)
    expect((await app.events(dir)).length).toBe(before)
  })
})

describe('an upgrade resets the active step (round 33, T3)', () => {
  it('withdraws a waiting Owner gate, also when the step did not change; a withdrawn hand-in is not a rejection', async () => {
    const dir = '/projects/withdraw-owner'
    const { app, token, gate, changeWorkflow, item, status } = await project(dir, WORKFLOW_3)
    await gate('build "run the tests"', ['test green'])
    await gate('build "say what the pull request changes"', ['pr described'])
    expect((await app.callTool(dir, 'work_item_gate', { token, step: 'review "Owner approves"', text: 'PR #7' })).structuredContent).toMatchObject({ verdict: 'pending', gate: 'owner' })
    await changeWorkflow([{ op: 'change_step', step: 'build "run the tests"', instruction: 'Run npm test twice. Follow {{rule test green}}.' }])
    const after = await item()
    expect(after).toMatchObject({ workflow_version: '3.1.0', stage: 2, step: 1, pending_gate: null, withdrawn: { kind: 'gate', why: 'update' } })
    expect(after.rejections).toBe(0)
    expect(await askedOwner(app, dir)).toEqual([])
    expect(await status()).toMatchObject({ withdrawn: { kind: 'gate', why: 'update' } })
    const update = (await app.events(dir)).find((event) => event.type === 'work_item_updated')!
    expect(update).toMatchObject({ withdrawn_gate: expect.anything() })
    // Agent hands it in again, and Owner decides it.
    await app.callTool(dir, 'work_item_gate', { token, step: 'review "Owner approves"', text: 'PR #7' })
    expect(await askedOwner(app, dir)).toEqual([expect.stringMatching(/step review "Owner approves"/)])
    await ownerDecides(app, dir, () => 'Approve')
    expect(await item()).toMatchObject({ status: 'active', gates_done: true })
  })

  it('withdraws a waiting skip', async () => {
    const dir = '/projects/withdraw-skip'
    const workflow = workflowWith((draft) => {
      draft.stages[0]!.steps[1]!.skippable = 'owner'
    })
    const { app, token, gate, changeWorkflow, item } = await project(dir, workflow)
    await gate('build "run the tests"', ['test green'])
    await app.callTool(dir, 'work_item_skip', { token, step: 'build "say what the pull request changes"', why: 'Owner writes the PR text' })
    expect(await item()).toMatchObject({ pending_skip: expect.objectContaining({ decided_by: 'owner' }) })
    await changeWorkflow([{ op: 'change_stage', stage: 'review', purpose: 'Owner accepts the change, with the PR open' }])
    expect(await item()).toMatchObject({ workflow_version: '3.1.0', stage: 1, step: 2, pending_skip: null, withdrawn: { kind: 'skip', why: 'update' } })
    expect(await askedOwner(app, dir)).toEqual([])
  })

  it('withdraws a Drillmaster hand-in when the new version comes during the review: the late verdict has no effect', async () => {
    const dir = '/projects/withdraw-during'
    const { app, ports, gate, changeWorkflow, item, holdGateReviews } = await project(dir, drillmasterAt12(), { gate: [{ accepted: true, rule: null, why: 'Fine.' }] })
    await gate('build "run the tests"', ['test green'])
    const { reviewStarted, release } = holdGateReviews()
    const judged = gate('build "say what the pull request changes"', ['pr described'])
    await reviewStarted
    await changeWorkflow([{ op: 'change_step', step: 'build "say what the pull request changes"', instruction: NEW_INSTRUCTION }])
    release()
    const answer = await judged
    expect(answer.structuredContent).toMatchObject({ verdict: 'superseded' })
    expect(textOf(answer)).toMatch(/moved to workflow 3\.1\.0 while Drillmaster was judging this gate/)
    expect(await item()).toMatchObject({ workflow_version: '3.1.0', stage: 1, step: 2, pending_gate: null, passed_step_guids: [WORKFLOW_3.stages[0]!.steps[0]!.guid] })
    expect((await app.events(dir)).filter((event) => event.type === 'gate_verdict' && event.by === 'drillmaster')).toEqual([])
    expect(ports.reviewer.requests.filter((request) => request.kind === 'gate')).toHaveLength(1)
  })

  it('withdraws a Drillmaster hand-in made before the new version, though the step did not change', async () => {
    const dir = '/projects/withdraw-before'
    const { gate, changeWorkflow, item, holdGateReviews } = await project(dir, drillmasterAt12(), { gate: [{ accepted: true, rule: null, why: 'Fine.' }] })
    await gate('build "run the tests"', ['test green'])
    const { reviewStarted, release } = holdGateReviews()
    const judged = gate('build "say what the pull request changes"', ['pr described'])
    await reviewStarted
    await changeWorkflow([{ op: 'change_stage', stage: 'review', purpose: 'Owner accepts the change, with the PR open' }])
    release()
    expect((await judged).structuredContent).toMatchObject({ verdict: 'superseded' })
    expect(await item()).toMatchObject({ workflow_version: '3.1.0', stage: 1, step: 2, withdrawn: { kind: 'gate', why: 'update' } })
  })

  it('gives no effect to an old verdict when Agent hands the same step in again during the review', async () => {
    const dir = '/projects/again-during'
    const { app, gate, item, holdGateReviews, ports } = await project(dir, drillmasterAt12(), { gate: [{ accepted: false, rule: 'pr described', why: 'The first PR text says nothing.' }] })
    await gate('build "run the tests"', ['test green'])
    const { reviewStarted, release } = holdGateReviews()
    const first = gate('build "say what the pull request changes"', ['pr described'], 'first text')
    await reviewStarted
    // The same step handed in again while the first review runs: the item then waits for the second.
    const state = await app.state(dir)
    const firstSubmission = state.workItems[(await item()).work_item_id]!.pending_gate!.event
    ports.reviewer.enqueue('gate', { accepted: true, rule: null, why: 'The second PR text is fine.' })
    const events = await app.events(dir)
    const submitted = events.find((event) => event.id === firstSubmission)!
    await ports.store.append(folderKey(dir), { ...submitted, id: 'second_hand_in', at: new Date(Date.parse(submitted.at) + 1000).toISOString(), text: 'second text' } as never)
    release()
    expect((await first).structuredContent).toMatchObject({ verdict: 'superseded' })
    expect((await item()).pending_gate).toMatchObject({ event: 'second_hand_in' })
  })
})

describe('an upgrade on the pages (round 33, D17, T13)', () => {
  it('shows a step the new version added before the item as not done, and the upgrade in the timeline', async () => {
    const dir = '/projects/upgrade-pages'
    const { app, workItemId, gate, changeWorkflow } = await project(dir, WORKFLOW_3)
    await gate('build "run the tests"', ['test green'])
    await gate('build "say what the pull request changes"', ['pr described'])
    const { workflow_version: version } = await changeWorkflow([{ op: 'add_step', stage: 'build', after: '0', step: emailStep }])
    const events = await app.events(dir)
    const page = workItemPageView(events, workItemId)!
    expect(page.workflow_version).toBe(version)
    const added = page.stages[0]!.steps[0]!
    expect([added.name, added.status, added.happened.not_done]).toEqual(['send email to stakeholder', 'skipped', `added in ${version}`])
    expect(page.stages[0]!.steps.slice(1).map((step) => [step.status, step.happened.not_done])).toEqual([
      ['passed', null],
      ['passed', null],
    ])
    const itemEvents = workItemView(events, workItemId)!.timeline as unknown as WorkItemTimelineEvent[]
    const upgrade = buildTimeline(itemEvents).entries.find((entry) => entry.type === 'work_item_updated')!
    expect(upgrade).toMatchObject({ badge: 'upgraded', category: 'lifecycle', summary: `Moved to workflow v${version} from v3.0.0, at step review "Owner approves"` })
  })
})
