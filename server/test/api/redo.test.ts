import { describe, expect, it } from 'vitest'
import { Drillmaster } from '../../src/app.js'
import { lastMoveOf } from '../../src/core/closing.js'
import { resolveRef } from '../../src/core/refs.js'
import { GATE_REVIEW_KIND, SKIP_REVIEW_KIND } from '../../src/core/review.js'
import { measureDeliveredItems } from '../../src/core/measures.js'
import { WORKFLOW_OP_REFERENCE } from '../../src/core/retro.js'
import { buildMeasuresPrompt } from '../../src/core/measuresPrompt.js'
import { partsOfReplies, tokensByItem } from '../../src/core/tokenBooking.js'
import { zeroTokens, type UsageBucket } from '../../src/core/tokens.js'
import { workItemPageView } from '../../src/core/workItemPage.js'
import { workingTimeOf } from '../../src/core/workingTime.js'
import type { ReviewRequest } from '../../src/ports.js'
import { type WorkflowDocument } from '../../src/core/workflow.js'
import { EMPTY_POST_MORTEM, OBJECTIVE, seedWorkflow, testPorts, testWorkflow } from '../helpers.js'

/** Round 33, D8 to D14: the redo queue (T7), a gate that rejects with a redo (T8), leaving the queue (T9), a step text that requires a redo (T10). */

const WORKFLOW: WorkflowDocument = testWorkflow({
  version: '3.0.0',
  objective: { text: OBJECTIVE.text, measures: ['owner_friction_per_item'] },
  stages: [
    {
      n: 1,
      name: 'build',
      purpose: 'the change works and is described',
      steps: [
        { n: 1, name: 'run the tests', instruction: 'Run npm test and fix what is red. Follow {{rule test green}}.', gate: 'self', report: ['test result'] },
        { n: 2, name: 'say what the pull request changes', instruction: 'Write the PR description. Follow {{rule pr described}}.', gate: 'drillmaster', report: ['what the PR changes'] },
        { n: 3, name: 'update the docs', instruction: 'Update the docs.', gate: 'self', report: [], if: 'docs' },
      ],
    },
    {
      n: 2,
      name: 'review',
      purpose: 'Owner accepts the change',
      steps: [
        { n: 1, name: 'Owner approves', instruction: 'Ask Owner to review the PR. If Owner asks for a change, redo step build "run the tests". Follow {{rule pr described}}.', gate: 'owner', report: ['PR link'] },
        { n: 2, name: 'Owner signs off the docs', instruction: 'Ask Owner to read the docs.', gate: 'owner', report: [] },
        { n: 3, name: 'merge', instruction: 'Merge the PR.', gate: 'self', report: [] },
      ],
    },
  ],
  policies: [
    { name: 'test', rules: [{ name: 'green', rule: 'the tests run green before a PR', verified_by: 'the test output' }] },
    { name: 'pr', rules: [{ name: 'described', rule: 'the PR says what it changes', verified_by: 'reading the PR description' }] },
  ],
  labels: [{ name: 'docs', description: 'the change touches the docs' }],
  inputs: [],
  experiments: [],
})

const guid = (step: string) => resolveRef(WORKFLOW, step, { impliedKind: 'step' }).guid!
const RULES: Record<string, string[]> = { 'build "run the tests"': ['test green'], 'build "say what the pull request changes"': ['pr described'] }
const check = (rule: string) => ({ rule, accepted: true, evidence: 'checked' })
const textOf = (result: { content: { text?: string }[] }) => result.content[0]!.text ?? ''
const ROUTE = ['build "run the tests"', 'build "say what the pull request changes"', 'build "update the docs"', 'review "Owner approves"', 'review "Owner signs off the docs"', 'review merge'] as const

async function project(dir: string, startArgs: Record<string, unknown> = {}) {
  const ports = testPorts()
  await seedWorkflow(ports, dir, WORKFLOW)
  const app = new Drillmaster(ports)
  const started = await app.callTool(dir, 'work_item_start', { key: '#1', title: 'the work item under test', description: 'CSV export', labels: { docs: true }, ...startArgs })
  if (started.isError) throw new Error(textOf(started))
  const { agent_token: token, work_item_id: id } = started.structuredContent as { agent_token: string; work_item_id: string }
  await app.hook(dir, 'PostToolUse', { session_id: 's1', tool_name: 'work_item_start', tool_response: started.content })
  const call = (tool: string, args: Record<string, unknown> = {}) => app.callTool(dir, tool, { token, ...args })
  /** A hand-in with one passing self check per rule, or none at an Owner gate. */
  const gate = (step: string, rules = RULES[step] ?? [], extra: Record<string, unknown> = {}) => call('work_item_gate', { step, text: `did ${step}`, self_check_report: rules.map(check), ...extra })
  const redo = (args: Record<string, unknown>) => call('work_item_redo', { why: 'Owner asked for a change', ...args })
  const skip = (step: string, why = 'not needed any more') => call('work_item_skip', { step, why })
  const status = async () => (await call('work_item_status')).structuredContent as Record<string, any>
  const item = async () => (await app.state(dir)).workItems[id]!
  const events = () => app.events(dir)
  const ownerSays = (prompt: string) => app.hook(dir, 'UserPromptSubmit', { session_id: 's1', prompt })
  const ownerGateKey = (step: string) => `owner_gate ${id} ${step}`
  const dmAnswers = (...answers: unknown[]) => ports.reviewer.enqueue(GATE_REVIEW_KIND, ...answers)
  /** Passes the step the item is at, as its gate asks: Drillmaster accepts, Owner says yes. */
  const pass = async (step: string) => {
    if (step === 'build "say what the pull request changes"') dmAnswers({ accepted: true, why: 'The PR says what it changes.', rule: null })
    const handedIn = await gate(step)
    if (handedIn.isError) throw new Error(`${step}: ${textOf(handedIn)}`)
    if (step === 'review "Owner approves"' || step === 'review "Owner signs off the docs"') {
      await ownerSays(`decide ${ownerGateKey(step)}: accepted`)
      await status()
    }
  }
  /** Moves the item on until its own step is `to` ("done": ready to deliver). */
  const passUntil = async (to: (typeof ROUTE)[number] | 'done') => {
    for (const step of ROUTE) {
      if (step === to) return
      await pass(step)
    }
  }
  return { app, ports, token, id, call, gate, redo, skip, status, item, events, ownerSays, ownerGateKey, dmAnswers, pass, passUntil }
}

describe('work_item_redo (round 33, D8, D9, D12, T7)', () => {
  it('queues earlier steps in the order of the workflow: the item does the head now, and its own stage and step do not change', async () => {
    const dir = '/projects/redo-order'
    const { redo, gate, status, item, passUntil, dmAnswers } = await project(dir)
    await passUntil('review merge')
    const queued = await redo({ steps: ['build "say what the pull request changes"', 'build "run the tests"'] })
    expect(queued.isError).toBeFalsy()
    expect(queued.structuredContent).toMatchObject({ queued: ['build "run the tests"', 'build "say what the pull request changes"'], redo_queue: ['build "run the tests"', 'build "say what the pull request changes"'], working_step: 'build "run the tests"', stage: 'review', step: 'review merge' })
    const text = textOf(queued)
    // The redone step in full, then the next, then the own step.
    expect(text).toContain('## Work step run the tests (redo)')
    expect(text.indexOf('## Work step build "run the tests"')).toBeLessThan(text.indexOf('**Next in the redo queue:** step build "say what the pull request changes"'))
    expect(text.indexOf('**Next in the redo queue:**')).toBeLessThan(text.indexOf('back to its own step review merge'))
    expect(await status()).toMatchObject({ stage: 'review', step: 'review merge', working_step: 'build "run the tests"', redo_queue: [{ step: 'build "run the tests"', gate: 'self', by: 'agent', now: true }, { step: 'build "say what the pull request changes"', gate: 'drillmaster', by: 'agent' }] })
    // The head first: a hand-in of the next queued step is refused.
    expect(textOf(await gate('build "say what the pull request changes"'))).toMatch(/redoes step build "run the tests" now/)
    expect((await gate('build "run the tests"')).structuredContent).toMatchObject({ verdict: 'accepted', redo: true })
    expect(await item()).toMatchObject({ stage: 2, step: 3, redo_head: guid('build "say what the pull request changes"') })
    // A rejected redo stays at its step.
    dmAnswers({ accepted: false, why: 'The PR text is stale.', rule: 'pr described' })
    expect((await gate('build "say what the pull request changes"')).structuredContent).toMatchObject({ verdict: 'rejected', redo: true })
    expect(await item()).toMatchObject({ stage: 2, step: 3, redo_head: guid('build "say what the pull request changes"'), rejections: 1 })
    dmAnswers({ accepted: true, why: 'Fine now.', rule: null })
    const done = await gate('build "say what the pull request changes"')
    expect(done.structuredContent).toMatchObject({ verdict: 'accepted', redo: true })
    expect(textOf(done)).toContain('## Work step merge')
    const after = await item()
    expect(after).toMatchObject({ stage: 2, step: 3, redo: [], redo_head: null })
    // Each step once in the passed list; the item redid both.
    expect(after.passed_step_guids.filter((passed) => passed === guid('build "run the tests"'))).toHaveLength(1)
    expect(after.redone.map((redone) => redone.step_guid)).toEqual([guid('build "run the tests"'), guid('build "say what the pull request changes"')])
    expect((await gate('review merge')).structuredContent).toMatchObject({ verdict: 'accepted', done: true })
  })

  it('refuses a step that is not before the own step, a step that does not exist, and a redo with nothing to queue', async () => {
    const dir = '/projects/redo-refusals'
    const { redo, passUntil, events } = await project(dir)
    await passUntil('build "update the docs"')
    expect(textOf(await redo({ steps: ['build "update the docs"'] }))).toMatch(/Step build "update the docs" is not before step build "update the docs"/)
    expect(textOf(await redo({ steps: ['review "Owner approves"'] }))).toMatch(/Step review "Owner approves" is not before step build "update the docs"/)
    expect(textOf(await redo({ steps: ['build gone'] }))).toMatch(/no step build gone/)
    expect(textOf(await redo({ steps: ['stage review'] }))).toMatch(/Stage review has no step before step build "update the docs"/)
    expect((await redo({ steps: ['build "run the tests"'], why: '' })).isError).toBe(true)
    expect((await events()).filter((event) => event.type === 'redo_queued')).toEqual([])
    // A stage is its steps before the own step; a step in the queue is not queued two times.
    expect((await redo({ steps: ['stage build'] })).structuredContent).toMatchObject({ queued: ['build "run the tests"', 'build "say what the pull request changes"'] })
    expect(textOf(await redo({ steps: ['build "run the tests"'] }))).toMatch(/Nothing is put in the redo queue: step build "run the tests": it is in the redo queue already/)
  })

  it('refuses the hand-in, the skip and the delivery of the own step while the queue has steps', async () => {
    const dir = '/projects/redo-own-step'
    const { redo, gate, skip, call, passUntil } = await project(dir)
    await passUntil('review merge')
    await redo({ steps: ['build "run the tests"'] })
    expect(textOf(await gate('review merge'))).toMatch(/can't hand in the gate of its own step review merge while its redo queue has steps/)
    expect(textOf(await skip('review merge'))).toMatch(/can't skip its own step review merge while its redo queue has steps/)
    await gate('build "run the tests"')
    await gate('review merge')
    // An item ready to deliver can get a redo too, and is not delivered while it has one.
    await redo({ steps: ['build "run the tests"'] })
    expect(textOf(await call('work_item_deliver', { post_mortem: EMPTY_POST_MORTEM }))).toMatch(/can't be delivered while its redo queue has steps/)
    expect((await gate('build "run the tests"')).structuredContent).toMatchObject({ verdict: 'accepted', redo: true, done: true })
    expect((await call('work_item_deliver', { post_mortem: EMPTY_POST_MORTEM })).structuredContent).toMatchObject({ delivered: expect.any(String) })
  })

  it('withdraws a waiting hand-in of the own step: not a rejection', async () => {
    const dir = '/projects/redo-withdraws'
    const { redo, gate, status, item, passUntil } = await project(dir)
    await passUntil('review "Owner approves"')
    expect((await gate('review "Owner approves"')).structuredContent).toMatchObject({ verdict: 'pending', gate: 'owner' })
    const queued = await redo({ steps: ['build "run the tests"'] })
    expect(queued.structuredContent).toMatchObject({ withdrawn: { kind: 'gate', stage: 'review', step: 'review "Owner approves"' } })
    expect(textOf(queued)).toMatch(/hand-in of step review "Owner approves" is withdrawn \(not rejected\)/)
    expect(await item()).toMatchObject({ pending_gate: null, rejections: 0, withdrawn: { kind: 'gate', why: 'redo' } })
    expect((await status()).waiting_for_owner).toBeUndefined()
  })

  it('asks Owner again at a redone Owner gate: the old yes does not count, and words after the redo was queued do', async () => {
    const dir = '/projects/redo-owner-again'
    const { redo, gate, status, item, ownerSays, ownerGateKey, passUntil } = await project(dir)
    await passUntil('review merge')
    // Owner says yes to 2.1 again before the redo: it is no yes for the redo.
    await ownerSays(`decide ${ownerGateKey('review "Owner approves"')}: accepted`)
    await redo({ steps: ['review "Owner approves"'] })
    expect((await gate('review "Owner approves"')).structuredContent).toMatchObject({ verdict: 'pending', gate: 'owner', redo: true })
    await status()
    expect(await item()).toMatchObject({ redo_head: guid('review "Owner approves"'), pending_gate: { redo: true } })
    // Words said now count.
    await ownerSays(`decide ${ownerGateKey('review "Owner approves"')}: accepted`)
    await status()
    expect(await item()).toMatchObject({ stage: 2, step: 3, redo: [], pending_gate: null })
  })

  it("counts Owner's words said between the redo_queued and the first trace at the step", async () => {
    const dir = '/projects/redo-owner-early-words'
    const { app, redo, gate, item, ownerGateKey, passUntil, events } = await project(dir)
    await passUntil('review merge')
    await redo({ steps: ['review "Owner approves"'] })
    // Owner speaks in another session before any trace of the redo: the window opened at redo_queued.
    await app.hook(dir, 'PostToolUse', { session_id: 's2', tool_name: 'mcp__drillmaster__work_item_resume', tool_input: {}, tool_response: { work_item_id: (await item()).work_item_id } })
    await app.hook(dir, 'UserPromptSubmit', { session_id: 's2', prompt: `decide ${ownerGateKey('review "Owner approves"')}: accepted` })
    const redoAt = (await events()).findIndex((event) => event.type === 'redo_queued')
    expect((await events()).slice(redoAt + 1).filter((event) => event.type === 'work_trace' && event.session_id === 's1')).toEqual([])
    expect((await gate('review "Owner approves"')).structuredContent).toMatchObject({ verdict: 'accepted', by: 'owner', via: 'chat' })
    expect(await item()).toMatchObject({ redo: [], pending_gate: null })
  })

  it('a yes for one queued step does not count for a different queued step', async () => {
    const dir = '/projects/redo-owner-other-step'
    const { redo, gate, status, item, ownerSays, ownerGateKey, passUntil } = await project(dir)
    await passUntil('review merge')
    await redo({ steps: ['review "Owner approves"', 'review "Owner signs off the docs"'] })
    // A yes for 2.2 while 2.1 is the head.
    await ownerSays(`decide ${ownerGateKey('review "Owner signs off the docs"')}: accepted`)
    await gate('review "Owner approves"')
    await ownerSays(`decide ${ownerGateKey('review "Owner approves"')}: accepted`)
    await status()
    expect(await item()).toMatchObject({ redo_head: guid('review "Owner signs off the docs"') })
    await gate('review "Owner signs off the docs"')
    await status()
    expect(await item()).toMatchObject({ redo_head: guid('review "Owner signs off the docs"'), pending_gate: { step_guid: guid('review "Owner signs off the docs"'), gate: 'owner' } })
  })

  it('a gate that is lower or equal needs no words; a higher one is refused without Owner, and allowed with Owner (redo_gate)', async () => {
    const dir = '/projects/redo-gate-override'
    const { id, redo, gate, item, ownerSays, events, passUntil } = await project(dir)
    await passUntil('review merge')
    // Lower: the Owner gate of 2.1 as a self gate.
    expect((await redo({ steps: ['review "Owner approves"'], gate: 1 })).structuredContent).toMatchObject({ gate: 'self' })
    expect((await gate('review "Owner approves"', ['pr described'])).structuredContent).toMatchObject({ verdict: 'accepted', by: 'agent', redo: true })
    // Equal.
    expect((await redo({ steps: ['build "say what the pull request changes"'], gate: 2 })).structuredContent).toMatchObject({ gate: 'drillmaster' })
    expect((await item()).redo).toEqual([expect.objectContaining({ step_guid: guid('build "say what the pull request changes"'), gate: 'drillmaster' })])
    // Higher: refused, and nothing is stored.
    const before = (await events()).filter((event) => event.type === 'redo_queued').length
    const refused = await redo({ steps: ['build "run the tests"'], gate: 3 })
    expect(refused.isError).toBe(true)
    expect(textOf(refused)).toMatch(/only Owner's words make a gate higher/)
    expect((await events()).filter((event) => event.type === 'redo_queued')).toHaveLength(before)
    // Owner asks for it: Drillmaster reads the words, and the redo is stored with them.
    const lastMove = lastMoveOf(await events(), id)!
    await ownerSays(`decide redo_gate ${id} build "run the tests" owner ${lastMove}: accepted`)
    const allowed = await redo({ steps: ['build "run the tests"'], gate: 3 })
    expect(allowed.isError).toBeFalsy()
    expect(allowed.structuredContent).toMatchObject({ queued: ['build "run the tests"'], gate: 'owner', decided_in_chat: [expect.stringMatching(/Owner allowed the redo of step build "run the tests"/)] })
    expect((await events()).findLast((event) => event.type === 'redo_queued')).toMatchObject({ gate: 'owner', owner_words: expect.any(String) })
  })

  it('does not queue a step whose `if` is false, and takes a queued step whose `if` turns false out of the queue, also one that is not the head', async () => {
    const dir = '/projects/redo-if-false'
    const { redo, gate, status, item, events, passUntil } = await project(dir)
    await passUntil('review merge')
    await redo({ steps: ['build "run the tests"', 'build "update the docs"'] })
    // The labels sent with the head's hand-in make 1.3 not apply: it leaves the queue by its condition.
    expect((await gate('build "run the tests"', RULES['build "run the tests"'], { labels: { docs: false } })).structuredContent).toMatchObject({ verdict: 'accepted', redo: true })
    await status()
    expect(await item()).toMatchObject({ redo: [], redo_head: null, stage: 2, step: 3 })
    expect((await events()).findLast((event) => event.type === 'step_skip_decided')).toMatchObject({ by: 'condition', redo: true, step_guid: guid('build "update the docs"') })
    const notQueued = await redo({ steps: ['build "run the tests"', 'build "update the docs"'] })
    expect(notQueued.structuredContent).toMatchObject({ queued: ['build "run the tests"'], not_queued: [{ step: 'build "update the docs"', why: expect.stringMatching(/applies only when docs/) }] })
  })

  it("moves the item on when the `if` of its own step turns false while the queue has steps; the queue stays", async () => {
    const dir = '/projects/redo-own-if-false'
    const { redo, call, item, passUntil } = await project(dir)
    await passUntil('build "update the docs"')
    await redo({ steps: ['build "run the tests"'] })
    const skipped = await call('work_item_skip', { step: 'build "update the docs"', why: 'no docs', labels: { docs: false } })
    expect(skipped.structuredContent).toMatchObject({ no_longer_applies: expect.any(String) })
    expect(await item()).toMatchObject({ stage: 2, step: 1, redo_head: guid('build "run the tests"') })
  })

  it('checks the stages of the session with the own step', async () => {
    const dir = '/projects/redo-session-stages'
    const { redo, passUntil, status } = await project(dir, { target_stage: 'build' })
    await passUntil('review "Owner approves"')
    expect((await status()).stage).toBe('review')
    expect(textOf(await redo({ steps: ['build "run the tests"'] }))).toMatch(/Step review "Owner approves" is in a stage this session doesn't work on/)
  })

  it('books the time of the redo on the own step, and the trace of a redo on the redone step', async () => {
    const dir = '/projects/redo-time'
    const { app, id, redo, gate, item, events, passUntil } = await project(dir)
    await passUntil('review merge')
    await redo({ steps: ['build "run the tests"'] })
    await app.hook(dir, 'PostToolUse', { session_id: 's1', tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_response: 'ok' })
    expect((await events()).findLast((event) => event.type === 'work_trace')).toMatchObject({ stage: 1, step: 1, step_guid: guid('build "run the tests"') })
    const redoPosition = (await item()).positions.at(-1)!
    expect(redoPosition).toMatchObject({ stage: 1, step: 1, step_guid: guid('build "run the tests"'), for_step: guid('review merge') })
    await gate('build "run the tests"')
    const time = workingTimeOf(await events(), id)
    const redoSpan = (await item()).positions.filter((position) => position.for_step)
    expect(redoSpan.length).toBeGreaterThan(0)
    // The time of 1.1 is only that of its first pass; the redo went to 2.3.
    const firstPass = Date.parse((await item()).positions[1]!.at) - Date.parse((await item()).positions[0]!.at)
    expect(time.bySteps.get(guid('build "run the tests"'))).toBe(Math.floor(firstPass / 1000))
    expect(time.lastStep).toBe(guid('review merge'))
  })
})

describe('a gate rejects with a redo (round 33, D11, T8)', () => {
  it('a Drillmaster gate rejects with a redo of earlier steps: they are queued, it counts as a rejection, and the item stays at the judged step', async () => {
    const dir = '/projects/gate-redo-drillmaster'
    const { gate, item, dmAnswers, events, passUntil } = await project(dir)
    await passUntil('build "say what the pull request changes"')
    dmAnswers({ accepted: false, why: 'The tests did not run on the new code.', rule: 'pr described', redo: ['build "run the tests"'] })
    const rejected = await gate('build "say what the pull request changes"')
    expect(rejected.structuredContent).toMatchObject({ verdict: 'rejected', redo_queued: ['build "run the tests"'] })
    expect(textOf(rejected)).toContain('## Work step run the tests (redo)')
    expect(await item()).toMatchObject({ stage: 1, step: 2, rejections: 1, redo_head: guid('build "run the tests"'), redo: [expect.objectContaining({ by: 'drillmaster' })] })
    const verdict = (await events()).findLast((event) => event.type === 'gate_verdict')
    expect(verdict).toMatchObject({ accepted: false, redo_steps: [{ stage: 1, step: 1, step_guid: guid('build "run the tests"') }] })
    // The gate verdict is the queueing event.
    expect((await item()).redo[0]!.event).toBe(verdict!.id)
    await gate('build "run the tests"')
    expect(await item()).toMatchObject({ stage: 1, step: 2, redo: [] })
    dmAnswers({ accepted: true, why: 'Fine now.', rule: null })
    expect((await gate('build "say what the pull request changes"')).structuredContent).toMatchObject({ verdict: 'accepted', next: { stage: 'build', step: 'build "update the docs"' } })
  })

  it('refuses a gate answer whose redo names a step that is not before the judged step', async () => {
    const dir = '/projects/gate-redo-not-before'
    const { gate, item, dmAnswers, passUntil } = await project(dir)
    await passUntil('build "say what the pull request changes"')
    dmAnswers({ accepted: false, why: 'Do the docs.', rule: 'pr described', redo: ['build "update the docs"'] })
    const answer = await gate('build "say what the pull request changes"')
    expect(answer.structuredContent).toMatchObject({ verdict: 'pending' })
    expect(textOf(answer)).toMatch(/not before the judged step build "say what the pull request changes"/)
    expect(await item()).toMatchObject({ redo: [], pending_gate: { review_failed: expect.stringMatching(/not before/) } })
  })

  it("Owner's words at an Owner gate name earlier steps: a gate redo that counts as Owner's", async () => {
    const dir = '/projects/gate-redo-owner'
    const { gate, status, item, ownerSays, ownerGateKey, events, passUntil } = await project(dir)
    await passUntil('review "Owner approves"')
    await gate('review "Owner approves"')
    await ownerSays(`decide ${ownerGateKey('review "Owner approves"')}: rejected redo=build "run the tests",review merge`)
    await status()
    expect(await item()).toMatchObject({ stage: 2, step: 1, rejections: 1, redo_head: guid('build "run the tests"'), redo: [expect.objectContaining({ step_guid: guid('build "run the tests"'), by: 'owner' })] })
    // Only the earlier step: merge is not before Owner's approval.
    expect((await events()).findLast((event) => event.type === 'gate_verdict')).toMatchObject({ by: 'owner', accepted: false, redo_steps: [{ step_guid: guid('build "run the tests"') }] })
  })

  it('a redo-reject at the head makes the first new step the head; the old head stays in the queue', async () => {
    const dir = '/projects/gate-redo-at-head'
    const { redo, gate, item, dmAnswers, passUntil } = await project(dir)
    await passUntil('review merge')
    await redo({ steps: ['build "say what the pull request changes"'] })
    dmAnswers({ accepted: false, why: 'The tests are old.', rule: 'pr described', redo: ['build "run the tests"'] })
    expect((await gate('build "say what the pull request changes"')).structuredContent).toMatchObject({ verdict: 'rejected', redo: true, redo_queued: ['build "run the tests"'] })
    expect(await item()).toMatchObject({ redo_head: guid('build "run the tests"'), redo: [expect.objectContaining({ step_guid: guid('build "run the tests"') }), expect.objectContaining({ step_guid: guid('build "say what the pull request changes"') })] })
    await gate('build "run the tests"')
    expect(await item()).toMatchObject({ redo_head: guid('build "say what the pull request changes"') })
  })
})

describe('leaving the redo queue (round 33, D13, T9)', () => {
  it('Agent takes out a step it queued at once, also one that is not the head', async () => {
    const dir = '/projects/redo-leave-agent'
    const { redo, skip, item, events, passUntil } = await project(dir)
    await passUntil('review merge')
    await redo({ steps: ['build "run the tests"', 'build "say what the pull request changes"'] })
    const out = await skip('build "say what the pull request changes"', 'the PR text did not change')
    expect(out.structuredContent).toMatchObject({ skip: 'accepted', by: 'agent', redo: true, stage: 'build', step: 'build "say what the pull request changes"' })
    expect(textOf(out)).toContain('## Work step run the tests (redo)')
    expect(await item()).toMatchObject({ redo_head: guid('build "run the tests"'), redo: [expect.objectContaining({ step_guid: guid('build "run the tests"') })] })
    expect((await events()).findLast((event) => event.type === 'step_skip_decided')).toMatchObject({ by: 'agent', redo: true, why: 'the PR text did not change' })
    await skip('build "run the tests"')
    expect(await item()).toMatchObject({ redo: [], redo_head: null, stage: 2, step: 3 })
  })

  it('Drillmaster judges the skip of a step a gate queued', async () => {
    const dir = '/projects/redo-leave-drillmaster'
    const { ports, gate, skip, item, dmAnswers, passUntil } = await project(dir)
    await passUntil('build "say what the pull request changes"')
    dmAnswers({ accepted: false, why: 'Run the tests again.', rule: 'pr described', redo: ['build "run the tests"'] })
    await gate('build "say what the pull request changes"')
    ports.reviewer.enqueue(SKIP_REVIEW_KIND, { accepted: false, why: 'The tests must run again.' })
    expect((await skip('build "run the tests"')).structuredContent).toMatchObject({ skip: 'rejected', by: 'drillmaster', redo: true })
    expect(await item()).toMatchObject({ redo_head: guid('build "run the tests"'), pending_skip: null })
    expect(ports.reviewer.requests.at(-1)!.prompt).toMatch(/A gate asked this work item to do an earlier step again/)
    ports.reviewer.enqueue(SKIP_REVIEW_KIND, { accepted: true, why: 'The code did not change.' })
    expect((await skip('build "run the tests"')).structuredContent).toMatchObject({ skip: 'accepted', by: 'drillmaster', redo: true })
    expect(await item()).toMatchObject({ redo: [], stage: 1, step: 2 })
  })

  it("Owner's words take a step a gate queued out (redo_remove), with no judgement", async () => {
    const dir = '/projects/redo-leave-owner'
    const { id, ports, gate, skip, item, ownerSays, dmAnswers, passUntil } = await project(dir)
    await passUntil('build "say what the pull request changes"')
    dmAnswers({ accepted: false, why: 'Run the tests again.', rule: 'pr described', redo: ['build "run the tests"'] })
    await gate('build "say what the pull request changes"')
    const queuedBy = (await item()).redo[0]!.event
    await ownerSays(`decide redo_remove ${id} build "run the tests" ${queuedBy}: accepted`)
    const before = ports.reviewer.requests.filter((request) => request.kind === SKIP_REVIEW_KIND).length
    const out = await skip('build "run the tests"', 'Owner says the tests ran')
    expect(out.structuredContent).toMatchObject({ skip: 'accepted', by: 'owner', redo: true })
    expect(ports.reviewer.requests.filter((request) => request.kind === SKIP_REVIEW_KIND)).toHaveLength(before)
    expect(await item()).toMatchObject({ redo: [], stage: 1, step: 2 })
  })
})

describe('a step text requires a redo (round 33, D14, T10)', () => {
  it('shows the work_item_redo call with a step whose text mentions a redo', async () => {
    const dir = '/projects/redo-text-call'
    const { gate, passUntil } = await project(dir)
    await passUntil('build "update the docs"')
    const toOwnerGate = await gate('build "update the docs"')
    expect(textOf(toOwnerGate)).toContain('## Work step Owner approves')
    expect(textOf(toOwnerGate)).toContain('work_item_redo')
  })

  it("lists the steps redone since the item last got to the step in the gate's prompt, and takes a missing_redo rejection without a rule", async () => {
    const dir = '/projects/redo-text-prompt'
    const { ports, redo, gate, item, dmAnswers, events, passUntil } = await project(dir)
    await passUntil('review merge')
    await redo({ steps: ['build "run the tests"', 'build "say what the pull request changes"'] })
    await gate('build "run the tests"')
    dmAnswers({ accepted: false, why: 'The text asks to redo 1.1 after a change, and it was not.', rule: null, missing_redo: ['build "run the tests"'] })
    const rejected = await gate('build "say what the pull request changes"')
    const prompt = ports.reviewer.requests.findLast((request) => request.kind === GATE_REVIEW_KIND)!.prompt
    expect(prompt).toMatch(/Steps the work item redid since it last got to this step:\n- build "run the tests"/)
    expect(prompt).toMatch(/missing_redo/)
    expect(rejected.structuredContent).toMatchObject({ verdict: 'rejected', missing_redo: ['build "run the tests"'] })
    expect(textOf(rejected)).toMatch(/required a redo of step build "run the tests"/)
    expect((await events()).findLast((event) => event.type === 'gate_verdict')).toMatchObject({ accepted: false, rule: null, missing_redo: ['build "run the tests"'] })
    expect(await item()).toMatchObject({ redo_head: guid('build "say what the pull request changes"'), rejections: 1 })
  })

  it('shows Owner the steps redone at an Owner gate', async () => {
    const dir = '/projects/redo-text-owner'
    const { app, redo, gate, passUntil } = await project(dir)
    await passUntil('review merge')
    await redo({ steps: ['build "run the tests"', 'review "Owner approves"'] })
    await gate('build "run the tests"')
    await gate('review "Owner approves"')
    const { pendingOwnerQuestions } = await import('../../src/core/questions.js')
    const question = pendingOwnerQuestions(await app.state(dir)).find((candidate) => candidate.kind === 'owner_gate')!
    expect(question.decides_on).toMatch(/## Steps redone since the work item got to this step\n- build "run the tests"/)
  })
})

describe('measures, log and pages of a redo (round 33, D16, D17, T13)', () => {
  const REVIEW_USAGE: UsageBucket = { model: 'claude-opus-5-5', speed: 'standard', ...zeroTokens(), input: 1000, output: 200, replies: 1 }

  it('counts all redo work on the own step that called it, with a part per redone step: time, cost, hand-ins and rejections', async () => {
    const dir = '/projects/redo-measures'
    const { app, ports, id, call, redo, gate, item, events, status, passUntil, dmAnswers } = await project(dir)
    // Drillmaster's reviews cost tokens here, so the redo's cost shows.
    const review = ports.reviewer.review.bind(ports.reviewer)
    ports.reviewer.review = async (request: ReviewRequest) => ({ ...(await review(request)), usage: [REVIEW_USAGE] })
    await passUntil('review merge')
    await redo({ steps: ['build "say what the pull request changes"'] })

    // While the queue has steps: the item page's band, work_item_status, work_item_find and the session's brief show it.
    expect(workItemPageView(await events(), id)!.redo).toEqual({ left: [{ step: 'build "say what the pull request changes"', name: 'say what the pull request changes', by: 'agent', why: 'Owner asked for a change', gate: 'drillmaster', now: true }], done: [] })
    expect(await status()).toMatchObject({ workflow_version: '3.0.0', stage: 'review', step: 'review merge', working_step: 'build "say what the pull request changes"', redo_queue: [{ step: 'build "say what the pull request changes"', by: 'agent', now: true }] })
    const found = (await app.callTool(dir, 'work_item_find', {})).structuredContent as { items: Record<string, unknown>[] }
    expect(found.items[0]).toMatchObject({ workflow_version: '3.0.0', at: 'review merge', redo_queue: ['build "say what the pull request changes"'], working_step: 'build "say what the pull request changes"' })
    const brief = (await app.hook(dir, 'SessionStart', { session_id: 's1', source: 'resume' })) as { output: { hookSpecificOutput: { additionalContext: string } } }
    expect(brief.output.hookSpecificOutput.additionalContext).toContain('at work step review merge, on workflow version 3.0.0. Its redo queue: build "say what the pull request changes" (now); then back to its own step review merge.')

    // Agent's replies while it redoes 1.2 are booked on 2.3, as a part of 1.2.
    const redoAt = (await item()).positions.at(-1)!.at
    const parts = partsOfReplies(await app.state(dir), 's1', [{ message_id: 'm1', at: redoAt, model: 'claude-opus-5-5', speed: 'standard', usage: { ...zeroTokens(), output: 50 } }])
    expect(parts).toEqual([expect.objectContaining({ work_item_id: id, step_guid: guid('review merge'), redo_step_guid: guid('build "say what the pull request changes"') })])

    // A rejected redo, then an accepted one; both hand-ins and the rejection count on 2.3.
    dmAnswers({ accepted: false, why: 'The PR text is stale.', rule: 'pr described' })
    await gate('build "say what the pull request changes"')
    dmAnswers({ accepted: true, why: 'Fine now.', rule: null })
    await gate('build "say what the pull request changes"')
    expect((await events()).filter((event) => event.type === 'gate_submitted' && event.redo)).toEqual([expect.objectContaining({ for_step: guid('review merge') }), expect.objectContaining({ for_step: guid('review merge') })])
    expect((await events()).filter((event) => event.type === 'reviewer_used' && event.kind === GATE_REVIEW_KIND).slice(-2)).toEqual([
      expect.objectContaining({ step_guid: guid('build "say what the pull request changes"'), for_step: guid('review merge') }),
      expect.objectContaining({ step_guid: guid('build "say what the pull request changes"'), for_step: guid('review merge') }),
    ])
    const booked = tokensByItem(await events()).get(id)!
    expect([...booked.atRedo.get(guid('review merge'))!.keys()]).toEqual([guid('build "say what the pull request changes"')])

    // Ready to deliver, Agent redoes 1.1: it counts on the last step, 2.3.
    await gate('review merge')
    await redo({ steps: ['build "run the tests"'] })
    await gate('build "run the tests"')
    const delivered = await call('work_item_deliver', { post_mortem: EMPTY_POST_MORTEM })
    expect(delivered.isError).toBeFalsy()
    // The summary is the last accepted hand-in that is not a redo.
    expect((await item()).summary).toBe('did review merge')

    const all = await events()
    const time = workingTimeOf(all, id)
    expect([...time.redoBySteps.get(guid('review merge'))!.keys()].sort()).toEqual([guid('build "run the tests"'), guid('build "say what the pull request changes"')].sort())

    // The measures: a redo Agent queued is no rejection; the rejected redo counts on 2.3, with its parts.
    const row = measureDeliveredItems(all).find((measured) => measured.work_item_id === id)!
    expect(row.values.gate_rejections_per_item).toBe(1)
    expect(row.rejections_by_step).toEqual({ [guid('review merge')]: 1 })
    expect(row.redo_parts).toEqual({
      [guid('review merge')]: [
        { step_guid: guid('build "say what the pull request changes"'), hand_ins: 2, rejections: 1 },
        { step_guid: guid('build "run the tests"'), hand_ins: 1, rejections: 0 },
      ],
    })

    // The item page: 2.3 lists the parts, in the order of the workflow; the redone step's verdicts say redo.
    const page = workItemPageView(all, id)!
    const step = (ref: string) => page.stages.flatMap((stage) => stage.steps).find((each) => each.guid === guid(ref))!
    expect(page.redo).toBeNull()
    expect(step('review merge').redo_parts).toEqual([
      expect.objectContaining({ step: 'build "run the tests"', name: 'run the tests', hand_ins: 1, rejections: 0, tokens: 0 }),
      expect.objectContaining({ step: 'build "say what the pull request changes"', name: 'say what the pull request changes', hand_ins: 2, rejections: 1, tokens: 2400, cost: expect.any(Number) }),
    ])
    expect(step('review merge').cost).toBeGreaterThanOrEqual(step('review merge').redo_parts[1]!.cost!)
    expect(step('build "say what the pull request changes"').redo_parts).toEqual([])
    expect(step('build "say what the pull request changes"').happened.verdicts.map((verdict) => [verdict.accepted, verdict.redo === true])).toEqual([
      [true, false],
      [false, true],
      [true, true],
    ])

    // work_item_status lists the parts with the step's time and cost, and in its measures.
    const told = await status()
    expect(told.steps.find((entry: { step?: string }) => entry.step === 'review merge')).toMatchObject({ redo_parts: [{ step: 'build "run the tests"' }, { step: 'build "say what the pull request changes"', hand_ins: 2, rejections: 1 }] })
    expect(Object.values(told.measures.redo_parts as Record<string, unknown[]>)[0]).toEqual([
      { step: 'build "say what the pull request changes"', hand_ins: 2, rejections: 1 },
      { step: 'build "run the tests"', hand_ins: 1, rejections: 0 },
    ])
  })

  it('query_logs: the kinds redo_queued (group item), and redo on hand-ins, verdicts and skips; the measures view lists the parts', async () => {
    const dir = '/projects/redo-logs'
    const { app, call, redo, gate, skip, passUntil } = await project(dir)
    await passUntil('review merge')
    await redo({ steps: ['build "run the tests"', 'build "say what the pull request changes"'] })
    await gate('build "run the tests"')
    await skip('build "say what the pull request changes"', 'the PR text did not change')
    await gate('review merge')
    await call('work_item_deliver', { post_mortem: EMPTY_POST_MORTEM })
    const logs = async (args: Record<string, unknown>) => (await app.callTool(dir, 'query_logs', args)).structuredContent as { records: Record<string, any>[]; rows: Record<string, any>[] }
    expect((await logs({ kinds: ['redo_queued'] })).records).toEqual([expect.objectContaining({ kind: 'redo_queued', steps: ['build "run the tests"', 'build "say what the pull request changes"'], by: 'agent', gate: null, why: 'Owner asked for a change' })])
    expect((await logs({ kinds: ['item'] })).records.map((row) => row.kind)).toContain('redo_queued')
    const verdicts = (await logs({ kinds: ['gate_verdict'] })).records
    expect(verdicts.filter((row) => row.redo)).toEqual([expect.objectContaining({ step: 'build "run the tests"', accepted: true })])
    expect((await logs({ kinds: ['gate_submitted'] })).records.filter((row) => row.redo)).toHaveLength(1)
    expect((await logs({ kinds: ['skip_decided'] })).records).toEqual([expect.objectContaining({ redo: true, by: 'agent' })])
    const measures = (await logs({ view: 'measures' })).rows
    expect(Object.values(measures[0]!.redo_parts)).toEqual([[{ step: 'build "run the tests"', hand_ins: 1, rejections: 0 }]])
  })

  it('a gate that rejects with a redo counts as a rejection of its step', async () => {
    const dir = '/projects/redo-gate-rejection'
    const { id, call, gate, pass, events, passUntil, dmAnswers } = await project(dir)
    await passUntil('build "say what the pull request changes"')
    dmAnswers({ accepted: false, why: 'The tests did not run on the new code.', rule: 'pr described', redo: ['build "run the tests"'] })
    await gate('build "say what the pull request changes"')
    await gate('build "run the tests"')
    dmAnswers({ accepted: true, why: 'Fine now.', rule: null })
    await gate('build "say what the pull request changes"')
    for (const step of ['build "update the docs"', 'review "Owner approves"', 'review "Owner signs off the docs"', 'review merge']) await pass(step)
    expect((await call('work_item_deliver', { post_mortem: EMPTY_POST_MORTEM })).isError).toBeFalsy()
    const row = measureDeliveredItems(await events()).find((measured) => measured.work_item_id === id)!
    expect(row.values.gate_rejections_per_item).toBe(1)
    expect(row.rejections_by_step).toEqual({ [guid('build "say what the pull request changes"')]: 1 })
    // The redo it asked for is a part of 1.2.
    expect(row.redo_parts).toEqual({ [guid('build "say what the pull request changes"')]: [{ step_guid: guid('build "run the tests"'), hand_ins: 1, rejections: 0 }] })
  })

  it('tells the judge of the measures that a redo is planned work and a goto is Owner\'s permission', async () => {
    const dir = '/projects/redo-measures-prompt'
    const { app, id, events } = await project(dir)
    const state = await app.state(dir)
    const call = { stage: { n: 1, name: 'build' }, lines: [], event_ids: new Set<string>(), has_key: false }
    const prompt = buildMeasuresPrompt(state.workItems[id]!, state.workflow!, call, [], { toolCharacters: 0 })
    expect(prompt).toContain('A redo and a goto are planned or allowed work: neither is an occurrence by itself.')
    expect(WORKFLOW_OP_REFERENCE).toMatch(/can require a redo of earlier steps, in plain words: "If Owner asks for a change, redo \{\{step build \\"write tests\\"\}\}\."/)
  })
})
