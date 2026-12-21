import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { Drillmaster } from '../../src/app.js'
import { folderKey } from '../../src/adapters/projects.js'
import { MemoryStore } from '../../src/adapters/stores.js'
import type { DrillmasterEvent } from '../../src/core/events.js'
import { legacyMigrateEvent } from '../../src/core/legacy/events.js'
import { legacyQuestionKey } from '../../src/core/legacy/fold.js'
import { replay, type ProjectState } from '../../src/core/state.js'
import { workflowOfWorkItem } from '../../src/core/work.js'
import { migrateWorkflow } from '../../src/core/workflow.js'
import { ProjectLog } from '../../src/projectLog.js'
import { VERSION } from '../../src/version.js'
import { testPorts, WORKFLOW_3 } from '../helpers.js'

// Round 33, T6: events written before 0.29.0 fold by the old rules, through the legacy folder only.

const recorded = JSON.parse(readFileSync(new URL('../fixtures/recordedFullLog.json', import.meta.url), 'utf8')) as {
  events: DrillmasterEvent[]
  state: Record<string, any>
}
const oldEvents = () => recorded.events.map((event) => legacyMigrateEvent(structuredClone(event)))
const json = <T>(value: T): T => JSON.parse(JSON.stringify(value))

/** The recorded state of 0.28.2, without the fields 0.29.0 removed, and with question keys by GUID. */
function recordedWithoutRemovedFields(now: ProjectState) {
  const then = structuredClone(recorded.state)
  delete then.goThrough
  delete then.goThroughVersions
  for (const item of Object.values<any>(then.workItems)) {
    delete item.last_update
    delete item.owner_approved_step_guids
    delete item.owner_gates_for_drillmaster
  }
  // The step setting update is dropped from each workflow document as it is read.
  for (const workflow of [then.workflow, ...then.versions]) for (const stage of workflow.stages) for (const step of stage.steps) delete step.update
  for (const field of ['ownerWordsJudged', 'ownerWordsUndecided', 'ownerComments']) {
    then[field] = Object.fromEntries(Object.entries<unknown>(then[field]).map(([key, value]) => [legacyQuestionKey(now, key), value]))
  }
  return then
}

/** The fields 0.29.0 adds, at their value for a log with no new events. */
function withoutNewFields(state: ProjectState) {
  const now = json(state) as any
  expect(now.ignoredItemEvents).toEqual([])
  delete now.ignoredItemEvents
  // No version before 0.29.0 has redo advice (D7).
  expect(now.redoAdvice).toEqual({})
  delete now.redoAdvice
  for (const item of Object.values<any>(now.workItems)) {
    expect(item.withdrawn).toBeNull()
    delete item.withdrawn
    // Before 0.29.0 the answer of each move told Agent the version: no notice waits (D5).
    expect(item.told_version).toBe(item.workflow_version)
    delete item.told_version
    // No redo before 0.29.0 (D9): every queue is empty.
    expect([item.redo, item.redo_head, item.redone]).toEqual([[], null, []])
    delete item.redo
    delete item.redo_head
    delete item.redone
    // No goto or upgrade of 0.29.0 before it (D17): no step is marked not done.
    expect(item.not_done).toEqual({})
    delete item.not_done
    // Where the item reached its own step (D15): an event of its own, new in the state.
    expect(item.reached_event).toEqual(expect.any(String))
    delete item.reached_event
    for (const assumption of item.assumptions) delete assumption.step_guid
  }
  return now
}

describe('the recorded full log of 0.28.2 (round 33, T6)', () => {
  it('gives the same state as before, except the removed fields', () => {
    const now = replay(oldEvents())
    expect(withoutNewFields(now)).toEqual(recordedWithoutRemovedFields(now))
  })

  it('gives the same state in the incremental fold as in replay, loaded event by event, and imported in one batch out of order', async () => {
    const events = oldEvents()
    const full = replay(events)
    const appended = new ProjectLog(new MemoryStore(), 'p', true)
    for (const event of events) await appended.append(event)
    expect((await appended.snapshot()).state).toStrictEqual(full)
    // The items' events come in before the workflow changes they wait for.
    const half = Math.floor(events.length / 2)
    const imported = new ProjectLog(new MemoryStore(), 'p', true)
    for (const event of events.slice(0, half)) await imported.append(event)
    await imported.importEvents([...events.slice(half)].reverse())
    expect((await imported.snapshot()).state).toStrictEqual(full)
  })

  it('is loaded without a change to a stored event, and with no update: no open item is on an older version', async () => {
    const ports = testPorts()
    const dir = '/projects/full-log'
    for (const event of recorded.events) await ports.store.append(folderKey(dir), structuredClone(event))
    const app = new Drillmaster(ports)
    await app.hook(dir, 'SessionStart', { session_id: 'new', source: 'startup' })
    const stored = await ports.store.read(folderKey(dir))
    const written = stored.filter((event) => event.drillmaster_version === VERSION)
    const key = (event: DrillmasterEvent) => `${event.at} ${event.id} ${event.type}`
    expect(stored.filter((event) => !written.includes(event)).sort((a, b) => key(a).localeCompare(key(b)))).toEqual([...recorded.events].sort((a, b) => key(a).localeCompare(key(b))))
    expect(written.length).toBeGreaterThan(0)
    expect(written.filter((event) => event.type === 'work_item_updated')).toEqual([])
  })
})

describe('an Owner gate that an old update gave to Drillmaster (round 33, D20)', () => {
  const V1 = migrateWorkflow(structuredClone(WORKFLOW_3))
  const V2 = { ...V1, version: '3.1.0', stages: V1.stages.map((stage) => (stage.n === 1 ? { ...stage, steps: stage.steps.map((step) => (step.n === 1 ? { ...step, instruction: 'Run npm test twice.' } : step)) } : stage)) }
  const [G11, G12] = V1.stages[0]!.steps.map((step) => step.guid)
  const G21 = V1.stages[1]!.steps[0]!.guid
  const at = (n: number) => `2026-10-01T10:00:${String(n).padStart(2, '0')}.000Z`
  /** An event of 0.28.2. */
  const old = (id: string, n: number, version: string, fields: Record<string, unknown>) => ({ id, at: at(n), workflow_version: version, drillmaster_version: '0.28.2', ...fields }) as unknown as DrillmasterEvent
  const item = { work_item_id: 'wi_1' }
  const verdict = (id: string, n: number, version: string, step: [number, number, string], fields: Record<string, unknown>) =>
    old(id, n, version, { type: 'gate_verdict', ...item, stage: step[0], step: step[1], step_guid: step[2], rule: null, why: 'w', done: false, ...fields })
  /** Through 2.1, which Owner approved; then an old update sent the item back to 1.1 on 3.1.0, and it came to 2.1 again. */
  const backAt21 = [
    old('init', 0, '3.0.0', { type: 'project_initialized', dir: '/p', workflow: V1 }),
    old('start', 1, '3.0.0', { type: 'work_item_started', ...item, issue: '#1', key: '#1', title: 't', description: 'd', token_hash: 'h', stage: 1, step: 1 }),
    verdict('v11', 2, '3.0.0', [1, 1, G11!], { accepted: true, by: 'agent', next: { stage: 1, step: 2 } }),
    verdict('v12', 3, '3.0.0', [1, 2, G12!], { accepted: true, by: 'agent', next: { stage: 2, step: 1 } }),
    old('sub21', 4, '3.0.0', { type: 'gate_submitted', ...item, stage: 2, step: 1, step_guid: G21, gate: 'owner', self_check: [], text: 'PR #7' }),
    old('wc', 5, '3.0.0', { type: 'workflow_changed', workflow: V2, reason: 'r', staged: { hand_in: 1, retro_ids: [], changes: [{ change: 'c', purpose: 'p', open_items: 'redo' }] }, go_through: [] }),
    verdict('v21', 6, '3.0.0', [2, 1, G21], { accepted: true, by: 'owner', via: 'chat', next: { stage: 3, step: 1 }, done: true }),
    old('upd', 7, '3.0.0', { type: 'work_item_updated', ...item, from_version: '3.0.0', to_version: '3.1.0', resumes_at: { stage: 1, step: 1, step_guid: G11 }, kept: [G12, G21], done: false }),
    verdict('v11b', 8, '3.1.0', [1, 1, G11!], { accepted: true, by: 'agent', next: { stage: 2, step: 1 } }),
    // The old code made 2.1 a Drillmaster gate here, so the hand-in waits for Drillmaster.
    old('sub21b', 9, '3.1.0', { type: 'gate_submitted', ...item, stage: 2, step: 1, step_guid: G21, gate: 'drillmaster', self_check: [{ rule: 'pr 1.1', accepted: true, evidence: 'e' }], text: 'PR #7 again' }),
  ]

  it('asks Owner again, and withdraws the waiting Drillmaster hand-in', () => {
    const state = replay(backAt21)
    const wi = state.workItems.wi_1!
    expect(wi).toMatchObject({ workflow_version: '3.1.0', stage: 2, step: 1, pending_gate: null, withdrawn: { kind: 'gate', event: 'sub21b', why: 'owner_gate' } })
    expect(wi).not.toHaveProperty('owner_gates_for_drillmaster')
    expect(workflowOfWorkItem(state, wi).stages[1]!.steps[0]!.gate).toBe('owner')
    expect(workflowOfWorkItem(state, wi).stages[1]!.steps[0]!.instruction).not.toMatch(/Owner approved this gate before/)
  })

  it('also withdraws it on an item already on the newest version', () => {
    const onNewest = backAt21.filter((event) => event.id !== 'wc' && event.id !== 'upd').map((event) => ({ ...event, workflow_version: '3.0.0' }) as DrillmasterEvent)
    expect(replay(onNewest).workItems.wi_1).toMatchObject({ pending_gate: null, withdrawn: { event: 'sub21b', why: 'owner_gate' } })
  })

  it('keeps the result of a hand-in Drillmaster judged before 0.29.0: it stays passed, and the item stays where it was', () => {
    const judged = [...backAt21, verdict('v21b', 10, '3.1.0', [2, 1, G21], { accepted: true, by: 'drillmaster', next: { stage: 3, step: 1 }, done: true })]
    expect(replay(judged).workItems.wi_1).toMatchObject({ gates_done: true, withdrawn: null, passed_step_guids: expect.arrayContaining([G21]) })
  })

  it('folds an old rejection that sent the work back, as before', () => {
    const back = [...backAt21.slice(0, 4), verdict('rej', 4, '3.0.0', [2, 1, G21], { accepted: false, by: 'drillmaster', next: { stage: 1, step: 1 } })]
    expect(replay(back).workItems.wi_1).toMatchObject({ stage: 1, step: 1 })
  })
})

describe('only the legacy folder reads the old forms (round 33, D20)', () => {
  const REMOVED = /owner_gates_for_drillmaster|owner_approved_step_guids|last_update|OWNER_APPROVED_ONCE|ownerApprovedOnceLines|go_through|goThrough|open_items|went_through|updateOnReaching|openItemsAnswer|goThroughSteps|levelBetween|backToThisOrEarlierStep|back_to/
  const filesUnder = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const full = path.join(dir, name)
      return statSync(full).isDirectory() ? filesUnder(full) : /\.tsx?$/.test(name) ? [full] : []
    })
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '../..')

  it('finds no use of a removed name outside the legacy folder', () => {
    const legacy = path.join(root, 'src', 'core', 'legacy')
    const uses = [...filesUnder(path.join(root, 'src')), ...filesUnder(path.join(root, 'viewer', 'src'))]
      .filter((file) => !file.startsWith(legacy))
      .flatMap((file) => readFileSync(file, 'utf8').split(/\r?\n/).flatMap((line, index) => (REMOVED.test(line) ? [`${path.relative(root, file)}:${index + 1}: ${line.trim()}`] : [])))
    expect(uses).toEqual([])
  })

  it('names each export that code outside the folder imports with legacy', () => {
    const legacy = path.join(root, 'src', 'core', 'legacy')
    const imported = [...filesUnder(path.join(root, 'src')), ...filesUnder(path.join(root, 'test'))]
      .filter((file) => !file.startsWith(legacy))
      .flatMap((file) => [...readFileSync(file, 'utf8').matchAll(/import \{([^}]*)\} from '[^']*\/legacy\/[^']*'/g)].flatMap((match) => match[1]!.split(',').map((name) => name.trim().split(/\s+as\s+/)[0]!.replace(/^type\s+/, ''))))
    expect(imported.length).toBeGreaterThan(0)
    expect(imported.filter((name) => name && !name.startsWith('legacy'))).toEqual([])
  })

  it('has a README that says the folder is made to be removed', () => {
    expect(readFileSync(path.join(root, 'src', 'core', 'legacy', 'README.md'), 'utf8')).toMatch(/delete the folder/i)
  })
})
