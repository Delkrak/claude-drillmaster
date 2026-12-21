/**
 * Events written by earlier Drillmasters, read in the form the code reads now. The store keeps each
 * event as it was written; this runs as an event enters memory.
 */
import type { DrillmasterEvent } from '../events.js'
import type { Feedback } from '../feedback.js'

const asFeedbackList = (value: unknown): Feedback[] => {
  if (Array.isArray(value)) return value as Feedback[]
  return typeof value === 'string' && value.trim() ? [{ refs: [], text: value }] : []
}

const inputRefs = (entries: readonly Feedback[]) =>
  entries.map((entry) => ({ ...entry, refs: entry.refs.map((mention) => (mention.ref.startsWith('metric ') ? { ...mention, ref: `input ${mention.ref.slice('metric '.length)}` } : mention)) }))

/**
 * Reads events written by earlier Drillmasters: feedback written as text becomes lists without refs,
 * and metrics become work item inputs.
 */
export function legacyMigrateEvent(raw: DrillmasterEvent): DrillmasterEvent {
  const event = (raw as { type: string }).type === 'metric_recorded' ? ({ ...raw, type: 'input_set' } as DrillmasterEvent) : raw
  if (event.type === 'post_mortem_written' && Array.isArray(event.keep)) return { ...event, keep: inputRefs(event.keep), change: inputRefs(event.change) }
  if (event.type === 'post_mortem_written') {
    // An old free_text is Agent's own words: it joins change. Experiment reflections are dropped (issue #66).
    const legacy = event as unknown as { keep: unknown; change: unknown; experiment_reflections?: unknown; free_text?: unknown }
    const { free_text: freeText, experiment_reflections: _reflections, ...rest } = legacy
    return {
      ...(rest as unknown as DrillmasterEvent & { type: 'post_mortem_written' }),
      keep: asFeedbackList(legacy.keep),
      change: [...asFeedbackList(legacy.change), ...asFeedbackList(freeText)],
    }
  }
  return event
}
