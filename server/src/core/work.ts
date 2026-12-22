import { describeLabelsOf, evaluateCondition, labelsOf, parseCondition, type LabelValues } from './conditions.js'
import type { DrillmasterEvent, GateType, NewEvent, Position, RedoStep, ReportedLabel, ReportKind, SelfCheck } from './events.js'
import type { Feedback } from './feedback.js'
import { parseKey, sameKey } from './issueKey.js'
import { InvalidReference, positionOfStep, resolveRef, rulesOfStep, stageRef, stepGuidAt, stepName, stepNameOf, stepRef, versionsIn } from './refs.js'
import { findVersion, heldItemOf, redoForStepOf, type ProjectState, type RedoEntry, type WorkItemState } from './state.js'
import { MIGRATION_STAGE_GUID, MIGRATION_STEP_GUID, type WorkflowDocument, type WorkStage, type WorkStep } from './workflow.js'

export { firstClosingOf, ITEM_MOVES, lastMoveOf } from './closing.js'

export class Refused extends Error {}

/** A start or resume refused because its session holds another open work item (issue #54), with the event that records it. */
export class SessionHoldsItem extends Refused {
  constructor(
    message: string,
    readonly event: NewEvent,
  ) {
    super(message)
  }
}

export const ONE_ITEM_PER_SESSION = 'One session works on one work item at a time.'

/** When each session was last active: the time of its latest work trace. */
export function sessionsLastActive(events: readonly DrillmasterEvent[]) {
  const last = new Map<string, string>()
  for (const event of events) if (event.type === 'work_trace' && event.at > (last.get(event.session_id) ?? '')) last.set(event.session_id, event.at)
  return last
}

/** Whether an open work item is stopped or held, in words (issue #54): `stopped <when>: <why>`, or `held by a session, last active <when>`. */
export function holdingOf(item: WorkItemState, lastActive: ReadonlyMap<string, string>): { stopped?: string; held?: string } {
  if (item.status !== 'active') return {}
  if (item.stopped) return { stopped: `stopped ${item.stopped.at}: ${item.stopped.why.trim().split('\n')[0]!.trim()}` }
  if (item.held_by) return { held: `held by a session, last active ${lastActive.get(item.held_by) ?? 'at an unknown time'}` }
  return {}
}

/** A work item as the texts about holding name it: by key and title, never by its work item id. */
export const heldNameOf = (item: WorkItemState) => (item.key ? item.key : `"${item.title}"`)

/** What of the work item waits on Owner, if anything: its Owner gate, or Owner's decision on a skip. */
export function waitsOnOwner(item: WorkItemState) {
  if (item.pending_gate?.gate === 'owner') return "Owner's gate"
  if (item.pending_skip?.decided_by === 'owner') return "Owner's decision on a skip"
  return undefined
}

/**
 * Refuses a start or resume in a session that holds another open work item (issue #54). `named`:
 * what the call named, for the record; `namesHeld`: whether it names the item the session holds,
 * which a resume may take up again.
 */
export function refuseIfSessionHolds(
  state: ProjectState,
  sessionId: string | undefined,
  tool: 'work_item_start' | 'work_item_resume',
  named: { key?: string; work_item_id?: string },
  namesHeld: (held: WorkItemState) => boolean = () => false,
) {
  if (!sessionId) return
  const held = heldItemOf(state, sessionId)
  if (!held || namesHeld(held)) return
  const name = heldNameOf(held)
  const at = held.stage === null ? 'past its last work step' : `at work ${stepRef(workflowOfWorkItem(state, held), held)}`
  const waits = waitsOnOwner(held)
  const message = [
    `This session holds work item ${name}${held.key ? ` "${held.title}"` : ''}, ${at}.`,
    ...(waits ? [`${name} waits for ${waits}; Owner can decide it here now, or stop ${name} first to work on something else and decide it after ${name} is resumed.`] : []),
    `${ONE_ITEM_PER_SESSION} Deliver it (work_item_deliver), ask Owner whether to abandon it (work_item_abandon), or stop it (work_item_stop, with why) first. Then start or resume.`,
  ].join('\n')
  throw new SessionHoldsItem(message, {
    type: 'take_up_refused',
    session_id: sessionId,
    tool,
    ...(named.key !== undefined ? { key: named.key.trim() } : {}),
    ...(named.work_item_id !== undefined ? { work_item_id: named.work_item_id } : {}),
    held: { work_item_id: held.work_item_id, key: held.key },
  })
}

/**
 * A new work item's key as it is stored (issue #39): in the pattern of the project's latest
 * workflow version when it sets one, else in a built-in format. Start and update check a key they
 * set with it; keys of items already started are never checked again.
 */
export const parseNewKey = (state: Pick<ProjectState, 'workflow'>, text: string) => parseKey(text, state.workflow?.key_pattern)

export interface Decision {
  events: NewEvent[]
  answer: Record<string, unknown>
}

export type ReportArgs = {
  kind: ReportKind
  text: string
  stage?: number
  step?: number
  why?: string
}
export type GateArgs = { stage: number; step: number; self_check: SelfCheck[]; text: string }
export type PostMortemArgs = { keep: Feedback[]; change: Feedback[] }

/**
 * The one step of a work item whose workflow has no stages yet: `0.1 "do the work"`, a self gate
 * with no rules (issue #39). Its stage and step have no GUID, so its events carry stage 0 and step 1
 * and no step_guid.
 */
export const BUILT_IN_STEP = { stage: 0, step: 1, name: 'do the work' } as const
const BUILT_IN_STAGE: WorkStage = {
  guid: '',
  n: BUILT_IN_STEP.stage,
  name: 'the work',
  purpose: 'The workflow has no work stages yet: do your best, and Owner steps in where needed.',
  steps: [
    {
      guid: '',
      n: BUILT_IN_STEP.step,
      name: BUILT_IN_STEP.name,
      instruction: 'The workflow has no work stages yet: do the work as well as you can, and hand in this gate when it is done.',
      gate: 'self',
      report: ['what you did, and how you checked it'],
    },
  ],
}

/** A workflow as a work item runs it: one with no stages yet has the built-in step. */
export const withBuiltInStep = (workflow: WorkflowDocument): WorkflowDocument => (workflow.stages.length ? workflow : { ...workflow, stages: [BUILT_IN_STAGE] })

/**
 * The workflow version a work item runs on: the newest, once Drillmaster brought it up to date
 * (round 33, D1). A version with no stages has the built-in step.
 */
export function workflowOfWorkItem(state: ProjectState, item: WorkItemState): WorkflowDocument {
  const found = findVersion(state, item.workflow_version)
  if (!found) throw new Error(`Work item ${item.work_item_id} runs on unknown workflow version ${item.workflow_version}`)
  return withBuiltInStep(found)
}

export function stepAt(workflow: WorkflowDocument, stage: number, step: number): WorkStep | undefined {
  return workflow.stages.find((candidate) => candidate.n === stage)?.steps.find((candidate) => candidate.n === step)
}
export function nextPosition(workflow: WorkflowDocument, stage: number, step: number): { next: Position; done: boolean } {
  const currentStage = workflow.stages.find((candidate) => candidate.n === stage)
  if (currentStage && step < currentStage.steps.length) return { next: { stage, step: step + 1 }, done: false }
  const nextStage = workflow.stages.find((candidate) => candidate.n > stage && candidate.steps.length > 0)
  if (nextStage) return { next: { stage: nextStage.n, step: 1 }, done: false }
  return { next: { stage: null, step: null }, done: true }
}

/** A work step's position with its GUID, as events record it. */
export function atStep<Stage extends number | null, Step extends number | null>(workflow: WorkflowDocument, stage: Stage, step: Step) {
  const guid = stage !== null && step !== null ? stepGuidAt(workflow, stage, step) : undefined
  return { stage, step, ...(guid ? { step_guid: guid } : {}) }
}

const describePosition = (workflow: WorkflowDocument, position: Position) => (position.stage === null ? 'past the last work stage' : `work ${stepRef(workflow, position)}`)

/** An item's labels: what Agent reported, by label GUID. */
export type LabelDictionary = Readonly<Record<string, { name: string; value: boolean }>>

/**
 * The labels of a dictionary by their names in `workflow`, read by GUID, so a renamed label keeps
 * its value: the values a condition of that version reads. A label not reported is undefined.
 */
export function labelValuesOf(workflow: WorkflowDocument, labels: LabelDictionary): LabelValues {
  return Object.fromEntries(workflow.labels.map((label) => [label.name, labels[label.guid]?.value]))
}

/** A work item as it is once `patch` is reported: every test of a call reads its labels this way. */
export const withLabels = <Item extends { labels: LabelDictionary }>(item: Item, patch: readonly ReportedLabel[]): Item => ({
  ...item,
  labels: { ...item.labels, ...Object.fromEntries(patch.map((label) => [label.guid, { name: label.name, value: label.value }])) },
})

/** The entries of a patch that add or flip a label: those it leaves unchanged are dropped, neither stored nor checked. */
export const changedLabels = (labels: LabelDictionary, patch: readonly ReportedLabel[]) => patch.filter((label) => labels[label.guid]?.value !== label.value)

export const labelsReportedEvent = (workflow: WorkflowDocument, workItemId: string, at: Position, labels: readonly ReportedLabel[]): NewEvent => ({
  type: 'labels_reported',
  work_item_id: workItemId,
  ...atStep(workflow, at.stage, at.step),
  labels: [...labels],
})

/**
 * The labels patch a call reports, `{name: true|false}`, by label GUID. A name is read in `workflows`
 * in order: the item's own version, then the project's latest, so a label a newer version adds can
 * be reported before the item reaches it. A name none of them lists is refused.
 */
export function patchOfLabels(workflows: readonly WorkflowDocument[], labels: Readonly<Record<string, boolean>>): ReportedLabel[] {
  const patch = new Map<string, ReportedLabel>()
  for (const [name, value] of Object.entries(labels)) {
    const label = workflows.map((workflow) => workflow.labels.find((candidate) => candidate.name === name)).find((candidate) => candidate !== undefined)
    if (!label) {
      const known = [...new Set(workflows.flatMap((workflow) => workflow.labels.map((candidate) => candidate.name)))]
      throw new Refused(`The workflow lists no label "${name}"; ${known.length ? `its labels are ${known.join(', ')}` : 'it lists no labels'}. Nothing is stored.`)
    }
    patch.set(label.guid, { guid: label.guid, name: label.name, value })
  }
  return [...patch.values()]
}

/** The stage or step whose `if` can't be told: what a label not reported is needed by. */
export interface NeededBy {
  kind: 'stage' | 'step'
  guid: string
  name: string
  /** How texts name it: `step build escalate`, `stage refine`. */
  ref: string
}

/** A label not reported that a stage's or step's `if` can't be told without. */
export interface LabelWait {
  guid: string
  name: string
  description: string
  /** The workflow version whose condition needs it, which defines it. */
  version: string
  needed_by: NeededBy
}

type Applicability = { applies: true } | { applies: false; why: string } | { applies: 'unknown'; waits: LabelWait[] }

/**
 * Whether a step applies to a work item with these labels: its stage's `if`, read first, and its
 * own, with names read in `workflow`. Unknown while a label it can't be told without is not reported.
 */
export function applicabilityOf(workflow: WorkflowDocument, stageNumber: number, stepNumber: number, labels: LabelValues): Applicability {
  const stage = workflow.stages.find((candidate) => candidate.n === stageNumber)!
  const step = stage.steps.find((candidate) => candidate.n === stepNumber)!
  const conditions: [NeededBy, string | undefined][] = [
    [{ kind: 'stage', guid: stage.guid, name: stage.name, ref: stageRef(stage) }, stage.if],
    [{ kind: 'step', guid: step.guid, name: step.name, ref: stepRef(workflow, { stage: stageNumber, step: stepNumber }) }, step.if],
  ]
  for (const [neededBy, text] of conditions) {
    if (!text) continue
    const condition = parseCondition(text)
    const result = evaluateCondition(condition, labels)
    if (result === false) return { applies: false, why: `${neededBy.ref} applies ${labelsOf(condition).length ? `only when ${text}, and ${describeLabelsOf(condition, labels)}` : `to no work item (${text})`}.` }
    if (result !== true) {
      const waits = result.missing.map((name) => {
        const label = workflow.labels.find((candidate) => candidate.name === name)
        return { guid: label?.guid ?? name, name, description: label?.description ?? '', version: workflow.version, needed_by: neededBy }
      })
      return { applies: 'unknown', waits }
    }
  }
  return { applies: true }
}

export interface Walked {
  position: { next: Position; done: boolean }
  skipped: { stage: number; step: number; why: string; after: { next: Position; done: boolean } }[]
  /** The labels the step it stops at waits for, when one of them decides whether it applies. */
  waitingFor: LabelWait[]
}

/** The walk from `from` past the steps whose stage's or step's `if` is false, stopping at one that applies or can't be told. */
export function walk(workflow: WorkflowDocument, from: { next: Position; done: boolean }, labels: LabelValues): Walked {
  const walked: Walked = { position: from, skipped: [], waitingFor: [] }
  while (walked.position.next.stage !== null && walked.position.next.step !== null) {
    const { stage, step } = walked.position.next
    const applicability = applicabilityOf(workflow, stage, step, labels)
    if (applicability.applies === true) break
    if (applicability.applies === 'unknown') return { ...walked, waitingFor: applicability.waits }
    const after = nextPosition(workflow, stage, step)
    walked.skipped.push({ stage, step, why: applicability.why, after })
    walked.position = after
  }
  return walked
}

const firstPosition = (workflow: WorkflowDocument): { next: Position; done: boolean } => {
  const firstStage = workflow.stages.find((stage) => stage.steps.length > 0)
  return firstStage ? { next: { stage: firstStage.n, step: 1 }, done: false } : { next: { stage: null, step: null }, done: true }
}

/** Where a work item with these labels starts: its first step that applies, or that waits for a label to tell. */
export const startPosition = (workflow: WorkflowDocument, labels: LabelValues): Position => walk(workflow, firstPosition(workflow), labels).position.next

/** Where a start with these labels goes: its first step that applies, and the labels a step it can't tell needs. */
export function startWalk(workflow: WorkflowDocument, labels: LabelValues) {
  const walked = walk(workflow, firstPosition(workflow), labels)
  return { first: firstPosition(workflow), startsAt: walked.position.next, waitingFor: walked.waitingFor }
}

export function firstApplyingPosition(workflow: WorkflowDocument, from: Position, labels: LabelValues): Position {
  return from.stage === null ? from : walk(workflow, { next: from, done: false }, labels).position.next
}

interface StepsSkipped {
  events: NewEvent[]
  position: { next: Position; done: boolean }
  skippedGuids: string[]
  waitingFor: LabelWait[]
}

function skipStepsThatDontApply(workflow: WorkflowDocument, item: WorkItemState, from: { next: Position; done: boolean }): StepsSkipped {
  const walked = walk(workflow, from, labelValuesOf(workflow, item.labels))
  return {
    events: walked.skipped.map(({ stage, step, why, after }) => ({ type: 'step_skip_decided', work_item_id: item.work_item_id, ...atStep(workflow, stage, step), accepted: true, by: 'condition', why, ...after })),
    position: walked.position,
    skippedGuids: walked.skipped.map(({ stage, step }) => stepGuidAt(workflow, stage, step)!),
    waitingFor: walked.waitingFor,
  }
}

export interface MovedOn {
  events: NewEvent[]
  next: Position
  done: boolean
  sessionDone: boolean
  /** The labels the step it stops at can't be told without: a call that makes this move is refused. */
  waitingFor: LabelWait[]
}

/**
 * Moves a work item on to `from`: past the steps that don't apply to its labels. A move never
 * changes the item's workflow version: each open item is on the newest already (round 33, D1).
 */
export function moveOn(_state: ProjectState, item: WorkItemState, workflow: WorkflowDocument, from: { next: Position; done: boolean }, _options: { doneNow?: readonly string[]; alreadyThere?: boolean } = {}): MovedOn {
  const first = skipStepsThatDontApply(workflow, item, from)
  return { events: first.events, ...first.position, waitingFor: first.waitingFor, sessionDone: outsideSessionStages(workflow, item, first.position.next) }
}

/** The steps a move skipped because their `if` wasn't met, with why. */
export const skippedByCondition = (workflow: WorkflowDocument, events: readonly NewEvent[]) =>
  // No answer tells of the migration step: no work item does it (round 35, D18).
  events.flatMap((event) => (event.type === 'step_skip_decided' && event.by === 'condition' && event.step_guid !== MIGRATION_STEP_GUID ? [{ step: stepName(workflow, event.stage, event.step), why: event.why }] : []))

/** A label a call is waiting for, as results show it (`waiting_for_labels`). */
export const describeWait = (wait: LabelWait) => ({ label: wait.name, description: wait.description, needed_by: wait.needed_by.ref })
export type DescribedWait = ReturnType<typeof describeWait>

/** The answer fields of a move, as the tools give them. */
export function describeMove(workflow: WorkflowDocument, moved: MovedOn) {
  const skipped = skippedByCondition(workflow, moved.events)
  return {
    next: moved.next,
    done: moved.done,
    session_done: moved.sessionDone,
    ...(skipped.length ? { skipped_by_condition: skipped } : {}),
    ...(moved.waitingFor.length ? { waiting_for_labels: moved.waitingFor.map(describeWait) } : {}),
  }
}

/** The labels and what needs them, as a refusal and a result name them. */
export const labelsWaitedFor = (waits: readonly LabelWait[]) =>
  `${waits.map((wait) => `\`${wait.name}\`${wait.description ? ` (${wait.description})` : ''}`).join(', ')}, which ${waits[0]!.needed_by.ref} needs to tell whether it applies`

/** The call that moves the work item, as a refusal names it. */
type MovingCall = 'gate' | 'skip'
const TOOL_OF_CALL: Record<MovingCall, string> = { gate: 'work_item_gate', skip: 'work_item_skip' }

/** How Agent reports labels: with the call that moves the work item, which is accepted with them. */
const howToReport = (what: MovingCall) => `Send them with this call (${TOOL_OF_CALL[what]}), as \`labels: {"<name>": true}\` or false.`

/**
 * Which call carries labels a step can't be told without, naming only a call accepted then: while a
 * Drillmaster gate whose review failed is pending, a skip is refused, so the labels go with the gate.
 */
const whichCall = (what: MovingCall, gatePending: boolean) =>
  gatePending
    ? 'Send them with work_item_gate (`labels`) as you hand the gate in again: when they make the step not apply, it is skipped by its condition and the hand-in is not kept; when they make it apply, the gate is judged.'
    : `${howToReport(what)} When they make the step you are at not apply, send them with work_item_skip (the step need not be skippable for that); when they make it apply, do the step's work and send them with its gate (work_item_gate).`

/** What a result says once every work gate has passed. */
export const DELIVER_LINE = 'Every work gate has passed. Deliver the work item with your post mortem: work_item_deliver({token, post_mortem: {keep, change}}), two or three lines in all.'

/**
 * A call refused because a stage's or step's `if` can't be told without labels not reported. The
 * refusal is logged: `event` is the labels_needed to store, though nothing of the call is.
 */
export class LabelsNeeded extends Refused {
  constructor(
    message: string,
    readonly event: NewEvent,
  ) {
    super(message)
  }
}

/** The labels_needed of a call at `at`, of a work item, or of a start by its key. */
export function labelsNeededEvent(workflow: WorkflowDocument, of: { work_item_id: string } | { key: string }, at: Position, waits: readonly LabelWait[]): NewEvent {
  const { ref: _ref, ...neededBy } = waits[0]!.needed_by
  return { type: 'labels_needed', ...of, ...atStep(workflow, at.stage, at.step), labels: waits.map((wait) => ({ guid: wait.guid, name: wait.name })), needed_by: neededBy }
}

/** The refusal of a gate or skip whose move past its step can't be told. */
function refuseUntellableMove(workflow: WorkflowDocument, item: WorkItemState, moved: MovedOn, what: MovingCall) {
  if (!moved.waitingFor.length) return
  throw new LabelsNeeded(
    `The work item can't move past ${describePosition(workflow, item)}: it needs label ${labelsWaitedFor(moved.waitingFor)}, and they are not reported. ${howToReport(what)} Nothing is stored.`,
    labelsNeededEvent(workflow, { work_item_id: item.work_item_id }, item, moved.waitingFor),
  )
}

/**
 * The step the work item is at, judged first with the labels the call reports, wherever its labels
 * came from. True: the call goes on. Unknown: refused. False: the step is skipped as one whose
 * condition is false, and the item moves on from it; that walk gets the move test.
 */
function judgeCurrentStep(state: ProjectState, workflow: WorkflowDocument, item: WorkItemState, what: MovingCall): { applies: true } | { applies: false; why: string; moved: MovedOn } {
  const stage = item.stage!
  const step = item.step!
  const applicability = applicabilityOf(workflow, stage, step, labelValuesOf(workflow, item.labels))
  if (applicability.applies === true) return { applies: true }
  if (applicability.applies === 'unknown') {
    throw new LabelsNeeded(
      [
        `Whether step ${stepName(workflow, stage, step)} applies depends on label ${labelsWaitedFor(applicability.waits)}, and they are not reported. Nothing is stored.`,
        `${whichCall(what, item.pending_gate !== null)}${what === 'skip' ? ' A skip that sends labels making the step not apply is not judged: the step is skipped by its condition.' : ''}`,
      ].join(' '),
      labelsNeededEvent(workflow, { work_item_id: item.work_item_id }, item, applicability.waits),
    )
  }
  const moved = moveOn(state, item, workflow, { next: { stage, step }, done: false }, { alreadyThere: true })
  refuseUntellableMove(workflow, item, moved, what)
  return { applies: false, why: applicability.why, moved }
}

/** The answer of a call whose step no longer applies: the step is skipped by its condition, and what the call brought is not kept. */
function noLongerApplies(workflow: WorkflowDocument, item: WorkItemState, judged: { why: string; moved: MovedOn }, events: readonly NewEvent[], notKept: string): Decision {
  return {
    events: [...events, ...judged.moved.events],
    answer: {
      no_longer_applies: `${judged.why[0]!.toUpperCase()}${judged.why.slice(1)}`,
      stage: item.stage,
      step: item.step,
      ...describeMove(workflow, judged.moved),
      note: `Step ${stepName(workflow, item.stage, item.step)} no longer applies to the work item, so it is skipped by its condition: ${notKept} ${judged.moved.done ? DELIVER_LINE : `Next: ${describePosition(workflow, judged.moved.next)}.`}`,
    },
  }
}

/**
 * What labels a work item waits for: the step it is at can't be told without them, else the move
 * past it, as its gate or skip would make it, can't. Each with what needs it.
 */
export function waitingForLabelsOf(state: ProjectState, item: WorkItemState): LabelWait[] {
  if (item.status !== 'active' || item.stage === null || item.step === null) return []
  const workflow = workflowOfWorkItem(state, item)
  const applicability = applicabilityOf(workflow, item.stage, item.step, labelValuesOf(workflow, item.labels))
  if (applicability.applies === 'unknown') return applicability.waits
  if (item.pending_skip || (item.pending_gate && !item.pending_gate.review_failed)) return []
  const from = applicability.applies === false ? { next: { stage: item.stage, step: item.step }, done: false } : nextPosition(workflow, item.stage, item.step)
  const doneNow = applicability.applies === false ? [] : [stepGuidAt(workflow, item.stage, item.step)!]
  return moveOn(state, item, workflow, from, { doneNow, alreadyThere: applicability.applies === false }).waitingFor
}

/** What an abandoned work item says when a call would change it (issue #44). */
export const abandonedLine = (item: WorkItemState) =>
  `Work item ${item.work_item_id} was abandoned${item.abandoned ? ` (${firstLine(item.abandoned.why)})` : ''}: it doesn't change any more. Reopening a closed work item isn't possible yet.`

const firstLine = (text: string) => text.trim().split('\n')[0]!.trim()

/** A closed work item takes no more work: a delivered one only a fix Owner asked for, an abandoned one nothing. */
function refuseIfClosed(item: WorkItemState) {
  if (item.status === 'abandoned') throw new Refused(abandonedLine(item))
  if (item.status === 'delivered') throw new Refused(`Work item ${item.work_item_id} is delivered: only an added_step report, a fix Owner asked for, goes on it now.`)
  refuseIfStopped(item)
}

/** Work on an open item that was stopped takes nothing until it is resumed (issue #54); a closed one gets the closed message. */
function refuseIfStopped(item: WorkItemState) {
  if (item.status === 'active' && item.stopped) throw new Refused(`You stopped work item ${heldNameOf(item)} (${firstLine(item.stopped.why)}). Resume it (work_item_resume) to go on.`)
}

export function recordReport(workflow: WorkflowDocument, item: WorkItemState, args: ReportArgs): Decision {
  if (args.kind === 'added_step') {
    if (item.status === 'abandoned') throw new Refused(`${abandonedLine(item)} An added step is a fix to delivered work.`)
    if (item.status !== 'delivered') throw new Refused('An added step is a fix to delivered work. Before delivery, the work steps cover it.')
    if (!args.why) throw new Refused("An added step needs `why`: Owner's correction that asked for it.")
  } else {
    refuseIfClosed(item)
  }
  if (args.kind === 'decision' && !args.why?.trim()) {
    throw new Refused('A decision report needs `why`. Its text says what was chosen and by whom.')
  }
  const { kind, text, why } = args
  const event: NewEvent = {
    type: 'work_reported',
    work_item_id: item.work_item_id,
    ...atStep(workflow, args.stage ?? item.stage, args.step ?? item.step),
    kind,
    text,
    ...((kind === 'decision' || kind === 'added_step') && why ? { why } : {}),
  }
  return { events: [event], answer: { recorded: kind, stage: event.stage, step: event.step } }
}

/**
 * `captureTraces` are the traces at the step whose tool captures kept output: the gate's evidence.
 * `patch` are the labels the gate reports, the entries that add or flip one: they count from now,
 * whatever the verdict, and every test of the hand-in reads them.
 */
export function handInGate(state: ProjectState, unlabelled: WorkItemState, args: GateArgs, captureTraces: readonly string[] = [], patch: readonly ReportedLabel[] = []): Decision {
  refuseIfClosed(unlabelled)
  const workflow = workflowOfWorkItem(state, unlabelled)
  const head = redoHeadOf(workflow, unlabelled)
  if (unlabelled.stage === null && !head) {
    throw new Refused(
      DELIVER_LINE,
    )
  }
  if (unlabelled.pending_skip) {
    throw new Refused(`Your skip of step ${stepName(workflow, unlabelled.pending_skip.stage, unlabelled.pending_skip.step)} waits for ${unlabelled.pending_skip.decided_by === 'owner' ? "Owner's" : "Drillmaster's"} decision (work_item_status).`)
  }
  if (unlabelled.pending_gate && !(unlabelled.pending_gate.gate === 'drillmaster' && unlabelled.pending_gate.review_failed)) {
    throw new Refused(`The ${unlabelled.pending_gate.gate} gate of work step ${stepName(workflow, unlabelled.pending_gate.stage, unlabelled.pending_gate.step)} is pending. Wait for its verdict (work_item_status).`)
  }
  if (head) {
    if (args.stage === head.stage && args.step === head.step) return handInRedo(state, workflow, unlabelled, head, args, captureTraces, patch)
    // The own step can't be handed in while the queue has steps (D12); its `if` that turned false still moves the item.
    if (args.stage === unlabelled.stage && args.step === unlabelled.step) {
      const item = withLabels(unlabelled, patch)
      const current = judgeCurrentStep(state, workflow, item, 'gate')
      if (!current.applies) return noLongerApplies(workflow, item, current, patch.length ? [labelsReportedEvent(workflow, item.work_item_id, item, patch)] : [], `the hand-in was not kept${patch.length ? '; the labels are' : ''}. The redo queue stays.`)
      throw new Refused(queueRefusal(workflow, unlabelled, 'hand in the gate of'))
    }
    throw new Refused(`The work item redoes step ${stepName(workflow, head.stage, head.step)} now, the head of its redo queue, not ${stepName(workflow, args.stage, args.step)}. ${queueLine(workflow, unlabelled)}`)
  }
  if (args.stage !== unlabelled.stage || args.step !== unlabelled.step) {
    throw new Refused(`The work item is at ${describePosition(workflow, unlabelled)}, not ${stepName(workflow, args.stage, args.step)}. Work steps are carried out in order.`)
  }
  refuseOutsideSessionStages(workflow, unlabelled, args)
  const item = withLabels(unlabelled, patch)
  const reported = patch.length ? [labelsReportedEvent(workflow, item.work_item_id, item, patch)] : []
  const current = judgeCurrentStep(state, workflow, item, 'gate')
  if (!current.applies) return noLongerApplies(workflow, item, current, reported, `the hand-in was not kept${reported.length ? '; the labels are' : ''}.`)
  const step = stepAt(workflow, args.stage, args.step)!
  if (step.gate === 'owner' && args.self_check.length > 0) {
    throw new Refused(`Step ${stepName(workflow, args.stage, args.step)} has an Owner gate: Owner judges it, against ${rulesOfStep(workflow, step).map((rule) => rule.ref).join(', ') || 'what Owner wants'}. Hand it in with no self_check_report, and with text saying what Owner should look at.`)
  }
  const selfCheck = selfCheckOf(workflow, args, step.gate, args.self_check)

  const submitted: NewEvent = {
    type: 'gate_submitted',
    work_item_id: item.work_item_id,
    ...atStep(workflow, args.stage, args.step),
    gate: step.gate,
    self_check: selfCheck,
    text: args.text,
    ...(captureTraces.length ? { capture_traces: [...captureTraces] } : {}),
  }
  const failedCheck = step.gate === 'self' ? selfCheck.find((check) => !check.accepted) : undefined
  const passed = failedCheck ? { next: { stage: args.stage, step: args.step }, done: false } : nextPosition(workflow, args.stage, args.step)
  // The move past the step, as the verdict will make it: a self gate whose self check failed doesn't move the item, so it is not tested.
  const moved = failedCheck ? undefined : moveOn(state, item, workflow, passed, { doneNow: [step.guid] })
  if (moved) refuseUntellableMove(workflow, item, moved, 'gate')
  if (step.gate !== 'self') {
    return {
      events: [...reported, submitted],
      answer: {
        verdict: 'pending',
        gate: step.gate,
        stage: args.stage,
        step: args.step,
        note: step.gate === 'owner' ? "Owner decides this gate in Owner's own words. Drillmaster reads Owner's answer when work_item_status is called." : 'Drillmaster is judging this gate. Check work_item_status.',
      },
    }
  }
  const verdict: NewEvent = {
    type: 'gate_verdict',
    work_item_id: item.work_item_id,
    ...atStep(workflow, args.stage, args.step),
    accepted: !failedCheck,
    by: 'agent',
    why: failedCheck ? `Self check failed: ${failedCheck.evidence}` : 'Self check passed.',
    rule: failedCheck?.rule ?? null,
    ...passed,
  }
  return {
    events: [...reported, submitted, verdict, ...(moved?.events ?? [])],
    answer: {
      verdict: failedCheck ? 'rejected' : 'accepted',
      by: 'agent',
      rule: failedCheck?.rule ?? null,
      why: verdict.why,
      ...(moved ? describeMove(workflow, moved) : { next: passed.next, done: false, session_done: false }),
      note: failedCheck
        ? `Fix it and submit the gate of ${stepName(workflow, args.stage, args.step)} again. A rejection is an impediment: report what got in the way.`
        : moved!.done
          ? DELIVER_LINE
          : `Next: ${describePosition(workflow, moved!.next)}.`,
    },
  }
}

/**
 * The self check of a hand-in, with the GUID of each rule, as events store it (round 35, D19): one
 * check for each rule the step's gate checks, refused otherwise.
 */
function selfCheckOf(workflow: WorkflowDocument, at: { stage: number; step: number }, gate: GateType, checks: readonly SelfCheck[]): SelfCheck[] {
  const rules = rulesOfStep(workflow, stepAt(workflow, at.stage, at.step)!)
  const guidOf = (named: string) => {
    try {
      return resolveRef(workflow, named, { impliedKind: 'rule' }).guid!
    } catch (error) {
      if (error instanceof InvalidReference) return undefined
      throw error
    }
  }
  const checked = checks.map((check) => ({ check, guid: guidOf(check.rule) }))
  const missing = gate === 'owner' ? [] : rules.filter((rule) => !checked.some(({ guid }) => guid === rule.guid))
  const unreferenced = checked.filter(({ guid }) => !rules.some((rule) => rule.guid === guid))
  if (missing.length || unreferenced.length || new Set(checked.map(({ guid }) => guid)).size !== checked.length) {
    throw new Refused(
      `The gate of work ${stepRef(workflow, at)} references ${rules.map((rule) => rule.ref).join(', ') || 'no rules'}. Give exactly one self check per referenced rule.` +
        (missing.length ? ` Missing: ${missing.map((rule) => rule.ref).join(', ')}.` : '') +
        (unreferenced.length ? ` Not referenced: ${unreferenced.map(({ check }) => check.rule).join(', ')}.` : ''),
    )
  }
  return checked.map(({ check, guid }) => ({ ...check, rule: guid! }))
}

export type SkipArgs = { stage: number; step: number; why: string }

/**
 * Agent asks to skip its current step, which the workflow marks as skippable. `patch` are the
 * labels the skip reports; a step they make not apply is skipped by its condition, skippable or not.
 */
export function requestSkip(state: ProjectState, unlabelled: WorkItemState, args: SkipArgs, patch: readonly ReportedLabel[] = []): Decision {
  refuseIfClosed(unlabelled)
  const workflow = workflowOfWorkItem(state, unlabelled)
  const queued = queuedStepOf(workflow, unlabelled, args)
  // A skip names a step of the redo queue: it takes it out of the queue (D13).
  if (queued) return skipQueuedStep(state, workflow, unlabelled, queued, args, patch)
  if (unlabelled.redo.length && args.stage === unlabelled.stage && args.step === unlabelled.step && !unlabelled.pending_gate && !unlabelled.pending_skip) {
    // The own step can't be skipped while the queue has steps (D12); its `if` that turned false still moves the item.
    const item = withLabels(unlabelled, patch)
    const current = judgeCurrentStep(state, workflow, item, 'skip')
    if (!current.applies) return noLongerApplies(workflow, item, current, patch.length ? [labelsReportedEvent(workflow, item.work_item_id, item, patch)] : [], `your why was not kept${patch.length ? '; the labels are' : ''}. The redo queue stays.`)
    throw new Refused(queueRefusal(workflow, unlabelled, 'skip'))
  }
  if (unlabelled.pending_gate) {
    throw new Refused(`The ${unlabelled.pending_gate.gate} gate of ${describePosition(workflow, unlabelled)} is pending.${unlabelled.pending_gate.review_failed ? ' Send labels that make the step not apply with work_item_gate (`labels`) when you hand it in again.' : ''}`)
  }
  if (unlabelled.pending_skip) throw new Refused(`A skip of step ${stepName(workflow, unlabelled.pending_skip.stage, unlabelled.pending_skip.step)} is already waiting for a decision.`)
  if (args.stage !== unlabelled.stage || args.step !== unlabelled.step) {
    throw new Refused(`The work item is at ${describePosition(workflow, unlabelled)}. Only the step you are at can be skipped, not ${stepName(workflow, args.stage, args.step)}.`)
  }
  refuseOutsideSessionStages(workflow, unlabelled, args)
  const item = withLabels(unlabelled, patch)
  const reported = patch.length ? [labelsReportedEvent(workflow, item.work_item_id, item, patch)] : []
  const current = judgeCurrentStep(state, workflow, item, 'skip')
  if (!current.applies) return noLongerApplies(workflow, item, current, reported, `your why was not kept (an argument goes in a decision report)${reported.length ? '; the labels are' : ''}.`)
  const step = stepAt(workflow, args.stage, args.step)!
  if (!step.skippable) throw new Refused(`Step ${stepName(workflow, args.stage, args.step)} is not skippable in workflow ${workflow.version}. Do its work and hand in its gate.`)
  refuseUntellableMove(workflow, item, moveOn(state, item, workflow, nextPosition(workflow, args.stage, args.step), { doneNow: [step.guid] }), 'skip')
  const requested: NewEvent = { type: 'step_skip_requested', work_item_id: item.work_item_id, ...atStep(workflow, args.stage, args.step), decided_by: step.skippable, why: args.why }
  if (step.skippable !== 'self') {
    return {
      events: [...reported, requested],
      answer: { skip: 'pending', decided_by: step.skippable, stage: args.stage, step: args.step, note: step.skippable === 'owner' ? "Owner decides this skip in Owner's own words. Drillmaster reads Owner's answer when work_item_status is called." : 'Drillmaster is judging this skip.' },
    }
  }
  const decided = decideSkip(state, item, { accepted: true, by: 'agent', why: args.why })
  return { events: [...reported, requested, ...decided.events], answer: decided.answer }
}

/** The decision on a skip: an accepted one moves the work item past the step. */
export function decideSkip(state: ProjectState, item: WorkItemState, verdict: { accepted: boolean; by: 'agent' | 'drillmaster' | 'owner'; why: string; via?: 'question' | 'chat'; owner_words?: string }): Decision {
  const workflow = workflowOfWorkItem(state, item)
  const waiting = item.pending_skip
  if (waiting?.redo) {
    // A skip of a queued step (D13): it leaves the queue, and the item stays where it is.
    return {
      events: [{ type: 'step_skip_decided', work_item_id: item.work_item_id, ...atStep(workflow, waiting.stage, waiting.step), ...verdict, ...ownPosition(item), submitted_event: waiting.event, redo: true }],
      answer: { skip: verdict.accepted ? 'accepted' : 'rejected', by: verdict.by, why: verdict.why, stage: waiting.stage, step: waiting.step, redo: true, ...ownPosition(item), session_done: false },
    }
  }
  const stage = item.stage!
  const stepNumber = item.step!
  const skipped = verdict.accepted ? nextPosition(workflow, stage, stepNumber) : { next: { stage, step: stepNumber }, done: false }
  const moved = verdict.accepted ? moveOn(state, item, workflow, skipped, { doneNow: [stepGuidAt(workflow, stage, stepNumber)!] }) : undefined
  return {
    events: [
      { type: 'step_skip_decided', work_item_id: item.work_item_id, ...atStep(workflow, stage, stepNumber), ...verdict, ...skipped, ...(item.pending_skip ? { submitted_event: item.pending_skip.event } : {}) },
      ...(moved?.events ?? []),
    ],
    answer: {
      skip: verdict.accepted ? 'accepted' : 'rejected',
      by: verdict.by,
      why: verdict.why,
      stage,
      step: stepNumber,
      ...(moved ? describeMove(workflow, moved) : { next: skipped.next, done: false, session_done: false }),
      ...(moved?.done ? { note: DELIVER_LINE } : {}),
    },
  }
}

/**
 * True when `position` lies in a stage this session doesn't work on, so the session stops before it:
 * a stage after the session's target stage in the item's workflow, so a stage a workflow update
 * inserts before the target is still done. A target a workflow update removed lets the session run
 * to the end of the item. A session started before 0.15 names its stages: one not among them is outside.
 */
export function outsideSessionStages(workflow: WorkflowDocument, item: Pick<WorkItemState, 'target_stage_guid' | 'stage_guids'>, position: Position) {
  if (position.stage === null) return false
  if (item.target_stage_guid !== null) {
    const target = workflow.stages.find((candidate) => candidate.guid === item.target_stage_guid)
    return target !== undefined && position.stage > target.n
  }
  if (item.stage_guids === null) return false
  const stage = workflow.stages.find((candidate) => candidate.n === position.stage)
  return stage !== undefined && !item.stage_guids.includes(stage.guid)
}

/** Whether a stage is one this session works on. */
export const inSession = (workflow: WorkflowDocument, item: Pick<WorkItemState, 'target_stage_guid' | 'stage_guids'>) => (stage: Pick<WorkStage, 'n'>) =>
  !outsideSessionStages(workflow, item, { stage: stage.n, step: 1 })

/** The stages this session works on, as Agent and Owner name them. */
export function sessionStagesOf(workflow: WorkflowDocument, item: Pick<WorkItemState, 'target_stage_guid' | 'stage_guids'>) {
  if (item.target_stage_guid === null && item.stage_guids === null) return 'every stage'
  const all = workflow.stages.filter((stage) => stage.guid !== MIGRATION_STAGE_GUID)
  const stages = all.filter(inSession(workflow, item))
  if (stages.length === all.length) return 'every stage'
  return stages.map(stageRef).join(', ') || 'no stage'
}

/** How a later session takes the work item up: by its key, or by its work item id. */
export const resumeLine = (item: Pick<WorkItemState, 'key' | 'work_item_id'>) =>
  `A later session takes it up with work_item_resume, ${item.key ? `by key ${item.key}, or ` : ''}by the work item id ${item.work_item_id}.`

function refuseOutsideSessionStages(workflow: WorkflowDocument, item: WorkItemState, position: Position) {
  if (!outsideSessionStages(workflow, item, position)) return
  throw new Refused(`Step ${stepName(workflow, position.stage, position.step)} is in a stage this session doesn't work on; it works on ${sessionStagesOf(workflow, item)}. Stop here and tell Owner where the work item is. ${resumeLine(item)}`)
}

/**
 * Open: active, or delivered without Agent's post mortem (which only old data holds, as delivery
 * writes both at once). An abandoned item is closed (issue #44). Resume by key and resume by id
 * read it.
 */
export const isOpen = (item: WorkItemState) => item.status === 'active' || (item.status === 'delivered' && !item.post_mortems.includes('agent'))

const hasKey = (item: WorkItemState, key: string) => item.key !== null && sameKey(item.key, key)

/** The open work items that hold this key, compared without case. */
export const openItemsWithKey = (state: ProjectState, key: string) => Object.values(state.workItems).filter((item) => isOpen(item) && hasKey(item, key))

/** The abandoned work items with this key, compared without case. */
export const abandonedItemsWithKey = (state: ProjectState, key: string) => Object.values(state.workItems).filter((item) => item.status === 'abandoned' && hasKey(item, key))

/**
 * The work items that hold a key, so no other item may start with it or take it: the open ones,
 * and the abandoned ones, which keep their key (Owner's answer to issue #44). A delivered item
 * holds no key.
 */
export const keyHolders = (state: ProjectState, key: string) => Object.values(state.workItems).filter((item) => (isOpen(item) || item.status === 'abandoned') && hasKey(item, key))

/** Where an open work item is, in a line of a list. */
export const whereItemIs = (state: ProjectState, item: WorkItemState) =>
  item.status === 'abandoned'
    ? `abandoned ${item.abandoned ? `${item.abandoned.at.slice(0, 10)}: ${firstLine(item.abandoned.why)}` : ''}`.trim()
    : item.status === 'delivered'
      ? 'delivered, without your post mortem'
      : item.stage === null
        ? 'past its last step, to deliver'
        : `at ${stepRef(workflowOfWorkItem(state, item), item)}`

/** A work item in a line: its id, key and title, where it is, and, when given, when it last moved. */
export const itemLine = (state: ProjectState, item: WorkItemState, lastMovedAt?: string) =>
  `- ${item.work_item_id}${item.key ? ` ${item.key}` : ''}${item.title ? ` "${item.title}"` : ''}, ${whereItemIs(state, item)}${lastMovedAt ? `, last moved ${lastMovedAt.slice(0, 10)}` : ''}`

export function refuseUndeliverable(item: WorkItemState, workflow: WorkflowDocument) {
  refuseIfClosed(item)
  // An item ready to deliver can get a redo too (D12): it is delivered once the queue is done.
  if (item.redo.length) throw new Refused(queueRefusal(workflow, item, 'deliver'))
  if (item.pending_gate) throw new Refused(`The ${item.pending_gate.gate} gate of ${describePosition(workflow, item)} is still pending.`)
  if (!item.gates_done) throw new Refused(`The work item is at ${describePosition(workflow, item)}. Every work gate must pass before delivery.`)
}

/**
 * The summary of a delivered work item: the text of its last accepted gate hand-in, whatever its
 * step. When there is none because every step was skipped, Drillmaster says that nothing was done,
 * and why each step was skipped. An old item that passed no gate and skipped no step has none.
 */
export function summaryOf(events: readonly DrillmasterEvent[], workItemId: string): string | undefined {
  const versions = versionsIn(events)
  const handedIn = new Map<string, string>()
  let summary: string | undefined
  const skipped: string[] = []
  // A step by its GUID, so a hand-in and its verdict match across versions (round 33, D18).
  const keyOf = (event: { stage: number; step: number; step_guid?: string }) => event.step_guid || `${event.stage}.${event.step}`
  for (const event of events) {
    if (!('work_item_id' in event) || event.work_item_id !== workItemId) continue
    if (event.type === 'gate_submitted') handedIn.set(keyOf(event), event.text)
    // The summary is the last accepted hand-in that is not a redo (round 33, D16).
    if (event.type === 'gate_verdict' && event.accepted && !event.redo) summary = handedIn.get(keyOf(event)) ?? summary
    if (event.type === 'step_skip_decided' && event.accepted && event.step_guid !== MIGRATION_STEP_GUID) skipped.push(`- step ${stepNameOf(versions, event)}: ${event.why}`)
  }
  if (summary !== undefined) return summary
  return skipped.length ? ['Nothing was done: every step was skipped, as Drillmaster recorded.', '', ...skipped].join('\n') : undefined
}

/**
 * Delivers a work item with Agent's post mortem: the item is closed at once. An old item already
 * delivered without Agent's post mortem gets only the post mortem.
 */
export function deliverWorkItem(item: WorkItemState, args: { summary: string | undefined; postMortem: PostMortemArgs }, workflow: WorkflowDocument): Decision {
  const postMortem: NewEvent = { type: 'post_mortem_written', work_item_id: item.work_item_id, author: 'agent', ...args.postMortem }
  if (item.status === 'delivered') {
    if (item.post_mortems.includes('agent')) throw new Refused(`Work item ${item.work_item_id} is delivered, with your post mortem: it is closed.`)
    return { events: [postMortem], answer: { delivered: item.work_item_id, post_mortem: 'recorded', note: 'The work item was delivered before; your post mortem is recorded, and the work item is closed.' } }
  }
  refuseUndeliverable(item, workflow)
  if (item.key === null) {
    throw new Refused(`Work item ${item.work_item_id} has no key, so it can't be delivered. Set its key first: work_item_update({token, patch: {key}}), with the ticket's key (create the ticket, or ask Owner for its key).`)
  }
  return {
    events: [{ type: 'work_item_delivered', work_item_id: item.work_item_id, ...(args.summary !== undefined ? { summary: args.summary } : {}) }, postMortem],
    answer: { delivered: item.work_item_id, key: item.key, post_mortem: 'recorded', ...(args.summary !== undefined ? { summary: args.summary } : {}) },
  }
}

/** The gate types by level (round 33, D8): self is 1, Drillmaster is 2, Owner is 3. */
export const GATE_LEVELS: Readonly<Record<GateType, 1 | 2 | 3>> = { self: 1, drillmaster: 2, owner: 3 }
export const GATE_OF_LEVEL: Readonly<Record<1 | 2 | 3, GateType>> = { 1: 'self', 2: 'drillmaster', 3: 'owner' }

/** A step of the redo queue, where it is in the item's version. */
export interface QueuedStep {
  stage: number
  step: number
  guid: string
  entry: RedoEntry
}

/** Where a queued step is in the workflow, by its GUID; undefined when the version has no such step. */
function queuedStep(workflow: WorkflowDocument, entry: RedoEntry): QueuedStep | undefined {
  const position = positionOfStep(workflow, entry.step_guid)
  return position ? { ...position, guid: entry.step_guid, entry } : undefined
}

/** The steps of the redo queue, in the order of the workflow. */
export const queueOf = (workflow: WorkflowDocument, item: Pick<WorkItemState, 'redo'>): QueuedStep[] =>
  (item.redo ?? []).flatMap((entry) => queuedStep(workflow, entry) ?? []).sort((a, b) => a.stage - b.stage || a.step - b.step)

/** The head of the redo queue: the step the item works on now (D9). */
export function redoHeadOf(workflow: WorkflowDocument, item: Pick<WorkItemState, 'redo' | 'redo_head'>): QueuedStep | undefined {
  const entry = (item.redo ?? []).find((candidate) => candidate.step_guid === item.redo_head)
  return entry ? queuedStep(workflow, entry) : undefined
}

/** The queued step a call names by its numbers. */
const queuedStepOf = (workflow: WorkflowDocument, item: WorkItemState, at: { stage: number; step: number }) => queueOf(workflow, item).find((queued) => queued.stage === at.stage && queued.step === at.step)

/**
 * The step the work item works on (round 33, D9): the head of its redo queue, else its own step. Gates,
 * skips, reports, traces and tool captures use it; the list of items and the session's stages use the
 * own step. `redo` is the head's queue entry.
 */
export function workingStepOf(state: ProjectState, item: WorkItemState): { stage: number | null; step: number | null; step_guid?: string; redo?: RedoEntry } {
  const workflow = workflowOfWorkItem(state, item)
  const head = redoHeadOf(workflow, item)
  if (head) return { stage: head.stage, step: head.step, step_guid: head.guid, redo: head.entry }
  return atStep(workflow, item.stage, item.step)
}

/** The own step a redo hand-in or verdict counts on (D16), as its event records it. */
export const forStepField = (item: WorkItemState) => {
  const forStep = redoForStepOf(item)
  return forStep ? { for_step: forStep } : {}
}

/** Where the item stands on its own step, as a redo's events give it: they move nothing (D10). */
const ownPosition = (item: WorkItemState) => ({ next: { stage: item.stage, step: item.step }, done: item.gates_done })

/** The own step, or "ready to deliver", as texts name it. */
const ownStepWords = (workflow: WorkflowDocument, item: WorkItemState) =>
  item.stage === null || item.step === null ? 'ready to deliver' : `its own step ${stepName(workflow, item.stage, item.step)}`

/** The redo queue in one line: which steps, in order, and the head. */
export function queueLine(workflow: WorkflowDocument, item: WorkItemState) {
  const queue = queueOf(workflow, item)
  return `Its redo queue: ${queue.map((queued) => `${stepName(workflow, queued.stage, queued.step)}${queued.guid === item.redo_head ? ' (now)' : ''}`).join(', ')}; then back to ${ownStepWords(workflow, item)}.`
}

/** The refusal of a hand-in, skip or delivery that would leave the own step while the queue has steps (D12). */
const queueRefusal = (workflow: WorkflowDocument, item: WorkItemState, what: string) =>
  `The work item can't ${what === 'deliver' ? 'be delivered' : `${what} its own step ${stepName(workflow, item.stage, item.step)}`} while its redo queue has steps. ${queueLine(workflow, item)} Do the queued steps first, or take one out with work_item_skip.`

/** Whether a step comes before another in the order of the workflow; any step comes before "ready to deliver". */
const isBefore = (a: { stage: number; step: number }, b: { stage: number | null; step: number | null }) => b.stage === null || b.step === null || a.stage < b.stage || (a.stage === b.stage && a.step < b.step)

const sentence = (text: string) => `${text[0]!.toUpperCase()}${text.slice(1)}`

/** A step or a stage, as a redo names it: without its kind, one name is a stage and two are a step. */
function stepOrStageOf(workflow: WorkflowDocument, ref: string) {
  const text = ref.trim()
  if (/^stage\s/.test(text) || /^\d+$/.test(text)) return resolveRef(workflow, text, { impliedKind: 'stage' })
  try {
    return resolveRef(workflow, text, { impliedKind: 'step' })
  } catch (error) {
    if (!(error instanceof InvalidReference)) throw error
    const stage = workflow.stages.find((candidate) => candidate.name.toLowerCase() === text.toLowerCase())
    if (stage) return resolveRef(workflow, stageRef(stage))
    throw error
  }
}

/**
 * The steps a redo names, read in the item's version (D8): `build "write tests"`, `step ...` or `stage build`. A stage is
 * all its steps before `before`. Each step must come before `before`: the own step, or for a gate's redo
 * the judged step (D11). Steps whose `if` is false and steps already in the queue are not queued, and are
 * named. Refused when a reference names nothing, or a step that is not before.
 */
export function redoStepsOf(workflow: WorkflowDocument, item: WorkItemState, refs: readonly string[], before: { stage: number | null; step: number | null }): { steps: RedoStep[]; not_queued: { step: string; why: string }[] } {
  if (!workflow.stages.some((stage) => stage.guid)) throw new Refused('The workflow has no work stages yet, so there is no earlier step to redo.')
  const named: { stage: number; step: number }[] = []
  for (const ref of refs) {
    const resolved = stepOrStageOf(workflow, ref)
    if (resolved.kind === 'stage') {
      const stage = workflow.stages.find((candidate) => candidate.guid === resolved.guid)!
      const steps = stage.steps.map((step) => ({ stage: stage.n, step: step.n })).filter((position) => isBefore(position, before))
      if (!steps.length) throw new Refused(`${sentence(stageRef(stage))} has no step before ${before.stage === null ? 'the end' : stepRef(workflow, before)}: only earlier steps can be redone.`)
      named.push(...steps)
    } else {
      const position = positionOfStep(workflow, resolved.guid!)!
      if (!isBefore(position, before)) throw new Refused(`Step ${resolved.name} is not before ${stepRef(workflow, before)}: only earlier steps can be redone.`)
      named.push(position)
    }
  }
  const labels = labelValuesOf(workflow, item.labels)
  const steps: RedoStep[] = []
  const notQueued: { step: string; why: string }[] = []
  // In the order of the workflow, whatever order Agent named them in.
  named.sort((a, b) => a.stage - b.stage || a.step - b.step)
  for (const position of named) {
    const name = stepName(workflow, position.stage, position.step)
    const guid = stepGuidAt(workflow, position.stage, position.step)!
    if (steps.some((step) => step.step_guid === guid) || notQueued.some((entry) => entry.step === name)) continue
    if ((item.redo ?? []).some((entry) => entry.step_guid === guid)) {
      notQueued.push({ step: name, why: 'it is in the redo queue already' })
      continue
    }
    const applicability = applicabilityOf(workflow, position.stage, position.step, labels)
    if (applicability.applies === false) {
      notQueued.push({ step: name, why: applicability.why })
      continue
    }
    if (applicability.applies === 'unknown') throw new Refused(`Whether step ${name} applies depends on label ${labelsWaitedFor(applicability.waits)}, and they are not reported. Report them first (work_item_report does not; send them with work_item_gate or work_item_skip). Nothing is stored.`)
    steps.push({ stage: position.stage, step: position.step, step_guid: guid, name: stepAt(workflow, position.stage, position.step)!.name })
  }
  return { steps, not_queued: notQueued }
}

export type RedoArgs = { steps: readonly string[]; why: string; gate?: 1 | 2 | 3 }

/** A redo, planned: the event to store, and whether Owner's words must make its gate higher (D8). */
export interface PlannedRedo {
  event: Extract<NewEvent, { type: 'redo_queued' }>
  /** The gate is higher than the gate of a queued step: only Owner's words allow it (`redo_gate`). */
  needsOwner: boolean
  /** The hand-in or skip of the own step that the redo withdraws. */
  withdraws?: { kind: 'gate' | 'skip'; stage: number; step: number }
}

/**
 * Plans work_item_redo (round 33, D8): earlier steps for the redo queue. Only steps before the own step;
 * an item ready to deliver can redo any step. The check of the session's stages uses the own step.
 */
export function planRedo(state: ProjectState, item: WorkItemState, args: RedoArgs): PlannedRedo {
  refuseIfClosed(item)
  if (!args.why.trim()) throw new Refused('A redo needs `why`: what makes the steps need work again.')
  if (!args.steps.length) throw new Refused('A redo names at least one step or stage in `steps`, e.g. ["build \"write tests\""] or ["stage build"].')
  const workflow = workflowOfWorkItem(state, item)
  if (item.stage !== null && item.step !== null) refuseOutsideSessionStages(workflow, item, { stage: item.stage, step: item.step })
  const { steps, not_queued: notQueued } = redoStepsOf(workflow, item, args.steps, { stage: item.stage, step: item.step })
  if (!steps.length) throw new Refused(`Nothing is put in the redo queue: ${notQueued.map((entry) => `step ${entry.step}: ${entry.why}`).join('; ')}`)
  const gate = args.gate === undefined ? null : GATE_OF_LEVEL[args.gate]
  const needsOwner = args.gate !== undefined && steps.some((step) => GATE_LEVELS[stepAt(workflow, step.stage, step.step)!.gate] < args.gate!)
  const own = item.stage === null || item.step === null ? null : (stepGuidAt(workflow, item.stage, item.step) ?? null)
  const waiting = item.redo.length ? undefined : (item.pending_gate ?? item.pending_skip)
  return {
    event: { type: 'redo_queued', work_item_id: item.work_item_id, steps, gate, by: 'agent', why: args.why, own_step_guid: own, ...(notQueued.length ? { not_queued: notQueued } : {}) },
    needsOwner,
    ...(waiting ? { withdraws: { kind: item.pending_gate ? 'gate' : 'skip', stage: waiting.stage, step: waiting.step } } : {}),
  }
}

/** The gate a queued step is judged by: the type its redo gave it, else its own (D10). */
export const gateOfQueued = (workflow: WorkflowDocument, queued: QueuedStep): GateType => queued.entry.gate ?? stepAt(workflow, queued.stage, queued.step)!.gate

/** Whether a queued step applies, judged with the labels the call reports: unknown is refused. */
function judgeQueuedStep(workflow: WorkflowDocument, item: WorkItemState, queued: QueuedStep, what: MovingCall): { applies: true } | { applies: false; why: string } {
  const applicability = applicabilityOf(workflow, queued.stage, queued.step, labelValuesOf(workflow, item.labels))
  if (applicability.applies === 'unknown') {
    throw new LabelsNeeded(
      `Whether step ${stepName(workflow, queued.stage, queued.step)} applies depends on label ${labelsWaitedFor(applicability.waits)}, and they are not reported. Nothing is stored. ${howToReport(what)}`,
      labelsNeededEvent(workflow, { work_item_id: item.work_item_id }, queued, applicability.waits),
    )
  }
  return applicability.applies ? { applies: true } : { applies: false, why: applicability.why }
}

/** The skip by condition of a queued step whose `if` is false (D13): it leaves the queue at once. */
export const queuedConditionSkip = (workflow: WorkflowDocument, item: WorkItemState, queued: { stage: number; step: number }, why: string): NewEvent => ({
  type: 'step_skip_decided',
  work_item_id: item.work_item_id,
  ...atStep(workflow, queued.stage, queued.step),
  accepted: true,
  by: 'condition',
  why,
  ...ownPosition(item),
  redo: true,
})

/**
 * The skips by condition of every queued step whose `if` is false now (D13), of every open work item:
 * written inside the lock, where the active step is found. Each leaves the queue at once.
 */
export function queueConditionSkipsOf(state: ProjectState): NewEvent[] {
  return Object.values(state.workItems).flatMap((item) => {
    if (item.status !== 'active' || !item.redo?.length) return []
    const workflow = findVersion(state, item.workflow_version)
    if (!workflow) return []
    const labels = labelValuesOf(workflow, item.labels)
    return queueOf(workflow, item).flatMap((queued) => {
      const applicability = applicabilityOf(workflow, queued.stage, queued.step, labels)
      return applicability.applies === false ? [queuedConditionSkip(workflow, item, queued, applicability.why)] : []
    })
  })
}

/** The hand-in of the head of the redo queue (D10): its own gate, with its current text and rules, or the type the redo gave it. */
function handInRedo(state: ProjectState, workflow: WorkflowDocument, unlabelled: WorkItemState, head: QueuedStep, args: GateArgs, captureTraces: readonly string[], patch: readonly ReportedLabel[]): Decision {
  const item = withLabels(unlabelled, patch)
  const reported = patch.length ? [labelsReportedEvent(workflow, item.work_item_id, head, patch)] : []
  const current = judgeQueuedStep(workflow, item, head, 'gate')
  if (!current.applies) {
    return {
      events: [...reported, queuedConditionSkip(workflow, item, head, current.why)],
      answer: { no_longer_applies: `${current.why[0]!.toUpperCase()}${current.why.slice(1)}`, stage: head.stage, step: head.step, redo: true, ...ownPosition(item), session_done: false, note: `Step ${stepName(workflow, head.stage, head.step)} no longer applies, so it leaves the redo queue: the hand-in was not kept.` },
    }
  }
  const step = stepAt(workflow, head.stage, head.step)!
  const gate = gateOfQueued(workflow, head)
  if (gate === 'owner' && args.self_check.length > 0) throw new Refused(`The redo of step ${stepName(workflow, head.stage, head.step)} has an Owner gate: Owner judges it. Hand it in with no self_check_report, and with text saying what Owner should look at.`)
  const selfCheck = selfCheckOf(workflow, head, gate, args.self_check)
  const submitted: NewEvent = {
    type: 'gate_submitted',
    work_item_id: item.work_item_id,
    ...atStep(workflow, head.stage, head.step),
    gate,
    self_check: selfCheck,
    text: args.text,
    ...(captureTraces.length ? { capture_traces: [...captureTraces] } : {}),
    redo: true,
    ...forStepField(item),
  }
  if (gate !== 'self') {
    return {
      events: [...reported, submitted],
      answer: { verdict: 'pending', gate, stage: head.stage, step: head.step, redo: true, note: gate === 'owner' ? "Owner decides this gate of the redo in Owner's own words. Drillmaster reads Owner's answer when work_item_status is called." : 'Drillmaster is judging this gate of the redo. Check work_item_status.' },
    }
  }
  const failedCheck = selfCheck.find((check) => !check.accepted)
  const verdict: NewEvent = {
    type: 'gate_verdict',
    work_item_id: item.work_item_id,
    ...atStep(workflow, head.stage, head.step),
    accepted: !failedCheck,
    by: 'agent',
    why: failedCheck ? `Self check failed: ${failedCheck.evidence}` : 'Self check passed.',
    rule: failedCheck?.rule ?? null,
    ...ownPosition(item),
    redo: true,
    ...forStepField(item),
  }
  return {
    events: [...reported, submitted, verdict],
    answer: { verdict: failedCheck ? 'rejected' : 'accepted', by: 'agent', rule: failedCheck?.rule ?? null, why: verdict.why, stage: head.stage, step: head.step, redo: true, ...ownPosition(item), session_done: false },
  }
}

/**
 * A skip of a step in the redo queue (D13): one Agent put there leaves at once, with its reason; one a gate
 * put there waits for Drillmaster's judgement (Owner's words are read first, `redo_remove`). Any queued
 * step can be named, not only the head.
 */
function skipQueuedStep(state: ProjectState, workflow: WorkflowDocument, unlabelled: WorkItemState, queued: QueuedStep, args: SkipArgs, patch: readonly ReportedLabel[]): Decision {
  if (unlabelled.pending_skip) throw new Refused(`A skip of step ${stepName(workflow, unlabelled.pending_skip.stage, unlabelled.pending_skip.step)} is already waiting for a decision.`)
  if (unlabelled.pending_gate?.step_guid === queued.guid && !unlabelled.pending_gate.review_failed) throw new Refused(`The ${unlabelled.pending_gate.gate} gate of step ${stepName(workflow, queued.stage, queued.step)} is pending. Wait for its verdict (work_item_status).`)
  const item = withLabels(unlabelled, patch)
  const reported = patch.length ? [labelsReportedEvent(workflow, item.work_item_id, queued, patch)] : []
  const current = judgeQueuedStep(workflow, item, queued, 'skip')
  if (!current.applies) {
    return {
      events: [...reported, queuedConditionSkip(workflow, item, queued, current.why)],
      answer: { skip: 'accepted', by: 'condition', why: current.why, stage: queued.stage, step: queued.step, redo: true, ...ownPosition(item), session_done: false },
    }
  }
  const agents = queued.entry.by === 'agent'
  const requested: NewEvent = { type: 'step_skip_requested', work_item_id: item.work_item_id, ...atStep(workflow, queued.stage, queued.step), decided_by: agents ? 'self' : 'drillmaster', why: args.why, redo: true }
  if (!agents) {
    return {
      events: [...reported, requested],
      answer: { skip: 'pending', decided_by: 'drillmaster', stage: queued.stage, step: queued.step, redo: true, note: `A ${queued.entry.by === 'owner' ? 'Owner' : 'Drillmaster'} gate put step ${stepName(workflow, queued.stage, queued.step)} in the redo queue, so Drillmaster judges whether it can leave.` },
    }
  }
  const decided: NewEvent = { type: 'step_skip_decided', work_item_id: item.work_item_id, ...atStep(workflow, queued.stage, queued.step), accepted: true, by: 'agent', why: args.why, ...ownPosition(item), redo: true }
  return {
    events: [...reported, requested, decided],
    answer: { skip: 'accepted', by: 'agent', why: args.why, stage: queued.stage, step: queued.step, redo: true, ...ownPosition(item), session_done: false },
  }
}

/** The queued step a skip names, when a gate put it there: Owner's words can take it out (`redo_remove`, D13). */
export function queuedByGateOf(state: ProjectState, item: WorkItemState, at: { stage: number; step: number }): QueuedStep | undefined {
  const queued = queuedStepOf(workflowOfWorkItem(state, item), item, at)
  return queued && queued.entry.by !== 'agent' ? queued : undefined
}

/** The steps redone since the item last got to a step (D14): their GUIDs, in the order they were done. */
export function redoneSince(item: WorkItemState, stepGuid: string | null) {
  const arrived = item.positions.findLast((position) => !position.for_step && position.step_guid === stepGuid)?.at ?? ''
  return [...new Set((item.redone ?? []).filter((redone) => redone.at >= arrived).map((redone) => redone.step_guid))]
}

export type GotoArgs = { step: string; why: string }

/** A goto, planned (round 33, D15): the event Owner's words store, and the item as it was, which the call checks again in the lock. */
export interface PlannedGoto {
  event: Extract<NewEvent, { type: 'work_item_goto' }>
  /** The item's own step, head and version when it was planned: the goto is stored only while they are the same. */
  snapshot: string
  /** The target is after the last stage the session works on: the session stops there. */
  sessionDone: boolean
}

/** The own step, the head of the redo queue and the version of an item, as one string: a goto is stored only while it stays the same (D15). */
export function gotoSnapshotOf(state: ProjectState, item: WorkItemState) {
  const workflow = workflowOfWorkItem(state, item)
  const own = item.stage === null || item.step === null ? 'ready' : (stepGuidAt(workflow, item.stage, item.step) ?? `${item.stage}.${item.step}`)
  return `${own} ${item.redo_head ?? '-'} ${item.workflow_version}`
}

const redoStepOf = (workflow: WorkflowDocument, guid: string): RedoStep | undefined => {
  const position = positionOfStep(workflow, guid)
  return position ? { ...position, step_guid: guid, name: stepAt(workflow, position.stage, position.step)!.name } : undefined
}

/**
 * Plans work_item_goto (round 33, D15): the item goes to another step, back or forward. Back: the target
 * and each later step it passed or skipped is done again. Forward: the steps from the own step to the
 * target that apply are passed over. The own step is refused, and so is a step whose `if` is false or
 * can't be told. The waiting hand-in or skip is withdrawn, and the whole redo queue is cleared (Q16).
 */
export function planGoto(state: ProjectState, item: WorkItemState, args: GotoArgs): PlannedGoto {
  refuseIfClosed(item)
  if (!args.why.trim()) throw new Refused('A goto needs `why`: why the work item goes to that step, as Owner gave it.')
  const workflow = workflowOfWorkItem(state, item)
  if (!workflow.stages.some((stage) => stage.guid)) throw new Refused('The workflow has no work stages yet, so there is no step to go to.')
  const resolved = resolveRef(workflow, args.step.trim(), { impliedKind: 'step' })
  if (resolved.kind !== 'step') throw new Refused(`A goto names one step, e.g. build "write tests"; "${args.step}" names a ${resolved.kind}.`)
  const target = positionOfStep(workflow, resolved.guid!)!
  const targetGuid = stepGuidAt(workflow, target.stage, target.step)!
  const order = workflow.stages.flatMap((stage) => stage.steps.map((step) => step.guid))
  const own = item.stage === null || item.step === null ? null : (stepGuidAt(workflow, item.stage, item.step) ?? null)
  if (own === targetGuid) throw new Refused(`Step ${resolved.name} is the work item's own step: a goto goes to another step. To do the step again, hand it in again (work_item_gate).`)
  const labels = labelValuesOf(workflow, item.labels)
  const applicability = applicabilityOf(workflow, target.stage, target.step, labels)
  if (applicability.applies === false) throw new Refused(`The work item can't go to step ${resolved.name}: ${applicability.why} Nothing is stored.`)
  if (applicability.applies === 'unknown') throw new Refused(`Whether step ${resolved.name} applies depends on label ${labelsWaitedFor(applicability.waits)}, and they are not reported. Report them first (send them with work_item_gate or work_item_skip). Nothing is stored.`)
  const ownIndex = own === null ? order.length : order.indexOf(own)
  const targetIndex = order.indexOf(targetGuid)
  const back = targetIndex < ownIndex
  const done = new Set([...item.passed_step_guids, ...item.skipped_step_guids])
  const stepsOf = (guids: readonly string[]) => guids.flatMap((guid) => redoStepOf(workflow, guid) ?? [])
  const again = back ? stepsOf(order.slice(targetIndex).filter((guid) => done.has(guid))) : []
  // Forward: the own step and the steps after it, up to the target, that the item would do; a false `if` would skip them anyway.
  const passedOver = back
    ? []
    : stepsOf(order.slice(ownIndex, targetIndex).filter((guid) => !done.has(guid))).filter((step) => applicabilityOf(workflow, step.stage, step.step, labels).applies !== false)
  const head = redoHeadOf(workflow, item)
  const waiting = item.pending_gate ?? item.pending_skip
  return {
    event: {
      type: 'work_item_goto',
      work_item_id: item.work_item_id,
      from: { stage: item.stage, step: item.step, step_guid: own },
      active_step_guid: head?.guid ?? own,
      to: { ...target, step_guid: targetGuid },
      direction: back ? 'back' : 'forward',
      again,
      passed_over: passedOver,
      cleared_queue: queueOf(workflow, item).flatMap((queued) => redoStepOf(workflow, queued.guid) ?? []),
      ...(waiting ? { withdrawn: { kind: item.pending_gate ? ('gate' as const) : ('skip' as const), event: waiting.event, stage: waiting.stage, step: waiting.step } } : {}),
      why: args.why,
      quote: '',
      owner_words: '',
    },
    snapshot: gotoSnapshotOf(state, item),
    sessionDone: outsideSessionStages(workflow, item, target),
  }
}
