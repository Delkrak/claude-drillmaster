import type { AskedEdit, GateType, HandInError, NewEvent } from './events.js'
import { namesInKey, readable, refOfGuid, resolveRef, rulesOfStep, stepGuidAt, stepName } from './refs.js'
import type { WordsWindow } from './ownerWords.js'
import { handInName, handInVersion, ownerKeepsNow } from './stage.js'
import { openErrors, questionKeyOf, standingRefusal, type ProjectState, type WorkItemState } from './state.js'
import { atStep, decideSkip, forStepField, DELIVER_LINE, describeMove, moveOn, nextPosition, queueOf, redoHeadOf, redoneSince, redoStepsOf, Refused, resumeLine, stepAt, whereItemIs, workflowOfWorkItem, type PlannedGoto, type PlannedRedo, type PostMortemArgs } from './work.js'
import type { WorkflowDocument } from './workflow.js'

const MAX_HEADER_LENGTH = 12
const MAX_QUOTED_ANSWER_LENGTH = 300

export interface QuestionOption {
  label: string
  description: string
}

/**
 * Something that waits for Owner's decision, as information: Agent asks Owner in its own words, and
 * Drillmaster reads Owner's answer. `decides_on` is what Owner decides on.
 */
export type OwnerQuestion = {
  question: string
  header: string
  decides_on: string
} & (
  /**
   * `redo`: the gate of a step of the redo queue (round 33, D10), whose window opens at `opens_at`.
   * `earlier_steps`: the steps a rejection can ask to redo (D11), by name.
   */
  | { kind: 'owner_gate'; work_item_id: string; stage: number; step: number; step_guid: string | null; redo?: true; opens_at?: string; earlier_steps?: string[] }
  /** Whether Owner allows a redo with a higher gate than its steps have (D8): read only when Agent calls work_item_redo. */
  | { kind: 'redo_gate'; work_item_id: string; step_guids: string[]; gate: GateType; since: string; redo: PlannedRedo['event'] }
  /** Whether Owner said to take a step a gate queued out of the redo queue (D13): read when Agent skips it. */
  | { kind: 'redo_remove'; work_item_id: string; step_guid: string; queued_by: string; stage: number; step: number; why: string }
  | { kind: 'staged_change'; hand_in: number }
  | { kind: 'staged_drop'; edit: string }
  /** Whether Owner overrules an error of the refused hand-in that stands (round 39, D13): read first in every workflow_stage call. */
  | { kind: 'staged_overrule'; refusal: string; error: number }
  /**
   * Whether Owner said to abandon the work item (issue #44): read only when Agent calls
   * work_item_abandon, since the item's last move. It carries the call's checked reason and post
   * mortem, which are stored when Owner's words accept it.
   */
  | { kind: 'item_abandon'; work_item_id: string; last_move: string; why: string; post_mortem: PostMortemArgs }
  /**
   * Whether Owner allows the work item to go to another step (round 33, D15): read only when Agent calls
   * work_item_goto, since the item reached its own step or its last goto (`since`). It carries the
   * planned goto, stored when Owner's words accept it.
   */
  | { kind: 'item_goto'; work_item_id: string; target_guid: string; since: string; goto: PlannedGoto['event'] }
  | { kind: 'staged_edit'; edit: string; staging: StagedEdit; on_version: string }
  | { kind: 'step_skip'; work_item_id: string; stage: number; step: number; step_guid: string | null; step_ref: string; step_name: string; stage_name: string; name_is_shared: boolean }
)

/** One edit of the staged change, as Agent asks for it: a change added, amended or taken out. */
export type StagedEdit =
  | { action: 'add'; change: string; purpose: string; ops: unknown[] }
  | { action: 'amend'; n: number; change?: string; purpose?: string; ops?: unknown[] }
  | { action: 'remove'; n: number }

/**
 * The edit a workflow_stage call asks for. A patch of one change (`{action: "patch", n, patch}`) is
 * stored as an amend was before 0.15, its fields at the top level (issue #39), so its key and its
 * events read as they always did.
 */
export function stagedEditOf(call: Record<string, unknown>): StagedEdit {
  if (call.action !== 'patch') return call as StagedEdit
  return { action: 'amend', n: call.n, ...(call.patch as object) } as StagedEdit
}

/** The call Agent makes for an edit: an amend stored is a patch made (issue #39). */
export function callOfEdit(edit: AskedEdit) {
  const { action, n, ...fields } = edit
  if (action === 'amend') return { edit: 'patch' as const, n, patch: fields }
  return { edit: action, ...(n !== undefined ? { n } : {}), ...fields }
}

/** A short, stable name for an edit, so Owner's words are read once for each edit and not for another. */
export function stagedEditKey(edit: StagedEdit) {
  let hash = 0x811c9dc5
  for (const char of JSON.stringify(edit)) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0
  return `${edit.action}${'n' in edit ? `-${edit.n}` : ''}-${hash.toString(16).padStart(8, '0')}`
}

/** An edit whose operations are longer than this is refused, asking Agent to split it: the reader sees them whole. */
export const MAX_EDIT_OPS_LENGTH = 10_000

/** What an edit does to the staged change, in words Agent can ask Owner with. */
export function stagedEditWords(state: ProjectState, edit: StagedEdit) {
  const named = 'n' in edit ? state.staged?.changes[edit.n - 1]?.change : undefined
  if (edit.action === 'add') return `change the Drillmaster workflow: ${edit.change}`
  if (edit.action === 'remove') return `take the staged change "${named ?? `number ${edit.n}`}" out again`
  // An amend names everything it changes, so a yes to it is a yes to all of it.
  const parts = [
    ...(edit.change !== undefined && edit.change !== named ? [`its line to "${edit.change}"`] : []),
    ...(edit.purpose !== undefined ? [`its purpose to "${edit.purpose}"`] : []),
    ...(edit.ops !== undefined ? [`its workflow operations, to the ones below`] : []),
  ]
  return `change the staged change "${named ?? `number ${edit.n}`}": ${parts.join(', ') || 'nothing'}`
}

/** The edit in one line, without the texts a patch gives: for the answers to Agent, who wrote them (round 38). */
export function stagedEditSummary(state: ProjectState, edit: StagedEdit) {
  if (edit.action !== 'amend') return stagedEditWords(state, edit)
  const parts = [edit.change !== undefined ? 'its line' : '', edit.purpose !== undefined ? 'its purpose' : '', edit.ops !== undefined ? 'its workflow operations' : ''].filter(Boolean)
  return `change ${parts.join(' and ')} in the staged change "${state.staged?.changes[edit.n - 1]?.change ?? `number ${edit.n}`}"`
}

/** Whether Owner asked for this edit of the staged change, or said yes to it: read when Agent stages it. */
export function stagedEditQuestion(state: ProjectState, edit: StagedEdit): OwnerQuestion | undefined {
  if (!state.workflow) return undefined
  const words = stagedEditWords(state, edit)
  const ops = 'ops' in edit && edit.ops ? JSON.stringify(edit.ops) : ''
  return {
    kind: 'staged_edit',
    edit: stagedEditKey(edit),
    staging: edit,
    on_version: state.staged?.base_version ?? state.workflow.version,
    question: `Did Owner ask to ${words}, or say yes when Agent asked whether to? Accepted only when Owner's own words ask for, or agree to, this change to the workflow itself: its stages, steps, gates, policies, rules or labels. Words about staging, adding or committing files or code (git) are not about the workflow: leave it undecided. Owner need not say "Drillmaster": "change the workflow" counts. Rejected only when Owner said no to this edit; when Owner just did not ask for it, leave it undecided and say so.`,
    header: 'Stage it',
    decides_on: [
      `## The edit: ${words}`,
      ...('purpose' in edit && edit.purpose ? ['', `Its purpose: ${edit.purpose}`] : []),
      ...(ops ? ['', '## Its workflow operations, whole', ops] : []),
    ].join('\n'),
  }
}

const header = (text: string) => text.slice(0, MAX_HEADER_LENGTH)

const bulletsOr = (lines: readonly string[], none: string) => (lines.length ? lines.map((line) => `- ${line}`) : [`- ${none}`])

/** What Owner approves at an Owner gate: Agent's report, the assumptions on the work item, and the rules. */
function ownerGatePreview(workflow: WorkflowDocument, item: WorkItemState, stage: number, stepNumber: number, report: string) {
  const step = stepAt(workflow, stage, stepNumber)
  const rules = (step ? rulesOfStep(workflow, step) : []).map((rule) => `${rule.ref}: ${rule.rule} (verified by ${rule.verified_by})`)
  return [
    `## ${item.issue}: step ${stepName(workflow, stage, stepNumber)}`,
    ...(item.description ? ['', item.description] : []),
    '',
    '## What Agent reports',
    report.trim() || 'Nothing.',
    '',
    '## Assumptions Agent made',
    ...bulletsOr(item.assumptions.map((assumption) => assumption.text), 'none'),
    '',
    '## The rules it must meet',
    ...bulletsOr(rules, 'none: judge it by what you want'),
  ].join('\n')
}

function ownerGateQuestion(state: ProjectState, item: WorkItemState): OwnerQuestion | undefined {
  const gate = item.pending_gate
  if (gate?.gate !== 'owner') return undefined
  const workflow = workflowOfWorkItem(state, item)
  // A redone step's window opens where it was queued or became the head, not at the first trace (D10).
  const head = gate.redo ? redoHeadOf(workflow, item) : undefined
  const opensAt = head && head.guid === gate.step_guid ? head.entry.opened : undefined
  const earlier = workflow.stages.flatMap((stage) => stage.steps.filter((candidate) => stage.n < gate.stage || (stage.n === gate.stage && candidate.n < gate.step)).map((candidate) => stepName(workflow, stage.n, candidate.n)))
  const redone = redoneSince(item, gate.step_guid).map((guid) => queueName(workflow, guid))
  return {
    kind: 'owner_gate',
    work_item_id: item.work_item_id,
    stage: gate.stage,
    step: gate.step,
    step_guid: gate.step_guid,
    ...(gate.redo ? { redo: true as const } : {}),
    ...(opensAt ? { opens_at: opensAt } : {}),
    ...(earlier.length ? { earlier_steps: earlier } : {}),
    question: `Owner gate of ${item.work_item_id} (${item.issue}), step ${stepName(workflow, gate.stage, gate.step)}${gate.redo ? ', done again in a redo' : ''}: is this what Owner wants?${earlier.length ? ' A rejection can name earlier steps to do again.' : ''}`,
    header: 'Owner gate',
    decides_on: [ownerGatePreview(workflow, item, gate.stage, gate.step, gate.text), '', '## Steps redone since the work item got to this step', ...bulletsOr(redone, 'none')].join('\n'),
  }
}

/** A step by its GUID as texts name it: `build "write tests"`. */
const queueName = (workflow: WorkflowDocument, guid: string) => refOfGuid(workflow, guid)?.name ?? guid

/** Whether Owner allows a redo with a gate higher than its steps have (D8), read since the item's last move. */
export function redoGateQuestion(state: ProjectState, args: { work_item_id: string; since: string; redo: PlannedRedo['event'] }): OwnerQuestion | undefined {
  const item = state.workItems[args.work_item_id]
  if (!item || item.status !== 'active' || !args.redo.gate) return undefined
  const steps = args.redo.steps.map((step) => stepName(workflowOfWorkItem(state, item), step.stage, step.step))
  const gateWords = { self: 'a self gate', drillmaster: 'a Drillmaster gate', owner: 'an Owner gate' }[args.redo.gate]
  return {
    kind: 'redo_gate',
    work_item_id: item.work_item_id,
    step_guids: args.redo.steps.map((step) => step.step_guid),
    gate: args.redo.gate,
    since: args.since,
    redo: args.redo,
    question: `Did Owner ask that work item ${item.issue} (${item.work_item_id}) redoes step ${steps.join(', ')} with ${gateWords}, a stricter gate than the workflow gives? Accepted only when Owner asked for, or agreed to, that stricter gate for the redo; a redo without it is not this question.`,
    header: 'Redo gate',
    decides_on: [`Work item ${item.work_item_id}${item.key ? ` ${item.key}` : ''}, ${whereItemIs(state, item)}.`, '', `Redo of ${steps.join(', ')}, judged by ${gateWords}.`, '', "Agent's reason:", args.redo.why].join('\n'),
  }
}

/** Whether Owner said to take a step a gate put in the redo queue out of it (D13), read since it was queued. */
export function redoRemoveQuestion(state: ProjectState, args: { work_item_id: string; step_guid: string; why: string }): OwnerQuestion | undefined {
  const item = state.workItems[args.work_item_id]
  if (!item || item.status !== 'active') return undefined
  const workflow = workflowOfWorkItem(state, item)
  const queued = queueOf(workflow, item).find((candidate) => candidate.guid === args.step_guid)
  if (!queued || queued.entry.by === 'agent') return undefined
  const name = stepName(workflow, queued.stage, queued.step)
  const who = queued.entry.by === 'owner' ? "Owner's gate" : "Drillmaster's gate"
  return {
    kind: 'redo_remove',
    work_item_id: item.work_item_id,
    step_guid: queued.guid,
    queued_by: queued.entry.event,
    stage: queued.stage,
    step: queued.step,
    why: args.why,
    question: `${who} asked work item ${item.issue} (${item.work_item_id}) to redo step ${name}. Did Owner say since then that the step need not be done again? Accepted only when Owner said to leave out the redo of that step.`,
    header: 'Redo out',
    decides_on: [`Work item ${item.work_item_id}${item.key ? ` ${item.key}` : ''}: take step ${name} out of the redo queue?`, '', `Why the gate asked for it: ${queued.entry.why}`, '', "Agent's reason to take it out:", args.why].join('\n'),
  }
}

const MAX_QUOTED_JUSTIFICATION_LENGTH = 200

function stepSkipQuestion(state: ProjectState, item: WorkItemState): OwnerQuestion | undefined {
  const skip = item.pending_skip
  if (skip?.decided_by !== 'owner') return undefined
  const workflow = workflowOfWorkItem(state, item)
  const step = stepAt(readable(workflow), skip.stage, skip.step)
  const name = stepName(workflow, skip.stage, skip.step)
  const decidesOn = [
    `## ${item.issue}: skip step ${name}?`,
    '',
    '## Why Agent wants to skip it',
    skip.why,
    '',
    '## What the step asks for',
    step?.instruction || 'No instruction.',
  ].join('\n')
  return {
    kind: 'step_skip',
    work_item_id: item.work_item_id,
    stage: skip.stage,
    step: skip.step,
    step_guid: skip.step_guid,
    step_ref: name,
    step_name: step?.name ?? '',
    stage_name: workflow.stages.find((stage) => stage.n === skip.stage)?.name ?? '',
    name_is_shared: workflow.stages.flatMap((stage) => stage.steps).filter((candidate) => candidate.name.toLowerCase() === step?.name.toLowerCase()).length > 1,
    question: `Skip step ${name} of ${item.work_item_id} (${item.issue})? Agent says: ${quote(skip.why, MAX_QUOTED_JUSTIFICATION_LENGTH)}`,
    header: 'Skip step',
    decides_on: decidesOn,
  }
}

/**
 * The staged change's latest hand-in, while Owner has not decided it: Owner approves it by naming the
 * workflow version it makes, or its number (issue #64).
 */
function stagedChangeQuestion(state: ProjectState): OwnerQuestion | undefined {
  // Handed in again with nothing changed, and refused: there is nothing to approve (round 39, D9).
  if (openErrors(state).length) return undefined
  const handIn = state.staged?.hand_in
  if (!state.staged || !handIn || handIn.decided) return undefined
  const version = handInVersion(state)
  const names = version ? `workflow ${version} or hand-in ${handIn.n}` : `hand-in ${handIn.n}`
  return {
    kind: 'staged_change',
    hand_in: handIn.n,
    question: `Hand-in ${handIn.n} of the staged change${version ? `, which makes workflow ${version}` : ''}: ${state.staged.changes.length} change${state.staged.changes.length === 1 ? '' : 's'} to the workflow, applied together as one version. Does Owner approve ${handInName(state)}? Owner's yes counts only when it names ${names}; a no or a change request sends it back.`,
    header: version ? `Workflow ${version}` : `Hand-in ${handIn.n}`,
    decides_on: stagedPreview(state.staged, handIn, version, ownerKeepsNow(state)),
  }
}

/** Whether Owner said to drop the staged change: read only when Agent calls drop. */
export function stagedDropQuestion(state: ProjectState): OwnerQuestion | undefined {
  if (!state.staged) return undefined
  return {
    kind: 'staged_drop',
    edit: state.staged.last_edit.event,
    question: `Did Owner say to drop the staged change, all ${state.staged.changes.length} of its changes, throwing it away? Accepted only when Owner said to drop or discard the staged change itself; a no, or a change to one of its changes, is rejected.`,
    header: 'Drop',
    decides_on: stagedPreview(state.staged, null),
  }
}

/** One question for each error of a refused hand-in that Owner has not overruled (round 39, D13). */
export function overruleQuestions(state: ProjectState): OwnerQuestion[] {
  const refusal = standingRefusal(state)
  if (!refusal) return []
  return openErrors(state).map((error) => ({
    kind: 'staged_overrule' as const,
    refusal: refusal.event,
    error: error.n,
    question: `Did Owner overrule error ${error.n} of Drillmaster's review, so this sentence stays as it is? Accepted when Owner said that the sentence stays, is no error, or is overruled ("overrule all" counts for each error). A bare yes counts only as the answer to Agent's question whether to keep this sentence. A wish to fix or change the sentence is rejected. Never weigh whether Owner is right.`,
    header: `Error ${error.n}`,
    decides_on: [`Error ${error.n} of ${refusal.errors.length}, ${errorName(error)}, in ${error.at}: "${error.text}"`, `Why: ${error.why}`, ...(error.fix ? [`Drillmaster's fix: ${error.fix}`] : [])].join('\n'),
  }))
}

/** What an error is, in Owner's words (round 39, Q10). */
export const errorName = (error: Pick<HandInError, 'kind'>) => (error.kind === 'step' ? 'policy in process' : 'process in policy')

/**
 * Whether Owner said to abandon the work item (issue #44): read only when Agent calls
 * work_item_abandon, and only while the item is open, so a delivery that lands meanwhile wins. The
 * question asks only whether Owner said it: Drillmaster can't dispute an abandon Owner approved,
 * so Agent's reason is shown to say which work it is, never to be weighed.
 */
export function itemAbandonQuestion(state: ProjectState, args: { work_item_id: string; last_move: string; why: string; post_mortem: PostMortemArgs }): OwnerQuestion | undefined {
  const item = state.workItems[args.work_item_id]
  if (!item || item.status !== 'active') return undefined
  const names = [item.key, item.work_item_id, item.title ? `"${item.title}"` : undefined].filter(Boolean).join(', ')
  return {
    kind: 'item_abandon',
    ...args,
    question: [
      `Did Owner say to abandon work item ${item.issue} (${item.work_item_id}), so it ends early without being delivered?`,
      'Accepted when Owner said to abandon, drop, close out or stop that work item, whatever Agent\'s reason says; a no, a pause, or a change to the work is rejected.',
      "Don't weigh Agent's reason or whether abandoning is wise: it is Owner's call, and the reason is shown only so you know which work this is.",
      `A line said in a session on this work item may mean it without naming it ("drop it"). A line said in any other session counts only when it shows it means this item: it names it (${names}), or it answers Agent's question just before it that named the item. A "drop it" that shows no item may be about another item or the staged change.`,
    ].join(' '),
    header: 'Abandon',
    decides_on: [`Work item ${item.work_item_id}${item.key ? ` ${item.key}` : ''}${item.title ? ` "${item.title}"` : ''}, ${whereItemIs(state, item)}.`, '', "Agent's reason:", args.why].join('\n'),
  }
}

/**
 * Whether Owner allows the work item to go to another step (round 33, D15), by the normal approval
 * process, as an abandon: read only when Agent calls work_item_goto, since the item reached its own
 * step or its last goto. Agent's reason is shown to say which goto it is.
 */
export function itemGotoQuestion(state: ProjectState, args: { work_item_id: string; since: string; goto: PlannedGoto['event'] }): OwnerQuestion | undefined {
  const item = state.workItems[args.work_item_id]
  if (!item || item.status !== 'active') return undefined
  const workflow = workflowOfWorkItem(state, item)
  const { goto } = args
  const target = stepName(workflow, goto.to.stage, goto.to.step)
  const names = [item.key, item.work_item_id, item.title ? `"${item.title}"` : undefined].filter(Boolean).join(', ')
  const list = (steps: readonly { stage: number; step: number }[]) => steps.map((step) => stepName(workflow, step.stage, step.step))
  return {
    kind: 'item_goto',
    work_item_id: item.work_item_id,
    target_guid: goto.to.step_guid,
    since: args.since,
    goto,
    question: [
      `Did Owner say that work item ${item.issue} (${item.work_item_id}) goes ${goto.direction} to step ${target}?`,
      `Accepted only when Owner asked for, or agreed to, the work item going to that step (step ${target}); a different step, a no, or a redo of some steps is not this question.`,
      `A line said in a session on this work item may mean it without naming it ("go back to that step"). A line said in any other session counts only when it shows it means this item: it names it (${names}), or it answers Agent's question just before it that named the item.`,
    ].join(' '),
    header: 'Goto',
    decides_on: [
      `Work item ${item.work_item_id}${item.key ? ` ${item.key}` : ''}, ${whereItemIs(state, item)}: go ${goto.direction} to step ${target}.`,
      ...(goto.again.length ? ['', 'Steps it does again, with their gates:', ...bulletsOr(list(goto.again), 'none')] : []),
      ...(goto.passed_over.length ? ['', 'Steps it passes over, not done:', ...bulletsOr(list(goto.passed_over), 'none')] : []),
      ...(goto.cleared_queue.length ? ['', 'Steps it takes out of the redo queue:', ...bulletsOr(list(goto.cleared_queue), 'none')] : []),
      '',
      "Agent's reason:",
      goto.why,
    ].join('\n'),
  }
}

/** What Owner approves in a hand-in: each change, Owner's note, and Drillmaster's review. */
export function stagedPreview(staged: NonNullable<ProjectState['staged']>, handIn: NonNullable<NonNullable<ProjectState['staged']>['hand_in']> | null, version?: string, keeps: readonly { at: string; sentence: string }[] = []) {
  return [
    `## The changes (${staged.changes.length})${version ? `, making workflow ${version}` : ''}`,
    ...staged.changes.map((change, index) => `${index + 1}. ${change.change}: ${change.purpose || 'no purpose given'}`),
    ...(staged.note ? ['', '## Your note', staged.note] : []),
    // Owner sees the redo advice before Owner approves (round 33, D7).
    ...(staged.advice ? ['', '## Redo advice for open work items', staged.advice] : []),
    // What Owner overruled is part of what Owner approves (round 39, D12).
    ...(keeps.length ? ['', '## Owner keeps', ...keeps.map(({ at, sentence }) => `- ${at}: "${sentence}"`)] : []),
    ...(handIn ? ['', "## Drillmaster's review", handIn.review || 'Nothing to add.'] : []),
  ].join('\n')
}

export function pendingOwnerQuestions(state: ProjectState): OwnerQuestion[] {
  const items = Object.values(state.workItems)
  return [
    ...items.flatMap((item) => ownerGateQuestion(state, item) ?? []),
    ...items.flatMap((item) => stepSkipQuestion(state, item) ?? []),
    ...[stagedChangeQuestion(state)].filter((question) => question !== undefined),
    ...[stageAskQuestion(state)].filter((question) => question !== undefined),
  ]
}

/** Agent's question that waits for Owner: the edit Agent wanted to stage, which Owner's yes stages. */
function stageAskQuestion(state: ProjectState): OwnerQuestion | undefined {
  const ask = state.stageAsk
  if (!ask) return undefined
  const question = stagedEditQuestion(state, ask.staging as StagedEdit)
  return question?.kind === 'staged_edit' ? { ...question, on_version: ask.on_version, header: 'Agent asks to stage' } : undefined
}

const quote = (text: string, maxLength = MAX_QUOTED_ANSWER_LENGTH) => (text.length > maxLength ? `${text.slice(0, maxLength)}...` : text)

/** Owner's decision that Drillmaster's judge read in Owner's own words: an acceptance or a rejection. */
export interface ChatDecision {
  decision: 'accepted' | 'rejected'
  /** The event of Owner's words. */
  owner_words: string
  /** Owner's words, short. */
  quote: string
  /** For a staged edit: where the quote starts in Owner's line, and Owner's lines read for it, which it uses up. */
  quote_at?: number
  words_used?: string[]
  /** For a staged edit: the number by which Owner's line named the change (round 37). */
  quote_number?: number
  /** For an Owner gate that Owner rejected: the earlier steps Owner named to do again (round 33, D11). */
  redo?: string[]
}

export interface AnswerOutcome {
  events: NewEvent[]
  lines: string[]
}

const decidedVia = (chat: ChatDecision) => ({ via: 'chat' as const, owner_words: chat.owner_words })
const chatWhy = (chat: ChatDecision) => `Owner ${chat.decision} in chat: "${quote(chat.quote)}"`
const inChat = (chat: ChatDecision) => ` in chat ("${quote(chat.quote)}")`

/**
 * Decides a question by a decision Drillmaster's judge read in Owner's own words: an acceptance
 * approves; a rejection sends a gate back, refuses a
 * skip, or declines a plan.
 */
export function decideOwnerQuestion(state: ProjectState, question: OwnerQuestion, chat: ChatDecision): AnswerOutcome {
  const accepted = chat.decision === 'accepted'
  switch (question.kind) {
    case 'owner_gate': {
      const item = state.workItems[question.work_item_id]!
      const workflow = workflowOfWorkItem(state, item)
      const redo = item.pending_gate?.redo === true
      // A redone step moves nothing (D10): the item stays on its own step.
      const passed = redo ? { next: { stage: item.stage, step: item.step }, done: item.gates_done } : accepted ? nextPosition(workflow, question.stage, question.step) : { next: { stage: question.stage, step: question.step }, done: false }
      const moved = accepted && !redo ? moveOn(state, item, workflow, passed, { doneNow: [stepGuidAt(workflow, question.stage, question.step)!] }) : undefined
      const step = stepAt(workflow, question.stage, question.step)
      const rules = step ? rulesOfStep(workflow, step).map((rule) => rule.guid) : []
      const stepLabel = `step ${stepName(workflow, question.stage, question.step)}`
      // Owner's rejection that names earlier steps is a gate redo (D11), with D8's rules.
      const redoSteps = !accepted && chat.redo?.length ? redoOfOwner(workflow, item, chat.redo, question) : undefined
      if (redo || redoSteps?.steps.length) {
        const queued = redoSteps?.steps.map((step) => stepName(workflow, step.stage, step.step)) ?? []
        return {
          events: [
            {
              type: 'gate_verdict',
              work_item_id: question.work_item_id,
              ...atStep(workflow, question.stage, question.step),
              accepted,
              by: 'owner',
              ...decidedVia(chat),
              why: chatWhy(chat),
              rule: rules.length ? rules.join(', ') : null,
              ...passed,
              ...(item.pending_gate ? { submitted_event: item.pending_gate.event } : {}),
              ...(redo ? { redo: true as const, ...forStepField(item) } : {}),
              ...(redoSteps?.steps.length ? { redo_steps: redoSteps.steps } : {}),
            },
          ],
          lines: [
            accepted
              ? `Owner approved the Owner gate of the redo of ${stepLabel}${inChat(chat)}. work_item_status shows what comes next.`
              : `Owner rejected the Owner gate of ${redo ? 'the redo of ' : ''}${stepLabel} in chat: "${quote(chat.quote)}".${queued.length ? ` Owner asks to redo step ${queued.join(', ')}: they are in the redo queue now, and then ${stepLabel} is handed in again.` : ' Do what Owner asks, and hand the gate in again.'}`,
          ],
        }
      }
      return {
        events: [
          {
            type: 'gate_verdict',
            work_item_id: question.work_item_id,
            ...atStep(workflow, question.stage, question.step),
            accepted,
            by: 'owner',
            ...decidedVia(chat),
            why: chatWhy(chat),
            rule: rules.length ? rules.join(', ') : null,
            ...passed,
            ...(item.pending_gate ? { submitted_event: item.pending_gate.event } : {}),
          },
          ...(moved?.events ?? []),
        ],
        lines: [
          moved
            ? `Owner approved the Owner gate of ${stepLabel}${inChat(chat)}. ${nextLine(workflow, describeMove(workflow, moved), item)}`
            : `Owner rejected the Owner gate of ${stepLabel} in chat: "${quote(chat.quote)}". Do what Owner asks, and hand the gate in again.`,
        ],
      }
    }
    case 'redo_gate': {
      if (!accepted) return { events: [], lines: [] }
      const workflow = workflowOfWorkItem(state, state.workItems[question.work_item_id]!)
      const steps = question.redo.steps.map((step) => stepName(workflow, step.stage, step.step)).join(', ')
      return {
        events: [{ ...question.redo, owner_words: chat.owner_words, quote: chat.quote }],
        lines: [`Owner allowed the redo of step ${steps} with a ${question.gate} gate${inChat(chat)}. It is in the redo queue.`],
      }
    }
    case 'redo_remove': {
      if (!accepted) return { events: [], lines: [] }
      const item = state.workItems[question.work_item_id]!
      const workflow = workflowOfWorkItem(state, item)
      return {
        events: [{ type: 'step_skip_decided', work_item_id: item.work_item_id, ...atStep(workflow, question.stage, question.step), accepted: true, by: 'owner', ...decidedVia(chat), why: chatWhy(chat), next: { stage: item.stage, step: item.step }, done: item.gates_done, redo: true }],
        lines: [`Owner took step ${stepName(workflow, question.stage, question.step)} out of the redo queue${inChat(chat)}.`],
      }
    }
    case 'staged_change':
      return {
        events: [{ type: 'stage_decided', base: state.latestStagingEvent, hand_in: question.hand_in, approved: accepted, by: 'owner', via: 'chat', quote: chat.quote, owner_words: chat.owner_words }],
        lines: [
          accepted
            ? `Owner approved ${handInName(state)}${inChat(chat)}. Apply it: workflow_stage({action: "apply"}).`
            : `Owner sent ${handInName(state)} back in chat: "${quote(chat.quote)}". Talk it through with Owner: stage what Owner asks (/drillmaster:stage-workflow-change), then run /drillmaster:commit-workflow-changes again.`,
        ],
      }
    case 'item_abandon': {
      if (!accepted) return { events: [], lines: [] }
      const item = state.workItems[question.work_item_id]!
      return {
        events: [
          { type: 'work_item_abandoned', work_item_id: item.work_item_id, why: question.why, quote: chat.quote, owner_words: chat.owner_words, stage: item.stage, step: item.step },
          { type: 'post_mortem_written', work_item_id: item.work_item_id, author: 'agent', ...question.post_mortem },
        ],
        lines: [`Owner had work item ${item.issue} abandoned${inChat(chat)}. It is closed, with your post mortem.`],
      }
    }
    case 'item_goto': {
      if (!accepted) return { events: [], lines: [] }
      const item = state.workItems[question.work_item_id]!
      const to = stepName(workflowOfWorkItem(state, item), question.goto.to.stage, question.goto.to.step)
      return {
        events: [{ ...question.goto, quote: chat.quote, owner_words: chat.owner_words }],
        lines: [`Owner had work item ${item.issue} go ${question.goto.direction} to step ${to}${inChat(chat)}.`],
      }
    }
    case 'staged_overrule': {
      const error = standingRefusal(state)?.errors.find((candidate) => candidate.n === question.error)
      if (!error) return { events: [], lines: [] }
      if (!accepted) return { events: [], lines: [`Owner did not overrule error ${error.n}, in ${error.at}: "${quote(chat.quote)}".`] }
      return {
        events: [{ type: 'stage_overruled', refusal: question.refusal, error: error.n, began: state.staged!.began, part_guid: error.part_guid, part: error.at, text: error.text, sentences: error.sentences, quote: chat.quote, owner_words: chat.owner_words }],
        lines: [`Owner keeps "${error.text}" in ${error.at}${inChat(chat)}.`],
      }
    }
    case 'staged_drop':
      return accepted
        ? { events: [{ type: 'stage_dropped', base: state.latestStagingEvent, quote: chat.quote, owner_words: chat.owner_words }], lines: [`Owner had the staged change dropped${inChat(chat)}. Nothing is staged now.`] }
        : { events: [], lines: [] }
    case 'staged_edit': {
      const { action, ...edit } = question.staging
      return accepted
        ? {
            events: [
              {
                type: 'change_staged',
                base: state.latestStagingEvent,
                edit: action,
                ...edit,
                on_version: question.on_version,
                owner_words: chat.owner_words,
                quote: chat.quote,
                key: question.edit,
                ...(chat.quote_at !== undefined ? { quote_at: chat.quote_at } : {}),
                ...(chat.words_used ? { words_used: chat.words_used } : {}),
                ...(chat.quote_number !== undefined ? { quote_number: chat.quote_number } : {}),
              },
            ],
            lines: [
              `Owner agreed to ${stagedEditSummary(state, question.staging)}${inChat(chat)}. ${action === 'remove' ? 'The change is taken out.' : 'It is staged.'}${state.staged?.hand_in ? ` Hand-in ${state.staged.hand_in.n} is withdrawn: hand it in again when Owner is happy with it.` : ''}`,
            ],
          }
        : {
            // A no ends Agent's waiting question, when this is it.
            events: state.stageAsk?.key === question.edit ? [{ type: 'stage_ask_answered', ask: state.stageAsk.event, quote: chat.quote, owner_words: chat.owner_words }] : [],
            lines: [`Owner said no to it in chat: "${quote(chat.quote)}". It is not staged.`],
          }
    }
    case 'step_skip': {
      const item = state.workItems[question.work_item_id]!
      const decided = decideSkip(state, item, { accepted, by: 'owner', ...decidedVia(chat), why: chatWhy(chat) })
      const move = decided.answer as MoveAnswer
      return {
        events: decided.events,
        lines: [
          accepted
            ? `Owner approved skipping step ${question.step_ref}${inChat(chat)}. ${nextLine(workflowOfWorkItem(state, item), move, item)}`
            : `Owner rejected skipping step ${question.step_ref} in chat: "${quote(chat.quote)}". Do the step.`,
        ],
      }
    }
  }
}

/** The steps Owner named to redo at an Owner gate (D11): before the judged step, with D8's rules; none when they name nothing. */
function redoOfOwner(workflow: WorkflowDocument, item: WorkItemState, refs: readonly string[], question: { stage: number; step: number }) {
  try {
    return redoStepsOf(workflow, item, refs, { stage: question.stage, step: question.step })
  } catch (error) {
    if (error instanceof Refused) return undefined
    throw error
  }
}

type MoveAnswer = ReturnType<typeof describeMove>

const nextLine = (workflow: WorkflowDocument, move: Pick<MoveAnswer, 'next' | 'done' | 'session_done' | 'waiting_for_labels'>, item: Pick<WorkItemState, 'key' | 'work_item_id'>) =>
  move.done
    ? DELIVER_LINE
    : move.session_done
      ? `This session's stages are done: the work item waits at step ${stepName(workflow, move.next.stage, move.next.step)}. Stop, and tell Owner. ${resumeLine(item)}`
      : move.waiting_for_labels
        ? `Next: step ${stepName(workflow, move.next.stage, move.next.step)}, which can't be told without label ${move.waiting_for_labels.map((wait) => wait.label).join(', ')} (${move.waiting_for_labels[0]!.needed_by} needs it), not reported yet: send it as \`labels\` with work_item_skip when it makes the step not apply, or with the step's gate (work_item_gate) when it makes it apply.`
        : `Next: step ${stepName(workflow, move.next.stage, move.next.step)} (work_item_status shows it).`

/** A question's key for Drillmaster's reading of Owner's words. */
export const wordsKeyOf = (question: OwnerQuestion) => questionKeyOf(question)

/** The same key as Drillmaster reads it: with the names of its steps, as the work item's version has them. */
export function shownKeyOf(state: ProjectState, question: OwnerQuestion): string {
  const item = 'work_item_id' in question ? state.workItems[question.work_item_id] : undefined
  return namesInKey([...(item ? [workflowOfWorkItem(state, item)] : []), ...[...state.versions].reverse()], wordsKeyOf(question))
}

/**
 * Where Owner's words for a question start counting: since its step began, and for an Owner gate
 * since Owner last decided there; for a skip since the work item started, after Owner last decided
 * at the step, with the words from before the step marked in advance (issue #15);
 * for a hand-in, since it was handed in; for a drop, since the staged change's last edit; for an
 * edit of the staged change, since the workflow last changed or the staged change was last dropped;
 * for an abandon, since the work item's last move, in every session (issue #44), each line marked
 * with the work item its session was on.
 */
export function wordsWindowOf(state: ProjectState, question: OwnerQuestion): WordsWindow {
  if (question.kind === 'item_abandon') return { since: 'event', event: question.last_move, item: question.work_item_id }
  // A higher redo gate counts since the item's last move; a step out of the queue since it was queued (D8, D13).
  if (question.kind === 'redo_gate') return { since: 'event', event: question.since, item: question.work_item_id }
  if (question.kind === 'redo_remove') return { since: 'event', event: question.queued_by, item: question.work_item_id }
  // A goto counts since the item reached its own step or its last goto (D15).
  if (question.kind === 'item_goto') return { since: 'event', event: question.since, item: question.work_item_id }
  if (question.kind === 'staged_change') return { since: 'event', event: state.staged!.hand_in!.event }
  if (question.kind === 'staged_drop') return { since: 'event', event: question.edit }
  if (question.kind === 'staged_overrule') return { since: 'event', event: question.refusal }
  if (question.kind === 'staged_edit') return { since: 'event', event: state.stagingWordsSince, used: state.stagingWordsUsed }
  if (question.stage === null || question.step === null) return { since: 'start', work_item_id: question.work_item_id }
  const workflow = workflowOfWorkItem(state, state.workItems[question.work_item_id]!)
  // The question's own step GUID first: the item can be on a newer version since (round 33, D18).
  const guid = question.step_guid ?? stepGuidAt(workflow, question.stage, question.step)
  return {
    since: 'step',
    work_item_id: question.work_item_id,
    stage: question.stage,
    step: question.step,
    ...(guid ? { step_guid: guid } : {}),
    afterOwnerDecision: true,
    ...(question.kind === 'step_skip' ? { inAdvance: true } : {}),
    ...(question.kind === 'owner_gate' && question.opens_at ? { opensAt: question.opens_at } : {}),
  }
}

/** Why Owner's latest words did not decide a question that still waits, if Drillmaster read some. */
export function whyStillWaiting(state: ProjectState, question: OwnerQuestion) {
  const why = state.ownerWordsUndecided[wordsKeyOf(question)]
  return why ? { still_waiting_because: why } : {}
}
