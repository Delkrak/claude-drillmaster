/**
 * How the fold reads events written before 0.29.0 (round 33, D20): the rules of the old update
 * mechanism, step numbers without GUIDs, and question keys with step numbers. New events never
 * come here.
 */
import type { DrillmasterEvent, GateSubmitted, GateVerdict, Position, WorkItemUpdated } from '../events.js'
import { stepGuidAt } from '../refs.js'
import { findVersion, type ProjectState, type WorkItemState } from '../state.js'
import { compareVersions, toSemver } from '../versions.js'
import { withBuiltInStep } from '../work.js'

/** The first Drillmaster version whose events follow the rules of round 33. */
export const LEGACY_BEFORE = '0.29.0'

/** An event written before 0.29.0, or with no Drillmaster version: it folds by the old rules. */
export const legacyEvent = (event: Pick<DrillmasterEvent, 'drillmaster_version'>) =>
  !event.drillmaster_version || compareVersions(toSemver(event.drillmaster_version), LEGACY_BEFORE) < 0

/** The GUID of a step an old event names by numbers only: in the item's version in the fold. */
export function legacyStepGuid(state: ProjectState, item: Pick<WorkItemState, 'workflow_version'>, stage: number, step: number): string | undefined {
  const workflow = findVersion(state, item.workflow_version)
  return workflow ? stepGuidAt(withBuiltInStep(workflow), stage, step) || undefined : undefined
}

const OLD_STEP_KEY = /^(owner_gate|step_skip) (\S+) (\d+)\.(\d+)$/

/**
 * An old question key with step numbers (`owner_gate <item> 2.1`), as the key of now, by the GUID of
 * the step in the item's version in the fold (D18). Any other key stays as it is.
 */
export function legacyQuestionKey(state: ProjectState, key: string): string {
  const match = OLD_STEP_KEY.exec(key)
  if (!match) return key
  const item = state.workItems[match[2]!]
  const guid = item && legacyStepGuid(state, item, Number(match[3]), Number(match[4]))
  return guid ? `${match[1]} ${match[2]} ${guid}` : key
}

/**
 * An update before 0.29.0, as it folded then: the item went to the step the event names, keeping
 * the steps it names. A Drillmaster gate never takes the place of an Owner gate any more (D20).
 */
export function legacyUpdated(item: WorkItemState, event: WorkItemUpdated) {
  const kept = new Set(event.kept)
  Object.assign(item, {
    workflow_version: event.to_version,
    stage: event.resumes_at.stage,
    step: event.resumes_at.step,
    pending_gate: null,
    gates_done: event.done,
    passed_step_guids: item.passed_step_guids.filter((guid) => kept.has(guid)),
    skipped_step_guids: item.skipped_step_guids.filter((guid) => kept.has(guid)),
    condition_skipped_step_guids: item.condition_skipped_step_guids.filter((guid) => kept.has(guid)),
  })
}

/**
 * An old hand-in that waits for a Drillmaster gate where the item's version has an Owner gate: an
 * old update had made that Owner gate a Drillmaster gate. Owner judges it now, so the hand-in is
 * withdrawn (D20). An old verdict on it still folds, so a hand-in judged before 0.29.0 keeps its
 * result; only one that still waits is withdrawn in effect.
 */
export function legacyWithdrawsHandIn(state: ProjectState, item: WorkItemState, event: GateSubmitted): boolean {
  if (event.gate !== 'drillmaster') return false
  const workflow = findVersion(state, item.workflow_version)
  if (!workflow) return false
  const guid = event.step_guid ?? legacyStepGuid(state, item, event.stage, event.step)
  const step = workflow.stages.flatMap((stage) => stage.steps).find((candidate) => candidate.guid === guid)
  return step?.gate === 'owner'
}

/**
 * Where an old verdict leaves the item, as it folded then: its `next`, which for a rejection could
 * be an earlier step (back_to). It judged its hand-in, so a hand-in it withdrew for an Owner gate
 * keeps that result, and no longer shows as withdrawn.
 */
export function legacyVerdictNext(item: WorkItemState, event: GateVerdict, guid: string | undefined): Position {
  if (item.withdrawn?.why === 'owner_gate' && item.withdrawn.step_guid === (guid ?? null)) item.withdrawn = null
  return event.next
}
