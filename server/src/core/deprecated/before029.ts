/**
 * What 0.28 and earlier wrote, in the form of 0.29.0 (round 34, D4). What has no form here, such as
 * `input_set` and `metric_recorded`, is of a type that is gone, so it becomes deprecated by itself.
 */
import type { DrillmasterEvent, MeasuresJudged } from '../events.js'
import type { Feedback } from '../feedback.js'
import { WorkflowOp } from '../retro.js'
import { isOldCondition } from './conditionLabels.js'
import type { Conversion } from './index.js'
import { migrateWorkflow } from './workflow.js'

export const before029: Conversion = {
  release: '0.29.0',
  since: '0.30.0',
  workflow: migrateWorkflow,
  event(event) {
    switch (event.type) {
      case 'post_mortem_written':
        return postMortem(event)
      case 'change_staged': {
        const { open_items: _openItems, ...staged } = event as typeof event & { open_items?: unknown }
        if (!staged.ops) return staged
        const ops = currentOps(staged.ops)
        return ops && { ...staged, ops }
      }
      case 'stage_rebased': {
        if (!event.ops) return event
        const rewritten = event.ops.map((change) => ({ ...change, ops: currentOps(change.ops) }))
        return rewritten.every((change) => change.ops) ? ({ ...event, ops: rewritten } as DrillmasterEvent) : undefined
      }
      case 'stage_asked': {
        const { open_items: _openItems, ...staging } = event.staging as typeof event.staging & { open_items?: unknown }
        if (!staging.ops) return { ...event, staging }
        const ops = currentOps(staging.ops)
        return ops && { ...event, staging: { ...staging, ops } }
      }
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

/** A step without the setting `update`, which 0.29.0 removed. */
const withoutUpdate = (step: unknown) => {
  if (!step || typeof step !== 'object') return step
  const { update: _update, ...rest } = step as Record<string, unknown>
  return rest
}

/** Staged operations without `update`; undefined when one of them has a form that is gone. */
function currentOps(ops: readonly unknown[]): unknown[] | undefined {
  const current = ops.map((raw) => {
    const op = raw as Record<string, unknown>
    if (op?.op === 'add_step') return { ...op, step: withoutUpdate(op.step) }
    if (op?.op === 'add_stage' && Array.isArray(op.steps)) return { ...op, steps: op.steps.map(withoutUpdate) }
    return op?.op === 'change_step' ? withoutUpdate(op) : op
  })
  const conditions = (op: any): unknown[] => [op?.if, op?.step?.if, ...(Array.isArray(op?.steps) ? op.steps.map((step: any) => step?.if) : [])]
  return current.every((op) => WorkflowOp.safeParse(op).success && !conditions(op).some((text) => typeof text === 'string' && isOldCondition(text))) ? current : undefined
}
