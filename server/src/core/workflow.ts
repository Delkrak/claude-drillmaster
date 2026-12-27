import { z } from 'zod'
import { CONDITION_KEYWORDS, InvalidCondition, LABEL_NAME, labelsOf, parseCondition } from './conditions.js'
import { keyPatternRegExp } from './issueKey.js'
import { InvalidPipeline, parsePipeline } from './logPipeline.js'
import { isCountedMeasure } from './measures.js'
import { guidFromSeed, readable, stageRef, stepRef } from './refs.js'

export { bumpVersion, compareVersions, isMajorChange, toSemver } from './versions.js'

export const GateKind = z.enum(['self', 'drillmaster', 'owner'])
/** Who decides that a skippable step is skipped: Agent itself, Drillmaster, or Owner. */
export const SkipDecider = z.enum(['self', 'drillmaster', 'owner'])

export const SEMVER = /^\d+\.\d+\.\d+$/
export const WorkflowVersion = z.string().regex(SEMVER, 'a workflow version is major.minor.patch')
export type { VersionLevel } from './versions.js'

const Guid = z.string().min(1)

/** What a stage, step, policy or rule goes by (round 35): any text on one line, without spaces at its ends. */
export const Name = z.string().regex(/^\S(?:.*\S)?$/, 'a name is text on one line, and does not start or end with a space')

/**
 * What a step and a rule hold for those who write and review the workflow (round 39, D11, D12): never
 * part of the step's work, and no gate judges by it.
 */
const ForWriters = {
  /** How it is written, and why. */
  notes: z.string().min(1).optional(),
  /** The sentences of its text that Owner overruled an error on, as the text stores them. */
  kept: z.array(z.string().min(1)).min(1).optional(),
}

/** The most characters notes hold (round 39, Q8). */
export const MAX_NOTES_LENGTH = 500

export const WorkStep = z.object({
  guid: Guid,
  n: z.number().int().positive(),
  /** Unique in its stage. */
  name: Name,
  /** The rules it refers to are the ones its gate checks (`rulesOfStep`). */
  instruction: z.string(),
  gate: GateKind,
  report: z.array(z.string()),
  skippable: SkipDecider.optional(),
  if: z.string().min(1).optional(),
  ...ForWriters,
})

export const WorkStage = z.object({
  guid: Guid,
  n: z.number().int().positive(),
  name: Name,
  purpose: z.string(),
  if: z.string().min(1).optional(),
  steps: z.array(WorkStep),
})

export const PolicyRule = z.object({
  guid: Guid,
  /** Unique in its policy. */
  name: Name,
  rule: z.string().min(1),
  verified_by: z.string().min(1),
  ...ForWriters,
})

export const WorkPolicy = z.object({
  guid: Guid,
  name: Name,
  rules: z.array(PolicyRule),
})

/**
 * A label a work item has or doesn't, such as `bug` or `ui` (issue #39). Agent reports it, true or
 * false, with the call that moves the item, and Drillmaster checks it; a stage or step whose `if`
 * names it waits until it is reported.
 */
export const WorkItemLabel = z.object({
  guid: Guid,
  name: z
    .string()
    .regex(LABEL_NAME, 'a label is named with letters, digits, _ and -, starting with a letter or _')
    .refine((name) => !(CONDITION_KEYWORDS as readonly string[]).includes(name), 'and, or, not and never are not label names'),
  description: z.string().min(1),
  /**
   * For a label made from an input of an earlier Drillmaster: that input, and for an option's label
   * its option, the option's description and the input's instruction, which its description is made of.
   */
  from_input: z.object({ guid: Guid, name: z.string().min(1), option: z.string().optional(), option_description: z.string().optional(), instruction: z.string().optional() }).optional(),
})

/** What the trace of a Bash or PowerShell call keeps of a matching command's output, instead of its last lines. */
export const ToolCapture = z.object({
  guid: Guid,
  name: z.string().regex(/^[A-Za-z_][\w-]*$/, 'a tool capture is named with letters, digits, _ and -'),
  /** A regular expression the command must match. */
  command: z.string().min(1),
  /** A pipeline in LogQL's syntax. */
  keep: z.string().min(1),
})

export const WorkflowExperiment = z.object({
  id: z.number().int().positive(),
  change: z.string().min(1),
  purpose: z.string().min(1),
  hypothesis: z.string(),
  null_hypothesis: z.string(),
  measure: z.string().min(1),
  baseline: z.number(),
  baseline_sd: z.number().nonnegative(),
  /** How many delivered work items the baseline was taken from, when fewer than the baseline window. */
  baseline_items: z.number().int().nonnegative().optional(),
  target: z.number().nullable(),
  judge_after: z.number().int().positive(),
  /** GUIDs of the steps the change touched; an experiment counts only the work items that went through one. None: every item counts. */
  affects: z.array(Guid).optional(),
  /**
   * Its baseline was taken by an earlier definition of its measure, so it is taken again from the
   * work items delivered before the experiment.
   */
  rebaseline: z.boolean().optional(),
  version: WorkflowVersion,
  started: z.string().min(1),
})

export const Objective = z.object({
  text: z.string().min(1),
  measures: z.array(z.string().min(1)).min(1),
})

/** A measure the workflow defines: Drillmaster judges it for each delivered work item from the definition. */
/** The colours the viewer draws a measure in. */
export const MEASURE_COLORS = ['orange', 'rose', 'violet', 'sky'] as const

export const JudgedMeasure = z.object({
  name: z.string().regex(/^\S(.*\S)?$/, 'a measure name does not start or end with a space'),
  /** What its ring on the viewer's pages says before the count, e.g. "PF". */
  short: z.string().regex(/^[A-Z0-9]{1,3}$/, 'a short name is 1 to 3 capital letters or digits, e.g. "PF"'),
  color: z.enum(MEASURE_COLORS),
  /** What counts as one occurrence; every measure counts what should not happen, so lower is better. */
  definition: z.string().min(1),
  /** Whether the viewer's pages show where it happened. */
  show: z.boolean(),
})

export const WorkflowDocument = z
  .object({
    version: WorkflowVersion,
    objective: Objective,
    stages: z.array(WorkStage),
    policies: z.array(WorkPolicy),
    labels: z.array(WorkItemLabel),
    tool_captures: z.array(ToolCapture),
    measures: z.array(JudgedMeasure).default([]),
    experiments: z.array(WorkflowExperiment),
    /**
     * The project's own key format (issue #39): a new work item's key must match it whole, instead
     * of the built-in formats. Keys of items already started are never checked again.
     */
    key_pattern: z.string().min(1).optional(),
  })
  .superRefine((workflow, refinement) => {
    const issue = (message: string) => refinement.addIssue({ code: 'custom', message })
    if (workflow.key_pattern !== undefined && !compiles(workflow.key_pattern)) issue(`the key pattern ${workflow.key_pattern} is not a regular expression`)
    workflow.stages.forEach((stage, stageIndex) => {
      if (stage.n !== stageIndex + 1) issue(`work stage ${stageIndex + 1} is numbered ${stage.n}`)
      stage.steps.forEach((step, stepIndex) => {
        if (step.n !== stepIndex + 1) issue(`work step ${stage.n}.${stepIndex + 1} is numbered ${stage.n}.${step.n}`)
      })
    })
    const twice = (what: string, named: readonly { name: string }[]) => {
      const name = named.map((one) => one.name).find((candidate, index, all) => all.indexOf(candidate) !== index)
      if (name !== undefined) issue(`${what} "${name}" is there twice`)
    }
    twice('stage', workflow.stages)
    for (const stage of workflow.stages) twice(`in stage "${stage.name}", step`, stage.steps)
    twice('policy', workflow.policies)
    for (const policy of workflow.policies) twice(`in policy "${policy.name}", rule`, policy.rules)
    const labelNames = new Set<string>()
    for (const label of workflow.labels) {
      if (labelNames.has(label.name)) issue(`label "${label.name}" is defined twice`)
      labelNames.add(label.name)
    }
    for (const stage of workflow.stages) {
      if (stage.if) for (const problem of conditionProblems(workflow, stage.if)) issue(`the if of ${stageRef(stage)}: ${problem}`)
      for (const step of stage.steps) {
        if (step.if) for (const problem of conditionProblems(workflow, step.if)) issue(`the if of ${stepRef(workflow, { stage: stage.n, step: step.n })}: ${problem}`)
      }
    }
    const captureNames = new Set<string>()
    for (const capture of workflow.tool_captures) {
      if (captureNames.has(capture.name)) issue(`tool capture "${capture.name}" is defined twice`)
      captureNames.add(capture.name)
      try {
        new RegExp(capture.command)
      } catch {
        issue(`tool capture "${capture.name}": its command ${capture.command} is not a regular expression`)
      }
      try {
        parsePipeline(capture.keep)
      } catch (error) {
        if (!(error instanceof InvalidPipeline)) throw error
        issue(`tool capture "${capture.name}": ${error.message}`)
      }
    }
    const measureNames = new Set<string>()
    for (const measure of workflow.measures) {
      if (isCountedMeasure(measure.name)) issue(`measure "${measure.name}" is one Drillmaster counts, so the workflow cannot define it`)
      if (measureNames.has(measure.name)) issue(`measure "${measure.name}" is defined twice`)
      measureNames.add(measure.name)
    }
    for (const name of workflow.objective.measures) if (!isMeasureOf(workflow, name)) issue(`the objective's measure "${name}" is neither counted by Drillmaster nor defined by the workflow`)
    for (const experiment of workflow.experiments) if (!isMeasureOf(workflow, experiment.measure)) issue(`workflow experiment ${experiment.id} measures "${experiment.measure}", which is neither counted by Drillmaster nor defined by the workflow`)
    const guids = guidsOf(workflow)
    const repeated = guids.find((guid, index) => guids.indexOf(guid) !== index)
    if (repeated) issue(`GUID ${repeated} is used twice`)
  })

/** Whether a key pattern compiles, alone and as the whole match a key is checked with. */
function compiles(pattern: string) {
  try {
    new RegExp(pattern)
    keyPatternRegExp(pattern)
    return true
  } catch {
    return false
  }
}

/** What is wrong with a condition: it may name only labels the workflow lists. */
function conditionProblems(workflow: Pick<WorkflowDocument, 'labels'>, text: string): string[] {
  let condition
  try {
    condition = parseCondition(text)
  } catch (error) {
    if (error instanceof InvalidCondition) return [error.message]
    throw error
  }
  return labelsOf(condition).flatMap((name) => (workflow.labels.some((label) => label.name === name) ? [] : [`it names label "${name}", which the workflow doesn't list`]))
}

const guidsOf = (workflow: Pick<WorkflowDocument, 'stages' | 'policies' | 'labels' | 'tool_captures'>) => [
  ...workflow.stages.flatMap((stage) => [stage.guid, ...stage.steps.map((step) => step.guid)]),
  ...workflow.policies.flatMap((policy) => [policy.guid, ...policy.rules.map((rule) => rule.guid)]),
  ...workflow.labels.map((label) => label.guid),
  ...workflow.tool_captures.map((capture) => capture.guid),
]

export type WorkflowDocument = z.infer<typeof WorkflowDocument>
export type WorkStage = z.infer<typeof WorkStage>
export type WorkStep = z.infer<typeof WorkStep>
export type WorkPolicy = z.infer<typeof WorkPolicy>
export type PolicyRule = z.infer<typeof PolicyRule>
export type Objective = z.infer<typeof Objective>
export type WorkItemLabel = z.infer<typeof WorkItemLabel>
export type ToolCapture = z.infer<typeof ToolCapture>
export type JudgedMeasure = z.infer<typeof JudgedMeasure>
export type WorkflowExperiment = z.infer<typeof WorkflowExperiment>

/**
 * The last stage an upgrade adds to a workflow from before round 35, and its step (D17): a list of the
 * old numbers, for Agent to replace and then delete. No work item does it, and no history shows it.
 */
export const MIGRATION_STAGE_GUID = guidFromSeed('round 35: the migration stage')
export const MIGRATION_STEP_GUID = guidFromSeed('round 35: the migration step')

export const FIRST_VERSION = '0.0.0'

const emptyWorkflow = (objective: unknown, measures: unknown) => ({ version: FIRST_VERSION, objective, stages: [], policies: [], labels: [], tool_captures: [], measures, experiments: [] })

export const workflowZero = (objective: Objective, measures: JudgedMeasure[] = []): WorkflowDocument => WorkflowDocument.parse(emptyWorkflow(objective, measures))

/** Workflow 0.0.0 from what Owner gave at setup, or why it is invalid. */
export const parseWorkflowZero = (objective: unknown, measures: unknown) => WorkflowDocument.safeParse(emptyWorkflow(objective, measures))

/** Whether the measure is one Drillmaster counts or one the workflow defines. */
export const isMeasureOf = (workflow: Pick<WorkflowDocument, 'measures'>, name: string) => isCountedMeasure(name) || workflow.measures.some((measure) => measure.name === name)

/** What only Drillmaster keeps of a workflow: a reader names each part, and its order is the order it stands in. */
const NOT_FOR_READING = new Set(['guid', 'n', 'from_input', 'experiments'])

/** The workflow as JSON for a reader: its texts with names, in the order the steps use the rules. */
export const workflowForReading = (workflow: WorkflowDocument) => JSON.stringify(readable(workflow), (key, value) => (NOT_FOR_READING.has(key) ? undefined : value), 2)
