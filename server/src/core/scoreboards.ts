import type { DrillmasterEvent } from './events.js'
import { averageMeasure, COUNTED_MEASURE_NAMES, isCountedMeasure, itemsWithMeasure, judgedMeasuresOf, measureDeliveredItems, STEP_NOT_RECORDED, whyNotComparable, type ItemMeasures } from './measures.js'
import { refOfGuid, stepName } from './refs.js'
import { foldState } from './state.js'
import { compareVersions, type WorkflowDocument } from './workflow.js'

/** Where a judged occurrence counts that no step of the workflow should have caught. */
export const NO_STEP_COVERS_IT = 'no step covers it'
/** A step a rejection or occurrence names that no version of the workflow has any more. */
export const STEP_GONE = 'a step no longer in the workflow'

export interface ScoreboardMeasure {
  name: string
  kind: 'counted' | 'judged'
  /** Null when no item delivered on the version has the measure. */
  average: number | null
  /** How many items the average rests on. */
  items: number
  /** The nearest earlier version with an average of the measure; null when there is none. */
  before: { version: string; average: number; items: number } | null
  /** A judged measure whose definition differs on the version before. */
  definition_changed: boolean
  /** Why a judged measure's averages, here and on the version before, can't be compared (round 41). */
  not_comparable?: string
  /** Of a token measure: the items delivered on the version it has no value for, by why (issue #69). */
  left_out: Record<string, number>
}

export interface ScoreboardStep {
  /** `build "write tests"`, or STEP_NOT_RECORDED, NO_STEP_COVERS_IT or STEP_GONE. */
  step: string
  rejections: number
  /** Judged occurrences, by measure. */
  occurrences: Record<string, number>
}

/**
 * How work went on one workflow version (issue #66): the items delivered on it and its measures,
 * against the version before. No significance is claimed: each average says how many items it
 * rests on.
 */
export interface Scoreboard {
  version: string
  /** When the version was made; null for one written before Drillmaster recorded it. */
  at: string | null
  /** What Owner expects from the version, or what to watch: the note staged with it. */
  note: string | null
  delivered: { work_item_id: string; issue: string }[]
  /** Items abandoned on it: they count in no measure. */
  abandoned: number
  measures: ScoreboardMeasure[]
  steps: ScoreboardStep[]
}

const measureNamesOf = (workflow: WorkflowDocument) => [...new Set([...COUNTED_MEASURE_NAMES, ...workflow.measures.map((measure) => measure.name)])]

const definitionOf = (workflow: WorkflowDocument | undefined, measure: string) => workflow?.measures.find((candidate) => candidate.name === measure)?.definition

/** A step by its GUID, named as it is in the version, else as in the newest version that has it. */
export function stepLabel(versionsNewestFirst: readonly WorkflowDocument[], workflow: WorkflowDocument, guid: string) {
  if (guid === STEP_NOT_RECORDED) return STEP_NOT_RECORDED
  for (const candidate of [workflow, ...versionsNewestFirst]) {
    const ref = refOfGuid(candidate, guid)
    if (ref?.kind === 'step') return ref.name
  }
  return STEP_GONE
}

/** Every workflow version's scoreboard, oldest first, from the events up to `at` when given. */
export function scoreboardsOf(events: readonly DrillmasterEvent[], at?: string): Scoreboard[] {
  const until = at ? events.filter((event) => event.at <= at) : events
  const state = foldState(until)
  const delivered = measureDeliveredItems(until)
  const judgements = judgedMeasuresOf(until)
  const versionsNewestFirst = [...state.versions].reverse()
  const madeAt = new Map<string, { at: string; note: string | null }>()
  for (const event of until) {
    if (event.type === 'project_initialized' && event.workflow) madeAt.set(event.workflow.version, { at: event.at, note: null })
    if (event.type === 'workflow_changed' && !madeAt.has(event.workflow.version)) madeAt.set(event.workflow.version, { at: event.at, note: event.staged?.note ?? null })
  }
  const versions = [...state.versions].sort((a, b) => compareVersions(a.version, b.version)).filter((workflow, index, all) => all.findIndex((other) => other.version === workflow.version) === index)
  const itemsOf = (version: string) => delivered.filter((item) => item.workflow_version === version)
  return versions.map((workflow, index) => {
    const items = itemsOf(workflow.version)
    const measures = measureNamesOf(workflow).map((name): ScoreboardMeasure => {
      const counted = itemsWithMeasure(items, name)
      let before: ScoreboardMeasure['before'] = null
      let beforeWorkflow: WorkflowDocument | undefined
      let beforeItems: ItemMeasures[] = []
      for (const earlier of versions.slice(0, index).reverse()) {
        const earlierItems = itemsWithMeasure(itemsOf(earlier.version), name)
        if (earlierItems.length === 0) continue
        before = { version: earlier.version, average: averageMeasure(earlierItems, name)!, items: earlierItems.length }
        beforeWorkflow = earlier
        beforeItems = earlierItems
        break
      }
      const judged = !isCountedMeasure(name)
      const leftOut: Record<string, number> = {}
      for (const item of items) {
        const why = item.left_out?.[name]
        if (why) leftOut[why] = (leftOut[why] ?? 0) + 1
      }
      const notComparable = whyNotComparable(name, [{ items: counted }, ...(before ? [{ items: beforeItems, of: `${beforeItems.length} on ${before.version}` }] : [])])
      return {
        name,
        kind: judged ? 'judged' : 'counted',
        average: averageMeasure(counted, name),
        items: counted.length,
        before,
        definition_changed: judged && before !== null && definitionOf(beforeWorkflow, name) !== definitionOf(workflow, name),
        ...(notComparable ? { not_comparable: notComparable } : {}),
        left_out: leftOut,
      }
    })
    const steps = new Map<string, ScoreboardStep>()
    const stepOf = (label: string) => {
      let step = steps.get(label)
      if (!step) steps.set(label, (step = { step: label, rejections: 0, occurrences: {} }))
      return step
    }
    for (const item of items) {
      for (const [guid, count] of Object.entries(item.rejections_by_step)) stepOf(stepLabel(versionsNewestFirst, workflow, guid)).rejections += count
      for (const judgement of judgements.get(item.work_item_id) ?? []) {
        for (const occurrence of judgement.occurrences) {
          const step = stepOf(occurrence.step_guid ? stepLabel(versionsNewestFirst, workflow, occurrence.step_guid) : NO_STEP_COVERS_IT)
          step.occurrences[judgement.measure] = (step.occurrences[judgement.measure] ?? 0) + 1
        }
      }
    }
    const made = madeAt.get(workflow.version)
    // In the order of the workflow; what is not a step of it comes last.
    const order = workflow.stages.flatMap((stage) => stage.steps.map((step) => stepName(workflow, stage.n, step.n)))
    const placeOf = (label: string) => (order.includes(label) ? order.indexOf(label) : order.length)
    return {
      version: workflow.version,
      at: made?.at ?? null,
      note: made?.note ?? null,
      delivered: items.map((item) => ({ work_item_id: item.work_item_id, issue: item.issue })),
      abandoned: Object.values(state.workItems).filter((item) => item.status === 'abandoned' && item.workflow_version === workflow.version).length,
      measures,
      steps: [...steps.values()].sort((a, b) => placeOf(a.step) - placeOf(b.step) || a.step.localeCompare(b.step)),
    }
  })
}

export const scoreboardOf = (events: readonly DrillmasterEvent[], version: string, at?: string) => scoreboardsOf(events, at).find((scoreboard) => scoreboard.version === version)

/** A scoreboard in a few lines, for Agent and Drillmaster to read. */
export function scoreboardLines(scoreboard: Scoreboard): string[] {
  const remarks = (measure: ScoreboardMeasure) => {
    const reasons = Object.entries(measure.left_out ?? {})
    return `${measure.not_comparable ? `; ${measure.not_comparable}` : ''}${reasons.length ? `; left out: ${reasons.map(([why, count]) => `${count} ${why}`).join(', ')}` : ''}`
  }
  const measureLine = (measure: ScoreboardMeasure) => {
    if (measure.average === null) return `  - ${measure.name}: no items yet${measure.before ? ` (${measure.before.version}: ${measure.before.average}, ${measure.before.items} items)` : ''}${remarks(measure)}`
    const before = measure.before ? `; ${measure.before.version}: ${measure.before.average}, ${measure.before.items} items${measure.definition_changed ? ', definition changed' : ''}` : '; no version before to compare'
    return `  - ${measure.name}: ${measure.average}, ${measure.items} items so far${before}${remarks(measure)}`
  }
  return [
    `- workflow ${scoreboard.version}: ${scoreboard.delivered.length} items delivered${scoreboard.abandoned ? `, ${scoreboard.abandoned} abandoned` : ''}${scoreboard.note ? `; note: ${scoreboard.note}` : ''}`,
    ...(scoreboard.delivered.length ? scoreboard.measures.map(measureLine) : ['  - no work items delivered on it yet']),
    ...scoreboard.steps.map((step) => `  - ${step.step}: ${step.rejections} rejections${Object.keys(step.occurrences).length ? `, ${Object.entries(step.occurrences).map(([measure, count]) => `${measure} ${count}`).join(', ')}` : ''}`),
  ]
}
