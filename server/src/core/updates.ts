import { conditionText, mapLabels, parseCondition } from './conditions.js'
import { rulesOfStep, stepRef } from './refs.js'
import { MIGRATION_STEP_GUID, type WorkflowDocument, type WorkStage, type WorkStep } from './workflow.js'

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
 * A step or a stage with the labels its `if` names given by GUID, as `workflow` lists them: a label renamed, or
 * named differently in two versions as an input's option, leaves it unchanged.
 */
export const withLabelsByGuid = <Part extends { if?: string | undefined }>(workflow: WorkflowDocument, part: Part): Part =>
  part.if ? { ...part, if: conditionText(mapLabels(parseCondition(part.if), (name) => workflow.labels.find((label) => label.name === name)?.guid ?? name)) } : part

/** The rules a step's gate checks, by GUID and stored text: a rename changes none of them (round 35, D10). */
const rulesBehind = (workflow: WorkflowDocument, step: WorkStep) => {
  const stored = new Map(workflow.policies.flatMap((policy) => policy.rules.map((rule) => [rule.guid, rule])))
  return canonicalJson(rulesOfStep(workflow, step).map(({ guid }) => [guid, stored.get(guid)!.rule, stored.get(guid)!.verified_by]))
}

/** The steps both versions have, in the order of `to`, that a move put elsewhere: not those whose place only shifted as others came or went. */
export function movedSteps(from: WorkflowDocument, to: WorkflowDocument): ReadonlySet<string> {
  const orderOf = (workflow: WorkflowDocument) => workflow.stages.flatMap((stage) => stage.steps.map((step) => step.guid))
  const [before, after] = [orderOf(from), orderOf(to)]
  const common = after.filter((guid) => before.includes(guid))
  const placeBefore = common.map((guid) => before.indexOf(guid))
  // The longest run of steps still in their order stayed; the others moved.
  const best = placeBefore.map((_place, index) => [index])
  for (const [index, place] of placeBefore.entries()) {
    for (let earlier = 0; earlier < index; earlier++) if (placeBefore[earlier]! < place && best[earlier]!.length + 1 > best[index]!.length) best[index] = [...best[earlier]!, index]
  }
  const stayed = new Set(best.reduce<number[]>((longest, run) => (run.length > longest.length ? run : longest), []))
  return new Set(common.filter((_guid, index) => !stayed.has(index)))
}

/** A step is the same when it, its stage and the rules its gate checks are unchanged, renames of the stage and the rules aside. */
export function stepUnchanged(from: WorkflowDocument, to: WorkflowDocument, guid: string) {
  const before = findStep(from, guid)
  const after = findStep(to, guid)
  if (!before || !after) return false
  return (
    withoutNumber(withLabelsByGuid(from, before.step)) === withoutNumber(withLabelsByGuid(to, after.step)) &&
    before.stage.guid === after.stage.guid &&
    before.stage.purpose === after.stage.purpose &&
    rulesBehind(from, before.step) === rulesBehind(to, after.step)
  )
}

/** What changed in the work steps between two versions, matched by GUID. */
export function describeWorkflowChange(from: WorkflowDocument, to: WorkflowDocument) {
  const lines: string[] = []
  // The migration step (round 35, D17) is no part of the history.
  const stepsOf = (workflow: WorkflowDocument) =>
    workflow.stages.flatMap((stage) => stage.steps.filter((step) => step.guid !== MIGRATION_STEP_GUID).map((step) => ({ ref: stepRef(workflow, { stage: stage.n, step: step.n }), step })))
  const before = stepsOf(from)
  const moved = movedSteps(from, to)
  for (const { ref, step } of stepsOf(to)) {
    const earlier = before.find((candidate) => candidate.step.guid === step.guid)
    const was = earlier && earlier.ref !== ref ? ` (was ${earlier.ref})` : ''
    if (!earlier) lines.push(`- new: ${ref} (${step.gate} gate)`)
    else if (!stepUnchanged(from, to, step.guid)) lines.push(`- changed: ${ref}${was}`)
    else if (was) lines.push(`- renamed: ${ref}${was}`)
    else if (moved.has(step.guid)) lines.push(`- moved: ${ref}`)
  }
  for (const { ref, step } of before) if (!findStep(to, step.guid)) lines.push(`- removed: ${ref}`)
  return lines.length ? lines : ['- the work steps are the same']
}
