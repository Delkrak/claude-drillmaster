import { describe, expect, it } from 'vitest'
import { MemoryStore } from '../../src/adapters/stores.js'
import type { DrillmasterEvent } from '../../src/core/events.js'
import { applyWorkflowOps } from '../../src/core/retro.js'
import { replay } from '../../src/core/state.js'
import { ProjectLog } from '../../src/projectLog.js'
import { VERSION } from '../../src/version.js'
import { WORKFLOW_DM } from '../helpers.js'

// Round 33, T5: two machines write events on the same work item, and each imports the other's. The
// fold decides where the item is, so both machines get the same state from the merged log, and the
// incremental fold gives what `replay` gives.

const P = 'p1'
const V1 = WORKFLOW_DM
const V2 = { ...applyWorkflowOps(V1, [{ op: 'change_step', step: '1.1', instruction: 'Run npm test twice.' }]), version: '1.1.0' }
const [G11, G12] = V1.stages[0]!.steps.map((step) => step.guid)

const at = (second: number) => `2026-12-01T10:00:${String(second).padStart(2, '0')}.000Z`
/** An event this Drillmaster writes: it follows the rules of round 33. */
const ev = (id: string, second: number, version: string, fields: Record<string, unknown>) => ({ id, at: at(second), workflow_version: version, drillmaster_version: VERSION, ...fields }) as unknown as DrillmasterEvent
const item = { work_item_id: 'wi_1' }

const init = ev('init', 0, '1.0.0', { type: 'project_initialized', dir: '/p', workflow: V1 })
const start = ev('start', 1, '1.0.0', { type: 'work_item_started', ...item, issue: '#1', key: '#1', title: 't', description: 'd', token_hash: 'h', stage: 1, step: 1 })
const v2 = (second: number) => ev('v2', second, '1.0.0', { type: 'workflow_changed', workflow: V2, reason: 'test twice', staged: { hand_in: 1, retro_ids: [], changes: [{ change: 'test twice', purpose: 'p' }] } })
const update = (id: string, second: number) =>
  ev(id, second, '1.0.0', { type: 'work_item_updated', ...item, from_version: '1.0.0', to_version: '1.1.0', from_step_guid: G11, resumes_at: { stage: 1, step: 1, step_guid: G11 }, kept: [], done: false })
/** Agent passes step 1.1 by its self check: the hand-in and the verdict that names it. */
const pass11 = (prefix: string, second: number, version: string) => [
  ev(`${prefix}_submitted`, second, version, { type: 'gate_submitted', ...item, stage: 1, step: 1, step_guid: G11, gate: 'self', self_check: [{ rule: 'test 1.1', accepted: true, evidence: 'green' }], text: 'green' }),
  ev(`${prefix}_verdict`, second + 1, version, { type: 'gate_verdict', ...item, stage: 1, step: 1, step_guid: G11, accepted: true, by: 'agent', why: 'Self check passed', rule: null, next: { stage: 1, step: 2 }, done: false, submitted_event: `${prefix}_submitted` }),
]
const delivered = (second: number, version: string) => ev('delivered', second, version, { type: 'work_item_delivered', ...item, summary: 'done' })

const byTime = (events: readonly DrillmasterEvent[]) => [...events].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))

/** The state a machine folds: its own events, then the other machine's, imported. */
async function machine(own: readonly DrillmasterEvent[], other: readonly DrillmasterEvent[]) {
  const store = new MemoryStore()
  const log = new ProjectLog(store, P, true)
  for (const event of own) await log.append(event)
  await log.importEvents([...other])
  return (await log.snapshot()).state
}

/** Both machines, each importing the other's events, and a full fold of the merged log: one state. */
async function merged(common: readonly DrillmasterEvent[], onA: readonly DrillmasterEvent[], onB: readonly DrillmasterEvent[]) {
  const a = await machine([...common, ...onA], onB)
  const b = await machine([...common, ...onB], onA)
  const full = replay(byTime([...common, ...onA, ...onB]))
  expect(a).toStrictEqual(full)
  expect(b).toStrictEqual(full)
  return full.workItems.wi_1!
}

describe('two machines (round 33, T5)', () => {
  it('both upgrade the same item, and each passes the step before the import, in both orders: one update has effect, and the step is passed once', async () => {
    for (const [first, second] of [
      [3, 6],
      [6, 3],
    ] as const) {
      const onA = [update('upd_a', first), ...pass11('a', first + 1, '1.1.0')]
      const onB = [update('upd_b', second), ...pass11('b', second + 1, '1.1.0')]
      const after = await merged([init, start, v2(2)], onA, onB)
      expect(after).toMatchObject({ workflow_version: '1.1.0', stage: 1, step: 2 })
      expect(after.passed_step_guids).toEqual([G11])
    }
  })

  it('withdraws a hand-in whose envelope is the old version when the update sorts before it, so its late verdict has no effect', async () => {
    // Machine B does not know 1.1.0 yet, and passes 1.1 on 1.0.0; machine A's update sorts before it.
    const after = await merged([init, start], [v2(2), update('upd_a', 3)], pass11('b', 4, '1.0.0'))
    expect(after).toMatchObject({ workflow_version: '1.1.0', stage: 1, step: 1, pending_gate: null, passed_step_guids: [], withdrawn: { kind: 'gate', event: 'b_submitted' } })
  })

  it('keeps a hand-in made on the old version before the update, and its verdict', async () => {
    const after = await merged([init, start], [v2(5), update('upd_a', 6)], pass11('b', 3, '1.0.0'))
    expect(after).toMatchObject({ workflow_version: '1.1.0', stage: 1, step: 2, passed_step_guids: [G11] })
  })

  it('a delivery on one machine and an upgrade on the other, in both orders: the delivery always has effect, and an update after it none', async () => {
    const updateFirst = await merged([init, start], [v2(2), update('upd_a', 3)], [delivered(4, '1.0.0')])
    expect(updateFirst).toMatchObject({ status: 'delivered', workflow_version: '1.1.0' })
    const deliveryFirst = await merged([init, start], [v2(2), update('upd_a', 5)], [delivered(4, '1.0.0')])
    expect(deliveryFirst).toMatchObject({ status: 'delivered', workflow_version: '1.0.0' })
  })

  it('folds an update that a machine with a late clock wrote before its version, after that version', async () => {
    // Machine B's clock is late: its update sorts before the workflow_changed it moves to.
    const after = await merged([init, start], [v2(5)], [update('upd_b', 4)])
    expect(after).toMatchObject({ workflow_version: '1.1.0', stage: 1, step: 1 })
    const state = replay(byTime([init, start, v2(5), update('upd_b', 4)]))
    expect(state.ignoredItemEvents).toEqual([])
  })

  it('ignores an update to a version the log does not have, and one to a version that is not newer', async () => {
    const noVersion = replay(byTime([init, start, update('upd', 3)]))
    expect(noVersion.workItems.wi_1).toMatchObject({ workflow_version: '1.0.0' })
    expect(noVersion.ignoredItemEvents.map((ignored) => ignored.event)).toEqual(['upd'])
    const twice = replay(byTime([init, start, v2(2), update('upd_1', 3), update('upd_2', 4)]))
    expect(twice.workItems.wi_1).toMatchObject({ workflow_version: '1.1.0' })
    expect(twice.ignoredItemEvents.map((ignored) => ignored.event)).toEqual(['upd_2'])
  })

  it('folds a workflow change appended to the log in full, so the incremental fold gives what replay gives', async () => {
    const store = new MemoryStore()
    const log = new ProjectLog(store, P, true)
    for (const event of [init, start, update('upd_b', 3)]) await log.append(event)
    await log.append(v2(4))
    expect((await log.snapshot()).state).toStrictEqual(replay(byTime([init, start, update('upd_b', 3), v2(4)])))
    expect((await log.snapshot()).state.workItems.wi_1).toMatchObject({ workflow_version: '1.1.0' })
  })

  it('places the item on the step with the GUID its hand-in names, whatever the number', () => {
    const state = replay(byTime([init, start, v2(2), update('upd', 3), ...pass11('a', 4, '1.1.0')]))
    expect(state.workItems.wi_1).toMatchObject({ stage: 1, step: 2, positions: expect.arrayContaining([expect.objectContaining({ step_guid: G12 })]) })
  })
})
