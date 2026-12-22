import { describe, expect, it } from 'vitest'
import { UnavailableReviewer } from '../../src/adapters/reviewers.js'
import { Drillmaster } from '../../src/app.js'
import { resolveRef } from '../../src/core/refs.js'
import { GATE_REVIEW_KIND, OWNER_WORDS_REVIEW_KIND } from '../../src/core/review.js'
import { type WorkflowDocument } from '../../src/core/workflow.js'
import { workItemPageView } from '../../src/core/workItemPage.js'
import type { ReviewRequest } from '../../src/ports.js'
import type { WorkItemTimelineEvent } from '../../viewer/src/types.js'
import { buildTimeline } from '../../viewer/src/views/item/timeline.js'
import { OBJECTIVE, seedWorkflow, testPorts, testWorkflow } from '../helpers.js'

/** Round 33, D15: work_item_goto moves the item to another step, back or forward, when Owner's words allow it (T11, and T9's goto). */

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
        { n: 1, name: 'Owner approves', instruction: 'Ask Owner to review the PR. Follow {{rule pr described}}.', gate: 'owner', report: ['PR link'] },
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

const ROUTE = ['build "run the tests"', 'build "say what the pull request changes"', 'build "update the docs"', 'review "Owner approves"', 'review "Owner signs off the docs"', 'review merge'] as const
const guid = (step: string) => resolveRef(WORKFLOW, step, { impliedKind: 'step' }).guid!
const RULES: Record<string, string[]> = { 'build "run the tests"': ['test green'], 'build "say what the pull request changes"': ['pr described'] }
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
          const target = ROUTE.find((step) => key.includes(` ${step} `))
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
  const ownerGateKey = (step: string) => `owner_gate ${id} ${step}`
  const dmAccepts = () => ports.reviewer.enqueue(GATE_REVIEW_KIND, { accepted: true, why: 'The PR says what it changes.', rule: null })
  const pass = async (step: string) => {
    if (step === 'build "say what the pull request changes"') dmAccepts()
    const handedIn = await gate(step)
    if (handedIn.isError) throw new Error(`${step}: ${textOf(handedIn)}`)
    if (step === 'review "Owner approves"' || step === 'review "Owner signs off the docs"') {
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
    await passUntil('review merge')
    await ownerSays('please go to build "say what the pull request changes", the PR text is wrong')
    const moved = await goto('build "say what the pull request changes"', 'Owner wants the PR text again')
    expect(moved.isError).toBeFalsy()
    expect(moved.structuredContent).toMatchObject({ goto: 'back', from: 'review merge', to: 'build "say what the pull request changes"', again: ['build "say what the pull request changes"', 'build "update the docs"', 'review "Owner approves"', 'review "Owner signs off the docs"'], stage: 'build', step: 'build "say what the pull request changes"' })
    expect(textOf(moved)).toContain('## Work step say what the pull request changes')
    const after = await item()
    expect(after).toMatchObject({ stage: 1, step: 2, gates_done: false, passed_step_guids: [guid('build "run the tests"')], skipped_step_guids: [] })
    expect((await events()).findLast((event) => event.type === 'work_item_goto')).toMatchObject({
      from: { stage: 2, step: 3, step_guid: guid('review merge') },
      to: { stage: 1, step: 2, step_guid: guid('build "say what the pull request changes"') },
      direction: 'back',
      why: 'Owner wants the PR text again',
      quote: 'please go to build "say what the pull request changes", the PR text is wrong',
      owner_words: expect.any(String),
    })
    expect(after.reached_event).toBe((await events()).findLast((event) => event.type === 'work_item_goto')!.id)
    await pass('build "say what the pull request changes"')
    await pass('build "update the docs"')
    // Owner's yes from the first time does not count for the gate of 2.1 now.
    expect((await gate('review "Owner approves"')).structuredContent).toMatchObject({ verdict: 'pending', gate: 'owner' })
    await status()
    expect(await item()).toMatchObject({ stage: 2, step: 1, pending_gate: { gate: 'owner' } })
    await ownerSays(`decide ${ownerGateKey('review "Owner approves"')}: accepted`)
    await status()
    expect(await item()).toMatchObject({ stage: 2, step: 2, pending_gate: null })
  })

  it('goes forward: the steps between are passed over, neither passed nor skipped', async () => {
    const dir = '/projects/goto-forward'
    const { goto, item, events, ownerSays } = await project(dir)
    await ownerSays('go to review "Owner approves", the build is done elsewhere')
    const moved = await goto('review "Owner approves"')
    expect(moved.structuredContent).toMatchObject({ goto: 'forward', from: 'build "run the tests"', to: 'review "Owner approves"', passed_over: ['build "run the tests"', 'build "say what the pull request changes"', 'build "update the docs"'], stage: 'review', step: 'review "Owner approves"', session_done: false })
    expect(textOf(moved)).toMatch(/passed over step build "run the tests", build "say what the pull request changes", build "update the docs": not done/)
    expect(await item()).toMatchObject({ stage: 2, step: 1, passed_step_guids: [], skipped_step_guids: [] })
    expect((await events()).findLast((event) => event.type === 'work_item_goto')).toMatchObject({ direction: 'forward', again: [], passed_over: [{ stage: 1, step: 1 }, { stage: 1, step: 2 }, { stage: 1, step: 3 }] })
  })

  it('clears the whole redo queue (Q16, T9)', async () => {
    const dir = '/projects/goto-queue'
    const { call, goto, item, events, ownerSays, passUntil } = await project(dir)
    await passUntil('review merge')
    expect((await call('work_item_redo', { steps: ['build "run the tests"', 'build "say what the pull request changes"'], why: 'the tests changed' })).isError).toBeFalsy()
    expect(await item()).toMatchObject({ redo_head: guid('build "run the tests"') })
    await ownerSays('go to review "Owner approves" instead')
    const moved = await goto('review "Owner approves"')
    expect(moved.structuredContent).toMatchObject({ goto: 'back', to: 'review "Owner approves"', cleared_queue: ['build "run the tests"', 'build "say what the pull request changes"'], again: ['review "Owner approves"', 'review "Owner signs off the docs"'] })
    expect(await item()).toMatchObject({ stage: 2, step: 1, redo: [], redo_head: null })
    expect((await events()).findLast((event) => event.type === 'work_item_goto')).toMatchObject({ active_step_guid: guid('build "run the tests"'), cleared_queue: [{ step_guid: guid('build "run the tests"') }, { step_guid: guid('build "say what the pull request changes"') }] })
  })

  it('withdraws a waiting hand-in: not a rejection', async () => {
    const dir = '/projects/goto-withdraws'
    const { gate, goto, item, ownerSays, passUntil } = await project(dir)
    await passUntil('review "Owner approves"')
    expect((await gate('review "Owner approves"')).structuredContent).toMatchObject({ verdict: 'pending', gate: 'owner' })
    await ownerSays('go to build "run the tests" first')
    const moved = await goto('build "run the tests"')
    expect(moved.structuredContent).toMatchObject({ goto: 'back', withdrawn: { kind: 'gate', step: 'review "Owner approves"' } })
    expect(textOf(moved)).toMatch(/hand-in of step review "Owner approves" is withdrawn \(not rejected\)/)
    expect(await item()).toMatchObject({ stage: 1, step: 1, pending_gate: null, rejections: 0, withdrawn: { kind: 'gate', why: 'goto' } })
  })

  it('refuses a goto without Owner\'s words, with words for a different step, and with words that say no; nothing is stored', async () => {
    const dir = '/projects/goto-no-words'
    const { goto, item, events, ownerSays, passUntil } = await project(dir)
    await passUntil('review "Owner approves"')
    const none = await goto('build "run the tests"')
    expect(none.isError).toBe(true)
    expect(textOf(none)).toMatch(/Nothing is stored: the work item stays at step review "Owner approves".*did not find Owner saying the work item goes to step build "run the tests"/)
    await ownerSays('go to build "say what the pull request changes"')
    expect(textOf(await goto('build "run the tests"'))).toMatch(/did not find Owner saying the work item goes to step build "run the tests"/)
    await ownerSays('no, stay here')
    expect(textOf(await goto('build "say what the pull request changes"'))).toMatch(/Owner's words say no to it/)
    expect((await events()).filter((event) => event.type === 'work_item_goto')).toEqual([])
    expect(await item()).toMatchObject({ stage: 2, step: 1 })
  })

  it('counts words said in a session not on the work item only when they show which work item they mean', async () => {
    const dir = '/projects/goto-other-session'
    const { app, goto, item, passUntil } = await project(dir)
    await passUntil('review "Owner approves"')
    await app.hook(dir, 'SessionStart', { session_id: 's2', source: 'startup' })
    await app.hook(dir, 'UserPromptSubmit', { session_id: 's2', prompt: 'go to build "run the tests"' })
    expect(textOf(await goto('build "run the tests"'))).toMatch(/said in a session not on work item/)
    await app.hook(dir, 'UserPromptSubmit', { session_id: 's2', prompt: 'work item #1 should go to build "run the tests"' })
    expect((await goto('build "run the tests"')).structuredContent).toMatchObject({ goto: 'back', to: 'build "run the tests"' })
    expect(await item()).toMatchObject({ stage: 1, step: 1 })
  })

  it('does not use words two times: after a goto, words count since it', async () => {
    const dir = '/projects/goto-words-twice'
    const { goto, item, ownerSays, pass, passUntil } = await project(dir)
    await passUntil('review "Owner approves"')
    await ownerSays('go to build "say what the pull request changes" and go to build "run the tests"')
    expect((await goto('build "say what the pull request changes"')).structuredContent).toMatchObject({ to: 'build "say what the pull request changes"' })
    // The same words, read before the goto, do not count for the next one.
    expect(textOf(await goto('build "run the tests"'))).toMatch(/did not find Owner saying the work item goes to step build "run the tests"/)
    await pass('build "say what the pull request changes"')
    expect(textOf(await goto('build "say what the pull request changes"'))).toMatch(/did not find Owner saying the work item goes to step build "say what the pull request changes"/)
    expect(await item()).toMatchObject({ stage: 1, step: 3 })
  })

  it('stores nothing when the item changed while Drillmaster read the words; a call again goes', async () => {
    const dir = '/projects/goto-changed'
    const { call, goto, item, events, ownerSays, passUntil, meanwhile } = await project(dir)
    await passUntil('review merge')
    await ownerSays('go to review "Owner approves"')
    // Agent queues a redo while Drillmaster reads: the head changed.
    meanwhile(() => call('work_item_redo', { steps: ['build "run the tests"'], why: 'the tests changed' }))
    const changed = await goto('review "Owner approves"')
    expect(changed.isError).toBe(true)
    expect(textOf(changed)).toMatch(/^The item changed\. Call again\./)
    expect((await events()).filter((event) => event.type === 'work_item_goto')).toEqual([])
    expect(await item()).toMatchObject({ stage: 2, step: 3, redo_head: guid('build "run the tests"') })
    // The words were not used: a call again reads them, and goes.
    expect((await goto('review "Owner approves"')).structuredContent).toMatchObject({ goto: 'back', to: 'review "Owner approves"', cleared_queue: ['build "run the tests"'] })
    expect(await item()).toMatchObject({ stage: 2, step: 1, redo: [] })
  })

  it('refuses with no reviewer: it reads none of Owner\'s words', async () => {
    const dir = '/projects/goto-no-reviewer'
    const { ports, token, item, ownerSays, passUntil } = await project(dir)
    await passUntil('review "Owner approves"')
    await ownerSays('go to build "run the tests"')
    const offline = new Drillmaster({ ...ports, reviewer: new UnavailableReviewer() })
    const refused = await offline.callTool(dir, 'work_item_goto', { token, step: 'build "run the tests"', why: 'Owner wants it' })
    expect(refused.isError).toBe(true)
    expect(textOf(refused)).toMatch(/reviewer is off, so it reads none of Owner's words/)
    expect(await item()).toMatchObject({ stage: 2, step: 1 })
  })

  it('refuses the own step and a step whose `if` is false; a target after the session stages is allowed, and the session stops there', async () => {
    const own = await project('/projects/goto-own')
    await own.ownerSays('go to build "run the tests"')
    expect(textOf(await own.goto('build "run the tests"'))).toMatch(/Step build "run the tests" is the work item's own step/)
    const noDocs = await project('/projects/goto-if-false', { labels: { docs: false } })
    await noDocs.ownerSays('go to build "update the docs"')
    expect(textOf(await noDocs.goto('build "update the docs"'))).toMatch(/can't go to step build "update the docs": step build "update the docs" applies only when docs/)
    expect((await noDocs.events()).filter((event) => event.type === 'work_item_goto')).toEqual([])
    const session = await project('/projects/goto-past-session', { target_stage: 'build' })
    await session.ownerSays('go to review "Owner signs off the docs"')
    const past = await session.goto('review "Owner signs off the docs"')
    expect(past.structuredContent).toMatchObject({ goto: 'forward', to: 'review "Owner signs off the docs"', session_done: true })
    expect(textOf(past)).toMatch(/after the stages of this session: stop, and tell Owner/)
  })
})

describe('a goto in the log and on the pages (round 33, D17, T13)', () => {
  it("shows the steps a goto passed over on the item page, and the goto with Owner's words in query_logs and the timeline", async () => {
    const dir = '/projects/goto-pages'
    const { app, id, goto, events, ownerSays } = await project(dir)
    await ownerSays('go to review "Owner approves", the build is done elsewhere')
    expect((await goto('review "Owner approves"', 'the build is done elsewhere')).isError).toBeFalsy()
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
      expect.objectContaining({ kind: 'goto', from: 'build "run the tests"', to: 'review "Owner approves"', direction: 'forward', passed_over: ['build "run the tests"', 'build "say what the pull request changes"', 'build "update the docs"'], why: 'the build is done elsewhere', quote: 'go to review "Owner approves", the build is done elsewhere' }),
    ])
    const itemEvents = (await events()).filter((event) => 'work_item_id' in event && event.work_item_id === id) as unknown as WorkItemTimelineEvent[]
    const entry = buildTimeline(itemEvents).entries.find((each) => each.type === 'work_item_goto')!
    expect(entry).toMatchObject({ badge: 'goto · forward', category: 'lifecycle' })
    expect(entry.summary).toContain('go to review "Owner approves", the build is done elsewhere')
    expect(entry.blocks).toContainEqual({ kind: 'markdown', label: "Owner's words", text: '“go to review "Owner approves", the build is done elsewhere”' })
  })
})
