/**
 * The two logs older Drillmasters wrote, and what a fold of them gives (round 34, T1).
 * `oldLogResults.json` holds what 0.29.0 gave, saved before its old fold rules were removed.
 */
import { readFileSync } from 'node:fs'
import type { DrillmasterEvent } from '../../src/core/events.js'
import { itemsWaitingForMeasures } from '../../src/core/judgedMeasures.js'
import { measureDeliveredItems } from '../../src/core/measures.js'
import { deliveredBeforeJudgingOf, isComplete } from '../../src/core/repositoryLayout.js'
import { retrospectiveDue } from '../../src/core/retro.js'
import type { ProjectState } from '../../src/core/state.js'
import { workingSecondsOf } from '../../src/core/workingTime.js'

const read = (file: string) => JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'))

/** The logs as they were written: 0.28.2, and 0.3.0. */
export const OLD_LOGS = {
  recordedFullLog: () => (read('./recordedFullLog.json') as { events: DrillmasterEvent[] }).events,
  reviewedRun: () => read('../viewer/fixtures/reviewed-run.json') as DrillmasterEvent[],
}

/** What Owner sees of a log: its versions, items, times, measures, and what is still to do. */
export function resultsOf(events: readonly DrillmasterEvent[], state: ProjectState) {
  const before = deliveredBeforeJudgingOf(events)
  return {
    versions: state.versions,
    items: Object.values(state.workItems).map((item) => ({
      id: item.work_item_id,
      key: item.key,
      title: item.title,
      status: item.status,
      workflow_version: item.workflow_version,
      at: [item.stage, item.step],
      gates_done: item.gates_done,
      rejections: item.rejections,
      closed_at: item.closed_at,
      passed: [...item.passed_step_guids].sort(),
      skipped: [...item.skipped_step_guids].sort(),
      labels: item.labels,
      complete: isComplete(item, before),
      working_seconds: workingSecondsOf(events, item.work_item_id, state),
    })),
    measures: measureDeliveredItems(events).map((item) => ({ id: item.work_item_id, values: item.values })),
    waiting_for_measures: itemsWaitingForMeasures(events),
    retrospective_due: retrospectiveDue(state, events),
    staged: state.staged,
  }
}
