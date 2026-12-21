import type { NewEvent } from './events.js'
import { renderNext } from './render.js'
import type { ProjectState, WorkItemState } from './state.js'
import { Refused, workflowOfWorkItem } from './work.js'
import { compareVersions } from './workflow.js'

/**
 * Round 33, D5: Agent gets an upgrade notice when its work item moved to a newer workflow version
 * than the last one Agent knows (`told_version`). `work_item_status` by token gives it, and so does
 * `workflow_stage` apply for the item of its own session; each writes `work_item_update_told`.
 */

/**
 * The calls that are refused once, with the notice, before Agent knows the new version. Redo (D8)
 * and goto (D15) add their tools here when they are built.
 */
export const REFUSED_BEFORE_TOLD = ['work_item_gate', 'work_item_skip', 'work_item_report', 'work_item_deliver'] as const
export type RefusedBeforeTold = (typeof REFUSED_BEFORE_TOLD)[number]

export interface UpgradeNotice {
  from_version: string
  to_version: string
  /** The step the item works on now, in full. */
  active_step: string
  /** The hand-in or skip the upgrade withdrew: hand the step in again. */
  withdrawn?: NonNullable<WorkItemState['withdrawn']>
  /** The redo advice of each version after `from_version` up to `to_version`, in order (D7). */
  advice: { version: string; advice: string }[]
  note: string
}

/** Whether Agent must get the upgrade notice of the item: it is open, on a newer version than Agent knows. */
export const needsUpgradeNotice = (item: WorkItemState) => item.status === 'active' && compareVersions(item.workflow_version, item.told_version) > 0

/** The event that records that Agent got the notice of the item's version. */
export const updateToldEvent = (item: WorkItemState): NewEvent => ({ type: 'work_item_update_told', work_item_id: item.work_item_id, version: item.workflow_version })

/** The upgrade notice of the item, or undefined when Agent knows its version. */
export function upgradeNoticeOf(state: ProjectState, item: WorkItemState): UpgradeNotice | undefined {
  if (!needsUpgradeNotice(item)) return undefined
  const workflow = workflowOfWorkItem(state, item)
  const advice = state.versions
    .map((version) => version.version)
    .filter((version) => compareVersions(version, item.told_version) > 0 && compareVersions(version, item.workflow_version) <= 0)
    .sort(compareVersions)
    .flatMap((version) => (state.redoAdvice[version] ? [{ version, advice: state.redoAdvice[version]! }] : []))
  // The active step is the own step of the item; the head of the redo queue when redo is built (D9).
  const activeStep = renderNext(workflow, { stage: item.stage, step: item.step }, item.gates_done)
  const withdrawn = item.withdrawn?.why === 'update' ? item.withdrawn : undefined
  return {
    from_version: item.told_version,
    to_version: item.workflow_version,
    active_step: activeStep,
    ...(withdrawn ? { withdrawn } : {}),
    advice,
    note: [
      `The workflow of this work item changed from ${item.told_version} to ${item.workflow_version}. The work item uses the new version now, and the text of its active step can be different.`,
      withdrawn ? `Your waiting ${withdrawn.kind === 'gate' ? 'hand-in' : 'skip'} of step ${withdrawn.stage}.${withdrawn.step} was withdrawn (not rejected): do the step again with the new text.` : 'Read the active step again before you go on.',
      advice.length ? 'The redo advice tells which earlier steps can need work again: decide about them with the advice.' : 'No version between gives redo advice.',
    ].join(' '),
  }
}

/** The notice as Agent reads it. */
export function renderUpgradeNotice(notice: UpgradeNotice) {
  return [
    `## Upgrade notice: workflow ${notice.from_version} to ${notice.to_version}`,
    '',
    notice.note,
    ...(notice.advice.length ? ['', '**Redo advice:**', ...notice.advice.map((entry) => `- Workflow ${entry.version}: ${entry.advice}`)] : []),
    '',
    '**Your active step now:**',
    '',
    notice.active_step,
  ].join('\n')
}

/** A call refused once because Agent does not know the new version of its work item, with the event that tells it. */
export class NotToldOfUpgrade extends Refused {
  constructor(
    message: string,
    readonly event: NewEvent,
  ) {
    super(message)
  }
}

/**
 * Refuses `tool` once when Agent does not know the version of its work item (D5): the refusal gives the
 * notice, and its event records that Agent got it. Nothing else is stored.
 */
export function refuseUntilTold(state: ProjectState, item: WorkItemState, tool: RefusedBeforeTold) {
  const notice = upgradeNoticeOf(state, item)
  if (!notice) return
  throw new NotToldOfUpgrade(
    [`Refused: ${tool} is not stored, because the work item moved to workflow ${notice.to_version} and you did not know it yet. Read the notice, then call again.`, '', renderUpgradeNotice(notice)].join('\n'),
    updateToldEvent(item),
  )
}

/** The hook line for a session that holds an item on a newer version than Agent knows (D5). */
export const upgradeHookLine = (version: string) => `Drillmaster: The workflow is now ${version}. Call work_item_status.`
