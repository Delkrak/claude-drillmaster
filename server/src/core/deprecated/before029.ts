/**
 * What 0.28 and earlier wrote, in the form of 0.29.0 (round 34, D4). What has no form here, such as
 * `input_set` and `metric_recorded`, is of a type that is gone, so it becomes deprecated by itself.
 */
import type { DrillmasterEvent, MeasuresJudged } from '../events.js'
import type { Feedback } from '../feedback.js'
import type { Conversion } from './index.js'
import { migrateWorkflow } from './workflow.js'

export const before029: Conversion = {
  release: '0.29.0',
  workflow: migrateWorkflow,
  event(event) {
    switch (event.type) {
      case 'post_mortem_written':
        return postMortem(event)
      default:
        return event
    }
  },
}

const asFeedbackList = (value: unknown): Feedback[] => {
  if (Array.isArray(value)) return value as Feedback[]
  return typeof value === 'string' && value.trim() ? [{ refs: [], text: value }] : []
}

/** A mention of a metric names the input it became. */
const inputRefs = (entries: readonly Feedback[]) =>
  entries.map((entry) => ({ ...entry, refs: (entry.refs ?? []).map((mention) => (mention.ref.startsWith('metric ') ? { ...mention, ref: `input ${mention.ref.slice('metric '.length)}` } : mention)) }))

/**
 * Agent's post mortem written as text becomes lists; its old free_text is Agent's own words and
 * joins change. Drillmaster's own post mortem becomes the judgement it held: also one that judged
 * nothing, or its item would be judged again.
 */
function postMortem(event: Extract<DrillmasterEvent, { type: 'post_mortem_written' }>): DrillmasterEvent {
  const { keep, change, free_text: freeText, experiment_reflections: _reflections, author, measured, judged_through: judgedThrough, ...rest } = event as unknown as Record<string, unknown> & typeof event
  if ((author as string) === 'drillmaster') {
    return { ...rest, type: 'measures_judged', measured: measured ?? [], ...(judgedThrough ? { judged_through: judgedThrough } : {}) } as MeasuresJudged
  }
  return { ...rest, author, keep: inputRefs(asFeedbackList(keep)), change: inputRefs([...asFeedbackList(change), ...asFeedbackList(freeText)]) } as DrillmasterEvent
}
