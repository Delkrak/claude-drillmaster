import { describe, expect, it } from 'vitest'
import { placeItem, type PlacedItem } from '../../src/core/placement.js'
import { migrateWorkflow } from '../../src/core/deprecated/workflow.js'
import { type WorkflowDocument } from '../../src/core/workflow.js'

// Round 33, T2: where an open work item goes when it moves to the newest workflow version (D2).

/** A step of the tests' workflows, by a short name that is also its GUID. */
type StepSpec = string | { name: string; if?: string; gate?: 'self' | 'drillmaster' | 'owner' }

/** A workflow of these stages, each a list of steps; a step's GUID is its name. */
function workflowOf(version: string, stages: StepSpec[][], labels: string[] = []): WorkflowDocument {
  return migrateWorkflow({
    version,
    objective: { text: 'o', measures: [] },
    stages: stages.map((steps, index) => ({
      guid: `stage-${index + 1}`,
      n: index + 1,
      name: `stage ${index + 1}`,
      purpose: 'p',
      steps: steps.map((spec, at) => {
        const step = typeof spec === 'string' ? { name: spec } : spec
        return { guid: step.name, n: at + 1, name: step.name, instruction: 'i', gate: step.gate ?? 'self', rules: [], report: [], ...(step.if ? { if: step.if } : {}) }
      }),
    })),
    policies: [],
    labels: labels.map((name) => ({ guid: `label-${name}`, name, description: name })),
    tool_captures: [],
    measures: [],
  })
}

const item = (stage: number | null, step: number | null, passed: string[], extra: Partial<PlacedItem> = {}): PlacedItem => ({
  stage,
  step,
  gates_done: stage === null,
  passed_step_guids: passed,
  skipped_step_guids: [],
  condition_skipped_step_guids: [],
  labels: {},
  ...extra,
})

describe('placeItem (round 33, D2)', () => {
  it('keeps the item on its own step when the new version has it, under its new number', () => {
    const from = workflowOf('1.0.0', [['a', 'b', 'c']])
    const to = workflowOf('2.0.0', [['new', 'a', 'b', 'c']])
    const placed = placeItem(from, to, item(1, 3, ['a', 'b']))
    expect(placed).toMatchObject({ stage: 1, step: 4, step_guid: 'c', done: false, own_step_removed: false, passed_step_guids: ['a', 'b'] })
    // The step the new version added before the item is not done.
    expect(placed.not_done_before).toEqual([{ guid: 'new', why: 'added' }])
  })

  it('keeps the item on a changed step: the step is the same step, by GUID', () => {
    const from = workflowOf('1.0.0', [['a', 'b']])
    const to = migrateWorkflow({ ...from, version: '1.1.0', stages: [{ ...from.stages[0]!, steps: from.stages[0]!.steps.map((step) => (step.guid === 'b' ? { ...step, instruction: 'new text' } : step)) }] })
    expect(placeItem(from, to, item(1, 2, ['a']))).toMatchObject({ stage: 1, step: 2, step_guid: 'b', passed_step_guids: ['a'] })
  })

  it('sends the item to the step after its last completed step that both versions have, when the new version removed its own step', () => {
    const from = workflowOf('1.0.0', [['a', 'b', 'c', 'd']])
    const to = workflowOf('2.0.0', [['a', 'b', 'd']])
    const placed = placeItem(from, to, item(1, 3, ['a', 'b']))
    // All passes stay: it does nothing again.
    expect(placed).toMatchObject({ stage: 1, step: 3, step_guid: 'd', own_step_removed: true, passed_step_guids: ['a', 'b'] })
  })

  it('sends the item to the first step when no completed step is in both versions', () => {
    const from = workflowOf('1.0.0', [['a', 'b', 'c']])
    const to = workflowOf('2.0.0', [['x', 'y']])
    expect(placeItem(from, to, item(1, 2, ['a']))).toMatchObject({ stage: 1, step: 1, step_guid: 'x', own_step_removed: true, passed_step_guids: [] })
  })

  it('passes over completed steps after the anchor: old 1, 2, (3) and new 2, 1 leaves nothing to do, so the item is ready to deliver', () => {
    const from = workflowOf('1.0.0', [['s1', 's2', 's3']])
    const to = workflowOf('2.0.0', [['s2', 's1']])
    const placed = placeItem(from, to, item(1, 3, ['s1', 's2']))
    expect(placed).toMatchObject({ stage: null, step: null, done: true, own_step_removed: true, passed_step_guids: ['s1', 's2'] })
  })

  it('goes to the first step not completed in the whole workflow when none is left after the anchor', () => {
    const from = workflowOf('1.0.0', [['s1', 's2', 's3']])
    const to = workflowOf('2.0.0', [['s0', 's2', 's1']])
    expect(placeItem(from, to, item(1, 3, ['s1', 's2']))).toMatchObject({ stage: 1, step: 1, step_guid: 's0', passed_step_guids: ['s1', 's2'] })
  })

  it("does Owner's example: old 1, 2, (3), 4, 5 and new 5, 1, 4 goes to the step after 1", () => {
    const from = workflowOf('1.0.0', [['s1', 's2', 's3', 's4', 's5']])
    const to = workflowOf('2.0.0', [['s5', 's1', 's4']])
    const placed = placeItem(from, to, item(1, 3, ['s1', 's2']))
    expect(placed).toMatchObject({ stage: 1, step: 3, step_guid: 's4', passed_step_guids: ['s1'] })
    expect(placed.not_done_before).toEqual([{ guid: 's5', why: 'moved' }])
  })

  it('shows a step moved before the item: old 1, 2, (3), 4 and new 1, 4, 2, 3', () => {
    const from = workflowOf('1.0.0', [['s1', 's2', 's3', 's4']])
    const to = workflowOf('2.0.0', [['s1', 's4', 's2', 's3']])
    const placed = placeItem(from, to, item(1, 3, ['s1', 's2']))
    expect(placed).toMatchObject({ stage: 1, step: 4, step_guid: 's3', passed_step_guids: ['s1', 's2'] })
    expect(placed.not_done_before).toEqual([{ guid: 's4', why: 'moved' }])
  })

  it('counts a step done in a redo as completed, wherever it is', () => {
    // s0 was added by an earlier version and redone: it is in the passed list, though after nothing the item did.
    const from = workflowOf('1.0.0', [['s0', 's1', 's2', 's3']])
    const to = workflowOf('2.0.0', [['s1', 's0', 's3']])
    expect(placeItem(from, to, item(1, 3, ['s0']))).toMatchObject({ step_guid: 's3', own_step_removed: true, passed_step_guids: ['s0'] })
  })

  it('takes a step the new version removed out of the queue, the head too, and keeps the item where it is', () => {
    const from = workflowOf('1.0.0', [['a', 'b', 'c', 'd']])
    const to = workflowOf('2.0.0', [['b', 'c', 'd']])
    const placed = placeItem(from, to, item(1, 4, ['a', 'b', 'c'], { redo: ['a', 'b'] }))
    expect(placed).toMatchObject({ step_guid: 'd', own_step_removed: false, redo: ['b'] })
  })

  it('clears the whole queue when the new version removed the own step', () => {
    const from = workflowOf('1.0.0', [['a', 'b', 'c', 'd']])
    const to = workflowOf('2.0.0', [['a', 'b', 'c', 'e']])
    const placed = placeItem(from, to, item(1, 4, ['a', 'b', 'c'], { redo: ['a'] }))
    expect(placed).toMatchObject({ step_guid: 'e', own_step_removed: true, redo: [], passed_step_guids: ['a', 'b', 'c'] })
  })

  it('keeps an item that is ready to deliver ready, with a step added at the end not done', () => {
    const from = workflowOf('1.0.0', [['a', 'b']])
    const to = workflowOf('2.0.0', [['a', 'b', 'c']])
    const placed = placeItem(from, to, item(null, null, ['a', 'b']))
    expect(placed).toMatchObject({ stage: null, step: null, step_guid: null, done: true, passed_step_guids: ['a', 'b'] })
  })

  it('moves an item at the built-in step 0.1 to the first step, and an unfinished item to 0.1 when the new version has no stages', () => {
    const none = workflowOf('0.0.0', [])
    const first = workflowOf('1.0.0', [['a', 'b']])
    expect(placeItem(none, first, item(0, 1, []))).toMatchObject({ stage: 1, step: 1, step_guid: 'a', done: false })
    expect(placeItem(first, workflowOf('2.0.0', []), item(1, 2, ['a']))).toMatchObject({ stage: 0, step: 1, step_guid: null, done: false, passed_step_guids: [] })
    expect(placeItem(none, workflowOf('0.1.0', []), item(0, 1, []))).toMatchObject({ stage: 0, step: 1, done: false })
  })

  it('compares only the old and the newest version, however many came between', () => {
    const from = workflowOf('1.0.0', [['a', 'b', 'c']])
    const to = workflowOf('4.0.0', [['a', 'x', 'c']])
    expect(placeItem(from, to, item(1, 3, ['a', 'b']))).toMatchObject({ stage: 1, step: 3, step_guid: 'c', passed_step_guids: ['a'] })
  })

  it('skips the steps whose if is false from the new place, and stops at one a label not reported decides', () => {
    const from = workflowOf('1.0.0', [['a', 'b', 'c']], ['ui', 'bug'])
    const to = workflowOf('2.0.0', [['a', { name: 'b', if: 'ui' }, { name: 'c', if: 'bug' }]], ['ui', 'bug'])
    const placed = placeItem(from, to, item(1, 2, ['a'], { labels: { 'label-ui': { name: 'ui', value: false } } }))
    expect(placed).toMatchObject({ stage: 1, step: 3, step_guid: 'c', skipped_step_guids: ['b'], condition_skipped_step_guids: ['b'] })
    expect(placed.skipped_by_condition.map((skip) => skip.step_guid)).toEqual(['b'])
    expect(placed.waiting_for.map((wait) => wait.name)).toEqual(['bug'])
  })
})
