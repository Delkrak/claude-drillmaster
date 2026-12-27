import type { Artifact, AskedEdit, ChangeStaged, DeprecatedEvent, DrillmasterEvent, GateType, HandInError, NotedProposal, RedoStep, StagedChange, StageOverruled, StagingEventOf, WorkItemGoto, WorkItemUpdated, WorkTrace } from './events.js'
import type { UsedQuote } from './ownerWords.js'
import type { ReadMark } from './transcripts.js'
import { comparable } from './sentences.js'
import { positionOfStep, readable, resolveRef, rulesOfStep, stepGuidAt, stepName, stepRef } from './refs.js'
import { nameOf, namedOf } from './issueKey.js'
import { placeItem } from './placement.js'
import { withBuiltInStep } from './work.js'
import { compareVersions, toSemver, type WorkflowDocument } from './workflow.js'

/** A question of Drillmaster's to Owner by its key, the same each time it is asked, for Owner's words on it. */
export const questionKeyOf = (question: { kind: string } & Partial<{ work_item_id: string; stage: number | null; step: number | null; step_guid: string | null; retro_id: string; proposal: number; plan: number; hand_in: number; edit: string; last_move: string; step_guids: readonly string[]; gate: string; since: string; queued_by: string; target_guid: string; refusal: string; error: number }>) =>
  // An abandon's words are read again once the work item moved (issue #44).
  question.kind === 'item_abandon'
    ? `item_abandon ${question.work_item_id} ${question.last_move}`
    : // A higher gate for a redo (round 33, D8): the item, its steps, the gate type and where the window starts.
      question.kind === 'redo_gate'
      ? `redo_gate ${question.work_item_id} ${(question.step_guids ?? []).join(',')} ${question.gate} ${question.since}`
      : // A step out of the redo queue by Owner's words (D13): the item, the step and the event that queued it.
        question.kind === 'redo_remove'
        ? `redo_remove ${question.work_item_id} ${question.step_guid} ${question.queued_by}`
    : // A goto by Owner's words (D15): the item, the target step and the event where the window starts.
      question.kind === 'item_goto'
      ? `item_goto ${question.work_item_id} ${question.target_guid} ${question.since}`
    : // An error of a refused hand-in that Owner can overrule (round 39, D13): the refusal and the error's number.
      question.kind === 'staged_overrule'
      ? `staged_overrule ${question.refusal} ${question.error}`
    : question.kind === 'proposal'
    ? `proposal ${question.retro_id} ${question.proposal}`
    : question.kind === 'retro_plan'
      ? `retro_plan ${question.retro_id} ${question.plan}`
      : question.kind === 'staged_change'
        ? `staged_change hand-in ${question.hand_in}`
        : question.kind === 'staged_drop'
          ? `staged_drop ${question.edit}`
          : question.kind === 'staged_edit'
            ? `staged_edit ${question.edit}`
            : // A gate's or a skip's step by its GUID, so the key stays the same across versions (round 33, D18); 0.1 has none.
              `${question.kind} ${question.work_item_id} ${question.step_guid || `${question.stage}.${question.step}`}`

export interface WorkItemState {
  work_item_id: string
  /** The work item's key, such as KEE-12; null only for an item started before keys without one. */
  key: string | null
  title: string
  /** How the work item is named everywhere: `nameOf` its key and title. */
  issue: string
  description: string
  workflow_version: string
  /**
   * The last workflow version Agent knows for the item (round 33, D5): a start, a resume, and
   * `work_item_update_told` set it. When the item is on a newer version, Agent gets the upgrade notice.
   */
  told_version: string
  token_hash: string
  stage: number | null
  step: number | null
  /**
   * `text` is what Agent reported with the gate; `event` the gate_submitted, which a verdict names (round
   * 33, D4); `redo` a hand-in of the head of the redo queue (D10), whose `gate` the redo gave it.
   */
  pending_gate: { stage: number; step: number; step_guid: string | null; event: string; gate: 'drillmaster' | 'owner'; text: string; review_failed?: string; redo?: true } | null
  gates_done: boolean
  status: 'active' | 'delivered' | 'abandoned'
  /** Owner had it abandoned (issue #44): when, Agent's reason, Owner's words, and the step it stopped at. */
  abandoned: { at: string; why: string; quote: string; owner_words: string; stage: number | null; step: number | null } | null
  /** Before 0.15: the pull request the work item was delivered as. */
  pr: string | null
  summary: string | null
  /** The files Agent handed in with reports and gates, and an old delivery's. */
  artifacts: Artifact[]
  /**
   * What Agent reported of the work item's labels, by label GUID, so a renamed label keeps its
   * value; `name` as the defining version gave it then. A missing label was not reported yet.
   */
  labels: Record<string, { name: string; value: boolean }>
  sessions: string[]
  /** The session that holds the work item (issue #54): the one that took it up last, until a stop, a delivery or an abandon. */
  held_by: string | null
  /** Whether the latest take-up was made by a call whose session was found; a later session_bound then changes nothing. */
  taken_up_in_call: boolean
  /** Work on it stopped, and why (issue #54); the next resume clears it, a delivery or abandon keeps it as history. */
  stopped: { at: string; why: string; stage: number | null; step: number | null; implicit: 'switched' | null } | null
  started_at: string
  traces: number
  reports: number
  /** What Agent reported taking as true without being told. */
  /** The assumptions Agent reported, each with the step it was reported at. */
  assumptions: { text: string; stage: number | null; step: number | null; step_guid?: string }[]
  rejections: number
  /** GUIDs of the steps whose gate passed, and of the steps skipped. */
  passed_step_guids: string[]
  skipped_step_guids: string[]
  /** Of the skipped steps, those skipped because their `if` wasn't met. */
  condition_skipped_step_guids: string[]
  /** `redo`: a skip of a step in the redo queue, which takes it out of the queue (round 33, D13). */
  pending_skip: { stage: number; step: number; step_guid: string | null; event: string; decided_by: 'drillmaster' | 'owner'; why: string; redo?: true } | null
  /**
   * The last hand-in or skip that was withdrawn before it was decided (round 33, D3): by a move to a
   * newer version, or made on an older version than the item's. The next hand-in or skip clears it.
   */
  withdrawn: { kind: 'gate' | 'skip'; event: string; at: string; stage: number; step: number; step_guid: string | null; why: 'update' | 'old_version' | 'redo' | 'goto' } | null
  /**
   * The redo queue (round 33, D9): earlier steps the item does again before it leaves its own step, by
   * GUID, in the order they were queued. `redo_head` is the step the item works on now: it stays the
   * head until it is done, then the first queued step in the order of the workflow is.
   */
  redo: RedoEntry[]
  redo_head: string | null
  /** The steps the item redid (D14): each accepted gate of a redone step, when and by which verdict. */
  redone: { step_guid: string; at: string; event: string }[]
  /**
   * Why a step the item never did is not done (round 33, D17), by GUID: a goto passed over it, or an
   * upgrade added it before the item or moved it there ("added in 26.0.0", "moved before the item in
   * 26.0.0"). The item page shows it for a step before the item that is neither passed nor skipped.
   */
  not_done: Record<string, string>
  /**
   * The event where the item reached its own step (round 33, D15): its start, a move to another step,
   * or a goto. Owner's words for a goto count since it.
   */
  reached_event: string | null
  /** The last stage the current session works on, by GUID; null for every stage, or a session before 0.15. */
  target_stage_guid: string | null
  /** Before 0.15: the stages the current session works on, by GUID; null for every stage. */
  stage_guids: string[] | null
  resumed: number
  post_mortems: ('agent' | 'drillmaster')[]
  /** When it was first delivered or abandoned (the first closing wins, issue #44): replies after it are "after delivery" (issue #69). */
  closed_at: string | null
  /** Drillmaster judged the workflow's measures on it, or tried to (issue #66): measures_judged. */
  measures_judged: boolean
  /**
   * Where the item was, from when (round 31): its start's step, then each move to another step, at a
   * passing verdict, an accepted skip, an input that goes back, and an update. Its working time and
   * its replies' tokens go to the step it was at.
   */
  positions: ItemPosition[]
}

/**
 * Where a work item was from `at` on: a step by its GUID in the item's workflow version then, or by
 * its numbers alone for a step without one (the built-in 0.1); `stage` null past its last step. A redo
 * position (round 33, D9) has `for_step`: the key of the own step the redo is for, whose time and cost
 * it is booked on; for an item ready to deliver, its last step (`lastStepOf`).
 */
export interface ItemPosition {
  at: string
  stage: number | null
  step: number | null
  step_guid: string | null
  for_step?: string
}

/** A step in the redo queue (round 33, D9, D10). */
export interface RedoEntry {
  step_guid: string
  /** The gate type the redo gave it (D8); null: the step's own gate. */
  gate: GateType | null
  /** Who asked: Agent (also for Owner in chat), or the gate whose verdict asked for it (D11). */
  by: 'agent' | 'drillmaster' | 'owner'
  /** The event that queued it: a redo_queued, or a gate_verdict (D11). */
  event: string
  /** Where Owner's words for its Owner gate start counting (D10): its queueing event, or the event that made it the head. */
  opened: string
  why: string
}

export interface SessionState {
  session_id: string
  /** The work item the session's traces go on: the one it took up last, until it stops work on it or is taken over. */
  work_item_id: string | null
  /** The work item the session left by a stop or a take-over (issue #54), until it takes up another. */
  left: { work_item_id: string; how: 'stopped' | 'taken_over'; at: string } | null
  /** When the session was registered: a reply in its transcript dated before was copied there, by a fork (issue #69). */
  registered_at: string | null
  /** Every change of `work_item_id`, in order, so a reply is booked on the item the session was on at its time (issue #69). */
  history: { at: string; work_item_id: string | null }[]
  /** Its Claude Code transcript, as the hooks named it (issue #69). */
  transcript_path: string | null
}

export interface RetroState {
  retro_id: string
  at: string
  /** Agent's analysis and proposals, as Agent last recorded them (issue #66). */
  noted: { at: string; analysis: string; proposals: NotedProposal[] } | null
}

/** A hand-in of the staged change: what Owner decides on, and Owner's decision. */
export interface HandIn {
  n: number
  event: string
  at: string
  review: string
  /** The workflow version it makes: what Owner approves by naming (issue #64). Absent on hand-ins before 0.23. */
  version?: string
  decided: 'approved' | 'declined' | null
  /** Owner's words it was decided on. */
  quote?: string
}

/** A refused hand-in: what Drillmaster found, and its review (round 39, D9). */
export interface StageRefusal {
  event: string
  at: string
  errors: HandInError[]
  review: string
}

/** The one staged change of the project: the changes so far, in order, and where Owner's approval stands. */
export interface StagedState {
  changes: StagedChange[]
  /** The workflow version the changes are checked against. */
  base_version: string
  began_at: string
  /** The event that began it: an overrule counts for the staged change it was made on (round 39, D12). */
  began: string
  /** The last edit (add, amend, remove or rebase): Owner's words on dropping it count from there. */
  last_edit: { event: string; at: string }
  /** Each change taken out, oldest first, with its number then: the changes after it moved up one (round 37, D2). */
  removed?: { event: string; n: number }[]
  /** The latest hand-in; null before the first, and after an edit withdrew it. */
  hand_in: HandIn | null
  /** What Owner expects from the version, or what to watch (issue #66). */
  note?: string
  /** The redo advice of the version: which steps an open work item can redo after the upgrade (round 33, D7). */
  advice?: string
}

export interface ProjectState {
  initialized: boolean
  retros: Record<string, RetroState>
  latestRetroId: string | null
  workflow?: WorkflowDocument
  versions: WorkflowDocument[]
  /** The redo advice of each workflow version that has one, by version (round 33, D7). */
  redoAdvice: Record<string, string>
  sessions: Record<string, SessionState>
  workItems: Record<string, WorkItemState>
  /** Drillmaster's own AskUserQuestion calls, by tool use id: from events before 0.7, which no longer asks. */
  ownerAsked: Record<string, string[]>
  /** The AskUserQuestion calls, by tool use id, whose input Agent filled in with answers itself. */
  agentFilledIn: Record<string, true>
  /** Owner's last words on a question Owner left undecided, by the question's key: from events before 0.7. */
  ownerComments: Record<string, string>
  /** For each question Drillmaster's judge read Owner's words for: the latest of those words it read. */
  ownerWordsJudged: Record<string, string>
  /** For each question Drillmaster's judge read and left waiting: why, in its words. */
  ownerWordsUndecided: Record<string, string>
  traceCount: number
  eventCount: number
  /** The staged change, or null when nothing is staged. */
  staged: StagedState | null
  /** A part of the staged change was in a form that is gone, so the staged change was dropped (round 34, D2): the event, and when. */
  stagedLost: { event: string; at: string } | null
  /** The latest staging event that counted: the base the next one must name. */
  latestStagingEvent: string | null
  /** Owner's words about staging a change count from here: the workflow's last change, the last staged edit, or the last drop of the staged change. */
  stagingWordsSince: string | null
  /** Owner's lines the last staged edit used up, each with every change staged on it and its quote: read again, marked. */
  stagingWordsUsed: Record<string, UsedQuote[]>
  /** Agent's question that waits for Owner: an edit Owner had not asked for, which Owner's yes stages. */
  stageAsk: { event: string; at: string; staging: AskedEdit; key: string; ask: string; on_version: string } | null
  /** The first refused hand-in made on each staging event, by that event: `standingRefusal` tells whether one stands (round 39, D9). */
  stageRefusals: Record<string, StageRefusal>
  /** What Owner overruled, on every staged change (round 39, D12). */
  stageOverrules: Pick<StageOverruled, 'refusal' | 'error' | 'began' | 'part_guid' | 'sentences' | 'quote'>[]
  /** Staging events made on an older staged change, on another machine, and so ignored. */
  ignoredStaging: { event: string; at: string; type: string; why: string }[]
  /** How many hand-ins there have been: the next is numbered one more. */
  handIns: number
  /**
   * Work item events the fold kept but that changed nothing (round 33, D4): a hand-in made on an older
   * version, a verdict on a withdrawn hand-in, an update to a version that is not newer.
   */
  ignoredItemEvents: { event: string; at: string; type: string; work_item_id: string; why: string }[]
  /** Where the last read of each transcript stopped, by `transcriptKey` (issue #69). */
  transcriptMarks: Record<string, ReadMark & { at: string }>
}

/**
 * The events in time order, except that a staging event comes after the event it was made on, and
 * a work item event after the workflow change of its version (round 33, D4), an
 * update also after the change of the version it moves to. Two machines' clocks never agree exactly:
 * an edit made on another machine's latest staging event can carry an earlier time than that event,
 * and in time order it would look stale. An event waits only for an event the log has.
 */
function inStagingOrder(events: readonly DrillmasterEvent[]): readonly DrillmasterEvent[] {
  const ids = new Set(events.map((event) => event.id))
  const changeOf = new Map<string, string>()
  for (const event of events) if (event.type === 'project_initialized' || event.type === 'workflow_changed') if (!changeOf.has(toSemver(event.workflow.version))) changeOf.set(toSemver(event.workflow.version), event.id)
  const waitingFor = new Map<string, DrillmasterEvent[]>()
  const emitted = new Set<string>()
  const ordered: DrillmasterEvent[] = []
  const blockersOf = (event: DrillmasterEvent) => {
    const blockers = [stagingBaseOf(event) ?? null]
    if ('work_item_id' in event && event.type !== 'work_trace') {
      if (event.workflow_version) blockers.push(changeOf.get(toSemver(event.workflow_version)) ?? null)
      if (event.type === 'work_item_updated') blockers.push(changeOf.get(toSemver(event.to_version)) ?? null)
    }
    return blockers.filter((id): id is string => Boolean(id) && ids.has(id!) && id !== event.id)
  }
  const consider = (event: DrillmasterEvent) => {
    const blocker = blockersOf(event).find((id) => !emitted.has(id))
    if (blocker) waitingFor.set(blocker, [...(waitingFor.get(blocker) ?? []), event])
    else emit(event)
  }
  const emit = (event: DrillmasterEvent) => {
    ordered.push(event)
    emitted.add(event.id)
    const waiting = waitingFor.get(event.id)
    if (!waiting) return
    waitingFor.delete(event.id)
    for (const next of waiting) consider(next)
  }
  for (const event of events) consider(event)
  // A base that never came (a cycle can't, as a base is made first): keep the rest in time order.
  for (const waiting of waitingFor.values()) for (const event of waiting) if (!emitted.has(event.id)) emit(event)
  return ordered
}

/** The state of each events array whose state is already known: a project's in-memory log registers them (issue #59). */
const knownStates = new WeakMap<readonly DrillmasterEvent[], ProjectState>()

/** How many times the whole log was folded, for the tests that guard against a fold per call. */
export const foldCounter = { full: 0 }

/** Records `state` as the fold of `events`: `foldState(events)` answers it without folding. The array must never change. */
export function registerFold(events: readonly DrillmasterEvent[], state: ProjectState) {
  knownStates.set(events, state)
}

/** The project's state from its events: the known state of the array, or a full fold of it. */
export function foldState(events: readonly DrillmasterEvent[]): ProjectState {
  const known = knownStates.get(events)
  if (known) return known
  foldCounter.full++
  return replay(events)
}

/** A full fold of `events`, never answered from a known state: for checking the known ones. */
export function replay(events: readonly DrillmasterEvent[]): ProjectState {
  const state = emptyState()
  for (const event of inStagingOrder(events)) applyEvent(state, event)
  return state
}

function emptyState(): ProjectState {
  return {
    initialized: false,
    retros: {},
    latestRetroId: null,
    versions: [],
    redoAdvice: {},
    sessions: {},
    workItems: {},
    ownerAsked: {},
    agentFilledIn: {},
    ownerComments: {},
    ownerWordsJudged: {},
    ownerWordsUndecided: {},
    traceCount: 0,
    eventCount: 0,
    staged: null,
    stagedLost: null,
    latestStagingEvent: null,
    stagingWordsSince: null,
    stagingWordsUsed: {},
    stageAsk: null,
    stageRefusals: {},
    stageOverrules: [],
    ignoredStaging: [],
    handIns: 0,
    ignoredItemEvents: [],
    transcriptMarks: {},
  }
}

/**
 * Applies one event to `state`, changing it: the fold is these, in `inStagingOrder`. An event that
 * is last in that order can be applied to the state of the events before it, with the same result
 * as a full fold (issue #59).
 */
export function applyEvent(state: ProjectState, event: DrillmasterEvent) {
  state.eventCount++
  // The own step before the event: an event that moves the item to another step is where it reached it (D15).
  const tracked = itemOfEvent(state, event)
  const ownBefore = tracked ? ownStepKeyOf(state, tracked) : undefined
  foldEvent(state, event)
  const item = itemOfEvent(state, event)
  if (item && (item !== tracked || ownStepKeyOf(state, item) !== ownBefore)) item.reached_event = event.id
}

/** The work item an item event names; none for a trace, which moves no item. */
const itemOfEvent = (state: ProjectState, event: DrillmasterEvent): WorkItemState | undefined =>
  event.type !== 'work_trace' && 'work_item_id' in event && typeof event.work_item_id === 'string' ? state.workItems[event.work_item_id] : undefined

/** The own step of an item, by its GUID, or its numbers for a step without one; "ready" past its last step. */
function ownStepKeyOf(state: ProjectState, item: WorkItemState) {
  return item.stage === null || item.step === null ? 'ready' : (stepGuidOfItem(state, item, item.stage, item.step) ?? `${item.stage}.${item.step}`)
}

function foldEvent(state: ProjectState, event: DrillmasterEvent) {
  switch (event.type) {
    case 'change_staged':
    case 'stage_rebased':
    case 'stage_handed_in':
    case 'stage_decided':
    case 'stage_dropped':
    case 'stage_noted':
    case 'stage_advised':
      foldStaging(state, event)
      break
    case 'project_initialized': {
      const workflow = event.workflow
      state.initialized = true
      state.workflow = workflow
      state.versions = [workflow]
      break
    }
    case 'workflow_changed': {
      const workflow = event.workflow
      state.workflow = workflow
      state.stagingWordsSince = event.id
      state.stagingWordsUsed = {}
      state.stageAsk = null
      state.stagedLost = null
      state.versions.push(workflow)
      if (event.staged?.advice) state.redoAdvice[workflow.version] = event.staged.advice
      if (event.staged) {
        state.staged = null
        state.latestStagingEvent = event.id
      }
      break
    }
    case 'retrospective_ran':
      state.retros[event.retro_id] = { retro_id: event.retro_id, at: event.at, noted: null }
      state.latestRetroId = event.retro_id
      break
    case 'owner_commented':
      state.ownerComments[event.question] = event.comment
      break
    case 'stage_asked':
      state.stageAsk = { event: event.id, at: event.at, staging: event.staging, key: event.key, ask: event.ask, on_version: event.on_version }
      break
    case 'stage_hand_in_refused':
      // The first counts: two hand-ins at the same time, on two machines, are reviewed twice.
      state.stageRefusals[event.on] ??= { event: event.id, at: event.at, errors: event.errors, review: event.review }
      break
    case 'stage_overruled':
      state.stageOverrules.push({ refusal: event.refusal, error: event.error, began: event.began, part_guid: event.part_guid, sentences: event.sentences, quote: event.quote })
      break
    case 'stage_ask_answered':
      if (state.stageAsk?.event === event.ask) state.stageAsk = null
      break
    case 'owner_words_judged':
      // A reading that failed read nothing: the same words are read again.
      if (!event.error) {
        for (const judged of event.judged) {
          const key = judged.question
          // A staged edit asked for again is read again, on what Owner's words have left (round 37, D7).
          if (judged.staged) delete state.ownerWordsJudged[key]
          else state.ownerWordsJudged[key] = judged.last_words
          if (judged.undecided_why) state.ownerWordsUndecided[key] = judged.undecided_why
          else delete state.ownerWordsUndecided[key]
        }
      }
      break
    case 'owner_asked':
      state.ownerAsked[event.tool_use_id] = event.questions
      break
    case 'session_registered': {
      const session = (state.sessions[event.session_id] ??= newSession(event.session_id))
      session.registered_at ??= event.at
      break
    }
    case 'session_transcript':
      ;(state.sessions[event.session_id] ??= newSession(event.session_id)).transcript_path = event.path
      break
    case 'tokens_used':
      state.transcriptMarks[transcriptKey(event.session_id, event.transcript)] = { ...markOf(event.read), at: event.at }
      break
    case 'work_item_started': {
      const named = namedOf(event)
      state.workItems[event.work_item_id] = {
        work_item_id: event.work_item_id,
        ...named,
        issue: nameOf(named),
        description: event.description ?? '',
        workflow_version: toSemver(event.workflow_version),
        told_version: toSemver(event.workflow_version),
        token_hash: event.token_hash,
        stage: event.stage,
        step: event.step,
        pending_gate: null,
        gates_done: event.stage === null,
        status: 'active',
        abandoned: null,
        pr: null,
        summary: null,
        artifacts: [],
        labels: {},
        sessions: [],
        held_by: null,
        taken_up_in_call: false,
        stopped: null,
        started_at: event.at,
        traces: 0,
        reports: 0,
        assumptions: [],
        rejections: 0,
        passed_step_guids: [],
        skipped_step_guids: [],
        condition_skipped_step_guids: [],
        pending_skip: null,
        withdrawn: null,
        redo: [],
        redo_head: null,
        redone: [],
        not_done: {},
        reached_event: null,
        target_stage_guid: event.target_stage_guid ?? null,
        stage_guids: event.stage_guids ?? null,
        resumed: 0,
        post_mortems: [],
        closed_at: null,
        measures_judged: false,
        positions: [],
      }
      moveTo(state, state.workItems[event.work_item_id]!, event.at, event)
      if (event.session_id) takeUp(state, state.workItems[event.work_item_id]!, event.session_id, event.at, true)
      break
    }
    case 'work_item_edited': {
      const item = state.workItems[event.work_item_id]
      if (item) {
        if (event.changes.key) item.key = event.changes.key.to
        if (event.changes.title) item.title = event.changes.title.to
        if (event.changes.description) item.description = event.changes.description.to
        item.issue = nameOf(item)
      }
      break
    }
    case 'work_reported': {
      const item = state.workItems[event.work_item_id]
      if (item) {
        item.reports++
        item.artifacts.push(...(event.artifacts ?? []))
        const old = madeOnOlderVersion(item, event)
        if (old) ignore(state, event, item, old)
        else if (event.kind === 'assumption') item.assumptions.push({ text: event.text, stage: event.stage, step: event.step, ...(event.step_guid ? { step_guid: event.step_guid } : {}) })
      }
      break
    }
    case 'gate_submitted': {
      const item = state.workItems[event.work_item_id]
      if (item) {
        item.reports++
        item.artifacts.push(...(event.artifacts ?? []))
        const guid = stepGuidOf(state, item, event)
        const old = madeOnOlderVersion(item, event)
        // A hand-in of a redone step that left the queue meanwhile, on another machine (D10): withdrawn.
        const notQueued = event.redo ? whyNotQueued(item, guid) : undefined
        if (old || notQueued) {
          // Withdrawn, never judged: not a rejection (D3).
          item.withdrawn = { kind: 'gate', event: event.id, at: event.at, stage: event.stage, step: event.step, step_guid: guid ?? null, why: old ? 'old_version' : 'redo' }
          ignore(state, event, item, (old ?? notQueued)!)
          break
        }
        item.withdrawn = null
        if (event.gate !== 'self') item.pending_gate = { stage: event.stage, step: event.step, step_guid: guid ?? null, event: event.id, gate: event.gate, text: event.text, ...(event.redo ? { redo: true as const } : {}) }
      }
      break
    }
    case 'gate_verdict': {
      const item = state.workItems[event.work_item_id]
      const guid = item ? stepGuidOf(state, item, event) : event.step_guid
      delete state.ownerComments[questionKeyOf({ kind: 'owner_gate', work_item_id: event.work_item_id, stage: event.stage, step: event.step, step_guid: guid })]
      if (item) {
        // A verdict of a redone step has no effect once the step left the queue, on another machine too (D10).
        const ignored = whyNoEffect(item, event, item.pending_gate) ?? (event.redo ? whyNotQueued(item, guid) : undefined)
        if (ignored) {
          ignore(state, event, item, ignored)
          break
        }
        item.pending_gate = null
        if (!event.accepted) item.rejections++
        // What Agent assumed at the step belongs to the version Owner sent back: Agent reports again what still holds.
        if (!event.accepted && event.by === 'owner') item.assumptions = item.assumptions.filter((assumption) => !sameStep(assumption, { ...event, step_guid: guid }))
        // A gate that rejects with a redo puts the steps in the queue (round 33, D11): the verdict queues them.
        const queued = !event.accepted && event.redo_steps?.length ? queueSteps(state, item, event.redo_steps, { gate: null, by: event.by === 'agent' ? 'agent' : event.by, event: event.id, why: event.why }) : []
        if (event.redo) {
          // A redone step (D10): the stage, the step and gates_done of the item stay.
          if (event.accepted && guid) {
            addOnce(item.passed_step_guids, guid)
            leaveQueue(item, guid)
            item.redone.push({ step_guid: guid, at: event.at, event: event.id })
          }
          setHead(state, item, event.id, event.at, queued)
          break
        }
        if (queued.length) {
          setHead(state, item, event.id, event.at, queued)
          break
        }
        // A rejection keeps the item at its step (round 33, D11).
        if (!event.accepted) break
        const next = event.next
        item.stage = next.stage
        item.step = next.step
        item.gates_done = event.done
        if (guid) addOnce(item.passed_step_guids, guid)
        // A passing verdict moves it on.
        moveTo(state, item, event.at, next)
      }
      break
    }
    case 'review_failed': {
      const item = state.workItems[event.work_item_id]
      if (item?.pending_gate) item.pending_gate.review_failed = event.error
      break
    }
    case 'work_item_delivered': {
      const item = state.workItems[event.work_item_id]
      // The first closing event wins (issue #44): a delivery that crossed an abandon is kept, but changes nothing.
      if (item && item.status === 'active') {
        item.status = 'delivered'
        item.closed_at = event.at
        item.pr = event.pr ?? null
        item.summary = event.summary ?? null
        item.artifacts.push(...(event.artifacts ?? []))
      }
      if (item) item.held_by = null
      break
    }
    case 'work_item_abandoned': {
      const item = state.workItems[event.work_item_id]
      if (item && item.status === 'active') {
        item.status = 'abandoned'
        item.closed_at = event.at
        item.abandoned = { at: event.at, why: event.why, quote: event.quote, owner_words: event.owner_words, stage: event.stage, step: event.step }
        item.pending_gate = null
        item.pending_skip = null
      }
      if (item) item.held_by = null
      break
    }
    case 'work_item_resumed': {
      const item = state.workItems[event.work_item_id]
      if (item) {
        // A resume tells Agent the version the item is on (round 33, D5).
        Object.assign(item, { token_hash: event.token_hash, told_version: item.workflow_version, target_stage_guid: event.target_stage_guid ?? null, stage_guids: event.stage_guids ?? null, resumed: item.resumed + 1, stopped: null })
        if (event.session_id) takeUp(state, item, event.session_id, event.at, true)
      }
      break
    }
    case 'work_item_stopped': {
      const item = state.workItems[event.work_item_id]
      if (item) {
        release(state, item, 'stopped', event.at)
        item.stopped = { at: event.at, why: event.why, stage: event.stage, step: event.step, implicit: event.implicit ?? null }
      }
      break
    }
    case 'work_item_updated': {
      const item = state.workItems[event.work_item_id]
      if (!item) break
      foldUpdate(state, item, event)
      break
    }
    case 'work_item_update_told': {
      const item = state.workItems[event.work_item_id]
      const version = toSemver(event.version)
      if (item && compareVersions(version, item.told_version) > 0) item.told_version = version
      break
    }
    case 'redo_queued': {
      const item = state.workItems[event.work_item_id]
      if (!item) break
      const why = whyRedoHasNoEffect(state, item, event)
      if (why) {
        ignore(state, event, item, why)
        break
      }
      const wasEmpty = item.redo.length === 0
      const queued = queueSteps(state, item, event.steps, { gate: event.gate, by: 'agent', event: event.id, why: event.why })
      // A waiting hand-in or skip of the own step is withdrawn (D8): one hand-in waits at a time.
      if (wasEmpty && queued.length) {
        const gate = item.pending_gate
        const skip = item.pending_skip
        if (gate) item.withdrawn = { kind: 'gate', event: gate.event, at: event.at, stage: gate.stage, step: gate.step, step_guid: gate.step_guid, why: 'redo' }
        else if (skip) item.withdrawn = { kind: 'skip', event: skip.event, at: event.at, stage: skip.stage, step: skip.step, step_guid: skip.step_guid, why: 'redo' }
        item.pending_gate = null
        item.pending_skip = null
      }
      setHead(state, item, event.id, event.at)
      break
    }
    case 'work_item_goto': {
      const item = state.workItems[event.work_item_id]
      if (!item) break
      const why = whyGotoHasNoEffect(state, item, event)
      if (why) {
        ignore(state, event, item, why)
        break
      }
      foldGoto(state, item, event)
      break
    }
    case 'step_skip_requested': {
      const item = state.workItems[event.work_item_id]
      if (!item) break
      const guid = stepGuidOf(state, item, event)
      const old = madeOnOlderVersion(item, event)
      if (old) {
        item.withdrawn = { kind: 'skip', event: event.id, at: event.at, stage: event.stage, step: event.step, step_guid: guid ?? null, why: 'old_version' }
        ignore(state, event, item, old)
        break
      }
      item.withdrawn = null
      if (event.decided_by !== 'self') item.pending_skip = { stage: event.stage, step: event.step, step_guid: guid ?? null, event: event.id, decided_by: event.decided_by, why: event.why, ...(event.redo ? { redo: true as const } : {}) }
      break
    }
    case 'step_skip_decided': {
      const item = state.workItems[event.work_item_id]
      const guid = item ? stepGuidOf(state, item, event) : event.step_guid
      delete state.ownerComments[questionKeyOf({ kind: 'step_skip', work_item_id: event.work_item_id, stage: event.stage, step: event.step, step_guid: guid })]
      if (item) {
        const ignored =
          event.by === 'condition' ? whyConditionSkipHasNoEffect(state, item, event, guid) : (whyNoEffect(item, event, item.pending_skip) ?? (event.redo ? whyNotQueued(item, guid) : undefined))
        if (ignored) {
          ignore(state, event, item, ignored)
          break
        }
        if (event.redo) {
          // A step of the redo queue (D10, D13): it leaves the queue, and the item stays where it is.
          if (item.pending_skip && sameStep(item.pending_skip, { ...event, step_guid: guid })) item.pending_skip = null
          if (event.accepted && guid) {
            if (!item.passed_step_guids.includes(guid)) addOnce(item.skipped_step_guids, guid)
            if (event.by === 'condition' && !item.passed_step_guids.includes(guid)) addOnce(item.condition_skipped_step_guids, guid)
            // A hand-in that waits at the step waits for nothing now.
            if (item.pending_gate && sameStep(item.pending_gate, { ...event, step_guid: guid })) {
              const gate = item.pending_gate
              item.withdrawn = { kind: 'gate', event: gate.event, at: event.at, stage: gate.stage, step: gate.step, step_guid: gate.step_guid, why: 'redo' }
              item.pending_gate = null
            }
            leaveQueue(item, guid)
            setHead(state, item, event.id, event.at)
          }
          break
        }
        if (event.by !== 'condition' || (item.pending_skip && sameStep(item.pending_skip, { ...event, step_guid: guid }))) item.pending_skip = null
        if (event.accepted) {
          if (guid) addOnce(item.skipped_step_guids, guid)
          if (guid && event.by === 'condition') addOnce(item.condition_skipped_step_guids, guid)
          // A step that no longer applies closes the gate still pending there, as after review_failed.
          if (event.by === 'condition' && item.pending_gate && sameStep(item.pending_gate, { ...event, step_guid: guid })) item.pending_gate = null
          item.stage = event.next.stage
          item.step = event.next.step
          item.gates_done = event.done
          moveTo(state, item, event.at, event.next)
        }
      }
      break
    }
    case 'labels_reported': {
      const item = state.workItems[event.work_item_id]
      if (item) for (const label of event.labels) item.labels[label.guid] = { name: label.name, value: label.value }
      break
    }
    case 'post_mortem_written': {
      const item = state.workItems[event.work_item_id]
      if (item) item.post_mortems.push(event.author)
      break
    }
    case 'measures_judged': {
      const item = state.workItems[event.work_item_id]
      if (item) item.measures_judged = true
      break
    }
    case 'deprecated':
      foldDeprecated(state, event)
      break
    case 'retrospective_noted': {
      const retro = state.retros[event.retro_id]
      if (retro) retro.noted = { at: event.at, analysis: event.analysis, proposals: event.proposals }
      break
    }
    case 'session_bound': {
      const item = state.workItems[event.work_item_id]
      // A call that knew its session took it up already: its hook, maybe late, changes nothing (issue #54).
      if (item?.taken_up_in_call) break
      if (item) takeUp(state, item, event.session_id, event.at, false)
      else setSessionItem((state.sessions[event.session_id] ??= newSession(event.session_id)), event.work_item_id, event.at)
      break
    }
    case 'work_trace':
      state.traceCount++
      if (event.hook === 'PreToolUse' && event.agent_answers?.length && event.tool_use_id) state.agentFilledIn[event.tool_use_id] = true
      if (event.work_item_id) {
        const item = state.workItems[event.work_item_id]
        if (item) item.traces++
      }
      break
  }
}

/**
 * What `applyEvent` does with a work trace, as a new state that shares every part the trace
 * doesn't change: most of what a project appends is traces, and copying the whole state for each
 * would cost a hook more than the rest of it (issue #59). Keep it in step with the `work_trace` case.
 */
export function withTrace(state: ProjectState, event: WorkTrace): ProjectState {
  const next: ProjectState = { ...state, eventCount: state.eventCount + 1, traceCount: state.traceCount + 1 }
  if (event.hook === 'PreToolUse' && event.agent_answers?.length && event.tool_use_id) next.agentFilledIn = { ...state.agentFilledIn, [event.tool_use_id]: true }
  const item = event.work_item_id ? state.workItems[event.work_item_id] : undefined
  if (item) next.workItems = { ...state.workItems, [item.work_item_id]: { ...item, traces: item.traces + 1 } }
  return next
}
/**
 * The refused hand-in that stands (round 39, D9): made on the latest staging event, so any edit, note,
 * rebase, hand-in or drop ends it. Told when it is read: with two clocks it can come before that event.
 */
export const standingRefusal = (state: ProjectState): StageRefusal | undefined => (state.staged && state.latestStagingEvent ? state.stageRefusals[state.latestStagingEvent] : undefined)

/** The errors of the refused hand-in that stands which Owner has not overruled. */
export function openErrors(state: ProjectState): HandInError[] {
  const kept = (error: HandInError) =>
    error.sentences.every((sentence) => state.stageOverrules.some((overrule) => overrule.began === state.staged!.began && overrule.part_guid === error.part_guid && overrule.sentences.some((one) => comparable(one) === comparable(sentence))))
  return (standingRefusal(state)?.errors ?? []).filter((error) => !kept(error))
}

/** A staging event counts only when it was made on the latest one; otherwise it was made on an older staged change. */
const STAGING_TYPES: ReadonlySet<string> = new Set(['change_staged', 'stage_rebased', 'stage_handed_in', 'stage_decided', 'stage_dropped', 'stage_noted', 'stage_advised'])

/** An event of the staged change, which the repository keeps apart from the project's events. */
export const isStagingEvent = (event: DrillmasterEvent): event is Extract<DrillmasterEvent, StagingEventOf> => STAGING_TYPES.has(event.type)

const isStagingType = (type: string) => STAGING_TYPES.has(type)

/** The staging event a staging event was made on (null for the first ever), of a deprecated one too; undefined for any other event. */
export function stagingBaseOf(event: DrillmasterEvent): string | null | undefined {
  if (isStagingEvent(event)) return event.base
  if (event.type !== 'deprecated' || !isStagingType(event.was)) return undefined
  return typeof event.written.base === 'string' ? event.written.base : null
}

/**
 * A staging event in a form that is gone (round 34, D2) keeps its place in the chain of staging
 * events: made on the latest one, it becomes the latest, and the staged change it was part of is
 * dropped. Owner's words before it stay used, and its hand-in number stays taken, so no old yes
 * stages or approves anything new. Made on an older one, it has no effect, as any staging event.
 */
function foldDeprecated(state: ProjectState, event: DeprecatedEvent) {
  const base = stagingBaseOf(event)
  if (base === undefined || base !== state.latestStagingEvent) return
  if (event.was === 'stage_dropped') state.stagedLost = null
  else if (state.staged || event.was === 'change_staged') state.stagedLost = { event: event.id, at: event.at }
  state.staged = null
  state.stageAsk = null
  state.latestStagingEvent = event.id
  state.stagingWordsSince = event.id
  state.stagingWordsUsed = {}
  if (typeof event.written.hand_in === 'number') state.handIns = Math.max(state.handIns, event.written.hand_in)
}

function foldStaging(state: ProjectState, event: StagingEventOf) {
  if (event.base !== state.latestStagingEvent) {
    state.ignoredStaging.push({ event: event.id, at: event.at, type: event.type, why: `made on ${event.base ?? 'nothing staged'}, but the staged change had moved on to ${state.latestStagingEvent ?? 'nothing staged'}` })
    return
  }
  // A staged edit, a rebase or a drop changes what Agent's waiting question was asked on: it waits no more.
  if (event.type === 'change_staged' || event.type === 'stage_rebased' || event.type === 'stage_dropped') state.stageAsk = null
  if (event.type === 'stage_dropped') {
    state.stagedLost = null
    state.stagingWordsSince = event.id
    state.stagingWordsUsed = {}
  }
  const staged = state.staged
  if (event.type === 'change_staged') {
    const named = event.edit === 'add' ? (event.change ?? '') : (staged?.changes[(event.n ?? 0) - 1]?.change ?? '')
    const edited = staged ?? { changes: [], base_version: event.on_version, began_at: event.at, began: event.id, last_edit: { event: event.id, at: event.at }, hand_in: null }
    if (event.edit === 'add') {
      edited.changes.push({ change: event.change ?? '', purpose: event.purpose ?? '', ops: event.ops ?? [], added_by: event.id })
    } else {
      const index = (event.n ?? 0) - 1
      const old = edited.changes[index]
      if (!old) return
      if (event.edit === 'remove') {
        edited.changes.splice(index, 1)
        edited.removed = [...(edited.removed ?? []), { event: event.id, n: index + 1 }]
      } else
        edited.changes[index] = {
          ...old,
          ...(event.change !== undefined ? { change: event.change } : {}),
          ...(event.purpose !== undefined ? { purpose: event.purpose } : {}),
          ...(event.ops !== undefined ? { ops: event.ops } : {}),
        }
    }
    edited.last_edit = { event: event.id, at: event.at }
    edited.hand_in = null
    state.staged = edited.changes.length ? edited : null
    useStagingWords(state, event, event.edit === 'add' ? named : `${event.edit} "${named}"`)
  } else if (event.type === 'stage_rebased') {
    if (!staged) return
    staged.base_version = event.version
    for (const rewritten of event.ops ?? []) {
      const change = staged.changes[rewritten.n - 1]
      if (change) change.ops = rewritten.ops
    }
    staged.last_edit = { event: event.id, at: event.at }
    staged.hand_in = null
  } else if (event.type === 'stage_handed_in') {
    if (!staged) return
    state.handIns = Math.max(state.handIns, event.hand_in)
    // A hand-in from before 0.24 planned an experiment, and its review speaks of it: it is withdrawn,
    // so Agent hands in again (issue #66). Its number still counts.
    staged.hand_in = event.experiment ? null : {
      n: event.hand_in,
      event: event.id,
      at: event.at,
      review: event.review,
      ...(event.version ? { version: event.version } : {}),
      decided: null,
    }
  } else if (event.type === 'stage_decided') {
    if (staged?.hand_in?.n === event.hand_in) Object.assign(staged.hand_in, { decided: event.approved ? 'approved' : 'declined', quote: event.quote })
  } else if (event.type === 'stage_noted') {
    // A note changes what Owner approves, so it withdraws a hand-in; it is no edit of the workflow.
    if (!staged) return
    if (event.note.trim()) staged.note = event.note
    else delete staged.note
    staged.hand_in = null
  } else if (event.type === 'stage_advised') {
    // The redo advice changes what Owner approves, as a note does (round 33, D7).
    if (!staged) return
    if (event.advice.trim()) staged.advice = event.advice
    else delete staged.advice
    staged.hand_in = null
  } else {
    state.staged = null
  }
  state.latestStagingEvent = event.id
}

/**
 * The number that staged change `n` had when Owner said a line (round 37, D2): each change taken out
 * after the line, at or below its number, had moved it up one. Null when it was not staged yet then.
 */
export function changeNumberAt(state: ProjectState, events: readonly DrillmasterEvent[], n: number, line: string): number | null {
  const change = state.staged?.changes[n - 1]
  const placeOf = new Map(events.map((event, index) => [event.id, index]))
  const said = placeOf.get(line)
  if (!change || said === undefined || (placeOf.get(change.added_by) ?? Infinity) > said) return null
  return [...(state.staged!.removed ?? [])].reverse().reduce((number, removed) => ((placeOf.get(removed.event) ?? -1) > said && removed.n <= number ? number + 1 : number), n)
}

/**
 * A staged edit uses Owner's words up: they count from it on, and the lines read for it are read
 * again only marked, with what they staged, so a line naming more than one change stages each.
 */
function useStagingWords(state: ProjectState, event: ChangeStaged, change: string) {
  state.stagingWordsSince = event.id
  if (!event.owner_words) {
    state.stagingWordsUsed = {}
    return
  }
  const used: Record<string, UsedQuote[]> = {}
  for (const line of new Set([...(event.words_used ?? []), event.owner_words])) used[line] = [...(state.stagingWordsUsed[line] ?? [])]
  used[event.owner_words]!.push({ change, quote: event.quote ?? '', at: event.quote_at ?? -1, ...(event.quote_number !== undefined ? { number: event.quote_number } : {}) })
  state.stagingWordsUsed = used
}

/**
 * The item is at `position` from `at` on (round 31): a step given by numbers only is named by its
 * GUID in the item's workflow version now. Kept only when it moves to another step.
 */
function moveTo(state: ProjectState, item: WorkItemState, at: string, position: { stage: number | null; step: number | null; step_guid?: string }) {
  const guid = position.stage === null || position.step === null ? null : position.step_guid || stepGuidOfItem(state, item, position.stage, position.step) || null
  // While the redo queue has a head, the item is at the head, for its own step (round 33, D9).
  const head = item.redo_head ? positionOfGuid(state, item, item.redo_head) : undefined
  const forStep = head ? (stepKeyOf({ stage: position.stage, step: position.step, step_guid: guid }) ?? lastStepOf(item) ?? undefined) : undefined
  const next: ItemPosition = head ? { at, stage: head.stage, step: head.step, step_guid: item.redo_head, ...(forStep ? { for_step: forStep } : {}) } : { at, stage: position.stage, step: position.step, step_guid: guid }
  const last = item.positions.at(-1)
  if (last && last.stage === next.stage && last.step === next.step && last.step_guid === next.step_guid && last.for_step === next.for_step) return
  item.positions.push(next)
}

/** The numbers of the step with this GUID in the item's version, if it has it. */
function positionOfGuid(state: ProjectState, item: WorkItemState, guid: string): { stage: number; step: number } | undefined {
  const version = findVersion(state, item.workflow_version)
  return version ? positionOfStep(version, guid) : undefined
}

/** The GUIDs of the steps of the item's version, in the order of the workflow. */
function stepOrderOf(state: ProjectState, item: WorkItemState): string[] {
  return (findVersion(state, item.workflow_version)?.stages ?? []).flatMap((stage) => stage.steps.map((step) => step.guid)).filter(Boolean)
}

/**
 * Puts steps in the redo queue (round 33, D8, D11): each step once, only steps of the item's version.
 * Returns the GUIDs it queued.
 */
function queueSteps(state: ProjectState, item: WorkItemState, steps: readonly RedoStep[], entry: Omit<RedoEntry, 'step_guid' | 'opened'>): string[] {
  const order = stepOrderOf(state, item)
  const queued: string[] = []
  for (const step of steps) {
    if (!order.includes(step.step_guid) || item.redo.some((queuedStep) => queuedStep.step_guid === step.step_guid)) continue
    item.redo.push({ step_guid: step.step_guid, ...entry, opened: entry.event })
    queued.push(step.step_guid)
  }
  return queued
}

const leaveQueue = (item: WorkItemState, guid: string) => {
  item.redo = item.redo.filter((entry) => entry.step_guid !== guid)
}

/**
 * Sets the head of the redo queue after `eventId` (round 33, D9): the head stays the head until it is
 * done; then, or when `first` names newly queued steps that come first (a gate that rejects with a
 * redo, D11), the first queued step in the order of the workflow. A step that becomes the head opens
 * its window for Owner's words at this event (D10). Records the active step in `positions`.
 */
function setHead(state: ProjectState, item: WorkItemState, eventId: string, at: string, first: readonly string[] = []) {
  const order = stepOrderOf(state, item)
  // Only steps before the own step stay queued (D8): a new version can move a queued step after it.
  const own = item.stage === null || item.step === null ? undefined : stepGuidOfItem(state, item, item.stage, item.step)
  const ownIndex = own === undefined ? order.length : order.indexOf(own)
  const before = (guid: string) => order.includes(guid) && (ownIndex < 0 || order.indexOf(guid) < ownIndex)
  item.redo = item.redo.filter((entry) => before(entry.step_guid)).sort((a, b) => order.indexOf(a.step_guid) - order.indexOf(b.step_guid))
  const firstNew = item.redo.find((entry) => first.includes(entry.step_guid))
  const head = firstNew ?? item.redo.find((entry) => entry.step_guid === item.redo_head) ?? item.redo[0]
  if (head && head.step_guid !== item.redo_head && head.event !== eventId) head.opened = eventId
  item.redo_head = head?.step_guid ?? null
  moveTo(state, item, at, { stage: item.stage, step: item.step })
}

/** Why a redo or skip of a redone step has no effect: the step is not in the queue (any more). */
const whyNotQueued = (item: WorkItemState, guid: string | undefined) => (guid && item.redo.some((entry) => entry.step_guid === guid) ? undefined : 'the step is not in the redo queue')

/**
 * Why a redo_queued has no effect (D4): the item is closed, it was made on another version, or the own
 * step it names is not the item's own step in the fold.
 */
function whyRedoHasNoEffect(state: ProjectState, item: WorkItemState, event: Extract<DrillmasterEvent, { type: 'redo_queued' }>): string | undefined {
  if (item.status !== 'active') return `the work item is ${item.status}`
  const old = madeOnOlderVersion(item, event)
  if (old) return old
  const own = item.stage === null || item.step === null ? null : (stepGuidOfItem(state, item, item.stage, item.step) ?? null)
  return own === event.own_step_guid ? undefined : `made at step ${event.own_step_guid ?? 'ready to deliver'}, but the work item is at ${own ?? 'ready to deliver'}`
}

/** The step the item works on (D9): the head of the redo queue, else its own step by GUID; null when it is ready to deliver. */
function activeStepGuidOf(state: ProjectState, item: WorkItemState): string | null {
  if (item.redo_head) return item.redo_head
  return item.stage === null || item.step === null ? null : (stepGuidOfItem(state, item, item.stage, item.step) ?? null)
}

/**
 * Why a work_item_goto has no effect (D4, D15): the item is closed, it was made on another version, the
 * item works on another step than the one the goto was made at, or the target is not in its version.
 */
function whyGotoHasNoEffect(state: ProjectState, item: WorkItemState, event: WorkItemGoto): string | undefined {
  if (item.status !== 'active') return `the work item is ${item.status}`
  const old = madeOnOlderVersion(item, event)
  if (old) return old
  const active = activeStepGuidOf(state, item)
  if (active !== event.active_step_guid) return `made at step ${event.active_step_guid ?? 'ready to deliver'}, but the work item works on ${active ?? 'ready to deliver'}`
  return positionOfGuid(state, item, event.to.step_guid) ? undefined : `workflow ${item.workflow_version} has no step ${event.to.step_guid}`
}

/**
 * A goto (D15): the item goes to the target. Back: the target and each later step lose their pass or
 * skip, so the item does them again. Forward: the steps between are passed over, neither passed nor
 * skipped. The waiting hand-in or skip is withdrawn, not rejected, and the whole redo queue is cleared
 * (Q16).
 */
function foldGoto(state: ProjectState, item: WorkItemState, event: WorkItemGoto) {
  const order = stepOrderOf(state, item)
  const target = positionOfGuid(state, item, event.to.step_guid)!
  const own = item.stage === null || item.step === null ? undefined : stepGuidOfItem(state, item, item.stage, item.step)
  const ownIndex = own === undefined ? order.length : order.indexOf(own)
  const targetIndex = order.indexOf(event.to.step_guid)
  if (targetIndex < ownIndex) {
    const again = new Set(order.slice(targetIndex))
    item.passed_step_guids = item.passed_step_guids.filter((guid) => !again.has(guid))
    item.skipped_step_guids = item.skipped_step_guids.filter((guid) => !again.has(guid))
    item.condition_skipped_step_guids = item.condition_skipped_step_guids.filter((guid) => !again.has(guid))
  }
  const gate = item.pending_gate
  const skip = item.pending_skip
  if (gate) item.withdrawn = { kind: 'gate', event: gate.event, at: event.at, stage: gate.stage, step: gate.step, step_guid: gate.step_guid, why: 'goto' }
  else if (skip) item.withdrawn = { kind: 'skip', event: skip.event, at: event.at, stage: skip.stage, step: skip.step, step_guid: skip.step_guid, why: 'goto' }
  Object.assign(item, { stage: target.stage, step: target.step, gates_done: false, pending_gate: null, pending_skip: null, redo: [], redo_head: null })
  // A step the goto passes over is not done, and the item page says why (D17).
  if (targetIndex > ownIndex) for (const guid of order.slice(ownIndex, targetIndex)) if (!item.passed_step_guids.includes(guid) && !item.skipped_step_guids.includes(guid)) item.not_done[guid] = 'passed over by goto'
  moveTo(state, item, event.at, { stage: target.stage, step: target.step, step_guid: event.to.step_guid })
}

/**
 * The own step a redo of the item counts on now (round 33, D16), by its key: the `for_step` of the
 * position it is at, while it redoes a step; undefined when it redoes none.
 */
export const redoForStepOf = (item: Pick<WorkItemState, 'positions'>): string | undefined => (item.positions ?? []).at(-1)?.for_step

/** Where the item was at `at`, by its positions (round 31); its first before its start. Undefined for an item with none. */
export function positionAt(item: Pick<WorkItemState, 'positions'>, at: string): ItemPosition | undefined {
  const positions = item.positions ?? []
  return positions.findLast((position) => position.at <= at) ?? positions[0]
}

/**
 * The key a step's working time and tokens are kept by (round 31): its GUID, or "stage.step" for a
 * step without one (the built-in 0.1). Null past the last step.
 */
export const stepKeyOf = (position: Pick<ItemPosition, 'stage' | 'step' | 'step_guid'>): string | null =>
  position.stage === null || position.step === null ? null : (position.step_guid ?? `${position.stage}.${position.step}`)

/**
 * The item's last step (round 31, Owner's Q10): the last step it was at. For a delivered item, the
 * step whose passing verdict or skip ended its route; for an abandoned one, the step it stopped at,
 * or its last passed or skipped step when it was abandoned past the last one. What came on no step,
 * past the route and after the delivery, counts on it. Null for an item that was never at a step.
 */
export function lastStepOf(item: Pick<WorkItemState, 'positions'>): string | null {
  // A redo position is not a step of the route (round 33, D9).
  const last = (item.positions ?? []).findLast((position) => position.stage !== null && !position.for_step)
  return last ? stepKeyOf(last) : null
}

/** The GUID of the step at these numbers in the item's version. */
function stepGuidOfItem(state: ProjectState, item: Pick<WorkItemState, 'workflow_version'>, stage: number, step: number): string | undefined {
  const workflow = findVersion(state, item.workflow_version)
  return workflow ? stepGuidAt(withBuiltInStep(workflow), stage, step) || undefined : undefined
}

/** The GUID of the step an event names: its own, or for an old event without one, by its numbers (D4). */
const stepGuidOf = (state: ProjectState, item: WorkItemState, event: { stage: number; step: number; step_guid?: string | null }) =>
  event.step_guid || stepGuidOfItem(state, item, event.stage, event.step)

/** Whether two positions name the same step: by GUID when both have one, else by numbers. */
const sameStep = (a: { stage: number | null; step: number | null; step_guid?: string | null }, b: { stage: number | null; step: number | null; step_guid?: string | null }) =>
  a.step_guid && b.step_guid ? a.step_guid === b.step_guid : a.stage === b.stage && a.step === b.step

const addOnce = (list: string[], guid: string) => {
  if (!list.includes(guid)) list.push(guid)
}

/** The fold keeps an event that changes nothing, and why (D4). */
function ignore(state: ProjectState, event: DrillmasterEvent, item: WorkItemState, why: string) {
  state.ignoredItemEvents.push({ event: event.id, at: event.at, type: event.type, work_item_id: item.work_item_id, why })
}

/**
 * Why an event was made on an older workflow version than the item has in the
 * fold, which withdraws it (D4): another machine handed in on the version before it knew of the
 * update. Undefined for an event of the item's version, and for one that names none.
 */
function madeOnOlderVersion(item: WorkItemState, event: DrillmasterEvent): string | undefined {
  if (!event.workflow_version) return undefined
  const made = toSemver(event.workflow_version)
  return made === item.workflow_version ? undefined : `made on workflow ${made}, but the work item is on ${item.workflow_version}`
}

/**
 * Why a verdict or a skip decision has no effect (D4): it was made on an older
 * version, or the hand-in or skip it decides no longer waits. Agent's own verdict follows its hand-in
 * at once and decides it unless that was withdrawn.
 */
function whyNoEffect(item: WorkItemState, event: Extract<DrillmasterEvent, { type: 'gate_verdict' | 'step_skip_decided' }>, pending: { event: string } | null): string | undefined {
  const old = madeOnOlderVersion(item, event)
  if (old) return old
  if (item.status !== 'active' && item.status !== 'delivered') return `the work item is ${item.status}`
  if (!event.submitted_event) return undefined
  if (pending?.event === event.submitted_event) return undefined
  if (event.by === 'agent' && !pending && item.withdrawn?.event !== event.submitted_event) return undefined
  return `${event.submitted_event} no longer waits for a decision`
}

/** Why a skip by its condition has no effect: its step is not the step the item is at (D4). */
function whyConditionSkipHasNoEffect(state: ProjectState, item: WorkItemState, event: Extract<DrillmasterEvent, { type: 'step_skip_decided' }>, guid: string | undefined): string | undefined {
  const old = madeOnOlderVersion(item, event)
  if (old) return old
  // A queued step whose `if` is false leaves the queue (D13): it has an effect while it is in the queue.
  if (event.redo) return whyNotQueued(item, guid)
  if (item.stage === null || item.step === null) return 'the work item is past its last step'
  const own = stepGuidOfItem(state, item, item.stage, item.step)
  return sameStep({ stage: item.stage, step: item.step, step_guid: own }, { stage: event.stage, step: event.step, step_guid: guid }) ? undefined : `${stepRef(withBuiltInStep(findVersion(state, item.workflow_version)!), event)} is not the step the work item is at`
}

/**
 * A move to a newer workflow version (D1 to D4): the fold places the item again
 * from the state it has, so every machine gets the same state from the same log. An update to a
 * version that is not newer, or that the log doesn't have, or of a closed item, changes nothing.
 */
function foldUpdate(state: ProjectState, item: WorkItemState, event: WorkItemUpdated) {
  const from = findVersion(state, item.workflow_version)
  const to = findVersion(state, toSemver(event.to_version))
  const why =
    item.status !== 'active'
      ? `the work item is ${item.status}`
      : !to
        ? `the log has no workflow ${event.to_version}`
        : !from
          ? `the log has no workflow ${item.workflow_version}`
          : compareVersions(to.version, item.workflow_version) <= 0
            ? `the work item is on workflow ${item.workflow_version} already`
            : undefined
  if (why) {
    ignore(state, event, item, why)
    return
  }
  const placed = placeItem(from!, to!, { ...item, redo: item.redo.map((entry) => entry.step_guid) })
  // The waiting hand-in or skip of the active step is withdrawn: not a rejection (D3).
  const gate = item.pending_gate
  const skip = item.pending_skip
  if (gate) item.withdrawn = { kind: 'gate', event: gate.event, at: event.at, stage: gate.stage, step: gate.step, step_guid: gate.step_guid, why: 'update' }
  else if (skip) item.withdrawn = { kind: 'skip', event: skip.event, at: event.at, stage: skip.stage, step: skip.step, step_guid: skip.step_guid, why: 'update' }
  Object.assign(item, {
    workflow_version: to!.version,
    stage: placed.stage,
    step: placed.step,
    gates_done: placed.done,
    pending_gate: null,
    pending_skip: null,
    passed_step_guids: placed.passed_step_guids,
    skipped_step_guids: placed.skipped_step_guids,
    condition_skipped_step_guids: placed.condition_skipped_step_guids,
    // A step the new version removed leaves the queue; a removed own step clears it (D13, Q16).
    redo: item.redo.filter((entry) => placed.redo.includes(entry.step_guid)),
  })
  if (!item.redo.some((entry) => entry.step_guid === item.redo_head)) item.redo_head = null
  // A step the new version adds before the item, or moves there, is not done, and the item page says why (D17).
  for (const step of placed.not_done_before) item.not_done[step.guid] = step.why === 'added' ? `added in ${to!.version}` : `moved before the item in ${to!.version}`
  setHead(state, item, event.id, event.at)
  moveTo(state, item, event.at, { stage: placed.stage, step: placed.step, ...(placed.step_guid ? { step_guid: placed.step_guid } : {}) })
}

export function firstPosition(workflow: WorkflowDocument): { stage: number | null; step: number | null } {
  const firstStage = workflow.stages.find((stage) => stage.steps.length > 0)
  return firstStage ? { stage: firstStage.n, step: 1 } : { stage: null, step: null }
}

const newSession = (sessionId: string): SessionState => ({ session_id: sessionId, work_item_id: null, left: null, registered_at: null, history: [], transcript_path: null })

/** The key of a transcript's read mark: its session and which transcript ("session" or "agent-<id>"). */
export const transcriptKey = (sessionId: string, transcript: string) => `${sessionId}|${transcript}`

const markOf = ({ from: _from, ...mark }: ReadMark & { from: number }): ReadMark => mark

/** The session goes on `workItemId` from `at` on: its traces and its replies' tokens go there (issue #69). */
function setSessionItem(session: SessionState, workItemId: string | null, at: string) {
  if (session.work_item_id !== workItemId || session.history.length === 0) session.history.push({ at, work_item_id: workItemId })
  session.work_item_id = workItemId
}

/** The work item session `sessionId` was on at `at`, by its history (issue #69); null when on none. */
export function sessionItemAt(state: ProjectState, sessionId: string, at: string): string | null {
  const history = state.sessions[sessionId]?.history ?? []
  return history.findLast((entry) => entry.at <= at)?.work_item_id ?? null
}

/**
 * Session `sessionId` takes up `item` (issue #54): it holds it and its traces go on it. The session
 * holding it before is taken over and moved off it, only while it is still on it; an item the
 * session held before is released, only while it still held it.
 */
function takeUp(state: ProjectState, item: WorkItemState, sessionId: string, at: string, inCall: boolean) {
  const session = (state.sessions[sessionId] ??= newSession(sessionId))
  item.taken_up_in_call = inCall
  if (item.held_by && item.held_by !== sessionId) moveOff(state, item, item.held_by, 'taken_over', at)
  for (const other of Object.values(state.workItems)) if (other !== item && other.held_by === sessionId) other.held_by = null
  if (item.status === 'active') item.held_by = sessionId
  setSessionItem(session, item.work_item_id, at)
  session.left = null
  if (!item.sessions.includes(sessionId)) item.sessions.push(sessionId)
}

/** A stop: the session holding the item no longer does, and its traces go on no item. */
function release(state: ProjectState, item: WorkItemState, how: 'stopped', at: string) {
  if (item.held_by) moveOff(state, item, item.held_by, how, at)
  item.held_by = null
}

function moveOff(state: ProjectState, item: WorkItemState, sessionId: string, how: 'stopped' | 'taken_over', at: string) {
  const session = state.sessions[sessionId]
  if (session?.work_item_id !== item.work_item_id) return
  setSessionItem(session, null, at)
  session.left = { work_item_id: item.work_item_id, how, at }
}

/** The open work item session `sessionId` holds (issue #54), if any. */
export const heldItemOf = (state: ProjectState, sessionId: string): WorkItemState | undefined =>
  Object.values(state.workItems).find((item) => item.held_by === sessionId && item.status === 'active')

export const findWorkItemByTokenHash = (state: ProjectState, tokenHash: string) =>
  Object.values(state.workItems).find((item) => item.token_hash === tokenHash)
/** Whether an event is at a step or stage: by the step's GUID when both have one (round 33, D18), else by numbers. */
const isAt = (event: { stage: number | null; step: number | null; step_guid?: string }, atStep?: { stage?: number; step?: number; step_guid?: string }) =>
  atStep?.step_guid && event.step_guid
    ? event.step_guid === atStep.step_guid
    : (atStep?.stage === undefined || event.stage === atStep.stage) && (atStep?.step === undefined || event.step === atStep.step)

export function workReportsOf(events: readonly DrillmasterEvent[], workItemId: string, atStep?: { stage?: number; step?: number; step_guid?: string }) {
  return events.filter(
    (event): event is Extract<DrillmasterEvent, { type: 'work_reported' | 'gate_submitted' }> =>
      (event.type === 'work_reported' || event.type === 'gate_submitted') && event.work_item_id === workItemId && isAt(event, atStep),
  )
}
export function workTracesOf(events: readonly DrillmasterEvent[], workItemId: string, atStep?: { stage?: number; step?: number; step_guid?: string }) {
  return events.filter((event): event is WorkTrace => event.type === 'work_trace' && event.work_item_id === workItemId && isAt(event, atStep))
}
export type WorkflowView =
  | {
      kind: 'overview'
      version: string
      objective: WorkflowDocument['objective']
      stages: { name: string; purpose: string; if?: string; steps: number }[]
      labels: WorkflowDocument['labels']
      tool_captures: WorkflowDocument['tool_captures']
      /** The project's own key format, when it has one (issue #39). */
      key_pattern?: string
    }
  | { kind: 'stage'; version: string; stage: { name: string; purpose: string; if?: string }; steps: StepView[] }
  | { kind: 'full'; workflow: WorkflowDocument }

export interface StepView {
  /** How a call names the step: `build "write tests"`. */
  step: string
  name: string
  instruction: string
  if?: string
  gate: string
  rules: { ref: string; rule: string; verified_by: string; notes?: string; kept?: string[] }[]
  report: string[]
  /** For those who write the workflow (round 39): notes, and the sentences Owner keeps. */
  notes?: string
  kept?: string[]
}

export interface WorkflowQuery {
  /** As a call names it: `build`, or `stage build`. */
  stage?: string
  full?: boolean
}

export const findVersion = (state: ProjectState, version: string) => state.versions.find((candidate) => candidate.version === version)

/** Where a label's name was read: the work item's own version, the latest, or the name stored when it was reported. */
type LabelNameSource = 'item' | 'latest' | 'stored'

function resolveLabelName(state: Pick<ProjectState, 'versions' | 'workflow'>, item: Pick<WorkItemState, 'workflow_version' | 'labels'> | undefined, guid: string, stored?: string): { name: string; source: LabelNameSource } {
  const own = item ? state.versions.find((version) => version.version === item.workflow_version)?.labels.find((label) => label.guid === guid) : undefined
  if (own) return { name: own.name, source: 'item' }
  const latest = state.workflow?.labels.find((label) => label.guid === guid)
  if (latest) return { name: latest.name, source: 'latest' }
  return { name: item?.labels[guid]?.name ?? stored ?? guid, source: 'stored' }
}

/**
 * A label's name as readers show it, followed by its GUID: in the work item's own version, else in
 * the latest, else the name stored when it was reported (`stored` for a label the item no longer holds).
 */
export const labelNameOf = (state: Pick<ProjectState, 'versions' | 'workflow'>, item: Pick<WorkItemState, 'workflow_version' | 'labels'> | undefined, guid: string, stored?: string) =>
  resolveLabelName(state, item, guid, stored).name

/**
 * A work item's labels by the names readers show, each GUID once. Two GUIDs that come to one name (a
 * label renamed in a newer version and its name given to another) stay apart: the item's own
 * version keeps the name, and the other says where its name was read.
 */
export function namedLabelsOf(state: Pick<ProjectState, 'versions' | 'workflow'>, item: Pick<WorkItemState, 'workflow_version' | 'labels'>): { guid: string; name: string; value: boolean }[] {
  const resolved = Object.entries(item.labels).map(([guid, label]) => ({ guid, value: label.value, ...resolveLabelName(state, item, guid) }))
  const shownNames = new Map<string, string>()
  for (const source of ['item', 'latest', 'stored'] as const) {
    for (const label of resolved.filter((candidate) => candidate.source === source)) {
      const where = source === 'latest' ? `in workflow ${state.workflow!.version}` : 'as reported'
      const taken = new Set(shownNames.values())
      let name = taken.has(label.name) ? `${label.name} (${where})` : label.name
      for (let n = 2; taken.has(name); n++) name = `${label.name} (${where}, ${n})`
      shownNames.set(label.guid, name)
    }
  }
  return resolved.map((label) => ({ guid: label.guid, name: shownNames.get(label.guid)!, value: label.value }))
}

export class WorkflowQueryError extends Error {}

/** What a step or a rule holds for those who write the workflow (round 39): its notes, and the sentences Owner keeps. */
export const forWritersOf = ({ notes, kept }: { notes?: string; kept?: string[] }) => ({ ...(notes ? { notes } : {}), ...(kept ? { kept } : {}) })

/** The rules of a step, with what each holds for those who write the workflow: never for the step's work or its gate. */
export function rulesForWriters(workflow: WorkflowDocument, step: WorkflowDocument['stages'][number]['steps'][number]) {
  const rules = new Map(workflow.policies.flatMap((policy) => policy.rules.map((rule) => [rule.guid, rule] as const)))
  return rulesOfStep(workflow, step).map((rule) => ({ ...rule, ...forWritersOf(rules.get(rule.guid)!) }))
}

/** A workflow as workflow_get gives it; workflowAt finds the one a call names. */
export function viewWorkflow(stored: WorkflowDocument, query: WorkflowQuery): WorkflowView {
  const workflow = readable(stored)
  if (query.full) return { kind: 'full', workflow }
  if (query.stage !== undefined) {
    if (!workflow.stages.length) throw new WorkflowQueryError(`Workflow version ${workflow.version} has no work stages yet.`)
    const { guid } = resolveRef(workflow, query.stage, { impliedKind: 'stage' })
    const stage = workflow.stages.find((candidate) => candidate.guid === guid)!
    return {
      kind: 'stage',
      version: workflow.version,
      stage: { name: stage.name, purpose: stage.purpose, ...(stage.if ? { if: stage.if } : {}) },
      steps: stage.steps.map((step) => ({
        step: stepName(workflow, stage.n, step.n),
        name: step.name,
        instruction: step.instruction,
        ...(step.if ? { if: step.if } : {}),
        gate: step.gate,
        rules: rulesForWriters(workflow, step).map(({ guid: _guid, policy: _policy, name: _name, ...rule }) => rule),
        report: step.report,
        ...forWritersOf(step),
      })),
    }
  }
  return {
    kind: 'overview',
    version: workflow.version,
    objective: workflow.objective,
    stages: workflow.stages.map((stage) => ({ name: stage.name, purpose: stage.purpose, ...(stage.if ? { if: stage.if } : {}), steps: stage.steps.length })),
    // Where a label came from (an input before 0.15) is left out, as workflowForReading leaves it out.
    labels: workflow.labels.map(({ from_input: _origin, ...label }) => label),
    tool_captures: workflow.tool_captures,
    ...(workflow.key_pattern !== undefined ? { key_pattern: workflow.key_pattern } : {}),
  }
}
