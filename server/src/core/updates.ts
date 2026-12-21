import { conditionText, mapLabels, parseCondition } from './conditions.js'
import { stepName } from './refs.js'
import { findRule, type WorkflowDocument, type WorkStage, type WorkStep } from './workflow.js'

function findStep(workflow: WorkflowDocument, guid: string): { stage: WorkStage; step: WorkStep } | undefined {
  for (const stage of workflow.stages) {
    const step = stage.steps.find((candidate) => candidate.guid === guid)
    if (step) return { stage, step }
  }
  return undefined
}

/** JSON with keys in one order, so two documents compare equal however their keys were written. */
export const canonicalJson = (value: unknown): string =>
  JSON.stringify(value, (_key, field: unknown) =>
    field && typeof field === 'object' && !Array.isArray(field) ? Object.fromEntries(Object.entries(field).sort(([a], [b]) => a.localeCompare(b))) : field,
  )

const withoutNumber = ({ n: _n, ...rest }: { n: number } & Record<string, unknown>) => canonicalJson(rest)

/**
 * A step with the labels its `if` names given by GUID, as `workflow` lists them: a label renamed, or
 * named differently in two versions as an input's option, leaves the step unchanged.
 */
const withLabelsByGuid = (workflow: WorkflowDocument, step: WorkStep) =>
  step.if ? { ...step, if: conditionText(mapLabels(parseCondition(step.if), (name) => workflow.labels.find((label) => label.name === name)?.guid ?? name)) } : step

/** The work policies a step's rules belong to, as they are in `workflow`. */
const policiesOf = (workflow: WorkflowDocument, step: WorkStep) =>
  [...new Set(step.rules.map((ruleRef) => findRule(workflow, ruleRef)?.policy))].map((name) => canonicalJson(workflow.policies.find((policy) => policy.name === name) ?? null))

/** A step is the same when it, its stage and the policies its rules belong to are unchanged. */
export function stepUnchanged(from: WorkflowDocument, to: WorkflowDocument, guid: string) {
  const before = findStep(from, guid)
  const after = findStep(to, guid)
  if (!before || !after) return false
  return (
    withoutNumber(withLabelsByGuid(from, before.step)) === withoutNumber(withLabelsByGuid(to, after.step)) &&
    before.stage.guid === after.stage.guid &&
    before.stage.name === after.stage.name &&
    before.stage.purpose === after.stage.purpose &&
    policiesOf(from, before.step).join() === policiesOf(to, after.step).join()
  )
}

/** What changed in the work steps between two versions, matched by GUID. */
export function describeWorkflowChange(from: WorkflowDocument, to: WorkflowDocument) {
  const lines: string[] = []
  const stepsOf = (workflow: WorkflowDocument) => workflow.stages.flatMap((stage) => stage.steps.map((step) => ({ label: stepName(stage.n, step.n), step })))
  const before = stepsOf(from)
  for (const { label, step } of stepsOf(to)) {
    const earlier = before.find((candidate) => candidate.step.guid === step.guid)
    if (!earlier) lines.push(`- new: step ${label} "${step.name}" (${step.gate} gate)`)
    else if (!stepUnchanged(from, to, step.guid)) lines.push(`- changed: step ${label} "${step.name}"${earlier.label !== label ? ` (was ${earlier.label})` : ''}`)
    else if (earlier.label !== label) lines.push(`- moved: step ${label} "${step.name}" (was ${earlier.label})`)
  }
  for (const { label, step } of before) if (!findStep(to, step.guid)) lines.push(`- removed: step ${label} "${step.name}"`)
  return lines.length ? lines : ['- the work steps are the same']
}
