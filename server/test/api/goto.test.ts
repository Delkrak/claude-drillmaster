import { describe, expect, it } from 'vitest'
import { UnavailableReviewer } from '../../src/adapters/reviewers.js'
import { Drillmaster } from '../../src/app.js'
import { stepGuidAt } from '../../src/core/refs.js'
import { GATE_REVIEW_KIND, OWNER_WORDS_REVIEW_KIND } from '../../src/core/review.js'
import { migrateWorkflow } from '../../src/core/deprecated/workflow.js'
import { type WorkflowDocument } from '../../src/core/workflow.js'
import { workItemPageView } from '../../src/core/workItemPage.js'
import type { ReviewRequest } from '../../src/ports.js'
import type { WorkItemTimelineEvent } from '../../viewer/src/types.js'
import { buildTimeline } from '../../viewer/src/views/item/timeline.js'
import { OBJECTIVE, seedWorkflow, testPorts } from '../helpers.js'

/** Round 33, D15: work_item_goto moves the item to another step, back or forward, when Owner's words allow it (T11, and T9's goto). */

const WORKFLOW: WorkflowDocument = migrateWorkflow({
  version: '3.0.0',
  objective: { text: OBJECTIVE.text, measures: ['owner_friction_per_item'] },
  stages: [
    {
      n: 1,
      name: 'build',
      purpose: 'the change works and is described',
      steps: [
        { n: 1, name: 'run the tests', instruction: 'Run npm test and fix what is red.', gate: 'self', rules: ['test 1.1'], report: ['test result'] },
        { n: 2, name: 'say what the pull request changes', instruction: 'Write the PR description.', gate: 'drillmaster', rules: ['pr 1.1'], report: ['what the PR changes'] },
        { n: 3, name: 'update the docs', instruction: 'Update the docs.', gate: 'self', rules: [], report: [], if: 'docs' },
      ],
    },
    {
      n: 2,
      name: 'review',
      purpose: 'Owner accepts the change',
      steps: [
        { n: 1, name: 'Owner approves', instruction: 'Ask Owner to review the PR.', gate: 'owner', rules: ['pr 1.1'], report: ['PR link'] },
        { n: 2, name: 'Owner signs off the docs', instruction: 'Ask Owner to read the docs.', gate: 'owner', rules: [], report: [] },
        { n: 3, name: 'merge', instruction: 'Merge the PR.', gate: 'self', rules: [], report: [] },
      ],
    },
  ],
  policies: [
    { name: 'test', rules: [{ id: '1.1', rule: 'the tests run green before a PR', verified_by: 'the test output' }] },
    { name: 'pr', rules: [{ id: '1.1', rule: 'the PR says what it changes', verified_by: 'reading the PR description' }] },
  ],
  labels: [{ name: 'docs', description: 'the change touches the docs' }],
  inputs: [],
  experiments: [],
})

const ROUTE = ['1.1', '1.2', '1.3', '2.1', '2.2', '2.3'] as const
const guid = (step: string) => {
  const [stage, n] = step.split('.').map(Number)
  return stepGuidAt(WORKFLOW, stage!, n!)!
}
const stepOfGuid = (stepGuid: string) => ROUTE.find((step) => guid(step) === stepGuid)
const RULES: Record<string, string[]> = { '1.1': ['test 1.1'], '1.2': ['pr 1.1'] }
const check = (rule: string) => ({ rule, accepted: true, evidence: 'checked' })
const textOf = (result: { content: { text?: string }[] }) => result.content[0]!.text ?? ''

/**
 * Drillmaster's reading of Owner's words in these tests: a goto is accepted on Owner's line "go to <step>"
 * (its target), and "no, stay" rejects it; any other question on `decide <key>: accepted|rejected`.
 */
function judge(prompt: string) {
  const decided = prompt
    .split(/^## Question /m)
    .slice(1)
    .flatMap((section) => {
      const key = section.split('\n')[0]!
      const lines = [...section.matchAll(/^- (\S+) \S+ Owner: (.*)$/gm)].map((line) => ({ event: line[1]!, words: JSON.parse(line[2]!) as string }))
      const decisions = lines.flatMap((line) => {
        if (key.startsWith('item_goto ')) {
          const target = stepOfGuid(key.split(' ')[2]!)
          if (target && line.words.includes(`go to ${target}`)) return [{ event: line.event, decision: 'accepted', quote: line.words }]
          if (line.words.includes('no, stay')) return [{ event: line.event, decision: 'rejected', quote: line.words }]
          return []
        }
        const match = /^decide (.+?): (accepted|rejected)$/.exec(line.words)
        return match && match[1] === key ? [{ event: line.event, decision: match[2]!, quote: line.words }] : []
      })
      const latest = decisions.at(-1)
      return latest ? [{ question: key, ...latest, why: 'Owner said so.' }] : []
    })
  return { decided, undecided: [] }
}

async function project(dir: string, startArgs: Record<string, unknown> = {}) {
  const ports = testPorts()
  await seedWorkflow(ports, dir, WORKFLOW)
  /** Runs while Drillmaster reads Owner's words for a goto, once: the item can change meanwhile. */
  let whileReading: (() => Promise<unknown>) | undefined
  const review = ports.reviewer.review.bind(ports.reviewer)
  ports.reviewer.review = async (request: ReviewRequest) => {
    if (request.kind !== OWNER_WORDS_REVIEW_KIND) return review(request)
    if (whileReading && request.prompt.includes('## Question item_goto ')) {
      const meanwhile = whileReading
      whileReading = undefined
      await meanwhile()
    }
    return { answer: judge(request.prompt), usage: [] }
  }
  const app = new Drillmaster(ports)
  const started = await app.callTool(dir, 'work_item_start', { key: '#1', title: 'the work item under test', description: 'CSV export', labels: { docs: true }, ...startArgs })
  if (started.isError) throw new Error(textOf(started))
  const { agent_token: token, work_item_id: id } = started.structuredContent as { agent_token: string; work_item_id: string }
  await app.hook(dir, 'PostToolUse', { session_id: 's1', tool_name: 'work_item_start', tool_response: started.content })
  const call = (tool: string, args: Record<string, unknown> = {}) => app.callTool(dir, tool, { token, ...args })
  const gate = (step: string, rules = RULES[step] ?? []) => call('work_item_gate', { step, text: `did ${step}`, self_check_report: rules.map(check) })
  const goto = (step: string, why = 'Owner wants it') => call('work_item_goto', { step, why })
  const status = async () => (await call('work_item_status')).structuredContent as Record<string, any>
  const item = async () => (await app.state(dir)).workItems[id]!
  const events = () => app.events(dir)
  const ownerSays = (prompt: string, session = 's1') => app.hook(dir, 'UserPromptSubmit', { session_id: session, prompt })
  const ownerGateKey = (step: string) => `owner_gate ${id} ${guid(step)}`
  const dmAccepts = () => ports.reviewer.enqueue(GATE_REVIEW_KIND, { accepted: true, why: 'The PR says what it changes.', rule: null })
  const pass = async (step: string) => {
    if (step === '1.2') dmAccepts()
    const handedIn = await gate(step)
    if (handedIn.isError) throw new Error(`${step}: ${textOf(handedIn)}`)
    if (step === '2.1' || step === '2.2') {
      await ownerSays(`decide ${ownerGateKey(step)}: accepted`)
      await status()
    }
  }
  const passUntil = async (to: (typeof ROUTE)[number]) => {
    for (const step of ROUTE) {
      if (step === to) return
      await pass(step)
    }
  }
  const meanwhile = (action: () => Promise<unknown>) => {
    whileReading = action
  }
  return { app, ports, token, id, call, gate, goto, status, item, events, ownerSays, ownerGateKey, pass, passUntil, meanwhile }
}

describe('work_item_goto (round 33, D15, T11)', () => {
  it('goes back: the target and each later step is done again, and Owner approves the Owner gates again', async () => {
    const dir = '/projects/goto-back'
    const { goto, gate, status, item, events, ownerSays, ownerGateKey, pass, passUntil } = await project(dir)
    await passUntil('2.3')
    await ownerSays('please go to 1.2, the PR text is wrong')
    const moved = await goto('1.2', 'Owner wants the PR text again')
    expect(moved.isError).toBeFalsy()
    expect(moved.structuredContent).toMatchObject({ goto: 'back', from: '2.3', to: '1.2', again: ['1.2', '1.3', '2.1', '2.2'], stage: 1, step: 2 })
    expect(textOf(moved)).toContain('## Work step 1.2: say what the pull request changes')
    const after = await item()
    expect(after).toMatchObject({ stage: 1, step: 2, gates_done: false, passed_step_guids: [guid('1.1')], skipped_step_guids: [] })
    expect((await events()).findLast((event) => event.type === 'work_item_goto')).toMatchObject({
      from: { stage: 2, step: 3, step_guid: guid('2.3') },
      to: { stage: 1, step: 2, step_guid: guid('1.2') },
      direction: 'back',
      why: 'Owner wants the PR text again',
      quote: 'please go to 1.2, the PR text is wrong',
      owner_words: expect.any(String),
    })
    expect(after.reached_event).toBe((await events()).findLast((event) => event.type === 'work_item_goto')!.id)
    await pass('1.2')
    await pass('1.3')
    // Owner's yes from the first time does not count for the gate of 2.1 now.
    expect((await gate('2.1')).structuredContent).toMatchObject({ verdict: 'pending', gate: 'owner' })
    await status()
    expect(await item()).toMatchObject({ stage: 2, step: 1, pending_gate: { gate: 'owner' } })
    await ownerSays(`decide ${ownerGateKey('2.1')}: accepted`)
    await status()
    expect(await item()).toMatchObject({ stage: 2, step: 2, pending_gate: null })
  })

  it('goes forward: the steps between are passed over, neither passed nor skipped', async () => {
    const dir = '/projects/goto-forward'
    const { goto, item, events, ownerSays } = await project(dir)
    await ownerSays('go to 2.1, the build is done elsewhere')
    const moved = await goto('2.1')
    expect(moved.structuredContent).toMatchObject({ goto: 'forward', from: '1.1', to: '2.1', passed_over: ['1.1', '1.2', '1.3'], stage: 2, step: 1, session_done: false })
    expect(textOf(moved)).toMatch(/passed over step 1\.1, 1\.2, 1\.3: not done/)
    expect(await item()).toMatchObject({ stage: 2, step: 1, passed_step_guids: [], skipped_step_guids: [] })
    expect((await events()).findLast((event) => event.type === 'work_item_goto')).toMatchObject({ direction: 'forward', again: [], passed_over: [{ stage: 1, step: 1 }, { stage: 1, step: 2 }, { stage: 1, step: 3 }] })
  })

  it('clears the whole redo queue (Q16, T9)', async () => {
    const dir = '/projects/goto-queue'
    const { call, goto, item, events, ownerSays, passUntil } = await project(dir)
    await passUntil('2.3')
    expect((await call('work_item_redo', { steps: ['1.1', '1.2'], why: 'the tests changed' })).isError).toBeFalsy()
    expect(await item()).toMatchObject({ redo_head: guid('1.1') })
    await ownerSays('go to 2.1 instead')
    const moved = await goto('2.1')
    expect(moved.structuredContent).toMatchObject({ goto: 'back', to: '2.1', cleared_queue: ['1.1', '1.2'], again: ['2.1', '2.2'] })
    expect(await item()).toMatchObject({ stage: 2, step: 1, redo: [], redo_head: null })
    expect((await events()).findLast((event) => event.type === 'work_item_goto')).toMatchObject({ active_step_guid: guid('1.1'), cleared_queue: [{ step_guid: guid('1.1') }, { step_guid: guid('1.2') }] })
  })

  it('withdraws a waiting hand-in: not a rejection', async () => {
    const dir = '/projects/goto-withdraws'
    const { gate, goto, item, ownerSays, passUntil } = await project(dir)
    await passUntil('2.1')
    expect((await gate('2.1')).structuredContent).toMatchObject({ verdict: 'pending', gate: 'owner' })
    await ownerSays('go to 1.1 first')
    const moved = await goto('1.1')
    expect(moved.structuredContent).toMatchObject({ goto: 'back', withdrawn: { kind: 'gate', step: '2.1' } })
    expect(textOf(moved)).toMatch(/hand-in of step 2\.1 is withdrawn \(not rejected\)/)
    expect(await item()).toMatchObject({ stage: 1, step: 1, pending_gate: null, rejections: 0, withdrawn: { kind: 'gate', why: 'goto' } })
  })

  it('refuses a goto without Owner\'s words, with words for a different step, and with words that say no; nothing is stored', async () => {
    const dir = '/projects/goto-no-words'
    const { goto, item, events, ownerSays, passUntil } = await project(dir)
    await passUntil('2.1')
    const none = await goto('1.1')
    expect(none.isError).toBe(true)
    expect(textOf(none)).toMatch(/Nothing is stored: the work item stays at step 2\.1.*did not find Owner saying the work item goes to step 1\.1/)
    await ownerSays('go to 1.2')
    expect(textOf(await goto('1.1'))).toMatch(/did not find Owner saying the work item goes to step 1\.1/)
    await ownerSays('no, stay here')
    expect(textOf(await goto('1.2'))).toMatch(/Owner's words say no to it/)
    expect((await events()).filter((event) => event.type === 'work_item_goto')).toEqual([])
    expect(await item()).toMatchObject({ stage: 2, step: 1 })
  })

  it('counts words said in a session not on the work item only when they show which work item they mean', async () => {
    const dir = '/projects/goto-other-session'
    const { app, goto, item, passUntil } = await project(dir)
    await passUntil('2.1')
    await app.hook(dir, 'SessionStart', { session_id: 's2', source: 'startup' })
    await app.hook(dir, 'UserPromptSubmit', { session_id: 's2', prompt: 'go to 1.1' })
    expect(textOf(await goto('1.1'))).toMatch(/said in a session not on work item/)
    await app.hook(dir, 'UserPromptSubmit', { session_id: 's2', prompt: 'work item #1 should go to 1.1' })
    expect((await goto('1.1')).structuredContent).toMatchObject({ goto: 'back', to: '1.1' })
    expect(await item()).toMatchObject({ stage: 1, step: 1 })
  })

  it('does not use words two times: after a goto, words count since it', async () => {
    const dir = '/projects/goto-words-twice'
    const { goto, item, ownerSays, pass, passUntil } = await project(dir)
    await passUntil('2.1')
    await ownerSays('go to 1.2 and go to 1.1')
    expect((await goto('1.2')).structuredContent).toMatchObject({ to: '1.2' })
    // The same words, read before the goto, do not count for the next one.
    expect(textOf(await goto('1.1'))).toMatch(/did not find Owner saying the work item goes to step 1\.1/)
    await pass('1.2')
    expect(textOf(await goto('1.2'))).toMatch(/did not find Owner saying the work item goes to step 1\.2/)
    expect(await item()).toMatchObject({ stage: 1, step: 3 })
  })

  it('stores nothing when the item changed while Drillmaster read the words; a call again goes', async () => {
    const dir = '/projects/goto-changed'
    const { call, goto, item, events, ownerSays, passUntil, meanwhile } = await project(dir)
    await passUntil('2.3')
    await ownerSays('go to 2.1')
    // Agent queues a redo while Drillmaster reads: the head changed.
    meanwhile(() => call('work_item_redo', { steps: ['1.1'], why: 'the tests changed' }))
    const changed = await goto('2.1')
    expect(changed.isError).toBe(true)
    expect(textOf(changed)).toMatch(/^The item changed\. Call again\./)
    expect((await events()).filter((event) => event.type === 'work_item_goto')).toEqual([])
    expect(await item()).toMatchObject({ stage: 2, step: 3, redo_head: guid('1.1') })
    // The words were not used: a call again reads them, and goes.
    expect((await goto('2.1')).structuredContent).toMatchObject({ goto: 'back', to: '2.1', cleared_queue: ['1.1'] })
    expect(await item()).toMatchObject({ stage: 2, step: 1, redo: [] })
  })

  it('refuses with no reviewer: it reads none of Owner\'s words', async () => {
    const dir = '/projects/goto-no-reviewer'
    const { ports, token, item, ownerSays, passUntil } = await project(dir)
    await passUntil('2.1')
    await ownerSays('go to 1.1')
    const offline = new Drillmaster({ ...ports, reviewer: new UnavailableReviewer() })
    const refused = await offline.callTool(dir, 'work_item_goto', { token, step: '1.1', why: 'Owner wants it' })
    expect(refused.isError).toBe(true)
    expect(textOf(refused)).toMatch(/reviewer is off, so it reads none of Owner's words/)
    expect(await item()).toMatchObject({ stage: 2, step: 1 })
  })

  it('refuses the own step and a step whose `if` is false; a target after the session stages is allowed, and the session stops there', async () => {
    const own = await project('/projects/goto-own')
    await own.ownerSays('go to 1.1')
    expect(textOf(await own.goto('1.1'))).toMatch(/Step 1\.1 is the work item's own step/)
    const noDocs = await project('/projects/goto-if-false', { labels: { docs: false } })
    await noDocs.ownerSays('go to 1.3')
    expect(textOf(await noDocs.goto('1.3'))).toMatch(/can't go to step 1\.3: step 1\.3 "update the docs" applies only when docs/)
    expect((await noDocs.events()).filter((event) => event.type === 'work_item_goto')).toEqual([])
    const session = await project('/projects/goto-past-session', { target_stage: 1 })
    await session.ownerSays('go to 2.2')
    const past = await session.goto('2.2')
    expect(past.structuredContent).toMatchObject({ goto: 'forward', to: '2.2', session_done: true })
    expect(textOf(past)).toMatch(/after the stages of this session: stop, and tell Owner/)
  })
})

describe('a goto in the log and on the pages (round 33, D17, T13)', () => {
  it("shows the steps a goto passed over on the item page, and the goto with Owner's words in query_logs and the timeline", async () => {
    const dir = '/projects/goto-pages'
    const { app, id, goto, events, ownerSays } = await project(dir)
    await ownerSays('go to 2.1, the build is done elsewhere')
    expect((await goto('2.1', 'the build is done elsewhere')).isError).toBeFalsy()
    const page = workItemPageView(await events(), id)!
    const build = page.stages[0]!.steps
    expect(build.map((step) => [step.status, step.happened.not_done])).toEqual([
      ['skipped', 'passed over by goto'],
      ['skipped', 'passed over by goto'],
      ['skipped', 'passed over by goto'],
    ])
    expect(build[0]!.happened.skip).toBeNull()
    const logged = (await app.callTool(dir, 'query_logs', { kinds: ['goto'] })).structuredContent as { records: Record<string, unknown>[] }
    expect(logged.records).toEqual([
      expect.objectContaining({ kind: 'goto', from: '1.1', to: '2.1', direction: 'forward', passed_over: ['1.1', '1.2', '1.3'], why: 'the build is done elsewhere', quote: 'go to 2.1, the build is done elsewhere' }),
    ])
    const itemEvents = (await events()).filter((event) => 'work_item_id' in event && event.work_item_id === id) as unknown as WorkItemTimelineEvent[]
    const entry = buildTimeline(itemEvents).entries.find((each) => each.type === 'work_item_goto')!
    expect(entry).toMatchObject({ badge: 'goto · forward', category: 'lifecycle' })
    expect(entry.summary).toContain('go to 2.1, the build is done elsewhere')
    expect(entry.blocks).toContainEqual({ kind: 'markdown', label: "Owner's words", text: '“go to 2.1, the build is done elsewhere”' })
  })
})
