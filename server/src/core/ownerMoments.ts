import { firstClosingOf } from './closing.js'
import type { DrillmasterEvent, GateVerdict, StepSkipDecided, WorkTrace } from './events.js'
import { ownerInputsOf, ownerKeyCandidatesOf } from './ownerInputs.js'
import { agentWordsOfTrace, wordsOfTrace } from './ownerWords.js'
import { gateCallStep } from './records.js'
import { stepNameOf, versionsIn, type Versions } from './refs.js'
import { stepNamed } from './review.js'
import { shownToolName } from './toolCalls.js'
import { ownersWordsIn } from './typedWords.js'
import { toSemver } from './versions.js'
import type { WorkflowDocument } from './workflow.js'

/** What the judge of the measures reads of a work item (round 41): a time Owner spoke, or a tool call of Agent's. */
interface ItemRecord {
  /** The events it is made of: an occurrence may name each. */
  event_ids: string[]
  at: string
  /** The number of its stage in the work item's workflow. */
  stage: number
  /** The step Agent was on, by name; AFTER_THE_LAST_STEP past it. */
  step: string
}

/** One time where Owner spoke on a work item (D1), with what Agent said just before it (D2). */
export interface OwnerMoment extends ItemRecord {
  kind: 'owner'
  /** What Owner said; undefined for a rejection with no words of Owner's recorded. */
  owner?: string
  /** What Agent said or asked just before it; undefined when none of it was recorded. */
  agent?: string
  /** What Owner sent back with it. */
  rejections: { step: string; what: 'hand-in' | 'skip'; why: string }[]
  /** Owner's words that took the work item up. */
  took_up?: 'start' | 'resume'
  /** Where Owner may have given the work item's key (issue #39). */
  may_give_key?: true
}

/** A tool call of Agent's on the work item (D13): its input as recorded. */
export interface ToolCallRecord extends ItemRecord {
  kind: 'tool'
  tool: string
  input: string
  failed: boolean
}

export type MeasuredRecord = OwnerMoment | ToolCallRecord

export const AFTER_THE_LAST_STEP = 'after the last step'

type Rejection = GateVerdict | StepSkipDecided
interface Place {
  stage: number | null
  step: number | null
  step_guid?: string
  workflow_version?: string
}
/** A record whose stage is not looked up yet, with the place of its event in the log. */
type Unplaced<Entry extends ItemRecord> = Omit<Entry, 'stage' | 'step'> & { index: number; place: Place | undefined }

const isOwnerRejection = (event: DrillmasterEvent): event is Rejection => (event.type === 'gate_verdict' || event.type === 'step_skip_decided') && event.by === 'owner' && !event.accepted

/** A work item's events, as the log holds them, up to its delivery: what comes later is not judged. */
export function eventsUpToDelivery(events: readonly DrillmasterEvent[], workItemId: string): readonly DrillmasterEvent[] {
  const closing = firstClosingOf(events).get(workItemId)
  return closing ? events.slice(0, events.indexOf(closing) + 1) : events
}

/**
 * Everything the judge reads of a work item up to its delivery, oldest first, each with its stage
 * (D1 to D3): the times Owner spoke, and Agent's tool calls when they are asked for (D13).
 */
export function measuredRecordsOf(events: readonly DrillmasterEvent[], workItemId: string, workflow: WorkflowDocument, options: { toolCalls: boolean }): MeasuredRecord[] {
  const until = eventsUpToDelivery(events, workItemId)
  const versions = [workflow, ...versionsIn(events)]
  const unplaced = [...unplacedMoments(until, workItemId, versions), ...(options.toolCalls ? unplacedToolCalls(until, workItemId, versions) : [])].sort((a, b) => a.index - b.index)
  // A record whose step is gone goes with the moment before it, or with the first stage (D3).
  let lastStage = workflow.stages[0]?.n ?? 0
  return unplaced.map(({ index: _index, place, ...record }) => {
    const stage = stageOf(place, workflow, versions) ?? lastStage
    if (record.kind === 'owner') lastStage = stage
    return { ...record, stage, step: stepOf(place, versions) }
  })
}

const stepOf = (place: Place | undefined, versions: Versions) => (!place ? 'not known' : place.stage === null ? AFTER_THE_LAST_STEP : stepNameOf([versionOf(place, versions), ...versions], place))

const versionOf = (place: Place, versions: Versions) => versions.find((version) => place.workflow_version !== undefined && version.version === toSemver(place.workflow_version)) ?? versions[0]!

/** The stage of a step in the work item's workflow, by the step's GUID; undefined when it is not in it any more. */
function stageOf(place: Place | undefined, workflow: WorkflowDocument, versions: Versions): number | undefined {
  if (!place) return undefined
  if (place.stage === null) return workflow.stages.at(-1)?.n
  const guid = place.step_guid ?? versionOf(place, versions).stages.find((stage) => stage.n === place.stage)?.steps.find((step) => step.n === place.step)?.guid
  // The built-in step of a workflow with no stages has no GUID.
  if (!guid) return workflow.stages.find((stage) => stage.n === place.stage)?.n
  return workflow.stages.find((stage) => stage.steps.some((step) => step.guid === guid))?.n
}

function unplacedMoments(until: readonly DrillmasterEvent[], workItemId: string, versions: Versions): Unplaced<OwnerMoment>[] {
  // A program's prompt between Owner's words and the take-up is not what took the work item up.
  const spoken = until.filter((event) => event.type !== 'work_trace' || event.hook !== 'UserPromptSubmit' || ownersWordsIn(event.prompt ?? '') !== undefined)
  const takenUpWith = new Map(ownerInputsOf(spoken).flatMap((input) => (input.work_item_id === workItemId && (input.role === 'start' || input.role === 'resume') ? [[input.event_id, input.role] as const] : [])))
  const keyEvents = new Set(ownerKeyCandidatesOf(spoken, workItemId).map((candidate) => candidate.event.id))
  const agentSaid = agentWordsBefore(until)
  const moments = new Map<string, Unplaced<OwnerMoment>>()

  const momentOf = (event: WorkTrace, index: number): Unplaced<OwnerMoment> | undefined => {
    const owner = event.hook === 'UserPromptSubmit' ? ownersWordsIn(event.prompt ?? '') : wordsOfTrace(event)
    if (owner === undefined) return undefined
    const agent = agentSaid.get(event.id)
    return { kind: 'owner', event_ids: [event.id], at: event.at, index, place: event, owner, ...(agent ? { agent } : {}), rejections: [], ...(keyEvents.has(event.id) ? { may_give_key: true as const } : {}) }
  }

  until.forEach((event, index) => {
    if (event.type !== 'work_trace') return
    const onItem = event.work_item_id === workItemId
    const tookUp = onItem ? undefined : takenUpWith.get(event.id)
    if (!onItem && !tookUp && !keyEvents.has(event.id)) return
    const moment = momentOf(event, index)
    if (!moment) return
    // Said before the session was on the work item: it has the step of the trace that took it up.
    if (!onItem) moment.place = until.slice(index + 1).find((later): later is WorkTrace => later.type === 'work_trace' && later.session_id === event.session_id && later.work_item_id === workItemId)
    moments.set(event.id, { ...moment, ...(tookUp ? { took_up: tookUp } : {}) })
  })

  until.forEach((event, index) => {
    if (!isOwnerRejection(event) || event.work_item_id !== workItemId) return
    const rejection = { step: stepNameOf([versionOf(event, versions), ...versions], event), what: event.type === 'gate_verdict' ? ('hand-in' as const) : ('skip' as const), why: event.why }
    const existing = event.owner_words === undefined ? undefined : moments.get(event.owner_words)
    if (existing) {
      existing.rejections.push(rejection)
      existing.event_ids.push(event.id)
      return
    }
    // Owner's words may be from a session that was not on the work item: they are shown here.
    const words = event.owner_words === undefined ? undefined : until.find((candidate): candidate is WorkTrace => candidate.type === 'work_trace' && candidate.id === event.owner_words)
    const said = words && momentOf(words, index)
    const moment: Unplaced<OwnerMoment> = { ...(said ?? { kind: 'owner', event_ids: [], rejections: [] }), at: event.at, index, place: event, rejections: [rejection], event_ids: [...(said?.event_ids ?? []), event.id] }
    // A second rejection that rests on the same words is a line in this moment.
    moments.set(words?.id ?? event.id, moment)
  })
  return [...moments.values()]
}

/**
 * What Agent said just before each of Owner's lines, by the line's event (D2): for an answer, the
 * question with its options; for a prompt, Agent's last message in the session since Owner spoke in it.
 */
function agentWordsBefore(events: readonly DrillmasterEvent[]): Map<string, string> {
  const said = new Map<string, string>()
  const lastMessage = new Map<string, string>()
  for (const event of events) {
    if (event.type !== 'work_trace') continue
    if (event.hook === 'Stop') {
      if (event.agent_message) lastMessage.set(event.session_id, event.agent_message)
    } else if (event.hook === 'UserPromptSubmit') {
      // A program's prompt is not Owner's: Agent's message before it still waits for Owner.
      if (ownersWordsIn(event.prompt ?? '') === undefined) continue
      const message = lastMessage.get(event.session_id)
      if (message) said.set(event.id, message)
      lastMessage.delete(event.session_id)
    } else if (event.hook === 'PostToolUse' && event.answers?.length) {
      const asked = agentWordsOfTrace(event)
      if (asked) said.set(event.id, asked)
      lastMessage.delete(event.session_id)
    }
  }
  return said
}

/** Agent's tool calls on the work item, each finished call once, without the questions Owner answered: those are moments. */
function unplacedToolCalls(until: readonly DrillmasterEvent[], workItemId: string, versions: Versions): Unplaced<ToolCallRecord>[] {
  const indexById = new Map(until.map((event, index) => [event.id, index]))
  const traces = until.filter((event): event is WorkTrace => event.type === 'work_trace' && event.work_item_id === workItemId)
  const answered = new Set(traces.flatMap((trace) => (trace.answers?.length && trace.tool_use_id ? [trace.tool_use_id] : [])))
  const begun = new Map(traces.flatMap((trace) => (trace.hook === 'PreToolUse' && trace.tool_use_id ? [[trace.tool_use_id, trace] as const] : [])))
  const finished = new Set(traces.flatMap((trace) => (trace.hook !== 'PreToolUse' && trace.tool_use_id ? [trace.tool_use_id] : [])))
  const startOf = (trace: WorkTrace) => (trace.tool_use_id ? begun.get(trace.tool_use_id) : undefined)
  return traces
    .filter((trace) => trace.tool && !(trace.hook === 'PreToolUse' && trace.tool_use_id && finished.has(trace.tool_use_id)) && !trace.answers?.length && !(trace.tool_use_id && answered.has(trace.tool_use_id)) && ['PreToolUse', 'PostToolUse', 'PostToolUseFailure'].includes(trace.hook))
    .map((trace) => ({
      kind: 'tool',
      event_ids: [trace.id],
      at: trace.at,
      index: indexById.get(trace.id)!,
      // A long gate call's input is cut, so it names no step any more: the call began at the right one.
      place: gateCallPlace(trace, versions) ?? startOf(trace) ?? trace,
      tool: shownToolName(trace.tool!),
      // Claude Code empties the input of a finished ExitPlanMode.
      input: [trace.input ?? '', startOf(trace)?.input ?? ''].reduce((longest, input) => (input.length > longest.length ? input : longest)),
      failed: trace.error === true || trace.hook === 'PostToolUseFailure',
    }))
}

/** A finished gate call is recorded after the work item moved on: its step is the one its input names. */
function gateCallPlace(trace: WorkTrace, versions: Versions): Place | undefined {
  const named = gateCallStep(trace)?.named
  const found = named === undefined ? undefined : stepNamed(versionOf(trace, versions), named)
  return found && { stage: found.stage, step: found.step, step_guid: found.guid, ...(trace.workflow_version ? { workflow_version: trace.workflow_version } : {}) }
}
