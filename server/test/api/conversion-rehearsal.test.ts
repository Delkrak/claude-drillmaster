import { afterAll, describe, expect, it } from 'vitest'
import { folderKey } from '../../src/adapters/projects.js'
import { Drillmaster } from '../../src/app.js'
import { convertLog, CONVERSIONS, LogConverter, type Conversion } from '../../src/core/deprecated/index.js'
import type { DrillmasterEvent } from '../../src/core/events.js'
import { upgradeEventsOf } from '../../src/core/placement.js'
import { guidFromSeed } from '../../src/core/refs.js'
import { filesOfWriter } from '../../src/core/repositoryLayout.js'
import { foldState } from '../../src/core/state.js'
import type { WorkflowDocument } from '../../src/core/workflow.js'
import { OLD_LOGS } from '../fixtures/oldLogs.js'
import { EMPTY_POST_MORTEM, ownerDecides, seedWorkflow, testPorts, WORKFLOW_3 } from '../helpers.js'

/**
 * Round 34, T8: a rehearsal of the next release that changes the data (issue #94). Its conversion
 * renames the policies, moves each step's rules into its instruction, renames the label `ui`, and
 * adds a last stage that never applies. Only this conversion knows the old forms: nothing else in
 * Drillmaster is changed for it.
 */
const newPolicy = (name: string) => (name.endsWith('-policy') ? name : `${name}-policy`)
const LAST = 'migration (please delete)'
const ruleOf = (workflow: WorkflowDocument | undefined, ref: string) => {
  const [policy, id] = ref.trim().split(' ')
  return workflow?.policies.find((candidate) => candidate.name === policy)?.rules.find((rule) => rule.id === id)
}
const REHEARSAL: Conversion = {
  release: '9.0.0',
  workflow(raw) {
    const workflow = raw as WorkflowDocument
    const texts = (refs: readonly string[]) => refs.map((ref) => ruleOf(workflow, ref)?.rule ?? workflow.policies.flatMap((policy) => policy.rules).find((rule) => rule.guid === ref)?.rule).filter(Boolean)
    const labels = workflow.labels.map((label) => (label.name === 'ui' ? { ...label, name: 'screen' } : label))
    const stages = workflow.stages.map((stage) => ({
      ...stage,
      steps: stage.steps.map((step) => ({ ...step, rules: [], ...(step.if ? { if: step.if.replace(/\bui\b/g, 'screen') } : {}), instruction: [step.instruction, ...texts(step.rules).map((text) => `Rule: ${text}`)].join('\n') })),
    }))
    const seen = stages.some((stage) => stage.name === LAST)
    const never = labels[0] && `${labels[0].name} and not ${labels[0].name}`
    const last = { guid: guidFromSeed('rehearsal:stage'), n: stages.length + 1, name: LAST, purpose: 'to delete', ...(never ? { if: never } : {}), steps: [{ guid: guidFromSeed('rehearsal:step'), n: 1, name: 'nothing', instruction: 'Nothing.', gate: 'self' as const, rules: [], report: [] }] }
    return { ...workflow, labels, policies: workflow.policies.map((policy) => ({ ...policy, name: newPolicy(policy.name) })), stages: seen || !never ? stages : [...stages, last] }
  },
  event(event, versions) {
    // A rule is found by its old name in the version before the conversion; its GUID is the same after it.
    const guidOf = (ref: string) => ref.split(',').map((one) => ruleOf(versions.before(event.workflow_version), one)?.guid ?? one.trim()).join(', ')
    if (event.type === 'gate_verdict' && event.rule) return { ...event, rule: guidOf(event.rule) }
    if (event.type === 'gate_submitted') return { ...event, self_check: event.self_check.map((check) => ({ ...check, rule: guidOf(check.rule) })) }
    if (event.type === 'labels_reported') return { ...event, labels: event.labels.map((label) => (label.name === 'ui' ? { ...label, name: 'screen' } : label)) }
    return /^(change_staged|stage_)/.test(event.type) ? undefined : event
  },
}
const WITH_REHEARSAL = [...CONVERSIONS, REHEARSAL]

describe('the recorded log of 0.28.2 under the conversion', () => {
  const written = OLD_LOGS.recordedFullLog()
  const before = convertLog(written)
  const after = new LogConverter(WITH_REHEARSAL).all(written)
  const [was, now] = [foldState(before), foldState(after)]

  it('moves no work item', () => {
    expect(upgradeEventsOf(now)).toEqual([])
    const places = (state: typeof was) => Object.values(state.workItems).map((item) => [item.work_item_id, item.workflow_version, item.stage, item.step, item.gates_done, item.status, item.passed_step_guids])
    expect(places(now)).toEqual(places(was))
  })

  it('changes no line of a repository file: the events are published as they were written', () => {
    const lines = (state: typeof was) => {
      const { items, ...rest } = filesOfWriter(written, state, 'shop', 'w_a')
      return { ...rest, items: items.map(({ files, complete, branch }) => ({ files, complete, branch })) }
    }
    expect(lines(now)).toEqual(lines(was))
    expect(lines(now).items.length).toBeGreaterThan(0)
  })

  it('finds the rule of a verdict and of a self check, and keeps the value of a renamed label', () => {
    const rules = new Set(now.versions.flatMap((version) => version.policies.flatMap((policy) => policy.rules.map((rule) => rule.guid))))
    const named = after.flatMap((event) => (event.type === 'gate_verdict' && event.rule ? event.rule.split(', ') : event.type === 'gate_submitted' ? event.self_check.map((check) => check.rule) : []))
    expect(named.length).toBeGreaterThan(5)
    expect(named.filter((rule) => !rules.has(rule))).toEqual([])
    const values = (state: typeof was) => Object.values(state.workItems).flatMap((item) => Object.entries(item.labels).map(([guid, label]) => [item.work_item_id, guid, label.value]))
    expect(values(now)).toEqual(values(was))
    expect(values(now).length).toBeGreaterThan(0)
  })

  it('gives the added stage the same GUIDs in each version and on each machine', () => {
    const guids = (state: typeof was) => state.versions.flatMap((version) => version.stages.filter((stage) => stage.name === LAST).map((stage) => [stage.guid, stage.steps[0]!.guid]))
    const other = foldState(new LogConverter(WITH_REHEARSAL).all(JSON.parse(JSON.stringify(written)) as DrillmasterEvent[]))
    expect(guids(now).length).toBeGreaterThan(1)
    expect(new Set(guids(now).map(String)).size).toBe(1)
    expect(guids(other)).toEqual(guids(now))
  })
})

describe('an open work item under the conversion', () => {
  const dir = '/projects/rehearsal'
  const apps: Drillmaster[] = []
  afterAll(async () => void (await Promise.all(apps.map((app) => app.idle()))))

  it('has its waiting gate judged, and is delivered from the last real step', async () => {
    const ports = testPorts()
    const serve = (conversions?: readonly Conversion[]) => {
      const app = new Drillmaster(ports, { checkLog: true, ...(conversions ? { conversions } : {}) })
      apps.push(app)
      return app
    }
    await seedWorkflow(ports, dir, { ...WORKFLOW_3, labels: [{ guid: 'g-ui', name: 'ui', description: 'It changes a screen.' }] })
    const old = serve()
    const ok = async (app: Drillmaster, tool: string, args: Record<string, unknown>) => {
      const result = await app.callTool(dir, tool, args)
      if (result.isError) throw new Error(`${tool}: ${result.content[0]?.text}`)
      return result.structuredContent as Record<string, any>
    }
    const { agent_token: token, work_item_id: id } = await ok(old, 'work_item_start', { key: '#5', title: 'export', description: 'd', labels: { ui: true } })
    const check = (rule: string) => [{ rule, accepted: true, evidence: 'checked' }]
    await ok(old, 'work_item_gate', { token, step: '1.1', self_check_report: check('test 1.1'), text: 'green' })
    await ok(old, 'work_item_gate', { token, step: '1.2', self_check_report: check('pr 1.1'), text: 'described' })
    await ok(old, 'work_item_gate', { token, step: '2.1', self_check_report: [], text: 'PR #7' })
    await old.idle()

    const now = serve(WITH_REHEARSAL)
    const item = async () => (await now.state(dir)).workItems[id as string]!
    expect(await item()).toMatchObject({ stage: 2, step: 1, pending_gate: { gate: 'owner' } })
    expect(Object.values((await item()).labels)).toMatchObject([{ name: 'screen', value: true }])
    await ownerDecides(now, dir, () => 'Approve')
    expect(await item()).toMatchObject({ gates_done: true })
    await ok(now, 'work_item_deliver', { token, post_mortem: EMPTY_POST_MORTEM })
    expect(await item()).toMatchObject({ status: 'delivered' })
    expect((await ports.store.read(folderKey(dir))).some((event) => event.type === 'work_item_updated' || event.type === 'deprecated')).toBe(false)
  })
})
