/**
 * Workflow settings that Drillmaster 0.29.0 removed (round 33, D6): the step setting `update` and
 * the change setting `open_items`. Old workflow documents, staged changes and ops still hold them;
 * they are dropped where they are read, and the stored events keep them.
 */

/** A step's `update` before 0.29.0: how big a newer version must be for an open item to move to it. */
export interface LegacyStepFields {
  update?: 'patch' | 'minor' | 'major' | 'none'
}

/** A staged change's `open_items` before 0.29.0: what it meant for open items. */
export interface LegacyStagedChangeFields {
  open_items?: 'redo' | 'go_through'
}

/** A step of an old workflow document, or an op's step, without `update`. */
export function legacyStepWithoutUpdate<Step extends object>(step: Step): Step {
  if (!step || typeof step !== 'object' || !('update' in step)) return step
  const { update: _update, ...rest } = step as Step & LegacyStepFields
  return rest as Step
}

/** An op written before 0.29.0 without `update`, on the step it adds or on the step it changes. */
export function legacyOpWithoutUpdate(op: Record<string, any>): Record<string, any> {
  if (op.op === 'add_step' && op.step) return { ...op, step: legacyStepWithoutUpdate(op.step) }
  if (op.op === 'add_stage' && Array.isArray(op.steps)) return { ...op, steps: op.steps.map(legacyStepWithoutUpdate) }
  if (op.op === 'change_step') return legacyStepWithoutUpdate(op)
  return op
}

/** Whether ops hold the removed setting `update`. */
export const legacyOpsHoldUpdate = (ops: readonly unknown[]) =>
  ops.some((op) => {
    if (!op || typeof op !== 'object') return false
    const raw = op as Record<string, any>
    return JSON.stringify(legacyOpWithoutUpdate(raw)) !== JSON.stringify(raw)
  })

/**
 * Why a workflow_stage call is refused for a setting Drillmaster 0.29.0 removed (round 33, D6): the
 * change setting `open_items`, and the step setting `update` in its ops. Undefined for any other call.
 */
export function legacyRefusalOfRemovedSetting(args: unknown): string | undefined {
  if (!args || typeof args !== 'object') return undefined
  const call = args as Record<string, unknown>
  const patch = call.patch && typeof call.patch === 'object' ? (call.patch as Record<string, unknown>) : {}
  if ('open_items' in call || 'open_items' in patch) {
    return 'Not staged: the change setting `open_items` was removed in Drillmaster 0.29.0. Each open work item moves to the newest workflow version at once and stays on its step; leave `open_items` out.'
  }
  const ops = [...(Array.isArray(call.ops) ? call.ops : []), ...(Array.isArray(patch.ops) ? patch.ops : []), ...(Array.isArray(call.changes) ? call.changes.flatMap((change) => (Array.isArray((change as { ops?: unknown }).ops) ? (change as { ops: unknown[] }).ops : [])) : [])]
  if (legacyOpsHoldUpdate(ops)) {
    return 'Not staged: the step setting `update` was removed in Drillmaster 0.29.0. Each open work item moves to the newest workflow version at once; leave `update` out of the step.'
  }
  return undefined
}
