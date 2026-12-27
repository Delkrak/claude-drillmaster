import { workflowEdits } from './changesPage.js'
import type { DrillmasterEvent, StagedChange } from './events.js'
import { callOfEdit, errorName, overruleQuestions, pendingOwnerQuestions, stagedEditSummary, whyStillWaiting, type StagedEdit } from './questions.js'
import { applyStagedChanges, broughtWarnings, handInVersion, keptInStaged, lossesOf, ownerKeeps, stagedAskEffect, warningsOf, whyStagedNotReady, type Loss, type StagedResult } from './stage.js'
import { findVersion, openErrors, standingRefusal, WorkflowQueryError, type ProjectState } from './state.js'
import { toSemver, type WorkflowDocument } from './workflow.js'

/**
 * What workflow_stage answers (round 38): short, as Agent opens what it needs. An edit says what it
 * staged and what needs attention, `show` and `hand_in` list the changes, and only `show {n}` gives a
 * change with its operations.
 */

/** The staged changes applied, or why they do not apply; undefined when nothing is staged. */
function appliedOf(state: ProjectState): (StagedResult & { losses: Loss[] }) | { error: string } | undefined {
  if (!state.staged || !state.workflow) return undefined
  const base = findVersion(state, state.staged.base_version) ?? state.workflow
  try {
    const applied = applyStagedChanges(base, state.staged.changes, keptInStaged(state))
    return { ...applied, losses: lossesOf(base, applied.workflow) }
  } catch (error) {
    return { error: (error as Error).message }
  }
}

const lossesIn = (applied: ReturnType<typeof appliedOf>) => (applied && 'losses' in applied ? applied.losses : [])

const listIfAny = (key: string, list: readonly unknown[]) => (list.length ? { [key]: list } : {})

/** A staged change dropped in an upgrade, as an older Drillmaster staged it in a form that is gone (round 34, D2). */
const droppedInUpgrade = (state: ProjectState) =>
  state.stagedLost
    ? { dropped_in_upgrade: `A change staged with an older Drillmaster could not be kept, so the staged change was dropped. Tell Owner. query_logs({ids: ["${state.stagedLost.event}"]}) and query_logs({kinds: ["deprecated"]}) show what it was; stage it again with Owner's yes.` }
    : {}

const REBASE_NOTE =
  "The workflow changed under the staged change. Read each change's operations (workflow_stage show {n}), check their references against the workflow as it is now (workflow_get), and rebase, giving the operations of each change whose references moved."

/** That another version was applied under the staged change; `edits`, what moved, only where Agent asks for the whole. */
function workflowMoved(state: ProjectState, detail: 'short' | 'whole') {
  const { staged, workflow } = state
  if (!staged || !workflow || staged.base_version === workflow.version) return {}
  const moved = { from: staged.base_version, to: workflow.version }
  if (detail === 'short') return { workflow_moved: { ...moved, note: `${REBASE_NOTE} workflow_stage show lists what moved.` } }
  return { workflow_moved: { ...moved, edits: workflowEdits(findVersion(state, staged.base_version) ?? workflow, workflow), note: REBASE_NOTE } }
}

/** What stands between the staged change and a hand-in, or that its changes no longer apply. */
const readiness = (state: ProjectState, applied: ReturnType<typeof appliedOf>) => {
  if (!applied) return {}
  if ('error' in applied) return { does_not_apply: applied.error }
  const notReady = whyStagedNotReady(state, applied.workflow)
  return notReady ? { before_hand_in: notReady } : {}
}

/** The staged change just before a call: what its short answer compares with. */
export interface StagedBefore {
  eventCount: number
  changes: { id: string; change: string }[]
  losses: Loss[]
}

export const stagedBefore = (state: ProjectState): StagedBefore => ({
  eventCount: state.eventCount,
  changes: (state.staged?.changes ?? []).map(({ added_by, change }) => ({ id: added_by, change })),
  losses: lossesIn(appliedOf(state)),
})

/**
 * A row for each edit staged since `before`, oldest first: Owner's yes to Agent's waiting question can
 * stage that edit in the same call. `n` is where the change stands after the call, or where it stood
 * just before it was taken out.
 */
function editedSince(before: StagedBefore, events: readonly DrillmasterEvent[], state: ProjectState, applied: ReturnType<typeof appliedOf>) {
  const ignored = new Set(state.ignoredStaging.map((edit) => edit.event))
  const changes = before.changes.map((change) => ({ ...change }))
  const rows: { edit: 'add' | 'patch' | 'remove'; id: string; change: string; n: number }[] = []
  let isRenumbered = false
  for (const event of events.slice(before.eventCount)) {
    if (event.type !== 'change_staged' || ignored.has(event.id)) continue
    if (event.edit === 'add') {
      changes.push({ id: event.id, change: event.change ?? '' })
      rows.push({ edit: 'add', id: event.id, change: event.change ?? '', n: changes.length })
      continue
    }
    const n = event.n ?? 0
    const change = changes[n - 1]
    if (!change) continue
    if (event.edit === 'amend') change.change = event.change ?? change.change
    else {
      changes.splice(n - 1, 1)
      isRenumbered ||= n <= changes.length
    }
    // A change taken out later in the call keeps the number it had then.
    for (const row of rows) if (row.id === change.id) Object.assign(row, { n, change: change.change })
    rows.push({ edit: event.edit === 'amend' ? 'patch' : 'remove', id: change.id, change: change.change, n })
  }
  const edited = rows.map(({ edit, id, change, n }) => {
    const index = changes.findIndex((candidate) => candidate.id === id)
    if (index < 0) return { edit, n, change }
    return { edit, n: index + 1, change: changes[index]!.change, level: applied && 'effects' in applied ? applied.effects[index]!.level : '?' }
  })
  return { edited, isRenumbered }
}

const RENUMBERED = 'Each later change now has one number less.'

/**
 * The short answer of an edit, a note, the redo advice and a rebase: `head`, what was staged, the
 * version, and only when there, what needs attention.
 */
export function stagedShortAnswer(before: StagedBefore, events: readonly DrillmasterEvent[], state: ProjectState, head: Record<string, unknown>, notes: readonly (string | false | null | undefined)[] = []) {
  const applied = appliedOf(state)
  const { edited, isRenumbered } = editedSince(before, events, state, applied)
  const note = [isRenumbered && RENUMBERED, ...notes].filter(Boolean).join(' ')
  return {
    ...head,
    ...listIfAny('edited', edited),
    ...(state.staged ? (edited.length ? { changes: state.staged.changes.length } : {}) : { staged: null }),
    ...(applied && 'workflow' in applied ? { after_version: applied.workflow.version } : {}),
    ...listIfAny('warnings', broughtWarnings(before.losses, lossesIn(applied))),
    ...readiness(state, applied),
    ...workflowMoved(state, 'short'),
    ...droppedInUpgrade(state),
    ...(note ? { note } : {}),
  }
}

const HOW_TO_OVERRULE = 'Show Owner each error with its sentence, why and the fix, and ask whether to fix it or keep the sentence. A fix is an edit (patch), with Owner\'s yes. Owner overrules in Owner\'s own words ("keep that sentence", "overrule error 2"); your next workflow_stage call reads them. The warnings only inform Owner: ask nothing about them.'

/** The refused hand-in that stands, with the errors Owner has not overruled (round 39, D9). */
function refusedOf(state: ProjectState) {
  const refusal = standingRefusal(state)
  const open = openErrors(state)
  if (!refusal || !open.length) return {}
  const questions = overruleQuestions(state)
  return {
    refused: {
      errors: open.map(({ n, kind, at, text, why, fix }) => {
        const question = questions.find((candidate) => candidate.kind === 'staged_overrule' && candidate.error === n)
        return { n, error: errorName({ kind }), at, sentence: text, why, ...(fix ? { fix } : {}), ...(question ? whyStillWaiting(state, question) : {}) }
      }),
      review: refusal.review,
      note: `Drillmaster refused the hand-in. ${HOW_TO_OVERRULE}`,
    },
  }
}

/** The refusal in one text, for the call that is refused; undefined when no error stands (round 39, D9). */
export function refusalText(state: ProjectState): string | undefined {
  const { refused } = refusedOf(state)
  if (!refused) return undefined
  const { errors, review } = refused
  return [
    `Not handed in: Drillmaster found ${errors.length === 1 ? 'an error' : `${errors.length} errors`}.`,
    ...errors.flatMap((error) => [
      `${error.n}. ${error.error[0]!.toUpperCase()}${error.error.slice(1)}, in ${error.at}: "${error.sentence}"`,
      `   Why: ${error.why || 'no reason given'}`,
      ...(error.fix ? [`   Fix: ${error.fix}`] : []),
      ...('still_waiting_because' in error ? [`   Not overruled yet: ${error.still_waiting_because}`] : []),
    ]),
    '',
    "Drillmaster's review:",
    review,
    '',
    HOW_TO_OVERRULE,
  ].join('\n')
}

const HOW_TO_READ_MORE = 'show {n} gives one change with its operations. workflow_find and workflow_get with version "staged" give the workflow as the staged changes leave it.'

/** Agent's question that waits for Owner: whole, as nothing else holds that edit, or in one line. */
function waitingQuestion(state: ProjectState, detail: 'line' | 'whole') {
  const ask = state.stageAsk
  if (!ask) return {}
  if (detail === 'line') return { waiting_question: `You asked Owner to ${stagedEditSummary(state, ask.staging as StagedEdit)}. It waits for Owner's answer; workflow_stage show gives it whole.` }
  return {
    waiting_question: {
      ask: ask.ask,
      ...callOfEdit(ask.staging),
      does: stagedAskEffect(state),
      asked_at: ask.at,
      note: "Agent asked Owner this, and it waits: Owner's yes stages it at the next workflow_stage call, and Owner's no ends it.",
    },
  }
}

const rowOf = (change: StagedChange, index: number, applied: ReturnType<typeof appliedOf>) => ({
  n: index + 1,
  change: change.change,
  purpose: change.purpose,
  level: applied && 'effects' in applied ? applied.effects[index]!.level : '?',
})

/** The staged change in short, for `show` and `hand_in`: the hand-in, the warnings, each change in a row, and what waits for Owner. */
export function stagedList(state: ProjectState, question: 'line' | 'whole') {
  const { staged } = state
  const ignored = listIfAny('ignored_from_other_machines', state.ignoredStaging)
  if (!staged || !state.workflow) {
    return {
      staged: null,
      ...waitingQuestion(state, question),
      ...droppedInUpgrade(state),
      ...ignored,
      note: 'Nothing is staged. Stage a change to the Drillmaster workflow that Owner asked for or said yes to with workflow_stage add.',
    }
  }
  const applied = appliedOf(state)
  const version = handInVersion(state)
  const refused = refusedOf(state)
  const keeps = applied && 'workflow' in applied ? ownerKeeps(state, applied.workflow) : []
  const waiting = pendingOwnerQuestions(state).filter((pending) => pending.kind === 'staged_change')
  return {
    ...droppedInUpgrade(state),
    hand_in: staged.hand_in && !refused.refused ? { n: staged.hand_in.n, ...(version ? { version } : {}), review: staged.hand_in.review, decided: staged.hand_in.decided } : null,
    ...refused,
    ...listIfAny('warnings', warningsOf(lossesIn(applied))),
    ...listIfAny('owner_keeps', keeps),
    changes: staged.changes.map((change, index) => rowOf(change, index, applied)),
    staged_on: staged.base_version,
    ...(applied && 'workflow' in applied ? { after_version: applied.workflow.version, level: applied.level } : {}),
    ...readiness(state, applied),
    ...workflowMoved(state, 'whole'),
    ...(staged.note ? { version_note: staged.note } : {}),
    ...(staged.advice ? { redo_advice: staged.advice } : {}),
    // Without what Owner decides on: that is the rest of this answer.
    ...listIfAny('waiting_for_owner', waiting.map((pending) => ({ header: pending.header, question: pending.question, ...whyStillWaiting(state, pending) }))),
    ...waitingQuestion(state, question),
    ...ignored,
    note: HOW_TO_READ_MORE,
  }
}

/** One change as it was staged, with its operations; undefined when there is no change `n`. */
export function stagedChange(state: ProjectState, n: number) {
  const change = state.staged?.changes[n - 1]
  return change && { ...rowOf(change, n - 1, appliedOf(state)), ops: change.ops }
}

/** Why there is no change `n` to read or edit. */
export const noSuchChange = (state: ProjectState, n: number) => (state.staged ? `There is no change ${n}: the staged change has ${state.staged.changes.length}.` : 'Nothing is staged yet.')

/** What a read of the staged workflow says besides it: that no version is committed yet, and what it stands on. */
interface StagedMark {
  staged: true
  staged_on: string
}

/**
 * The workflow that workflow_get and workflow_find read: the latest, an earlier version by its number,
 * or with "staged" the one the staged changes make, as if it was committed (round 38, D7).
 */
export function workflowAt(state: ProjectState, version?: string | number): { workflow: WorkflowDocument; staged?: StagedMark } {
  if (!state.workflow) throw new WorkflowQueryError('This project has no workflow yet. Owner sets the objective first (/drillmaster:setup, which calls workflow_setup).')
  if (version === undefined) return { workflow: state.workflow }
  const applied = appliedOf(state)
  if (version === 'staged') {
    if (!applied) throw new WorkflowQueryError(`Nothing is staged, so there is no staged workflow; the latest is ${state.workflow.version}.`)
    if ('error' in applied) throw new WorkflowQueryError(`The staged changes do not apply, so there is no workflow after them. ${applied.error}`)
    return { workflow: applied.workflow, staged: { staged: true, staged_on: state.staged!.base_version, ...workflowMoved(state, 'short') } }
  }
  const number = toSemver(version)
  const found = findVersion(state, number)
  if (found) return { workflow: found }
  const isStaged = applied && 'workflow' in applied && applied.workflow.version === number
  throw new WorkflowQueryError(`There is no workflow version ${number}; the latest is ${state.workflow.version}.${isStaged ? ` The staged changes make ${number}: read it with version "staged".` : ''}`)
}
