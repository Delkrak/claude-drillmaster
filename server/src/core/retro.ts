import { z } from 'zod'
import type { DrillmasterEvent, MeasureJudgement, RetrospectiveRan } from './events.js'
import { eventLine, MEASURED_ANSWER_EXAMPLE, measuresToJudge, readMeasuredAnswer } from './judgedMeasures.js'
import { BASELINE_WINDOW, currentMeasureName, isTokenRecord, measureDeliveredItems } from './measures.js'
import { ownerKeyCandidatesOf, type OwnerKeyCandidate } from './ownerInputs.js'
import { extractFirstJsonObject, InvalidAnswer, labelRecordsOf } from './review.js'
import { workflowOfWorkItem } from './work.js'
import { InvalidReference, isGuid, newGuid, parseRef, policiesInOrder, readable, refOfGuid, refsInText, resolveRef, resolveTextRef, ruleName, rulesOfStep, showText, stageRef, stepName, stepRef, storeText, versionsIn, writeNames, type RefKind, type StepRule } from './refs.js'
import { scoreboardLines, scoreboardOf } from './scoreboards.js'
import { namedLabelsOf, type ProjectState, type RetroState, type StagedState, type WorkItemState } from './state.js'
import { comparable, stillKept } from './sentences.js'
import { bumpVersion, GateKind, JudgedMeasure, MAX_NOTES_LENGTH, MIGRATION_STEP_GUID, Name, PolicyRule, ToolCapture, SkipDecider, WorkflowDocument, workflowForReading, WorkItemLabel, type VersionLevel, type WorkStep } from './workflow.js'
import { conditionText, labelsOf, parseCondition, renameLabel } from './conditions.js'

export const STAGE_REVIEW_KIND = 'stage_review'
/** Drillmaster's one call on a delivered work item, which judges the measures only (issue #66). */
export const MEASURES_REVIEW_KIND = 'measures'
const MAX_EVENTS_IN_MEASURES_PROMPT = 200
const MAX_ANSWER_IN_ERROR = 300

/** Notes to set, or "" to remove them (round 39, D11). */
const Notes = z.string().superRefine((notes, refinement) => {
  if (notes.length > MAX_NOTES_LENGTH) refinement.addIssue({ code: 'custom', message: `notes hold at most ${MAX_NOTES_LENGTH} characters, and these have ${notes.length}` })
})

const StepInput = z
  .object({
    name: Name,
    instruction: z.string().min(1),
    gate: GateKind,
    report: z.array(z.string()),
    skippable: SkipDecider.optional(),
    if: z.string().min(1).optional(),
    notes: Notes.optional(),
  })
  .strict()
const RuleInput = PolicyRule.omit({ guid: true, kept: true }).extend({ notes: Notes.optional() }).strict()
const NewLabel = WorkItemLabel.omit({ guid: true, from_input: true }).strict()
const NewToolCapture = ToolCapture.omit({ guid: true }).strict()
/** An `if` to set, or "" to remove it. */
const ChangedCondition = z.string()

const Ref = z.string().min(1)

export const WorkflowOp = z.discriminatedUnion('op', [
  z.object({ op: z.literal('add_stage'), name: Name, purpose: z.string().min(1), if: z.string().min(1).optional(), after: Ref.optional(), steps: z.array(StepInput).min(1) }).strict(),
  z.object({ op: z.literal('change_stage'), stage: Ref, name: Name.optional(), purpose: z.string().min(1).optional(), if: ChangedCondition.optional() }).strict(),
  z.object({ op: z.literal('remove_stage'), stage: Ref }).strict(),
  z.object({ op: z.literal('add_step'), stage: Ref, after: Ref.optional(), step: StepInput }).strict(),
  z
    .object({
      op: z.literal('change_step'),
      step: Ref,
      name: Name.optional(),
      instruction: z.string().min(1).optional(),
      gate: GateKind.optional(),
      report: z.array(z.string()).optional(),
      skippable: z.union([SkipDecider, z.literal('no')]).optional(),
      if: ChangedCondition.optional(),
      notes: Notes.optional(),
    })
    .strict(),
  z.object({ op: z.literal('remove_step'), step: Ref }).strict(),
  z.object({ op: z.literal('add_policy'), name: Name, rules: z.array(RuleInput) }).strict(),
  z.object({ op: z.literal('change_policy'), policy: Ref, name: Name }).strict(),
  z.object({ op: z.literal('add_rule'), policy: z.string().min(1), rule: RuleInput }).strict(),
  z.object({ op: z.literal('change_rule'), rule: Ref, name: Name.optional(), text: z.string().min(1).optional(), verified_by: z.string().min(1).optional(), notes: Notes.optional() }).strict(),
  z.object({ op: z.literal('remove_rule'), rule: Ref }).strict(),
  // Takes back an overrule of Owner's that the applied workflow keeps (round 39, D12).
  z.object({ op: z.literal('release_sentence'), at: Ref, sentence: z.string().min(1) }).strict(),
  z.object({ op: z.literal('add_label'), label: NewLabel }).strict(),
  z.object({ op: z.literal('change_label'), label: Ref, name: NewLabel.shape.name.optional(), description: z.string().min(1).optional() }).strict(),
  z.object({ op: z.literal('remove_label'), label: Ref }).strict(),
  z.object({ op: z.literal('add_tool_capture'), capture: NewToolCapture }).strict(),
  z.object({ op: z.literal('change_tool_capture'), capture: Ref, command: z.string().min(1).optional(), keep: z.string().min(1).optional() }).strict(),
  z.object({ op: z.literal('remove_tool_capture'), capture: Ref }).strict(),
  z.object({ op: z.literal('set_objective'), text: z.string().min(1).optional(), measures: z.array(z.string().min(1).transform(currentMeasureName)).min(1).optional() }).strict(),
  z.object({ op: z.literal('add_measure'), measure: JudgedMeasure }).strict(),
  z.object({ op: z.literal('change_measure'), measure: z.string().min(1), definition: z.string().min(1).optional(), show: z.boolean().optional(), short: JudgedMeasure.shape.short.optional(), color: JudgedMeasure.shape.color.optional() }).strict(),
  z.object({ op: z.literal('remove_measure'), measure: z.string().min(1) }).strict(),
  z.object({ op: z.literal('end_experiment'), id: z.number().int().positive(), outcome: z.enum(['kept', 'rethought']) }).strict(),
  // The project's own key format (issue #39): "" removes it.
  z.object({ op: z.literal('set_key_pattern'), pattern: z.string() }).strict(),
])
export type WorkflowOp = z.infer<typeof WorkflowOp>

export class InvalidChange extends Error {}

const LEVEL_RANK: Record<VersionLevel, number> = { patch: 0, minor: 1, major: 2 }

/** Whether an op only changes what is kept for those who write the workflow (round 39, D11, D12). */
function isForWritersOnly(op: WorkflowOp) {
  if (op.op === 'release_sentence') return true
  if ((op.op !== 'change_step' && op.op !== 'change_rule') || op.notes === undefined) return false
  return Object.entries(op).every(([field, value]) => value === undefined || ['op', 'step', 'rule', 'notes'].includes(field))
}

/**
 * Major: the path or its checks change, including whether a step can be skipped and when a stage or
 * step applies. Minor: what Agent is told changes. Patch:
 * nothing Agent does.
 */
export function levelOfOp(op: WorkflowOp): VersionLevel {
  if (isForWritersOnly(op)) return 'patch'
  switch (op.op) {
    case 'add_stage':
    case 'remove_stage':
    case 'add_step':
    case 'remove_step':
      return 'major'
    case 'change_step':
      return op.gate !== undefined || op.skippable !== undefined || op.if !== undefined ? 'major' : 'minor'
    case 'change_stage':
      return op.if !== undefined ? 'major' : 'minor'
    case 'end_experiment':
    case 'add_measure':
    case 'change_measure':
    case 'remove_measure':
    case 'set_key_pattern':
      return 'patch'
    default:
      return 'minor'
  }
}

/** Whether the ops change what Agent does: changing what is measured, setting the key pattern, notes or ending an old experiment doesn't. Such a change is at least minor. */
export const changesWhatAgentDoes = (ops: readonly WorkflowOp[]) => ops.some((op) => !isForWritersOnly(op) && !['end_experiment', 'add_measure', 'change_measure', 'remove_measure', 'set_key_pattern'].includes(op.op))

/** What the operations made of `before`: major also when a gate checks other rules after them, by whatever text (round 35, D9). */
export function levelOfChange(before: WorkflowDocument, after: WorkflowDocument, ops: readonly WorkflowOp[]): VersionLevel {
  const highest = ops.map(levelOfOp).reduce<VersionLevel>((level, opLevel) => (LEVEL_RANK[opLevel] > LEVEL_RANK[level] ? opLevel : level), 'patch')
  if (gateChanges(before, after).length) return 'major'
  return changesWhatAgentDoes(ops) && highest === 'patch' ? 'minor' : highest
}

/** The steps both versions have whose gate checks other rules in the second: which rules it checks now, and which no more (`lost`). */
export function gateChanges(before: WorkflowDocument, after: WorkflowDocument): { step_guid: string; ref: string; lost: StepRule[]; line: string }[] {
  const stepsOf = (workflow: WorkflowDocument) => workflow.stages.flatMap((stage) => stage.steps.map((step) => ({ step, ref: stepRef(workflow, { stage: stage.n, step: step.n }), rules: rulesOfStep(workflow, step) })))
  const earlier = new Map(stepsOf(before).map((step) => [step.step.guid, step]))
  return stepsOf(after).flatMap(({ step, ref, rules }) => {
    const was = earlier.get(step.guid)
    if (!was) return []
    const missingIn = (list: readonly StepRule[], other: readonly StepRule[]) => list.filter((rule) => !other.some((candidate) => candidate.guid === rule.guid))
    const [added, removed] = [missingIn(rules, was.rules), missingIn(was.rules, rules)]
    if (!added.length && !removed.length) return []
    const named = (list: readonly StepRule[]) => list.map((rule) => `rule ${rule.ref}`).join(', ')
    return [{ step_guid: step.guid, ref, lost: removed, line: `${ref}: ${[added.length ? `now also checks ${named(added)}` : '', removed.length ? `no longer checks ${named(removed)}` : ''].filter(Boolean).join('; ')}` }]
  })
}

const renumberStagesAndSteps = (workflow: WorkflowDocument): WorkflowDocument => ({
  ...workflow,
  stages: workflow.stages.map((stage, stageIndex) => ({ ...stage, n: stageIndex + 1, steps: stage.steps.map((step, stepIndex) => ({ ...step, n: stepIndex + 1 })) })),
})

function resolveForChange(workflow: WorkflowDocument, text: string, kind: RefKind) {
  try {
    return resolveRef(workflow, text, { impliedKind: kind })
  } catch (error) {
    if (error instanceof InvalidReference) throw new InvalidChange(error.message)
    throw error
  }
}

function requireStage(workflow: WorkflowDocument, stageRef: string) {
  const { guid } = resolveForChange(workflow, stageRef, 'stage')
  return workflow.stages.find((stage) => stage.guid === guid)!
}

function requireStep(workflow: WorkflowDocument, stepRef: string) {
  const { guid } = resolveForChange(workflow, stepRef, 'step')
  for (const stage of workflow.stages) {
    const step = stage.steps.find((candidate) => candidate.guid === guid)
    if (step) return { stage, step }
  }
  throw new InvalidChange(`There is no work step ${stepRef}.`)
}

function requireRule(workflow: WorkflowDocument, ruleRef: string) {
  const { guid } = resolveForChange(workflow, ruleRef, 'rule')
  const policy = workflow.policies.find((candidate) => candidate.rules.some((rule) => rule.guid === guid))!
  return { policy, ruleIndex: policy.rules.findIndex((rule) => rule.guid === guid) }
}

function requirePolicy(workflow: WorkflowDocument, policyRef: string) {
  const { guid } = resolveForChange(workflow, policyRef, 'policy')
  return workflow.policies.find((policy) => policy.guid === guid)!
}

/** Refuses a name another one of the list has, capitals aside (round 35, D2). `but`: the one that gets the name. */
function requireFreeName(what: string, list: readonly { guid: string; name: string }[], name: string, but?: string) {
  const taken = list.find((candidate) => candidate.guid !== but && candidate.name.toLowerCase() === name.toLowerCase())
  if (taken) throw new InvalidChange(`${what} "${taken.name}" already exists${taken.name === name ? '' : `: a name can't differ from it only in capitals`}. Change it, or take another name.`)
}

function requireToolCapture(workflow: WorkflowDocument, captureRef: string) {
  const { guid } = resolveForChange(workflow, captureRef, 'capture')
  return workflow.tool_captures.find((capture) => capture.guid === guid)!
}

function requireMeasure(workflow: WorkflowDocument, name: string) {
  const measure = workflow.measures.find((candidate) => candidate.name === name)
  if (!measure) throw new InvalidChange(`The workflow defines no measure "${name}"; it defines ${workflow.measures.map((candidate) => `"${candidate.name}"`).join(', ') || 'none'}.`)
  return measure
}

function requireLabel(workflow: WorkflowDocument, labelRef: string) {
  const name = parseRef(labelRef, 'label').name
  const label = workflow.labels.find((candidate) => candidate.name === name)
  if (!label) throw new InvalidChange(`The workflow lists no label "${name}"${workflow.labels.length ? `; its labels are ${workflow.labels.map((candidate) => candidate.name).join(', ')}` : ''}.`)
  return label
}

/** A work item's labels as a prompt lists them: "bug true, ui false", or "none reported". */
export function labelsOfItemInWords(state: ProjectState, item: WorkItemState) {
  const reported = namedLabelsOf(state, item)
  return reported.length ? reported.map((label) => `${label.name} ${label.value}`).join(', ') : 'none reported'
}

/** Sets `if` on a stage or step from a change: "" removes it. */
function setCondition(workflow: WorkflowDocument, component: { if?: string }, condition: string | undefined) {
  if (condition === undefined) return
  if (condition.trim() === '') delete component.if
  else component.if = condition
}

/** Sets the notes of a step or a rule from a change: "" removes them. */
function setNotes(part: { notes?: string }, notes: string | undefined) {
  if (notes === undefined) return
  if (notes.trim() === '') delete part.notes
  else part.notes = notes.trim()
}

/** A kept sentence goes with the words it is about (round 39, D12). */
function dropGoneSentences(workflow: WorkflowDocument) {
  for (const { part, text } of judgedParts(workflow)) if (part.kept) setKept(part, stillKept(text, part.kept))
}

export function setKept(part: { kept?: string[] }, kept: string[]) {
  if (kept.length) part.kept = kept
  else delete part.kept
}

/** What a hand-in can have an error in (round 39): each step with its instruction, and each rule with its text. */
export function judgedParts(workflow: WorkflowDocument): { part: WorkStep | PolicyRule; kind: 'step' | 'rule'; ref: string; text: string }[] {
  return [
    ...workflow.stages.flatMap((stage) => stage.steps.map((step) => ({ part: step, kind: 'step' as const, ref: stepRef(workflow, { stage: stage.n, step: step.n }), text: step.instruction }))),
    ...workflow.policies.flatMap((policy) => policy.rules.map((rule) => ({ part: rule, kind: 'rule' as const, ref: `rule ${ruleName(policy, rule)}`, text: rule.rule }))),
  ]
}

/** The step or rule that a reference names, with its kind or without it: then it can be one of each. */
export function partGuidsNamed(workflow: WorkflowDocument, at: string): string[] {
  if (!at) return []
  return (['step', 'rule'] as const).flatMap((impliedKind) => {
    try {
      return resolveRef(workflow, at, { impliedKind }).guid ?? []
    } catch (error) {
      if (error instanceof InvalidReference) return []
      throw error
    }
  })
}

/** The step or rule that `at` names, for release_sentence. */
export function requireJudgedPart(workflow: WorkflowDocument, at: string) {
  const guids = partGuidsNamed(workflow, at)
  const found = judgedParts(workflow).find(({ part }) => guids.includes(part.guid))
  if (!found) throw new InvalidChange(`"${at}" is no step or rule: only those keep sentences.`)
  return found
}

const withoutUndefined = (fields: Record<string, unknown>) => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined))

/** The stages and steps whose `if` names a label. */
const conditionsNaming = (workflow: WorkflowDocument, name: string) => [
  ...workflow.stages.filter((stage) => stage.if && labelsOf(parseCondition(stage.if)).includes(name)).map(stageRef),
  ...workflow.stages.flatMap((stage) => stage.steps.filter((step) => step.if && labelsOf(parseCondition(step.if)).includes(name)).map((step) => stepRef(workflow, { stage: stage.n, step: step.n }))),
]

/** A label's new name, in every condition that names it. */
function renameInConditions(workflow: WorkflowDocument, from: string, to: string) {
  for (const component of [...workflow.stages, ...workflow.stages.flatMap((stage) => stage.steps)]) {
    if (component.if) component.if = conditionText(renameLabel(parseCondition(component.if), from, to))
  }
}

/** The texts of a workflow that can hold references (round 35, D3), each with where it is and how to set it. */
function textsOf(workflow: WorkflowDocument): { where: string; text: string; set: (text: string) => void }[] {
  return [
    ...workflow.stages.flatMap((stage) => [
      { where: `the purpose of ${stageRef(stage)}`, text: stage.purpose, set: (text: string) => void (stage.purpose = text) },
      // What the migration step lists can be removed: it is there to be read, and then deleted (D13).
      ...stage.steps.filter((step) => step.guid !== MIGRATION_STEP_GUID).map((step) => ({ where: `the instruction of ${stepRef(workflow, { stage: stage.n, step: step.n })}`, text: step.instruction, set: (text: string) => void (step.instruction = text) })),
      ...stage.steps.flatMap((step) => (step.notes ? [{ where: `the notes of ${stepRef(workflow, { stage: stage.n, step: step.n })}`, text: step.notes, set: (text: string) => void (step.notes = text) }] : [])),
    ]),
    ...workflow.policies.flatMap((policy) =>
      policy.rules.flatMap((rule) => [
        { where: `the text of rule ${ruleName(policy, rule)}`, text: rule.rule, set: (text: string) => void (rule.rule = text) },
        { where: `verified_by of rule ${ruleName(policy, rule)}`, text: rule.verified_by, set: (text: string) => void (rule.verified_by = text) },
        ...(rule.notes ? [{ where: `the notes of rule ${ruleName(policy, rule)}`, text: rule.notes, set: (text: string) => void (rule.notes = text) }] : []),
      ]),
    ),
  ]
}

/** Each reference a text holds becomes its GUID; one that names nothing yet stays as it was typed, and is tried again after the next operation (D12). */
function storeTexts(workflow: WorkflowDocument) {
  for (const { text, set } of textsOf(workflow)) if (text.includes('{{')) set(storeText(workflow, text))
}

/**
 * The references of a workflow that name nothing, each with its place. `earlier`: versions in which a
 * part that was removed still has its name.
 */
export function brokenReferences(workflow: WorkflowDocument, earlier: readonly WorkflowDocument[] = []): string[] {
  return textsOf(workflow).flatMap(({ where, text }) =>
    refsInText(text).flatMap(({ inner }) => {
      if (resolveTextRef(workflow, inner)) return []
      const removed = earlier.map((version) => (/\s/.test(inner) ? undefined : refOfGuid(version, inner))).find((ref) => ref !== undefined)
      return [removed ? `${where} refers to ${removed.ref}, which is removed` : isGuid(inner) ? `${where} refers to a part that is removed` : `${where} has "{{${inner}}}", which names nothing in the workflow`]
    }),
  )
}

/** The rules no step refers to, by themselves or through their policy. */
export function unusedRules(workflow: WorkflowDocument): string[] {
  const { policies, used } = policiesInOrder(workflow)
  return policies.flatMap((policy) => policy.rules.filter((rule) => !used.has(rule.guid)).map((rule) => ruleName(policy, rule)))
}

/** Why a workflow can't be handed in or applied (round 35, D13), with how to put it right; undefined when it can. */
export function whyNotReady(workflow: WorkflowDocument, earlier: readonly WorkflowDocument[] = []): string | undefined {
  const broken = brokenReferences(workflow, earlier)
  const unused = unusedRules(workflow)
  if (!broken.length && !unused.length) return undefined
  return [
    'The workflow is not ready:',
    ...broken.map((line) => `- ${line}.`),
    ...unused.map((rule) => `- rule ${rule} is used by no step.`),
    ...(broken.length ? ['Name a part that is there ({{stage <stage>}}, {{step <stage> <step>}}, {{rule <policy> <rule>}} or {{policy <policy>}}, a name with spaces in quotes), or take the reference out. Braces that are no reference are written \\{{.'] : []),
    ...(unused.length ? ['Refer to each unused rule in the instruction of the step that must follow it, e.g. {{rule ' + unused[0] + '}}, or remove it.'] : []),
  ].join('\n')
}

/** Makes the GUID of a part an operation adds, from its kind and its reference. */
export type MakeGuid = (kind: string, name: string) => string

/**
 * Applies the operations in order. Stages and steps are renumbered, and references in the texts are
 * read, after each one.
 */
export function applyWorkflowOps(current: WorkflowDocument, ops: readonly WorkflowOp[], makeGuid: MakeGuid = newGuid): WorkflowDocument {
  let workflow: WorkflowDocument = structuredClone(current)
  const condition = (text: string | undefined) => (text ? { if: text } : {})
  const notesOf = (notes: string | undefined) => (notes?.trim() ? { notes: notes.trim() } : {})
  const newStep = (stageName: string, { notes, ...step }: z.infer<typeof StepInput>) => ({ guid: makeGuid('step', writeNames(stageName, step.name)), n: 0, ...step, ...condition(step.if), ...notesOf(notes) })
  const newRule = (policyName: string, { notes, ...rule }: z.infer<typeof RuleInput>) => ({ guid: makeGuid('rule', writeNames(policyName, rule.name)), ...rule, ...notesOf(notes) })
  for (const op of ops) {
    switch (op.op) {
      case 'add_stage': {
        const insertAt = op.after === undefined ? workflow.stages.length : op.after === '0' ? 0 : requireStage(workflow, op.after).n
        requireFreeName('Stage', workflow.stages, op.name)
        const steps: WorkStep[] = []
        for (const step of op.steps) {
          requireFreeName(`In stage "${op.name}", step`, steps, step.name)
          steps.push(newStep(op.name, step))
        }
        workflow.stages.splice(insertAt, 0, { guid: makeGuid('stage', op.name), n: 0, name: op.name, purpose: op.purpose, ...condition(op.if), steps })
        break
      }
      case 'change_stage': {
        const { op: _op, stage: ref, if: condition, ...stageChanges } = op
        const stage = requireStage(workflow, ref)
        if (op.name !== undefined) requireFreeName('Stage', workflow.stages, op.name, stage.guid)
        Object.assign(stage, withoutUndefined(stageChanges))
        setCondition(workflow, stage, condition)
        break
      }
      case 'remove_stage': {
        const removed = requireStage(workflow, op.stage)
        workflow.stages = workflow.stages.filter((stage) => stage.guid !== removed.guid)
        break
      }
      case 'add_step': {
        const stage = requireStage(workflow, op.stage)
        let insertAt = stage.steps.length
        if (op.after === '0') insertAt = 0
        else if (op.after !== undefined) {
          const after = requireStep(workflow, op.after)
          if (after.stage.guid !== stage.guid) throw new InvalidChange(`Step ${op.after} is not in ${stageRef(stage)}.`)
          insertAt = after.step.n
        }
        requireFreeName(`In stage "${stage.name}", step`, stage.steps, op.step.name)
        stage.steps.splice(insertAt, 0, newStep(stage.name, op.step))
        break
      }
      case 'change_step': {
        const { op: _op, step: ref, ...stepChanges } = op
        const { stage, step } = requireStep(workflow, ref)
        if (op.name !== undefined) requireFreeName(`In stage "${stage.name}", step`, stage.steps, op.name, step.guid)
        const { skippable, if: condition, notes, ...otherChanges } = stepChanges
        Object.assign(step, withoutUndefined(otherChanges))
        if (skippable === 'no') delete step.skippable
        else if (skippable !== undefined) step.skippable = skippable
        setCondition(workflow, step, condition)
        setNotes(step, notes)
        break
      }
      case 'remove_step': {
        const { stage, step: removed } = requireStep(workflow, op.step)
        stage.steps = stage.steps.filter((step) => step.guid !== removed.guid)
        break
      }
      case 'add_policy': {
        requireFreeName('Policy', workflow.policies, op.name)
        const rules: PolicyRule[] = []
        for (const rule of op.rules) {
          requireFreeName(`In policy "${op.name}", rule`, rules, rule.name)
          rules.push(newRule(op.name, rule))
        }
        workflow.policies.push({ guid: makeGuid('policy', op.name), name: op.name, rules })
        break
      }
      case 'change_policy': {
        const policy = requirePolicy(workflow, op.policy)
        requireFreeName('Policy', workflow.policies, op.name, policy.guid)
        policy.name = op.name
        break
      }
      case 'add_rule': {
        const policy = requirePolicy(workflow, op.policy)
        requireFreeName(`In policy "${policy.name}", rule`, policy.rules, op.rule.name)
        policy.rules.push(newRule(policy.name, op.rule))
        break
      }
      case 'change_rule': {
        const { policy, ruleIndex } = requireRule(workflow, op.rule)
        const rule = policy.rules[ruleIndex]!
        if (op.name !== undefined) requireFreeName(`In policy "${policy.name}", rule`, policy.rules, op.name, rule.guid)
        policy.rules[ruleIndex] = { ...rule, ...(op.name ? { name: op.name } : {}), ...(op.text ? { rule: op.text } : {}), ...(op.verified_by ? { verified_by: op.verified_by } : {}) }
        setNotes(policy.rules[ruleIndex]!, op.notes)
        break
      }
      case 'remove_rule': {
        const { policy, ruleIndex } = requireRule(workflow, op.rule)
        policy.rules.splice(ruleIndex, 1)
        break
      }
      case 'release_sentence': {
        const { part } = requireJudgedPart(workflow, op.at)
        const released = comparable(storeText(workflow, op.sentence))
        if (part.kept) setKept(part, part.kept.filter((sentence) => comparable(sentence) !== released))
        break
      }
      case 'add_label': {
        if (workflow.labels.some((label) => label.name === op.label.name)) throw new InvalidChange(`Label "${op.label.name}" already exists; change it instead.`)
        workflow.labels.push({ guid: makeGuid('label', op.label.name), ...op.label })
        break
      }
      case 'change_label': {
        const label = requireLabel(workflow, op.label)
        if (op.name !== undefined && op.name !== label.name) {
          if (workflow.labels.some((candidate) => candidate.name === op.name)) throw new InvalidChange(`Label "${op.name}" already exists.`)
          renameInConditions(workflow, label.name, op.name)
          label.name = op.name
        }
        if (op.description !== undefined) label.description = op.description
        break
      }
      case 'remove_label': {
        const removed = requireLabel(workflow, op.label)
        const naming = conditionsNaming(workflow, removed.name)
        if (naming.length) throw new InvalidChange(`Label "${removed.name}" is named in the if of ${naming.join(', ')}. Change those first.`)
        workflow.labels = workflow.labels.filter((label) => label.guid !== removed.guid)
        break
      }
      case 'add_tool_capture':
        if (workflow.tool_captures.some((capture) => capture.name === op.capture.name)) throw new InvalidChange(`Tool capture "${op.capture.name}" already exists; change it instead.`)
        workflow.tool_captures.push({ guid: makeGuid('capture', op.capture.name), ...op.capture })
        break
      case 'change_tool_capture': {
        const { op: _op, capture: captureRef, ...captureChanges } = op
        Object.assign(requireToolCapture(workflow, captureRef), withoutUndefined(captureChanges))
        break
      }
      case 'remove_tool_capture': {
        const removed = requireToolCapture(workflow, op.capture)
        workflow.tool_captures = workflow.tool_captures.filter((capture) => capture.guid !== removed.guid)
        break
      }
      case 'set_objective':
        workflow.objective = { text: op.text ?? workflow.objective.text, measures: op.measures ?? workflow.objective.measures }
        break
      case 'add_measure':
        if (workflow.measures.some((measure) => measure.name === op.measure.name)) throw new InvalidChange(`Measure "${op.measure.name}" already exists; change it instead.`)
        workflow.measures.push(op.measure)
        break
      case 'change_measure': {
        const { op: _op, measure: measureName, ...measureChanges } = op
        Object.assign(requireMeasure(workflow, measureName), withoutUndefined(measureChanges))
        break
      }
      case 'remove_measure': {
        const removed = requireMeasure(workflow, op.measure)
        workflow.measures = workflow.measures.filter((measure) => measure !== removed)
        break
      }
      case 'set_key_pattern':
        if (op.pattern.trim() === '') delete workflow.key_pattern
        else workflow.key_pattern = op.pattern.trim()
        break
      case 'end_experiment':
        // Experiments ended with 0.24 (issue #66): an old staged change that ends one changes nothing.
        workflow.experiments = workflow.experiments.filter((experiment) => experiment.id !== op.id)
        break
    }
    workflow = renumberStagesAndSteps(workflow)
    storeTexts(workflow)
    dropGoneSentences(workflow)
  }
  // No version opens or keeps a workflow experiment since 0.24 (issue #66): the ones from before end here, and their own version files keep them.
  const parsed = WorkflowDocument.safeParse({ ...workflow, experiments: [], version: bumpVersion(current.version, levelOfChange(current, workflow, ops)) })
  if (!parsed.success) throw new InvalidChange(`The changed workflow is invalid: ${z.prettifyError(parsed.error)}`)
  return parsed.data
}

/** What a staged version is called: its change, or how many it holds. */
export const stagedTitle = (changes: readonly { change: string }[]) => (changes.length === 1 ? changes[0]!.change : `${changes.length} changes`)

/** What process and policy are, and what is an error and a warning, in Owner's words (round 39): the tool, the review of a hand-in and the staging skill have it word for word. */
export const PROCESS_AND_POLICY = `Process names the work to do. It stands in a step.
Policy sets a requirement that the work or its result must meet. It stands in a rule.

Process in policy is an error.
Policy in process is an error.
Sub optimal process or policy is a warning.`

/** What Agent reads before it writes a step or a rule (round 39, D1). */
export const WRITING_RULES = `Before you write a step or a rule, load /drillmaster:stage-workflow-change: it has examples.
${PROCESS_AND_POLICY}
An error refuses the hand-in. A warning informs Owner.`

export const WORKFLOW_OP_REFERENCE = `References. Stages, steps, policies and rules go by name. A stage's name is unique in the workflow, a step's in its stage, a rule's in its policy. A field of an operation names a part as <stage>, <stage> <step>, <policy> or <policy> <rule>; a name with spaces goes in quotes: build "write tests" (in quotes, \\" is a quote and \\\\ a backslash). In a text (purpose, instruction, rule, text, verified_by, notes) a reference stands in braces, with its kind: {{stage build}}, {{step build "write tests"}}, {{rule pr naming}}, {{policy pr}}. Drillmaster keeps it right when the part is renamed or moved.
A rule applies to a step because the step's instruction refers to it: {{rule pr naming}} attaches one rule, {{policy pr}} each rule of the policy, also the ones added later. The step's gate then checks it. An instruction can stand without a rule: Agent does it, and no gate checks it. Each rule must be used by a step before the change is handed in.
Two braces that are no reference are written \\{{ ("$\\{{ github.ref }}").

Operations. These fields are markdown: instruction, purpose, rule, text, verified_by, notes, definition, and an option's description; start an instruction and a rule with one sentence that sums it up. Names, references, values and conditions are plain. An operation refers to parts as they are after the previous operation.
{"op":"add_stage","name":"build","purpose":"<what the stage achieves>","after":"plan","steps":[{"name":"write tests","instruction":"<the work to do in this step, as an order to Agent> Follow {{rule test \\"red first\\"}}.","gate":"self","report":["test result"]}]}   (after: the stage it follows, "0" to put it first; omit to append)
{"op":"change_stage","stage":"build","purpose":"..."}   (any of name, purpose, if ("" removes it))
{"op":"remove_stage","stage":"build"}
{"op":"add_step","stage":"build","after":"build \\"write tests\\"","step":{"name":"...","instruction":"...","gate":"self|drillmaster|owner","report":["..."],"skippable":"self|drillmaster|owner","if":"bug"}}   (after: the step it follows, "0" to put it first; omit to append. skippable and if are optional, see below)
{"op":"change_step","step":"build \\"write tests\\"","gate":"drillmaster"}   (any of name, instruction, notes, gate, report, skippable ("no" makes it unskippable), if ("" removes it). A new instruction replaces the whole text, so keep its references to rules)
A stage's or step's if makes it apply only to some work items, by their labels: label names joined with and, or, not and parentheses, "bug", "not bug", "bug or chore", "ui and not build". A name is the value Agent reported for the label, true or false; never is always false. Drillmaster skips it, saying why, for a work item it doesn't apply to; while it can't be told because a label is not reported, the work item waits for it. Use it for work only some work items need (a failing test first for a bug, a spec for a feature); use skippable when only the work can tell.
A step's skippable says who decides that a work item can skip it (for example a step not every kind of work item needs); leave it out for a step every work item must do.
A step's instruction can require a redo of earlier steps, in plain words: "If Owner asks for a change, redo {{step build \\"write tests\\"}}." or "If the fix changes the API, redo {{stage build}}." Agent then gets the work_item_redo call with the step, and Drillmaster's gate rejects a hand-in when the text required a redo that was not done.
{"op":"remove_step","step":"build \\"write tests\\""}
{"op":"add_policy","name":"pr","rules":[{"name":"says what changes","rule":"the PR says what it changes","verified_by":"reading the PR description"}]}
{"op":"change_policy","policy":"pr","name":"pull request"}   (a new name; the references follow it)
{"op":"add_rule","policy":"pr","rule":{"name":"naming","rule":"...","verified_by":"..."}}
{"op":"change_rule","rule":"pr naming","text":"...","verified_by":"..."}   (any of name, text, verified_by, notes)
{"op":"remove_rule","rule":"pr naming"}
A step and a rule can have notes, at most ${MAX_NOTES_LENGTH} characters: how it is written, and why, for those who write the workflow. Agent does not get them with the step's work, and no gate judges by them. "" removes them.
{"op":"release_sentence","at":"build \\"write tests\\"","sentence":"<a sentence in kept>"}   (kept of a step or rule has the sentences Owner keeps, by overruling an error. This takes one back: it is judged again when the step or rule is next changed)
{"op":"add_label","label":{"name":"bug","description":"<when the label is true>"}}   (Agent reports every label, true or false, with the call that moves the work item, and Drillmaster checks it)
{"op":"change_label","label":"bug","description":"..."}   (any of name, description; a new name is written into every if that names the label)
{"op":"remove_label","label":"bug"}   (refused while an if names it)
{"op":"add_tool_capture","capture":{"name":"tests","command":"npm (run )?test","keep":"|~ \`^# (tests|pass|fail) \` | pattern \`# <what> <count>\`"}}   (what the trace of a Bash or PowerShell call keeps of a matching command's output, instead of its last 20 lines: command is a regular expression found anywhere in the command line (Agent often runs "cd <folder> && npm test", so don't anchor it with ^), keep a pipeline in LogQL's syntax (https://grafana.com/docs/loki/latest/logql/): line filters |= != |~ !~, | json, | logfmt, | pattern, | regexp, field filters like | count > 0, and | line_format. Add one when a gate's claim about a command's output could not be checked)
{"op":"change_tool_capture","capture":"tests","keep":"..."}   (any of command, keep)
{"op":"remove_tool_capture","capture":"tests"}
{"op":"set_objective","text":"...","measures":["gate_rejections_per_item","policy friction"]}   (measures: ones Drillmaster counts, and ones the workflow defines)
{"op":"add_measure","measure":{"name":"policy friction","short":"PF","color":"orange|rose|violet|sky","definition":"<what counts as one occurrence: something that should not happen>","show":true}}   (Drillmaster judges a defined measure on each work item delivered from then on, placing each occurrence at the step that should have caught it; show puts it on the viewer's pages. It is never judged on work items delivered before, so each version's scoreboard shows it only from then on)
{"op":"change_measure","measure":"policy friction","definition":"..."}   (any of definition, show, short, color; work items judged before keep their judgement)
{"op":"remove_measure","measure":"policy friction"}   (not while the objective uses it)
{"op":"set_key_pattern","pattern":"KEE-\\\\d+"}   (the project's own key format: a new work item's key must match the pattern whole, case kept, instead of the built-in formats (a tracker key such as KEE-2132, a GitHub issue #12, or owner/repo#12); "" removes it. Keys of work items already started stay. A patch)`

export function deliveredSinceLastRetro(state: ProjectState, events: readonly DrillmasterEvent[]) {
  const lastRetroAt = state.latestRetroId ? state.retros[state.latestRetroId]!.at : ''
  return measureDeliveredItems(events).filter((item) => item.delivered_at > lastRetroAt)
}

/** Whether a retrospective is due, and why: enough work items delivered since the last one. No experiment is judged since 0.24 (issue #66). */
export function retrospectiveDue(state: ProjectState, events: readonly DrillmasterEvent[]): string | null {
  if (!state.workflow) return null
  const sinceLast = deliveredSinceLastRetro(state, events).length
  return sinceLast >= BASELINE_WINDOW ? `${sinceLast} work items were delivered since the last retrospective` : null
}

/** A Drillmaster tool as Drillmaster is told about it: the contract the workflow works within. */
export interface ToolContract {
  name: string
  description: string
}

/**
 * Drillmaster's review of a hand-in: Agent staged these changes with Owner; Drillmaster says what it
 * sees wrong or missing; it does not ask about open work items, which move to the new version at
 * once (round 33, Q1). It plans no experiment (issue #66): each version's scoreboard shows how it does.
 */
export function buildStageReviewPrompt(state: ProjectState, events: readonly DrillmasterEvent[], staged: StagedState, after: WorkflowDocument, tools: readonly ToolContract[], toJudge: readonly ReturnType<typeof judgedParts>[number][]) {
  const workflow = state.workflow!
  const scoreboard = scoreboardOf(events, workflow.version)
  const openItems = Object.values(state.workItems).filter((item) => item.status === 'active')
  return [
    "You are Drillmaster. Agent hands in the workflow changes below for Owner's approval.",
    '',
    PROCESS_AND_POLICY,
    '',
    'Judge the instructions and rules that the changes add or change, each as a whole.',
    // Without this line the reviewer let "Write the script with a dry-run mode" through (round 39, V3).
    'An instruction names only the work. What the result must have or be is policy, also inside the same sentence.',
    // It names the list: "the sentences that Owner has decided to keep" made the reviewer skip a sentence that nobody kept.
    'Skip the sentences in `kept`: Owner keeps them.',
    '',
    'The staged changes, in order:',
    ...staged.changes.map((change, index) => `${index + 1}. ${change.change}: ${change.purpose || 'no purpose given'}\n   ${JSON.stringify(change.ops)}`),
    ...(staged.note ? ['', `Owner's note on the version: what Owner expects from it, or what to watch: ${staged.note}`] : []),
    '',
    'The steps and rules to judge, each with its whole text; `kept` has the sentences Owner keeps:',
    ...(toJudge.length ? toJudge.map(({ ref, text, part }) => `- ${JSON.stringify({ at: ref, text: showText(after, text), ...(part.kept ? { kept: part.kept.map((sentence) => showText(after, sentence)) } : {}) })}`) : ['- none']),
    '',
    "Drillmaster's tools, and what each accepts (the workflow works within these; it can't change them):",
    ...tools.map((tool) => `- ${tool.name}: ${tool.description.replace(/\n/g, ' ')}`),
    '',
    `Current workflow (version ${workflow.version}):`,
    workflowForReading(workflow),
    '',
    `The workflow after the staged changes (version ${after.version}):`,
    workflowForReading(after),
    '',
    'Open work items:',
    ...(openItems.length ? openItems.map((item) => `- ${item.work_item_id} (${item.issue}) on workflow ${item.workflow_version}, at ${item.stage === null || item.step === null ? 'the end' : stepRef(workflowOfWorkItem(state, item), { stage: item.stage, step: item.step })}, labels: ${labelsOfItemInWords(state, item)}`) : ['- none']),
    '',
    `How the current version does so far (Owner's objective: "${workflow.objective.text}"):`,
    ...(scoreboard ? scoreboardLines(scoreboard) : ['- no scoreboard']),
    '',
    'Answer with JSON only:',
    '{"errors":[{"at":"<the step or rule>","quote":"<the sentence, word for word>","why":"...","fix":"<a text that puts it right>"}],"warnings":[{"at":"<the step or rule>","why":"..."}],"review":"<a short summary>"}',
  ].join('\n')
}

/**
 * Drillmaster's one small call on a delivered work item (issue #66): it judges the workflow's
 * measures, and writes no post mortem. It reads the item's events, and only the measures and the
 * steps of the item's workflow, not the whole workflow.
 */
export function buildMeasuresPrompt(item: WorkItemState, workflow: WorkflowDocument, events: readonly DrillmasterEvent[]) {
  // A start's label checks and refusals name its key, not the item: they join it here.
  const startRecords = new Set<DrillmasterEvent>(labelRecordsOf(events, item.work_item_id).filter((record) => !record.work_item_id))
  const itemEvents = events.filter((event) => startRecords.has(event) || ('work_item_id' in event && event.work_item_id === item.work_item_id && !isTokenRecord(event)))
  const stepLines = readable(workflow).stages.flatMap((stage) => stage.steps.filter((step) => step.guid !== MIGRATION_STEP_GUID).map((step) => `- ${stepName(workflow, stage.n, step.n)}: ${step.instruction.replace(/\n/g, ' ')}`))
  return [
    `You are Drillmaster. Work item ${item.work_item_id} (${item.issue}) is delivered. Judge the workflow's measures on it: what Agent did (the work traces), what it reported, the verdicts, and what Owner had to say or correct.`,
    '',
    'Everything recorded for the work item, oldest first:',
    ...itemEvents.slice(-MAX_EVENTS_IN_MEASURES_PROMPT).map((event) => eventLine(event, [workflow, ...versionsIn(events)])),
    ...ownerKeyLines(ownerKeyCandidatesOf(events, item.work_item_id)),
    '',
    ...REDO_AND_GOTO_LINES,
    '',
    `The steps of the workflow it ran on (version ${workflow.version}):`,
    ...(stepLines.length ? stepLines : ['- none']),
    '',
    ...measuresToJudge(workflow),
    '',
    'Answer with JSON only:',
    `{${MEASURED_ANSWER_EXAMPLE}}`,
  ].join('\n')
}

/**
 * How the measures count a redo and a goto (round 33, D16): a redo is planned work and a goto is
 * Owner's permission, neither an occurrence by itself. A gate's rejection stays a rejection.
 */
export const REDO_AND_GOTO_LINES = [
  "Redo and goto: a redo (redo_queued, or a hand-in, verdict or skip with \"redo\": true) is planned work: the work item does earlier steps again before it leaves its own step, and that work counts on the step that called the redo. A goto (work_item_goto) is a move Owner allowed in Owner's own words. Neither is an occurrence of a measure by itself, and a redo Agent queued is no rejection and no friction. A gate that rejects with a redo (a verdict with redo_steps) is a rejection, as each rejection is. What Owner said that made the redo or the goto needed is judged as Owner's words always are.",
]

/** Drillmaster's judgement of every measure the workflow defines, from its answer; it throws when the answer holds none. */
export function readMeasuresAnswer(answer: unknown, workflow: WorkflowDocument, itemEventIds: ReadonlySet<string>): MeasureJudgement[] {
  const parsed = (typeof answer === 'string' ? extractFirstJsonObject(answer) : answer) as { measured?: unknown } | undefined
  const measured = readMeasuredAnswer(workflow, itemEventIds, parsed?.measured)
  if (!measured) throw new InvalidAnswer(`Drillmaster's judgement of the measures is unreadable: ${JSON.stringify(answer).slice(0, MAX_ANSWER_IN_ERROR)}`)
  return measured
}

const MAX_QUOTED_KEY_WORDS = 1000
const quoted = (text: string) => JSON.stringify(text.length > MAX_QUOTED_KEY_WORDS ? `${text.slice(0, MAX_QUOTED_KEY_WORDS)}...` : text)

/**
 * Where Owner may have supplied the work item's key (issue #39), with what Agent asked: a key Owner
 * supplies when Agent had to ask for it is Owner's friction, at start and at resume alike.
 */
function ownerKeyLines(candidates: readonly OwnerKeyCandidate[]) {
  if (!candidates.length) return []
  return [
    '',
    "Where Owner may have supplied the work item's key: a work item starts and resumes only by its ticket's key, and when Agent has none it creates the ticket or asks Owner for the key. A key Owner supplies in chat counts toward a measure that counts Owner's friction when Agent had asked Owner for the key, at start and at resume alike; whether Agent asked, you decide from Agent's own words below. Owner naming the key unasked, as part of the request, is no friction.",
    ...candidates.map((candidate) => {
      const said = candidate.kind === 'chat' ? `Owner said in chat: ${quoted(candidate.event.prompt ?? '')}` : `Owner answered in AskUserQuestion: ${quoted((candidate.event.answers ?? []).map((answer) => `${answer.question} ${answer.answer}${answer.notes ? ` (${answer.notes})` : ''}`).join('; '))}`
      // The questions are on the AskUserQuestion's PostToolUse trace (`asked`, recorded once they were shown); its PreToolUse trace holds them only in its input.
      const questions = (candidate.asked_in?.asked ?? candidate.event.asked ?? []).map((question) => question.question).join('; ')
      const asked =
        candidate.kind === 'answer'
          ? `Agent's question: ${quoted(questions || candidate.asked_in?.input || '')}`
          : candidate.asked_in
            ? `Agent's message before it: ${quoted(candidate.asked_in.agent_message ?? '')}`
            : 'No message of Agent before it was traced.'
      return `- ${candidate.event.id}, right before the work item's ${candidate.take_up}: ${said}. ${asked}`
    }),
  ]
}

/** A retrospective as the tools show it: its summary, and Agent's analysis and proposals (issue #66). */
export const toRetroView = (event: RetrospectiveRan, noted?: RetroState['noted']) => ({
  retro_id: event.retro_id,
  at: event.at,
  work_items: event.work_items,
  summary: event.summary ?? '',
  ...(noted ? { analysis: noted.analysis, proposals: noted.proposals } : {}),
})
