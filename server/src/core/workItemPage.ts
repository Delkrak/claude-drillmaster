import { conditionInWords, describeLabelsOf, parseCondition } from './conditions.js'
import type { Artifact, DrillmasterEvent, GateSubmitted, GateVerdict, StepSkipDecided, WorkItemDelivered, WorkReported, WorkTrace } from './events.js'
import { countsByMeasure, marksOf, type Mark, type ShownMeasure } from './marks.js'
import { labelRecordsOf } from './review.js'
import { measureJudgementEventsOf, redoPartOf, type RedoPartCounts } from './measures.js'
import { refOfGuid, ruleNamesOf, stepGuidOfCall, stepName, stepNameOf, type Versions } from './refs.js'
import { tokensByItem, type ItemTokens } from './tokenBooking.js'
import { itemTokensView, projectTokens, stepTokensOf, tokensOfSteps, totalsOf, type ItemTokensView } from './tokenViews.js'
import { keyOfWorkflowStep, secondsOfStep, workingTimeOf, type WorkingTime } from './workingTime.js'
import { findVersion, foldState, labelNameOf, namedLabelsOf, stepKeyOf, type ProjectState, type WorkItemState } from './state.js'
import { FINISHED_CALL_HOOKS, GATE_TOOL_NAME, shortened, shownToolName, whatCallDid } from './toolCalls.js'
import { firstApplyingPosition, gateOfQueued, labelValuesOf, queueOf, workflowOfWorkItem } from './work.js'
import { toSemver } from './versions.js'
import { MIGRATION_STAGE_GUID, type WorkflowDocument, type WorkStep } from './workflow.js'
import { alternativeOf } from './workflowPage.js'

/** One occurrence of a shown measure on the work item. */
export type ItemMark = Omit<Mark, 'work_item_id' | 'step_guid'>

export interface WorkItemPageStep {
  n: number
  guid: string
  name: string
  gate: WorkStep['gate']
  if: string | null
  when: string | null
  alternative: { input: string; value: string } | null
  status: 'passed' | 'skipped' | 'here' | 'ahead'
  happened: {
    skip: { by: string; why: string } | null
    /**
     * Why a step before the item that it never did is not done (round 33, D17): "passed over by goto",
     * "added in 26.0.0" or "moved before the item in 26.0.0". Its status is "skipped".
     */
    not_done: string | null
    /** `redo`: the verdict of a redo of the step (round 33, D10); `redo_steps`: a rejection that asked for a redo (D11). */
    verdicts: { at: string; by: string; accepted: boolean; why: string; redo?: true; redo_steps?: string[] }[]
    reports: { kind: string; text: string; artifacts: Artifact[] }[]
    submitted: string | null
    /** The files handed in with the last hand-in. */
    submitted_artifacts: Artifact[]
    waiting_for: 'drillmaster' | 'owner' | null
  }
  evidence: {
    self_check: { rule: string; accepted: boolean; evidence: string }[]
    kept_output: { tool: string; name: string; lines: string[] }[]
  }
  /** `session`: the Claude Code session the call was made in (issue #54). */
  calls: { at: string; tool: string; did: string; failed: boolean; session: string }[]
  /** What the shown measures counted that this step should have caught. */
  marks: ItemMark[]
  /** Round 31 (D22, D40): the seconds a session worked on the item at this step, revisits included; gaps over 30 minutes left out. */
  working_seconds: number
  /** Every kind of token spent at this step (Agent's replies, Drillmaster's reviews of it), and their list-price cost; null when not known. */
  cost: number | null
  tokens: number | null
  /**
   * The parts of the redo work this step called (round 33, D16): a part per redone step, whose time,
   * tokens and cost are in this step's own figures. Empty when it called no redo.
   */
  redo_parts: RedoPart[]
}

/** One redone step's part of the redo work of the step that called it (round 33, D16). */
export interface RedoPart {
  /** The redone step as the item's version names it; null for a step it no longer has. */
  step: string | null
  name: string
  working_seconds: number
  tokens: number | null
  cost: number | null
  hand_ins: number
  rejections: number
}

/** The redo queue of an open work item, as its page shows it in a band (round 33, D17). */
export interface RedoBand {
  /** The steps still to redo, in the order of the workflow: who asked, why, the gate, and the one it redoes now. */
  left: { step: string; name: string; by: 'agent' | 'drillmaster' | 'owner'; why: string; gate: WorkStep['gate']; now: boolean }[]
  /** The steps it redid since it reached its own step. */
  done: { step: string | null; name: string; at: string }[]
}

/** A stage of the work item's route; its time, tokens and cost are its steps' summed (round 31, D22). */
export interface WorkItemPageStage {
  n: number
  guid: string
  name: string
  steps: WorkItemPageStep[]
  working_seconds: number
  cost: number | null
  tokens: number | null
}

/**
 * A label check or refusal of the work item, its start's included (which name its key, not the
 * item): Drillmaster's check of the labels a call reported, or a call refused for labels not reported.
 */
export type ItemLabelRecord =
  | { type: 'labels_checked'; at: string; at_start: boolean; step: string | null; labels: { name: string; value: boolean }[]; accepted: boolean; why: string; error: string | null }
  | { type: 'labels_needed'; at: string; at_start: boolean; step: string | null; labels: { name: string }[]; needed_by: { kind: 'stage' | 'step'; name: string } }

export interface WorkItemPage {
  at: string
  work_item_id: string
  /** How the work item is named: `KEY: title`. */
  issue: string
  key: string | null
  title: string
  kind: string | null
  description: string
  status: 'active' | 'delivered' | 'abandoned'
  workflow_version: string
  /** The redo queue (round 33, D17): null when it has no steps. */
  redo: RedoBand | null
  stages: WorkItemPageStage[]
  /** `artifacts`: an old delivery's (before 0.15); new ones go with reports and hand-ins. */
  delivered: { at: string; summary: string | null; artifacts: Artifact[]; added_steps: { at: string; text: string; why: string }[]; post_mortems: { author: string; keep: string[]; change: string[] }[] } | null
  /** A work item Owner had abandoned (issue #44): its route's step marked `here` is where it stopped. */
  abandoned: { at: string; why: string; quote: string; step: string | null; post_mortems: { author: string; keep: string[]; change: string[] }[] } | null
  /** An open work item whose work was stopped (issue #54), shown next to its status until it is resumed. */
  stopped: { at: string; why: string; step: string | null; implicit: boolean } | null
  /**
   * Which session held it, as it changed (issue #54), oldest first: each stop (`left`, a session that
   * took up another without stopping it) and each take-over by another session's resume.
   */
  holding: { at: string; kind: 'stopped' | 'left' | 'taken_over'; step: string | null; why: string }[]
  measures: ShownMeasure[]
  /** What the shown measures counted that no step of the workflow covers. */
  marks_no_step: ItemMark[]
  /**
   * The work item's labels as reported (issue #39): each label its workflow version lists, then any
   * other it reported, by name; `value` null for one not reported yet.
   */
  labels: { name: string; description: string; value: boolean | null }[]
  /** Drillmaster's label checks and the calls refused for labels not reported, oldest first. */
  label_records: ItemLabelRecord[]
  /** The tokens Agent and Drillmaster spent on it, read from Claude Code (issue #69). */
  tokens: ItemTokensView
  /** Round 31 (D22): the seconds a session held it, in all. */
  working_seconds: number
  /** Drillmaster judged its measures with a result; a judgement that failed is none (round 31, D22). */
  measures_judged: boolean
  /** They were judged in the old way, from the last events only (round 41, D10). */
  judged_from_last_events?: true
}

export function workItemPageView(events: readonly DrillmasterEvent[], workItemId: string, at?: string): WorkItemPage | undefined {
  const eventsUntilAt = at ? events.filter((event) => event.at <= at) : events
  const state = foldState(eventsUntilAt)
  const item = state.workItems[workItemId]
  if (!item) return undefined
  const workflow = workflowOfWorkItem(state, item)
  const versions = [workflow, ...[...state.versions].reverse()]
  const projectDir = eventsUntilAt.find((event) => event.type === 'project_initialized')?.dir ?? ''
  const itemEvents = eventsUntilAt.filter((event) => 'work_item_id' in event && event.work_item_id === workItemId)
  const labelValues = labelValuesOf(workflow, item.labels)
  const currentPosition = item.status === 'delivered' || item.stage === null ? null : firstApplyingPosition(workflow, item, labelValues)

  const { measures, marks } = marksOf(eventsUntilAt, state.workflow!, workItemId)
  const itemMark = ({ work_item_id: _workItemId, step_guid: _stepGuid, ...mark }: Mark): ItemMark => mark

  // A gate call is traced after the work item has moved on; the step it submitted is in its input. An
  // input cut short when it was traced is not JSON: that call is placed by where it was traced.
  const submittedStepByTraceId = new Map<string, string>()
  for (const event of itemEvents) {
    if (event.type !== 'work_trace' || !event.tool || !GATE_TOOL_NAME.test(event.tool) || !event.input) continue
    try {
      const submittedStepRef = (JSON.parse(event.input) as { step?: unknown }).step
      if (typeof submittedStepRef !== 'string') continue
      const version = findVersion(state, toSemver(event.workflow_version ?? item.workflow_version)) ?? workflow
      submittedStepByTraceId.set(event.id, stepGuidOfCall(version, submittedStepRef) ?? stepGuidOfCall(workflow, submittedStepRef) ?? '')
    } catch {
      // placed by where it was traced
    }
  }
  const passedStepGuids = new Set(item.passed_step_guids)
  const skippedStepGuids = new Set(item.skipped_step_guids)
  const workingTime = workingTimeOf(eventsUntilAt, workItemId, state)
  const tokensOfItems = tokensByItem(eventsUntilAt)
  const stepTokens = stepTokensOf(eventsUntilAt, workItemId, workingTime.lastStep, tokensOfItems)
  const redoParts = redoPartsOf(workflow, itemEvents, workingTime, tokensOfItems.get(workItemId))

  // The migration step is no part of the item's route (round 35, D17).
  const stages = workflow.stages.filter((stage) => stage.guid !== MIGRATION_STAGE_GUID).map((stage): WorkItemPageStage => {
    const steps = stage.steps.map((step): WorkItemPageStep => {
      // The built-in step 0.1 has no GUID: its events carry its stage and step, and no step_guid.
      const isBuiltIn = step.guid === ''
      const isAtStep = (event: { step_guid?: string; stage?: number | null; step?: number | null }) =>
        isBuiltIn ? !event.step_guid && event.stage === stage.n && event.step === step.n : event.step_guid === step.guid
      const verdicts = itemEvents.filter((event): event is GateVerdict => event.type === 'gate_verdict' && isAtStep(event))
      const skipDecision = itemEvents.find((event): event is StepSkipDecided => event.type === 'step_skip_decided' && isAtStep(event) && event.accepted)
      const submissions = itemEvents.filter((event): event is GateSubmitted => event.type === 'gate_submitted' && isAtStep(event))
      const lastSubmission = submissions.at(-1)
      const calls = itemEvents.filter(
        (event): event is WorkTrace => event.type === 'work_trace' && FINISHED_CALL_HOOKS.has(event.hook) && (submittedStepByTraceId.has(event.id) ? submittedStepByTraceId.get(event.id) === step.guid : isAtStep(event)),
      )
      // Where the work item stands now decides, not its history: moving back undoes passes and skips.
      // The built-in step is in neither list, having no GUID: its own verdicts and skips tell, and
      // an item that was already past it when it started (before 0.15) passed it.
      const skipped = isBuiltIn ? skipDecision !== undefined : skippedStepGuids.has(step.guid)
      const passed = isBuiltIn ? verdicts.some((verdict) => verdict.accepted) || (item.gates_done && !skipped) : passedStepGuids.has(step.guid)
      const isHere = currentPosition !== null && currentPosition.stage === stage.n && currentPosition.step === step.n
      // A step before where the item stands that it did not pass, it went past on its condition; the skip is recorded a moment later.
      const isBeforeCurrent = currentPosition !== null && currentPosition.stage !== null && currentPosition.step !== null && (stage.n < currentPosition.stage || (stage.n === currentPosition.stage && step.n < currentPosition.step))
      const passedOver = !skipped && !passed && isBeforeCurrent
      const notDone = passedOver ? (item.not_done[step.guid] ?? null) : null
      const conditionSkipWhy = step.if ? `only when ${conditionInWords(parseCondition(step.if))}; ${describeLabelsOf(parseCondition(step.if), labelValues)}` : ''
      const keptTraceIds = new Map(submissions.flatMap((submission) => submission.capture_traces ?? []).map((id) => [id, true]))
      return {
        n: step.n,
        guid: step.guid,
        name: step.name,
        gate: step.gate,
        if: step.if ?? null,
        when: step.if ? conditionInWords(parseCondition(step.if)) : null,
        alternative: alternativeOf(workflow, step.if),
        status: skipped || passedOver ? 'skipped' : isHere ? 'here' : passed ? 'passed' : 'ahead',
        happened: {
          skip: skipped && skipDecision ? { by: skipDecision.by, why: skipDecision.by === 'condition' ? conditionSkipWhy : skipDecision.why } : skipped || (passedOver && !notDone) ? { by: 'condition', why: conditionSkipWhy } : null,
          not_done: notDone,
          verdicts: verdicts.map((verdict) => ({
            at: verdict.at,
            by: verdict.by,
            accepted: verdict.accepted,
            why: verdict.why,
            ...(verdict.redo ? { redo: true as const } : {}),
            ...(verdict.redo_steps?.length ? { redo_steps: verdict.redo_steps.map((redone) => stepNameOf(versions, redone)) } : {}),
          })),
          reports: itemEvents.filter((event): event is WorkReported => event.type === 'work_reported' && isAtStep(event)).map((report) => ({ kind: report.kind, text: report.text, artifacts: report.artifacts ?? [] })),
          submitted: lastSubmission?.text ?? null,
          submitted_artifacts: lastSubmission?.artifacts ?? [],
          waiting_for: isHere && item.pending_gate && item.pending_gate.stage === stage.n && item.pending_gate.step === step.n ? item.pending_gate.gate : null,
        },
        evidence: {
          self_check: (lastSubmission?.self_check ?? []).map((check) => ({ rule: ruleNamesOf(versions, check.rule), accepted: check.accepted, evidence: check.evidence })),
          kept_output: itemEvents
            .filter((event): event is WorkTrace => event.type === 'work_trace' && keptTraceIds.has(event.id))
            .flatMap((trace) => (trace.captures ?? []).map((capture) => ({ tool: shownToolName(trace.tool ?? ''), name: capture.name, lines: [...new Set(capture.lines)] }))),
        },
        calls: calls.map((call) => ({ at: call.at, tool: shownToolName(call.tool ?? ''), did: whatCallDid(call.input, projectDir), failed: call.error === true || call.hook === 'PostToolUseFailure', session: call.session_id })),
        marks: marks.filter((mark) => mark.step_guid === step.guid).map(itemMark),
        working_seconds: secondsOfStep(workingTime, stage.n, step),
        ...tokensOfSteps(stepTokens, [keyOfWorkflowStep(stage.n, step)]),
        redo_parts: redoParts.get(keyOfWorkflowStep(stage.n, step)) ?? [],
      }
    })
    return {
      n: stage.n,
      guid: stage.guid,
      name: stage.name,
      steps,
      working_seconds: steps.reduce((sum, step) => sum + step.working_seconds, 0),
      ...tokensOfSteps(stepTokens, stage.steps.map((step) => keyOfWorkflowStep(stage.n, step))),
    }
  })
  const stepGuidsOnRoute = new Set(stages.flatMap((stage) => stage.steps.map((step) => step.guid)))

  const delivery = item.status === 'abandoned' ? undefined : itemEvents.find((event): event is WorkItemDelivered => event.type === 'work_item_delivered')
  const postMortems = itemEvents.flatMap((event) => (event.type === 'post_mortem_written' && event.author === 'agent' ? [{ author: event.author, keep: event.keep.map((feedback) => feedback.text), change: event.change.map((feedback) => feedback.text) }] : []))
  const judgement = measureJudgementEventsOf(eventsUntilAt).findLast((event) => event.work_item_id === workItemId)
  return {
    at: at ?? eventsUntilAt.at(-1)?.at ?? '',
    work_item_id: workItemId,
    issue: item.issue,
    key: item.key,
    title: item.title,
    kind: labelsOfItem(state, item),
    description: item.description,
    status: item.status,
    workflow_version: item.workflow_version,
    redo: redoBandOf(workflow, item, eventsUntilAt),
    stages,
    delivered: delivery
      ? {
          at: delivery.at,
          summary: delivery.summary ?? null,
          artifacts: delivery.artifacts ?? [],
          added_steps: itemEvents.flatMap((event) => (event.type === 'work_reported' && event.kind === 'added_step' ? [{ at: event.at, text: event.text, why: event.why ?? '' }] : [])),
          post_mortems: postMortems,
        }
      : null,
    abandoned: item.abandoned
      ? { at: item.abandoned.at, why: item.abandoned.why, quote: item.abandoned.quote, step: stepOf(versions, item.abandoned), post_mortems: postMortems }
      : null,
    stopped: item.status === 'active' && item.stopped ? { at: item.stopped.at, why: item.stopped.why, step: stepOf(versions, item.stopped), implicit: item.stopped.implicit !== null } : null,
    holding: holdingOfItem(eventsUntilAt, workItemId, versions),
    measures,
    marks_no_step: marks.filter((mark) => mark.step_guid == null || !stepGuidsOnRoute.has(mark.step_guid)).map(itemMark),
    labels: labelDictionaryOf(state, item, workflow),
    label_records: labelRecordsOf(eventsUntilAt, workItemId).map((record): ItemLabelRecord => {
      const common = { at: record.at, at_start: !record.work_item_id, step: stepOf(versions, record) }
      const nameOf = (label: { guid: string; name: string }) => labelNameOf(state, item, label.guid, label.name)
      return record.type === 'labels_checked'
        ? { type: record.type, ...common, labels: record.labels.map((label) => ({ name: nameOf(label), value: label.value })), accepted: record.accepted, why: record.why, error: record.error ?? null }
        : { type: record.type, ...common, labels: record.labels.map((label) => ({ name: nameOf(label) })), needed_by: { kind: record.needed_by.kind, name: record.needed_by.name } }
    }),
    tokens: itemTokensView(eventsUntilAt, workItemId, tokensOfItems),
    working_seconds: workingTime.seconds,
    measures_judged: judgement !== undefined,
    ...(judgement?.last_events ? { judged_from_last_events: true as const } : {}),
  }
}

/** One entry of `workItemStepsOf`: a stage, then each step of it the item went through. */
export type WorkStepEntry = ({ stage: string } | { step: string; redo_parts?: RedoPart[] }) & { name: string; working_seconds: number; tokens: number | null; cost: number | null }

/**
 * A work item's working time, and its time, tokens and cost per stage and step, for Agent in
 * work_item_status (round 31, D23): each step of its workflow version it went through (was at, or
 * spent time or tokens on), in route order, each after its stage, whose figures are its steps' summed.
 */
export function workItemStepsOf(events: readonly DrillmasterEvent[], workItemId: string): { working_seconds: number; steps: WorkStepEntry[] } | undefined {
  const state = foldState(events)
  const item = state.workItems[workItemId]
  if (!item) return undefined
  const workingTime = workingTimeOf(events, workItemId, state)
  const tokensOfItems = tokensByItem(events)
  const stepTokens = stepTokensOf(events, workItemId, workingTime.lastStep, tokensOfItems)
  const workflow = workflowOfWorkItem(state, item)
  const redoParts = redoPartsOf(workflow, events.filter((event) => 'work_item_id' in event && event.work_item_id === workItemId), workingTime, tokensOfItems.get(workItemId))
  // A redo position is no visit of the redone step (round 33, D9).
  const wasAt = new Set(item.positions.filter((position) => !position.for_step).map(stepKeyOf))
  const steps = workflow.stages.flatMap((stage): WorkStepEntry[] => {
    const throughSteps = stage.steps.filter((step) => {
      const key = keyOfWorkflowStep(stage.n, step)
      return wasAt.has(key) || workingTime.bySteps.has(key) || stepTokens.buckets?.has(key)
    })
    if (!throughSteps.length) return []
    const keys = throughSteps.map((step) => keyOfWorkflowStep(stage.n, step))
    return [
      { stage: stage.name, name: stage.name, working_seconds: keys.reduce((sum, key) => sum + (workingTime.bySteps.get(key) ?? 0), 0), ...tokensOfSteps(stepTokens, keys) },
      ...throughSteps.map((step) => {
        const parts = redoParts.get(keyOfWorkflowStep(stage.n, step))
        return { step: stepName(workflow, stage.n, step.n), name: step.name, working_seconds: secondsOfStep(workingTime, stage.n, step), ...tokensOfSteps(stepTokens, [keyOfWorkflowStep(stage.n, step)]), ...(parts?.length ? { redo_parts: parts } : {}) }
      }),
    ]
  })
  return { working_seconds: workingTime.seconds, steps }
}

/**
 * The parts of the redo work of each own step that called a redo (round 33, D16), by its key: a part per
 * redone step, with its time, tokens and cost (also in the own step's figures), hand-ins and rejections.
 */
export function redoPartsOf(workflow: WorkflowDocument, itemEvents: readonly DrillmasterEvent[], workingTime: WorkingTime, tokens: ItemTokens | undefined): Map<string, RedoPart[]> {
  const counts: Record<string, RedoPartCounts[]> = {}
  for (const event of itemEvents) {
    if (event.type === 'gate_submitted' && event.redo && event.for_step && event.step_guid) redoPartOf(counts, event.for_step, event.step_guid).hand_ins++
    if (event.type === 'gate_verdict' && event.redo && event.for_step && event.step_guid && !event.accepted) redoPartOf(counts, event.for_step, event.step_guid).rejections++
  }
  const ownKeys = new Set([...Object.keys(counts), ...workingTime.redoBySteps.keys(), ...(tokens?.atRedo.keys() ?? [])])
  const known = tokens ? !tokens.stepsUnknown : true
  const parts = new Map<string, RedoPart[]>()
  for (const own of ownKeys) {
    const seconds = workingTime.redoBySteps.get(own)
    const usage = tokens?.atRedo.get(own)
    const redone = new Set([...(counts[own] ?? []).map((part) => part.step_guid), ...(seconds?.keys() ?? []), ...(usage?.keys() ?? [])])
    const order = workflow.stages.flatMap((stage) => stage.steps.map((step) => keyOfWorkflowStep(stage.n, step)))
    const list = [...redone]
      .sort((a, b) => (order.indexOf(a) < 0 ? Infinity : order.indexOf(a)) - (order.indexOf(b) < 0 ? Infinity : order.indexOf(b)))
      .map((guid): RedoPart => {
        const ref = refOfGuid(workflow, guid)
        const count = (counts[own] ?? []).find((part) => part.step_guid === guid)
        const totals = known ? totalsOf(usage?.get(guid) ?? []) : undefined
        return {
          step: ref?.kind === 'step' ? ref.name : null,
          name: ref?.kind === 'step' ? (ref.title ?? '') : 'a step the workflow no longer has',
          working_seconds: seconds?.get(guid) ?? 0,
          tokens: totals ? totals.tokens : null,
          cost: totals ? totals.cost : null,
          hand_ins: count?.hand_ins ?? 0,
          rejections: count?.rejections ?? 0,
        }
      })
    parts.set(own, list)
  }
  return parts
}

/** The redo queue of an open work item, for the band of its page (round 33, D17): null when it has no steps. */
function redoBandOf(workflow: WorkflowDocument, item: WorkItemState, events: readonly DrillmasterEvent[]): RedoBand | null {
  if (item.status !== 'active') return null
  const queue = queueOf(workflow, item)
  if (!queue.length) return null
  const reachedAt = item.reached_event ? (events.find((event) => event.id === item.reached_event)?.at ?? '') : ''
  return {
    left: queue.map((queued) => ({
      step: stepName(workflow, queued.stage, queued.step),
      name: workflow.stages.find((stage) => stage.n === queued.stage)?.steps.find((step) => step.n === queued.step)?.name ?? '',
      by: queued.entry.by,
      why: queued.entry.why,
      gate: gateOfQueued(workflow, queued),
      now: queued.guid === item.redo_head,
    })),
    done: item.redone
      .filter((redone) => redone.at >= reachedAt)
      .map((redone) => {
        const ref = refOfGuid(workflow, redone.step_guid)
        return { step: ref?.kind === 'step' ? ref.name : null, name: ref?.title ?? '', at: redone.at }
      }),
  }
}

const stepOf = (versions: Versions, at: { stage: number | null; step: number | null; step_guid?: string }) => (at.stage === null ? null : stepNameOf(versions, at))

/** The stops and take-overs of a work item, oldest first; a take-over is placed where the item stood. */
function holdingOfItem(events: readonly DrillmasterEvent[], workItemId: string, versions: Versions): WorkItemPage['holding'] {
  const holding: WorkItemPage['holding'] = []
  for (const [index, event] of events.entries()) {
    if (!('work_item_id' in event) || event.work_item_id !== workItemId) continue
    if (event.type === 'work_item_stopped') holding.push({ at: event.at, kind: event.implicit ? 'left' : 'stopped', step: stepOf(versions, event), why: event.why })
    if (event.type === 'work_item_resumed' && event.took_over_from) {
      const item = foldState(events.slice(0, index + 1)).workItems[workItemId]!
      holding.push({ at: event.at, kind: 'taken_over', step: stepOf(versions, item), why: '' })
    }
  }
  return holding
}

const SUMMARY_LENGTH = 90
/** The first line of a description, shortened, as the list of work items shows it. */
export const oneLineSummaryOf = (description: string) =>
  shortened(
    description
      .split(/(?<=\.)\s|\n/)[0]!
      .replace(/^\w+:\s*/, '')
      .replace(/\.$/, ''),
    SUMMARY_LENGTH,
  )

export function workItemsListView(events: readonly DrillmasterEvent[], at?: string) {
  const eventsUntilAt = at ? events.filter((event) => event.at <= at) : events
  const state = foldState(eventsUntilAt)
  const { measures, marks } = state.workflow ? marksOf(eventsUntilAt, state.workflow) : { measures: [], marks: [] }
  const marksByItemId = new Map<string, Mark[]>()
  for (const mark of marks) marksByItemId.set(mark.work_item_id, [...(marksByItemId.get(mark.work_item_id) ?? []), mark])
  const items = Object.values(state.workItems)
    .sort((a, b) => b.started_at.localeCompare(a.started_at))
    .map((item) => {
      const workflow = workflowOfWorkItem(state, item)
      const currentPosition = item.status === 'delivered' || item.stage === null ? null : firstApplyingPosition(workflow, item, labelValuesOf(workflow, item.labels))
      const currentStep = currentPosition?.stage != null && currentPosition.step != null ? workflow.stages.find((stage) => stage.n === currentPosition.stage)?.steps.find((candidate) => candidate.n === currentPosition.step) : undefined
      return {
        work_item_id: item.work_item_id,
        issue: item.issue,
        key: item.key,
        title: item.title,
        kind: labelsOfItem(state, item),
        summary: item.abandoned ? shortened(item.abandoned.why, SUMMARY_LENGTH) : oneLineSummaryOf(item.description),
        status: item.status,
        started_at: item.started_at,
        at_step: currentStep ? currentStep.name : null,
        /** Where an open item's work was stopped (issue #54), until it is resumed. */
        stopped_at: item.status === 'active' && item.stopped ? (stepOf([workflowOfWorkItem(state, item)], item) ?? 'delivery') : null,
        marks: countsByMeasure(measures, marksByItemId.get(item.work_item_id) ?? []),
      }
    })
  // The project's running total (issue #69), on the page's header.
  return { measures, items, tokens: projectTokens(eventsUntilAt) }
}
export type WorkItemsList = ReturnType<typeof workItemsListView>

/** The labels reported true for a work item, as its page shows them: "bug, ui". */
function labelsOfItem(state: ProjectState, item: WorkItemState) {
  const applying = namedLabelsOf(state, item).filter((label) => label.value).map((label) => label.name)
  return applying.length ? applying.join(', ') : null
}

/** Every label of the work item's version with what it reported, then the labels it reported that its version doesn't list. */
function labelDictionaryOf(state: ProjectState, item: WorkItemState, workflow: WorkflowDocument): WorkItemPage['labels'] {
  const reported = namedLabelsOf(state, item)
  const listed = workflow.labels.map((label) => {
    const report = reported.find((candidate) => candidate.guid === label.guid)
    return { name: report?.name ?? label.name, description: label.description, value: report?.value ?? null }
  })
  const others = reported
    .filter((report) => !workflow.labels.some((label) => label.guid === report.guid))
    .map((report) => ({ name: report.name, description: state.workflow?.labels.find((label) => label.guid === report.guid)?.description ?? '', value: report.value }))
  return [...listed, ...others]
}
