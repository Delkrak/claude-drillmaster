import type { NewEvent } from './events.js'
import { stepGuidAt } from './refs.js'
import type { ProjectState, WorkItemState } from './state.js'
import { findVersion } from './state.js'
import { compareVersions, type WorkflowDocument } from './workflow.js'
import { labelValuesOf, walk, withBuiltInStep, type LabelWait } from './work.js'

/**
 * Round 33 (issue #93): each open work item uses the newest workflow version. `placeItem` says where
 * an item goes in the new version (D2); `upgradeEventsOf` writes the moves (D1); the fold calls
 * `placeItem` again, so each machine gets the same state from the same log (D4).
 */

/** What of a work item its place in a new version depends on. */
export type PlacedItem = Pick<WorkItemState, 'stage' | 'step' | 'gates_done' | 'passed_step_guids' | 'skipped_step_guids' | 'condition_skipped_step_guids' | 'labels'> & {
  /** The redo queue, by step GUID (round 33, D9): no queue before it is built. */
  redo?: readonly string[]
}

export interface Placement {
  stage: number | null
  step: number | null
  /** The step's GUID; null past the last step and at the built-in step 0.1. */
  step_guid: string | null
  done: boolean
  passed_step_guids: string[]
  skipped_step_guids: string[]
  condition_skipped_step_guids: string[]
  /** The GUIDs of the steps that stay passed or skipped. */
  kept: string[]
  /** The new version removed the item's own step: it goes back as by a goto (Q11, Q13). */
  own_step_removed: boolean
  /** The redo queue in the new version: without the steps it removed, empty when the own step went. */
  redo: string[]
  /** The steps the item skips from its new place, because their `if` is false. */
  skipped_by_condition: { stage: number; step: number; step_guid: string; why: string }[]
  /** The labels the step it stops at can't be told without. */
  waiting_for: LabelWait[]
  /** The steps of the new version before the item that it never did, and why: new, or moved before it. */
  not_done_before: { guid: string; why: 'added' | 'moved' }[]
}

const stepsOf = (workflow: WorkflowDocument) => workflow.stages.flatMap((stage) => stage.steps.map((step) => ({ stage: stage.n, step: step.n, guid: step.guid })))

/**
 * Where a work item goes when it moves from version `from` to version `to` (D2). It stays on its own
 * step when `to` has it (by GUID). When `to` removed it, the item goes to the last step it completed
 * that both versions have, in the old order, else to the first step, and does that step and every
 * step after it in the order of `to` again; the redo queue is cleared. An item that is ready to
 * deliver stays so. From its new place it skips the steps whose `if` is false.
 */
export function placeItem(fromVersion: WorkflowDocument, toVersion: WorkflowDocument, item: PlacedItem): Placement {
  const from = withBuiltInStep(fromVersion)
  const to = withBuiltInStep(toVersion)
  const toSteps = stepsOf(to)
  const inTo = new Set(toSteps.map((step) => step.guid).filter(Boolean))
  const fromOrder = stepsOf(from).map((step) => step.guid)
  const passed = item.passed_step_guids.filter((guid) => inTo.has(guid))
  const skipped = item.skipped_step_guids.filter((guid) => inTo.has(guid))
  const conditionSkipped = item.condition_skipped_step_guids.filter((guid) => inTo.has(guid))
  const ownGuid = item.stage === null || item.step === null ? undefined : (stepGuidAt(from, item.stage, item.step) ?? '')
  const ownStep = ownGuid === undefined ? undefined : toSteps.find((step) => step.guid === ownGuid)
  let place: { stage: number | null; step: number | null }
  let ownStepRemoved = false
  let redoAgain = new Set<string>()
  if (ownGuid === undefined) place = { stage: null, step: null }
  else if (ownStep) place = ownStep
  else {
    ownStepRemoved = true
    const completed = new Set([...item.passed_step_guids, ...item.skipped_step_guids])
    const lastBoth = fromOrder.filter((guid) => guid && completed.has(guid) && inTo.has(guid)).at(-1)
    const index = Math.max(lastBoth === undefined ? 0 : toSteps.findIndex((step) => step.guid === lastBoth), 0)
    place = toSteps[index]!
    redoAgain = new Set(toSteps.slice(index).map((step) => step.guid))
  }
  const keep = (guids: string[]) => guids.filter((guid) => !redoAgain.has(guid))
  const placed = { passed: keep(passed), skipped: keep(skipped), conditionSkipped: keep(conditionSkipped) }
  const walked = place.stage === null ? undefined : walk(to, { next: place, done: false }, labelValuesOf(to, item.labels))
  const skippedByCondition = (walked?.skipped ?? []).map(({ stage, step, why }) => ({ stage, step, step_guid: stepGuidAt(to, stage, step)!, why }))
  for (const skip of skippedByCondition) {
    if (!placed.skipped.includes(skip.step_guid)) placed.skipped.push(skip.step_guid)
    if (!placed.conditionSkipped.includes(skip.step_guid)) placed.conditionSkipped.push(skip.step_guid)
  }
  const at = walked ? walked.position.next : place
  const done = walked ? walked.position.done : true
  const atIndex = at.stage === null ? toSteps.length : toSteps.findIndex((step) => step.stage === at.stage && step.step === at.step)
  const doneSet = new Set([...placed.passed, ...placed.skipped])
  const ownIndexInFrom = ownGuid === undefined ? fromOrder.length : fromOrder.indexOf(ownGuid)
  const notDoneBefore = toSteps
    .slice(0, atIndex)
    .filter((step) => step.guid && !doneSet.has(step.guid))
    .flatMap((step): Placement['not_done_before'] => {
      const wasAt = fromOrder.indexOf(step.guid)
      if (wasAt < 0) return [{ guid: step.guid, why: 'added' }]
      return wasAt > ownIndexInFrom ? [{ guid: step.guid, why: 'moved' }] : []
    })
  return {
    stage: at.stage,
    step: at.step,
    step_guid: at.stage === null || at.step === null ? null : stepGuidAt(to, at.stage, at.step) || null,
    done,
    passed_step_guids: placed.passed,
    skipped_step_guids: placed.skipped,
    condition_skipped_step_guids: placed.conditionSkipped,
    kept: [...new Set([...placed.passed, ...placed.skipped])],
    own_step_removed: ownStepRemoved,
    redo: ownStepRemoved ? [] : toSteps.map((step) => step.guid).filter((guid) => (item.redo ?? []).includes(guid)),
    skipped_by_condition: skippedByCondition,
    waiting_for: walked?.waitingFor ?? [],
    not_done_before: notDoneBefore,
  }
}

/** A work item on an older version than the newest (D1): not delivered and not abandoned. A stopped item also moves. */
export const isBehind = (state: ProjectState, item: WorkItemState) =>
  item.status === 'active' && state.workflow !== undefined && compareVersions(item.workflow_version, state.workflow.version) < 0

/**
 * The `work_item_updated` event of each open work item on an older workflow version (D1): one per
 * item, to the newest version. The waiting hand-in or skip on the active step is withdrawn (D3).
 */
export function upgradeEventsOf(state: ProjectState): NewEvent[] {
  const latest = state.workflow
  if (!latest) return []
  return Object.values(state.workItems).flatMap((item): NewEvent[] => {
    if (!isBehind(state, item)) return []
    const from = findVersion(state, item.workflow_version)
    if (!from) return []
    const placed = placeItem(from, latest, { ...item, redo: item.redo.map((entry) => entry.step_guid) })
    const fromStep = item.stage === null || item.step === null ? null : stepGuidAt(withBuiltInStep(from), item.stage, item.step) || null
    return [
      {
        type: 'work_item_updated',
        work_item_id: item.work_item_id,
        from_version: item.workflow_version,
        to_version: latest.version,
        from_step_guid: fromStep,
        resumes_at: { stage: placed.stage, step: placed.step, ...(placed.step_guid ? { step_guid: placed.step_guid } : {}) },
        kept: placed.kept,
        done: placed.done,
        own_step_removed: placed.own_step_removed,
        ...(placed.skipped_by_condition.length ? { skipped_by_condition: placed.skipped_by_condition } : {}),
        ...withdrawnOf(item),
      },
    ]
  })
}

/** The waiting hand-in or skip that a move withdraws (D3), as its event records it. */
export function withdrawnOf(item: Pick<WorkItemState, 'pending_gate' | 'pending_skip'>) {
  const gate = item.pending_gate
  const skip = item.pending_skip
  return {
    ...(gate ? { withdrawn_gate: { event: gate.event, stage: gate.stage, step: gate.step, step_guid: gate.step_guid, gate: gate.gate } } : {}),
    ...(skip ? { withdrawn_skip: { event: skip.event, stage: skip.stage, step: skip.step, step_guid: skip.step_guid, decided_by: skip.decided_by } } : {}),
  }
}
