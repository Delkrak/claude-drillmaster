/**
 * Workflow documents of 0.28 and earlier in the form of 0.29.0: with labels instead of inputs or
 * metrics, conditions on labels, GUIDs, and no step setting `update`.
 */
import { currentMeasureName, isOldMeasureName, OWNER_FRICTION } from '../measures.js'
import { guidFromSeed } from '../refs.js'
import { toSemver } from '../versions.js'
import { MEASURE_COLORS, type WorkflowDocument, type WorkItemLabel } from '../workflow.js'
import { isOldCondition, labelConditionOf } from './conditionLabels.js'
import { labelsOfInputs, type OldInput } from './inputs.js'

/** A short name from a measure's words: their first letters, e.g. "PF" for "policy friction". */
const shortNameOf = (name: string) =>
  name
    .split(/[\s_]+/)
    .filter((word) => word && word !== 'per')
    .map((word) => word[0]!.toUpperCase())
    .join('')
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 3) || 'M'

/** A list of names as a list of objects; anything else as it is, for `parts` to report. */
const namesOf = (list: unknown) => (Array.isArray(list) ? list.map((name: unknown) => ({ name })) : list)

/**
 * Reads a workflow document written by any earlier Drillmaster, also from before labels, when work
 * items had inputs (`labelsOfInputs`, issue #39), and before inputs were called metrics (with
 * categories, taken at a step): conditions on inputs become conditions on their labels. Missing text becomes an empty
 * string, which the retrospective is asked to fill in. A component without a GUID takes the GUID
 * of the component with its name in `previous`, the version before it, so it is followed across
 * versions; a new one gets a GUID made from its name. A workflow that names owner friction, which
 * Drillmaster once judged on its own, defines it.
 *
 * `report`: a part that can't be converted is left out, and told to it. Without one, it throws.
 */
export function migrateWorkflow(raw: unknown, previous?: WorkflowDocument, report?: (problem: string) => void): WorkflowDocument {
  const parts = <Part>(list: unknown, what: string, convert: (part: any, index: number) => Part): Part[] => {
    if (list === undefined || list === null) return []
    if (!Array.isArray(list)) {
      if (!report) throw new Error(`The ${what}s are not a list.`)
      report(`its ${what}s are not a list, so they are left out`)
      return []
    }
    return list.flatMap((part, index) => {
      try {
        if (!part || typeof part !== 'object') throw new Error('it is not an object')
        return [convert(part, index)]
      } catch (error) {
        if (!report) throw error
        report(`${what} ${index + 1} could not be converted (${error instanceof Error ? error.message : String(error)}), so it is left out`)
        return []
      }
    })
  }
  const { storage: _storage, metrics: oldMetrics, inputs: oldInputs, ...document } = structuredClone(raw) as Record<string, any>
  const version = toSemver(document.version)
  const used = new Set<string>()
  const guidFor = (existing: unknown, earlier: string | undefined, seed: string) => {
    let guid = typeof existing === 'string' && existing ? existing : earlier && !used.has(earlier) ? earlier : guidFromSeed(seed)
    for (let attempt = 1; used.has(guid); attempt++) guid = guidFromSeed(`${seed}#${attempt}`)
    used.add(guid)
    return guid
  }
  const earlierStage = (name: string) => previous?.stages.find((stage) => stage.name === name)
  const earlierStep = (stageName: string, name: string) =>
    earlierStage(stageName)?.steps.find((step) => step.name === name) ?? previous?.stages.flatMap((stage) => stage.steps).find((step) => step.name === name)
  const earlierPolicy = (name: string) => previous?.policies.find((policy) => policy.name === name)
  const named = (name: unknown) => {
    if (typeof name !== 'string') throw new Error('it has no name')
    return name
  }
  // Names, not parts of their own: each is wrapped for `parts`.
  const objectiveMeasures = parts(namesOf(document.objective?.measures), 'measure of the objective', ({ name }) => currentMeasureName(named(name)))
  const measures: Record<string, any>[] = parts(document.measures, 'measure', (measure) => ({ ...measure, name: named(measure.name) }))
  const experiments: Record<string, any>[] = parts(document.experiments, 'experiment', (experiment) => ({ ...experiment, measure: currentMeasureName(named(experiment.measure)), ...(isOldMeasureName(experiment.measure) ? { rebaseline: true } : {}) }))
  const labels = labelsOfDocument(document, oldInputs ?? oldMetrics, previous, guidFor, parts)
  const labelCondition = (text: unknown) => (typeof text === 'string' && isOldCondition(text) ? labelConditionOf(text, labels.converted) : text)
  const namesOwnerFriction = [...objectiveMeasures, ...experiments.map((experiment) => experiment.measure)].includes(OWNER_FRICTION.name)
  return {
    ...document,
    version,
    ...(document.objective ? { objective: { ...document.objective, measures: objectiveMeasures } } : {}),
    measures: (namesOwnerFriction && !measures.some((measure) => measure.name === OWNER_FRICTION.name) ? [...measures, { ...OWNER_FRICTION }] : measures).map((measure, index) => ({
      short: shortNameOf(measure.name),
      color: MEASURE_COLORS[index % MEASURE_COLORS.length],
      ...measure,
    })),
    stages: parts(document.stages, 'stage', (stage) => ({
      ...stage,
      ...(stage.if ? { if: labelCondition(stage.if) } : {}),
      guid: guidFor(stage.guid, earlierStage(stage.name)?.guid, `stage:${stage.name}`),
      purpose: stage.purpose ?? '',
      steps: parts(stage.steps, `stage ${stage.n ?? stage.name}, step`, ({ update: _update, ...step }) => ({
        ...step,
        ...(step.if ? { if: labelCondition(step.if) } : {}),
        guid: guidFor(step.guid, earlierStep(stage.name, step.name)?.guid, `step:${stage.name}/${step.name}`),
        instruction: step.instruction ?? '',
        rules: (step.rules ?? []).map((ruleRef: string) => ruleRef.replace(/^rule\s+/, '')),
      })),
    })),
    policies: parts(document.policies, 'policy', (policy) => ({
      ...policy,
      guid: guidFor(policy.guid, earlierPolicy(policy.name)?.guid, `policy:${policy.name}`),
      rules: parts(policy.rules, `policy ${policy.name}, rule`, (rule) => ({
        ...rule,
        guid: guidFor(rule.guid, earlierPolicy(policy.name)?.rules.find((candidate) => (candidate as unknown as { id: string }).id === rule.id)?.guid, `rule:${policy.name} ${rule.id}`),
      })),
    })),
    labels: labels.all,
    tool_captures: parts(document.tool_captures, 'tool capture', (capture) => ({
      ...capture,
      guid: guidFor(capture.guid, previous?.tool_captures.find((candidate) => candidate.name === capture.name)?.guid, `capture:${capture.name}`),
    })),
    experiments: experiments.map((experiment) => ({ hypothesis: '', null_hypothesis: '', baseline_sd: 0, target: null, judge_after: 3, version, ...experiment })),
  } as WorkflowDocument
}

/**
 * The labels of a workflow document: its own, or those its inputs (or older metrics) become. An
 * input keeps the GUID it had in `previous`, as it was seeded when it was a metric.
 */
function labelsOfDocument(document: Record<string, any>, oldInputs: unknown, previous: WorkflowDocument | undefined, guidFor: (existing: unknown, earlier: string | undefined, seed: string) => string, parts: <Part>(list: unknown, what: string, convert: (part: any, index: number) => Part) => Part[]) {
  if (Array.isArray(document.labels)) {
    const all = parts(document.labels, 'label', ({ set_at: _setAt, by: _by, ...label }): WorkItemLabel => {
      const guid = guidFor(label.guid, previous?.labels.find((candidate) => candidate.name === label.name)?.guid, `label:${label.name}`)
      return { ...(label as WorkItemLabel), guid, ...(label.from_input ? { from_input: optionOriginOf(label as WorkItemLabel, previous?.labels.find((candidate) => candidate.guid === guid)) } : {}) }
    })
    return { all, converted: all.flatMap((label) => (label.from_input ? [{ ...label, from_input: label.from_input }] : [])) }
  }
  // Where an input was set (set_at, or a metric's at) and by whom are dropped: every label is Agent's, reported with any call.
  const inputs: OldInput[] = parts(oldInputs, 'input', ({ at: _at, at_step: _atStep, set_at: _setAt, by: _by, categories, ...input }) => ({
    ...(input as OldInput),
    guid: guidFor(input.guid, previous?.labels.find((label) => label.from_input?.name === input.name)?.from_input?.guid, `metric:${input.name}`),
    options: input.options ?? categories,
    instruction: input.instruction ?? '',
  }))
  // An option's label has a GUID seeded from its input's; it counts as used, as every other GUID.
  const converted = labelsOfInputs(inputs, previous?.labels).map((label) => (label.guid === label.from_input.guid ? label : { ...label, guid: guidFor(label.guid, undefined, label.guid) }))
  return { all: converted, converted }
}

/**
 * Where an option's label came from, in full. A document stored before labels kept the option's
 * description and the input's instruction has them filled in: from the label of its GUID in the
 * version before, else from its description, "<option description>. <instruction> One of: ...".
 */
function optionOriginOf(label: WorkItemLabel, earlier: WorkItemLabel | undefined): NonNullable<WorkItemLabel['from_input']> {
  const origin = label.from_input!
  if (origin.option === undefined || (origin.option_description !== undefined && origin.instruction !== undefined)) return origin
  const kept = earlier?.from_input
  if (kept?.guid === origin.guid && kept.option === origin.option && kept.option_description !== undefined && kept.instruction !== undefined) {
    return { ...origin, option_description: origin.option_description ?? kept.option_description, instruction: origin.instruction ?? kept.instruction }
  }
  const told = label.description.replace(/\s*One of: [^]*$/, '')
  const end = told.search(/[.!?](\s|$)/)
  const [optionDescription, instruction] = end < 0 ? [told, ''] : [told.slice(0, told[end] === '.' ? end : end + 1), told.slice(end + 1).trim()]
  return { ...origin, option_description: origin.option_description ?? optionDescription.trim(), instruction: origin.instruction ?? instruction }
}

