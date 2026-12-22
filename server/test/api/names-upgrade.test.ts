import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { randomIds, steppingClock } from '../../src/adapters/clocks.js'
import { folderKey } from '../../src/adapters/projects.js'
import { Drillmaster } from '../../src/app.js'
import { changesView } from '../../src/core/changesPage.js'
import type { DrillmasterEvent } from '../../src/core/events.js'
import { rulesOfStep, showText } from '../../src/core/refs.js'
import { whyNotReady } from '../../src/core/retro.js'
import { workItemPageView } from '../../src/core/workItemPage.js'
import { MIGRATION_STAGE_GUID, MIGRATION_STEP_GUID, type WorkflowDocument } from '../../src/core/workflow.js'
import { workflowPageView } from '../../src/core/workflowPage.js'
import { EMPTY_POST_MORTEM, ownerAsksToStage, ownerDecides, reviewOf, testPorts } from '../helpers.js'

// Round 35, T7: two projects that Drillmaster 0.30.0 wrote, opened by this version.
interface FrozenProject {
  dir: string
  tokens: Record<string, string>
  events: DrillmasterEvent[]
}
const { projects } = JSON.parse(readFileSync(new URL('../fixtures/project030.json', import.meta.url), 'utf8')) as { projects: Record<'staged' | 'no_stages', FrozenProject> }
const MIGRATION = 'migration (please delete)'

type OldStep = { guid: string; rules: string[] }
type OldVersion = { version: string; stages: { steps: OldStep[] }[]; policies: { name: string; rules: { guid: string; id: string }[] }[] }
const oldVersions = projects.staged.events.flatMap((event) => ('workflow' in event ? [event.workflow as unknown as OldVersion] : []))
const oldRulesOf = (version: OldVersion, step: OldStep) => step.rules.map((named) => version.policies.flatMap((policy) => policy.rules.map((rule) => ({ ...rule, ref: `${policy.name} ${rule.id}` }))).find((rule) => rule.ref === named)!.guid)

async function open(name: 'staged' | 'no_stages') {
  const { dir, tokens, events } = structuredClone(projects[name])
  // Its clock and ids go on after the frozen log, as they do on an upgraded project.
  const ports = { ...testPorts(), clock: steppingClock('2026-12-20T10:00:00Z'), ids: randomIds }
  for (const event of events) await ports.store.append(folderKey(dir), event)
  const app = new Drillmaster(ports)
  const call = async (tool: string, args: Record<string, unknown>) => {
    const result = await app.callTool(dir, tool, args)
    return { error: result.isError === true, text: result.content[0]!.text as string, value: (result.structuredContent ?? {}) as Record<string, any> }
  }
  const itemOf = async (key: string) => Object.values((await app.state(dir)).workItems).find((item) => item.key === key)!
  const accepts = () => ports.reviewer.enqueue('gate', { accepted: true, rule: null, why: 'Fine.' })
  /** Hands in the gate of the item's step, with every rule it checks, until it is delivered. */
  const finish = async (key: string) => {
    const token = tokens[key]!
    for (let turn = 0; turn < 12; turn++) {
      const status = (await call('work_item_status', { token })).value
      if ((await itemOf(key)).gates_done) break
      const item = await itemOf(key)
      const workflow = (await app.state(dir)).versions.find((version) => version.version === item.workflow_version)!
      const step = workflow.stages.find((stage) => stage.n === item.stage)?.steps.find((candidate) => candidate.n === item.step)
      if (item.pending_gate?.gate === 'owner') {
        await ownerDecides(app, dir, () => 'Approve')
        continue
      }
      accepts()
      const checks = step && step.gate !== 'owner' ? { self_check_report: rulesOfStep(workflow, step).map((rule) => ({ rule: rule.ref, accepted: true, evidence: 'checked' })) } : {}
      const handedIn = await call('work_item_gate', { token, step: status.step, text: 'done', ...checks })
      expect(handedIn.error, handedIn.text).toBe(false)
      expect(handedIn.text).not.toContain(MIGRATION)
    }
    const delivered = await call('work_item_deliver', { token, post_mortem: EMPTY_POST_MORTEM })
    expect(delivered.error, delivered.text).toBe(false)
    await app.idle()
  }
  return { app, ports, dir, tokens, call, itemOf, finish, accepts }
}

describe('a project of 0.30.0, opened by this version (round 35, T7)', () => {
  it('gives each step of each version the rules it had, in their order', async () => {
    const { app, dir } = await open('staged')
    const { versions } = await app.state(dir)
    expect(versions.map((version) => version.version)).toEqual(oldVersions.map((version) => version.version))
    for (const [index, old] of oldVersions.entries())
      for (const step of old.stages.flatMap((stage) => stage.steps)) {
        const now = versions[index]!.stages.flatMap((stage) => stage.steps).find((candidate) => candidate.guid === step.guid)!
        expect(rulesOfStep(versions[index]!, now).map((rule) => rule.guid)).toEqual(oldRulesOf(old, step))
      }
  })

  it('makes each name one of its list, and keeps literal braces as text', async () => {
    const { app, dir } = await open('staged')
    const workflow = (await app.state(dir)).workflow!
    expect(workflow.stages.map((stage) => stage.name)).toEqual(['build', 'build (2)', 'review', MIGRATION])
    expect(workflow.stages[0]!.steps.map((step) => step.name)).toEqual(['write tests', 'check', 'check (2)', 'tell users'])
    expect(showText(workflow, workflow.stages[0]!.purpose)).toBe('the change works, in \\{{ braces }}')
    expect(workflow.policies[1]!.rules[1]).toMatchObject({ name: '2', rule: 'CI reads $\\{{ github.ref }}', verified_by: '`$\\{{ secrets.TOKEN }}` is not printed' })
  })

  it('moves no item, and keeps what each answered to the label that was called never', async () => {
    const { app, dir, itemOf } = await open('staged')
    expect([await itemOf('#2'), await itemOf('#3'), await itemOf('#4')].map((item) => [item.stage, item.step, item.pending_gate?.gate ?? null, item.workflow_version])).toEqual([
      [1, 2, null, '1.1.0'],
      [1, 3, 'drillmaster', '1.1.0'],
      [3, 1, 'owner', '1.1.0'],
    ])
    const { labels } = (await app.state(dir)).workflow!
    expect(labels.map((label) => label.name)).toEqual(['never_2', 'never_'])
    const answers = async (key: string) => {
      const given = (await itemOf(key)).labels as Record<string, { value: boolean }>
      return labels.map((label) => given[label.guid]!.value)
    }
    expect(await Promise.all(['#2', '#3', '#4'].map(answers))).toEqual([
      [true, false],
      [false, false],
      [false, true],
    ])
  })

  it.each(['#2', '#3', '#4'])('delivers the open item %s without the step of the migration', async (key) => {
    const { app, dir, finish, itemOf } = await open('staged')
    await finish(key)
    const item = await itemOf(key)
    expect(item.status).toBe('delivered')
    expect(item.passed_step_guids).not.toContain(MIGRATION_STEP_GUID)
    const page = JSON.stringify(workItemPageView(await app.events(dir), item.work_item_id))
    expect(page).not.toContain(MIGRATION)
    expect(page).not.toContain('replace old references')
  })

  it('stages nothing: the staged change and its hand-in are dropped, and stay findable', async () => {
    const { app, dir, call } = await open('staged')
    expect((await app.state(dir)).staged).toBeNull()
    expect((await call('workflow_stage', { action: 'show' })).value).toMatchObject({ staged: null })
    const found = (await call('query_logs', { kinds: ['deprecated'] })).value.records as Record<string, unknown>[]
    expect(found.length).toBeGreaterThan(0)
  })

  it('shows the migration stage on the Workflow page, and in no change of a version and no delivered item', async () => {
    const { app, dir, itemOf } = await open('staged')
    const events = await app.events(dir)
    expect(JSON.stringify(workflowPageView(events))).toContain(MIGRATION)
    expect(JSON.stringify(changesView(events))).not.toContain(MIGRATION)
    expect(JSON.stringify(workItemPageView(events, (await itemOf('#1')).work_item_id))).not.toContain(MIGRATION)
  })

  it('is ready to hand in at once, and names the unused rule once the migration stage is deleted', async () => {
    const { app, ports, dir, call } = await open('staged')
    const { versions, workflow } = await app.state(dir)
    for (const version of versions) expect(whyNotReady(version as WorkflowDocument)).toBeUndefined()
    const listed = showText(workflow!, workflow!.stages.at(-1)!.steps[0]!.instruction)
    expect(listed).toContain('- test 1.2: {{rule test 1.2}} (used by no other step)')
    expect(listed).toContain('- 1.3: {{step build "check (2)"}}')
    expect(workflow!.stages.at(-1)!.guid).toBe(MIGRATION_STAGE_GUID)

    const stage = async (args: Record<string, unknown>) => {
      await ownerAsksToStage(app, dir)
      return call('workflow_stage', args)
    }
    const renamed = await stage({ action: 'add', change: 'name the test rule', purpose: 'p', ops: [{ op: 'change_rule', rule: 'test 1.1', name: 'run green', text: 'the tests run green, see {{step build "write tests"}}' }] })
    expect(renamed.error, renamed.text).toBe(false)
    const deleted = await stage({ action: 'add', change: 'delete the migration stage', purpose: 'p', ops: [{ op: 'remove_stage', stage: MIGRATION }] })
    expect(deleted.error, deleted.text).toBe(false)
    const refused = await call('workflow_stage', { action: 'hand_in' })
    expect(refused.error).toBe(true)
    expect(refused.text).toContain('- rule test 1.2 is used by no step.')
    expect(refused.text).not.toContain('run green')
    await stage({ action: 'add', change: 'drop the unused rule', purpose: 'p', ops: [{ op: 'remove_rule', rule: 'test 1.2' }] })
    ports.reviewer.enqueue('stage_review', reviewOf())
    const handedIn = await call('workflow_stage', { action: 'hand_in' })
    expect(handedIn.error, handedIn.text).toBe(false)
    await ownerDecides(app, dir, (question) => (question.startsWith('Hand-in ') ? 'Approve' : undefined))
    const applied = await call('workflow_stage', { action: 'apply' })
    expect(applied.error, applied.text).toBe(false)
    expect((await app.state(dir)).workflow!.stages.map((each) => each.name)).toEqual(['build', 'build (2)', 'review'])
  })

  it('a rule that is removed while the migration stage is there reads (removed) in its list', async () => {
    const { app, ports, dir, call } = await open('staged')
    await ownerAsksToStage(app, dir)
    await call('workflow_stage', { action: 'add', change: 'drop the unused rule', purpose: 'p', ops: [{ op: 'remove_rule', rule: 'test 1.2' }] })
    ports.reviewer.enqueue('stage_review', reviewOf())
    expect((await call('workflow_stage', { action: 'hand_in' })).error).toBe(false)
    await ownerDecides(app, dir, (question) => (question.startsWith('Hand-in ') ? 'Approve' : undefined))
    await call('workflow_stage', { action: 'apply' })
    const stage = await call('workflow_get', { stage: MIGRATION })
    expect(JSON.stringify(stage.value)).toContain('- test 1.2: (removed)')
  })

  it('without stages: an open item and a new one do the built-in step 0.1', async () => {
    const { app, dir, finish, call, itemOf, tokens } = await open('no_stages')
    expect((await app.state(dir)).workflow!.stages).toEqual([])
    expect((await call('work_item_status', { token: tokens['#9'] })).value.step).toBe('0.1')
    await finish('#9')
    expect((await itemOf('#9')).status).toBe('delivered')
    const started = await call('work_item_start', { key: '#10', title: 'a new item', description: 'd' })
    expect(started.value.step).toBe('0.1')
    tokens['#10'] = started.value.agent_token
    await finish('#10')
    expect((await itemOf('#10')).status).toBe('delivered')
  })
})
