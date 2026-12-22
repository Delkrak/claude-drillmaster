import { describe, expect, it } from 'vitest'
import { folderKey } from '../../src/adapters/projects.js'
import { Drillmaster } from '../../src/app.js'
import { changesView } from '../../src/core/changesPage.js'
import type { DrillmasterEvent } from '../../src/core/events.js'
import { projectView, workItemView } from '../../src/core/views.js'
import { EMPTY_POST_MORTEM, ownerAsksToStage, ownerDecides, reviewOf, seedWorkflow, stageAndApply, testPorts, testWorkflow } from '../helpers.js'

// Round 35: what goes in and out of the tools is a name (T6), and a rule is one rule before and after a rename (T8).
const DIR = '/repo/names'
const TESTS = 'build "run the tests"'
const PR = 'build "describe the PR"'
const OWNER = 'review "Owner approves"'
const WORKFLOW = testWorkflow({
  version: '3.0.0',
  objective: { text: 'ship without Owner stepping in', measures: ['redone work'] },
  measures: [{ name: 'redone work', short: 'RW', color: 'orange', definition: 'Work done twice.', show: true }],
  labels: [{ name: 'large', description: 'the change touches several files' }],
  stages: [
    {
      n: 1,
      name: 'build',
      purpose: 'the change works',
      steps: [
        { n: 1, name: 'run the tests', instruction: 'Run them. Follow {{rule test green}}.', gate: 'self', report: ['totals'] },
        { n: 2, name: 'describe the PR', instruction: 'Write it after {{step build "run the tests"}}. Follow {{policy pr}}.', gate: 'drillmaster', report: ['text'], skippable: 'drillmaster' },
      ],
    },
    { n: 2, name: 'review', purpose: 'Owner accepts', if: 'large', steps: [{ n: 1, name: 'Owner approves', instruction: 'Ask Owner. Follow {{rule pr described}}.', gate: 'owner', report: ['link'] }] },
  ],
  policies: [
    { name: 'test', rules: [{ name: 'green', rule: 'the tests are green', verified_by: 'the output' }] },
    { name: 'pr', rules: [{ name: 'described', rule: 'the PR says what it changes', verified_by: 'reading it' }] },
  ],
})
const GUIDS = [...WORKFLOW.stages.flatMap((stage) => [stage.guid, ...stage.steps.map((step) => step.guid)]), ...WORKFLOW.policies.flatMap((policy) => [policy.guid, ...policy.rules.map((rule) => rule.guid)])]
const check = (...rules: string[]) => rules.map((rule) => ({ rule, accepted: true, evidence: 'read it' }))

async function project() {
  const ports = testPorts()
  await seedWorkflow(ports, DIR, WORKFLOW)
  const app = new Drillmaster(ports)
  const said: { from: string; text: string }[] = []
  const call = async (tool: string, args: Record<string, unknown> = {}) => {
    const result = await app.callTool(DIR, tool, args)
    said.push({ from: tool, text: `${result.content.map((part) => part.text).join('\n')}\n${JSON.stringify(result.structuredContent ?? {})}` })
    return { error: result.isError === true, text: result.content[0]!.text as string, value: (result.structuredContent ?? {}) as Record<string, any> }
  }
  return { app, ports, call, said }
}

/** What reads as a number of a step or rule: not a version, a price, a time or the built-in step. */
const numbersIn = (text: string) =>
  text
    .replace(/\d+\.\d+\.\d+/g, 'VERSION')
    .match(/(?<![\w.$-])(?!0\.\d)[1-9]\d?\.\d{1,2}(?![\w.-])|"(?:stage|step)":\s*\d+/g) ?? []

describe('names in and out of the tools (round 35, T6)', () => {
  it('no answer, prompt or page has a number of a step or rule, or a GUID', async () => {
    const { app, ports, call, said } = await project()
    const { reviewer } = ports
    await app.hook(DIR, 'UserPromptSubmit', { session_id: 's1', prompt: 'please add CSV export' })
    const started = await call('work_item_start', { key: '#1', title: 'CSV export', description: 'd' })
    expect(started.value).toMatchObject({ stage: 'build', step: TESTS })
    const token = started.value.agent_token as string
    await call('work_item_report', { token, kind: 'assumption', text: 'comma separated' })
    reviewer.enqueue('labels', { accepted: true, why: 'Yes.' })
    await call('work_item_gate', { token, step: TESTS, text: 'green', self_check_report: check('test green'), labels: { large: true } })
    // Drillmaster asks for a redo by name.
    reviewer.enqueue('gate', { accepted: false, rule: 'pr described', why: 'It says nothing.', redo: [TESTS] })
    const rejected = await call('work_item_gate', { token, step: PR, text: 'a PR', self_check_report: check('pr described') })
    expect(rejected.text).toContain('pr described')
    await call('work_item_status', { token })
    await call('work_item_gate', { token, step: TESTS, text: 'green', self_check_report: check('test green') })
    reviewer.enqueue('gate', { accepted: true, rule: null, why: 'It says it.' })
    const passed = await call('work_item_gate', { token, step: PR, text: 'a better PR', self_check_report: check('pr described') })
    expect(passed.value.next).toMatchObject({ stage: 'review', step: OWNER })
    await call('work_item_gate', { token, step: OWNER, text: 'look at it' })
    await ownerDecides(app, DIR, () => 'Approve')
    await call('work_item_redo', { token, steps: [TESTS], why: 'a header line' })
    await call('work_item_gate', { token, step: TESTS, text: 'green', self_check_report: check('test green') })
    reviewer.enqueue('measures', { measured: [{ measure: 'redone work', occurrences: [{ step: PR, events: [], why: 'Written twice.' }] }] })
    const delivered = await call('work_item_deliver', { token, post_mortem: { ...EMPTY_POST_MORTEM, keep: [{ refs: [`step ${PR}`, 'rule pr described'], text: 'the check' }] } })
    expect(delivered.error, delivered.text).toBe(false)
    await app.idle()

    await call('work_item_find', { text: 'CSV' })
    await call('workflow_get', {})
    await call('workflow_get', { stage: 'build' })
    await call('workflow_find', { text: 'PR' })
    await call('query_logs', { steps: [PR] })
    await call('query_logs', { rules: ['pr described'] })
    await call('workflow_retrospective', {})
    await stageAndApply(app, reviewer, DIR, [{ change: 'say why', ops: [{ op: 'add_rule', policy: 'pr', rule: { name: 'says why', rule: 'the PR says why', verified_by: 'reading it' } }] }])
    await call('workflow_stage', { action: 'show' })

    const events = await app.events(DIR)
    const item = Object.keys((await app.state(DIR)).workItems)[0]!
    // The judged measure has its step (it is dropped without an error when it can't be read).
    expect(events.find((event) => event.type === 'measures_judged')).toMatchObject({ measured: [{ occurrences: [{ step_guid: WORKFLOW.stages[0]!.steps[1]!.guid }] }] })
    said.push(...ports.reviewer.requests.map((request) => ({ from: `prompt ${request.kind}`, text: request.prompt })))
    said.push({ from: 'changes page', text: JSON.stringify(changesView(events)) }, { from: 'timeline', text: JSON.stringify(workItemView(events, item)!.timeline) }, { from: 'work items', text: JSON.stringify(projectView('p', events)!.work_items) })
    for (const { from, text } of said) {
      expect([from, numbersIn(text)]).toEqual([from, []])
      expect([from, GUIDS.filter((guid) => text.includes(guid))]).toEqual([from, []])
    }
  })

  it('refuses an old number with the name to use, in each tool that takes a step, stage or rule', async () => {
    const { call, ports } = await project()
    ports.reviewer.enqueue('labels', { accepted: true, why: 'Yes.' })
    const { value } = await call('work_item_start', { key: '#1', title: 't', description: 'd', labels: { large: false } })
    const token = value.agent_token
    const refusals = [
      await call('work_item_gate', { token, step: '1.1', text: 'x', self_check_report: check('test green') }),
      await call('work_item_gate', { token, step: TESTS, text: 'x', self_check_report: check('test 1.1') }),
      await call('work_item_skip', { token, step: '1.2', why: 'x' }),
      await call('work_item_redo', { token, steps: ['1.1'], why: 'x' }),
      await call('query_logs', { steps: ['1.2'] }),
      await call('workflow_get', { stage: '1' }),
    ]
    expect(refusals.map((refusal) => refusal.error)).toEqual(refusals.map(() => true))
    expect(refusals[0]!.text).toContain(TESTS)
    expect(refusals[1]!.text).toContain('test green')
    expect(refusals[2]!.text).toContain(PR)
    expect(refusals[3]!.text).toContain(TESTS)
    expect(refusals[4]!.text).toContain(PR)
    expect(refusals[5]!.text).toContain('build')
  })

  it('takes a name with or without its kind word', async () => {
    const { call } = await project()
    const { value } = await call('work_item_start', { key: '#1', title: 't', description: 'd' })
    const passed = await call('work_item_gate', { token: value.agent_token, step: `step ${TESTS}`, text: 'green', self_check_report: check('rule test green') })
    expect(passed.value.next.step).toBe(PR)
  })
})

describe('a rule after a rename (round 35, T8)', () => {
  it('is one rule in the log, the counts and its history', async () => {
    const { app, ports, call } = await project()
    ports.reviewer.enqueue('labels', { accepted: true, why: 'Yes.' }, { accepted: true, why: 'Yes.' })
    const reject = async (key: string, rule: string) => {
      const { value } = await call('work_item_start', { key, title: 't', description: 'd', labels: { large: false } })
      await call('work_item_gate', { token: value.agent_token, step: TESTS, text: 'green', self_check_report: check('test green') })
      ports.reviewer.enqueue('gate', { accepted: false, rule, why: `${key} says nothing.` })
      expect((await call('work_item_gate', { token: value.agent_token, step: PR, text: 'a PR', self_check_report: check(rule) })).text).toContain(rule)
    }
    await reject('#1', 'pr described')
    await stageAndApply(app, ports.reviewer, DIR, [{ change: 'a better name', ops: [{ op: 'change_rule', rule: 'pr described', name: 'explained' }, { op: 'change_policy', policy: 'pr', name: 'pull request' }] }])
    await reject('#2', '"pull request" explained')

    const verdicts = (await app.events(DIR)).filter((event): event is Extract<DrillmasterEvent, { type: 'gate_verdict' }> => event.type === 'gate_verdict' && !event.accepted)
    expect(new Set(verdicts.map((verdict) => verdict.rule)).size).toBe(1)
    const found = await call('query_logs', { rules: ['"pull request" explained'] })
    expect(found.text + JSON.stringify(found.value)).toContain('#1 says nothing.')
    expect(found.text + JSON.stringify(found.value)).toContain('#2 says nothing.')
    const guid = WORKFLOW.policies[1]!.rules[0]!.guid
    const history = await app.componentHistory(folderKey(DIR), guid)
    expect(JSON.stringify(history)).toContain('#1 says nothing.')
    expect(JSON.stringify(history)).toContain('#2 says nothing.')
    expect(history!.versions.map((version) => version.name)).toContain('"pull request" explained')
  })
})

describe('staging a reference to a part that is not there yet (round 35, T4)', () => {
  const early = { action: 'add', change: 'follow the naming rule', purpose: 'p', ops: [{ op: 'change_step', step: PR, instruction: 'Follow {{rule pr naming}} after {{step build "run the tests"}}.' }] }
  const rule = { action: 'add', change: 'add the naming rule', purpose: 'p', ops: [{ op: 'add_rule', policy: 'pr', rule: { name: 'naming', rule: 'the title names the change', verified_by: 'reading it' } }] }

  it('stages it, lists it as broken, refuses the hand-in, and mends it with the next change', async () => {
    const { app, ports, call } = await project()
    await ownerAsksToStage(app, DIR)
    const staged = await call('workflow_stage', early)
    expect(staged.error, staged.text).toBe(false)
    const place = `the instruction of step ${PR} has "{{rule pr naming}}", which names nothing in the workflow`
    const shown = await call('workflow_stage', { action: 'show' })
    expect(`${shown.text}\n${JSON.stringify(shown.value)}`).toContain('{{rule pr naming}}')
    const refused = await call('workflow_stage', { action: 'hand_in' })
    expect(refused.error).toBe(true)
    expect(refused.text).toContain(place)
    await ownerAsksToStage(app, DIR)
    expect((await call('workflow_stage', rule)).error).toBe(false)
    ports.reviewer.enqueue('stage_review', reviewOf())
    const handedIn = await call('workflow_stage', { action: 'hand_in' })
    expect(handedIn.error, handedIn.text).toBe(false)
  })

  it("stages it on Owner's later yes", async () => {
    const { app, call } = await project()
    const waiting = await call('workflow_stage', early)
    expect(waiting.error).toBe(true)
    await ownerAsksToStage(app, DIR)
    await call('workflow_stage', { action: 'show' })
    expect((await app.state(DIR)).staged?.changes.map((change) => change.change)).toEqual(['follow the naming rule'])
  })

  it('a step whose text has no rule has nothing to check, and passes', async () => {
    const { app, ports, call } = await project()
    await stageAndApply(app, ports.reviewer, DIR, [{ change: 'a step without rules', ops: [{ op: 'add_step', stage: 'build', after: '0', step: { name: 'look around', instruction: 'Read the code.', gate: 'self', report: [] } }] }])
    const { value } = await call('work_item_start', { key: '#1', title: 't', description: 'd' })
    const passed = await call('work_item_gate', { token: value.agent_token, step: 'build "look around"', text: 'read' })
    expect(passed.value).toMatchObject({ verdict: 'accepted', next: { step: TESTS } })
  })
})
