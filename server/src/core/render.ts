import type { GateType, Position } from './events.js'
import type { WorkItemState } from './state.js'
import { FEEDBACK_REFS_HELP } from './feedback.js'
import { readable, ruleNamesOf, rulesOfStep, stepName } from './refs.js'
import { DELIVER_LINE, gateOfQueued, queueOf, redoHeadOf, type DescribedWait } from './work.js'
import { MIGRATION_STAGE_GUID, type WorkflowDocument, type WorkStage } from './workflow.js'

const quoteBlock = (text: string) => text.split('\n').map((line) => `> ${line}`).join('\n')

/** A step text that mentions a redo (round 33, D14): the step also shows the work_item_redo call. */
const MENTIONS_REDO = /\bredo(ne|es|ing)?\b|\bdo (it|them|(\{\{)?st(ep|age) .+) again\b/i

/** `gate`: the gate type a redo gave the step (D8, D10); `redo`: the step is done again, in a redo. */
export function renderStep(workflow: WorkflowDocument, stageNumber: number, stepNumber: number, options: { gate?: GateType; redo?: boolean } = {}) {
  const stage = readable(workflow).stages.find((candidate) => candidate.n === stageNumber)
  const found = stage?.steps.find((candidate) => candidate.n === stepNumber)
  if (!stage || !found) return `The work item's step does not exist in workflow ${workflow.version}.`
  const step = { ...found, gate: options.gate ?? found.gate }
  const name = stepName(workflow, stageNumber, stepNumber)
  const stepRules = rulesOfStep(workflow, step)
  const rules = stepRules.map((rule) => `- \`${rule.ref}\`: ${rule.rule}. Verified by: ${rule.verified_by}.`)
  const gateArgs = {
    token: '<your agent_token>',
    step: name,
    ...(step.gate === 'owner' ? {} : { self_check_report: stepRules.map((rule) => ({ rule: rule.ref, accepted: true, evidence: '<what shows it, e.g. a command and its output>' })) }),
    text: step.gate === 'owner' ? `<what Owner should look at${step.report.length ? `: ${step.report.join('; ')}` : ''}>` : step.report.length ? `<${step.report.join('; ')}>` : '<what you did>',
  }
  const gateWho = {
    self: 'you judge it yourself',
    drillmaster: 'Drillmaster judges it from your report and the work traces',
    owner: "Owner judges it, in Owner's own words, on your report and the assumptions you reported; no self check",
  }[step.gate]
  const skipWho = { self: 'you decide', drillmaster: 'Drillmaster decides', owner: 'Owner decides' }
  const redoCall = MENTIONS_REDO.test(step.instruction)
    ? [
        '',
        'When this step requires a redo of earlier steps, put them in the redo queue with `work_item_redo` (`gate` optional: 1 self, 2 Drillmaster, 3 Owner, never higher than the step\'s own gate without Owner):',
        '```json',
        JSON.stringify({ token: '<your agent_token>', steps: ['<an earlier step or stage, e.g. build "write tests", or stage build>'], why: '<why they need work again>' }, null, 2),
        '```',
      ]
    : []
  return [
    `## Work step ${stageNumber === 0 ? `${name}: ` : ''}${step.name}${options.redo ? ' (redo)' : ''}`,
    '',
    `Stage "${stage.name}"${stage.purpose ? `: ${stage.purpose}` : ''}`,
    '',
    ...(stage.if || step.if ? [`Applies only when ${[stage.if, step.if].filter(Boolean).map((condition) => (/ or /.test(condition!) ? `(${condition})` : condition)).join(' and ')}.`, ''] : []),
    '**Do this:**',
    quoteBlock(step.instruction || 'No instruction yet. Do what the step name says, and report what was missing.'),
    '',
    `**Gate:** ${step.gate} (${gateWho}).`,
    '',
    '**Rules the gate checks:**',
    ...(rules.length ? rules : ['- none']),
    '',
    `**Report with the gate:** ${step.report.length ? step.report.join('; ') : 'what you did'}.`,
    ...(step.skippable
      ? ['', `**Skippable** (${skipWho[step.skippable]}): if this work item doesn't need the step, call \`work_item_skip\` with \`${JSON.stringify({ token: '<your agent_token>', step: name, why: "<why this work item doesn't need it>" })}\`.`]
      : []),
    '',
    step.gate === 'owner'
      ? 'When the work is done, hand in the gate with `work_item_gate` (add `labels` to report labels, `artifacts` for files that show the result):'
      : 'When the work is done, hand in the gate with `work_item_gate`, one self check per rule (add `labels` to report labels, `artifacts` for files that show the result):',
    '```json',
    JSON.stringify(gateArgs, null, 2),
    '```',
    ...redoCall,
  ].join('\n')
}

/**
 * The redo queue as Agent reads it (round 33, D9): the redone step in full, then the next queued step,
 * and at the end the own step again. Without a queue, the own step.
 */
export function renderActive(workflow: WorkflowDocument, item: Pick<WorkItemState, 'stage' | 'step' | 'gates_done' | 'redo' | 'redo_head'>) {
  const head = redoHeadOf(workflow, item)
  if (!head) return renderNext(workflow, { stage: item.stage, step: item.step }, item.gates_done)
  const rest = queueOf(workflow, item).filter((queued) => queued.guid !== head.guid)
  const own = item.stage === null || item.step === null ? 'the work item is ready to deliver again' : `back to its own step ${stepName(workflow, item.stage, item.step)}`
  return [
    `**Redo:** the work item does step ${stepName(workflow, head.stage, head.step)} again now${head.entry.by === 'agent' ? '' : `, as ${head.entry.by === 'owner' ? "Owner's" : "Drillmaster's"} gate asked`} (${head.entry.why.trim().split('\n')[0]}).`,
    '',
    renderStep(workflow, head.stage, head.step, { gate: gateOfQueued(workflow, head), redo: true }),
    '',
    rest.length ? `**Next in the redo queue:** ${rest.map((queued) => `step ${stepName(workflow, queued.stage, queued.step)}`).join(', then ')}.` : '**Next in the redo queue:** nothing more.',
    `**Then:** ${own}.`,
  ].join('\n')
}

/** Where a work item moved to, as the tools tell it. */
export interface Move {
  next: Position
  done: boolean
  session_done?: boolean
  skipped_by_condition?: { step: string; why: string }[]
  waiting_for_labels?: DescribedWait[]
}

/** How a later session takes a work item up, as a result says it: by its key, or by its work item id. */
export type ResumeBy = Pick<WorkItemState, 'key' | 'work_item_id'>

const goOnLater = (resumeBy: ResumeBy | undefined) =>
  resumeBy
    ? `A later session takes it up with \`work_item_resume\`, ${resumeBy.key ? `by key ${resumeBy.key}, or ` : ''}by the work item id ${resumeBy.work_item_id}.`
    : 'A later session takes it up with `work_item_resume`, by its key or its work item id.'

/** The steps skipped on the way, and what comes next for this session: the next step, or a stop where the session's stages end. */
export function renderMove(workflow: WorkflowDocument, move: Move, resumeBy?: ResumeBy) {
  const skipped = (move.skipped_by_condition ?? []).map((skip) => `- Skipped step ${skip.step}: ${skip.why}`)
  const next = renderNextInSession(workflow, move, resumeBy)
  return skipped.length ? ['**Skipped, as the workflow says for this work item:**', ...skipped, '', next].join('\n') : next
}

function renderNextInSession(workflow: WorkflowDocument, { next, done, session_done: sessionDone, waiting_for_labels: waitingFor }: Move, resumeBy: ResumeBy | undefined) {
  if (sessionDone && !done && next.stage !== null) {
    const stage = workflow.stages.find((candidate) => candidate.n === next.stage)
    return [
      "**This session's stages are done.**",
      `The work item is at step ${stepName(workflow, next.stage, next.step)}, in stage "${stage?.name ?? ''}", which this session doesn't work on. Stop here, and tell Owner where the work item is and what comes next.`,
      goOnLater(resumeBy),
    ].join('\n')
  }
  if (waitingFor?.length && next.stage !== null) {
    return [
      `**Step ${stepName(workflow, next.stage, next.step)} waits for labels that are not reported**: work can't go on until they are.`,
      renderWaitList(waitingFor),
      '',
      renderNext(workflow, next, done),
    ].join('\n')
  }
  return renderNext(workflow, next, done)
}

export function renderNext(workflow: WorkflowDocument, next: Position, done: boolean) {
  if (done || next.stage === null || next.step === null) return DELIVER_LINE
  return renderStep(workflow, next.stage, next.step)
}

/**
 * Every step of the stages a session works on, in one line each, so Agent sees what is ahead and
 * doesn't take a step that comes later for a missing one.
 */
export function renderSessionOutline(workflow: WorkflowDocument, inSession: (stage: WorkStage) => boolean, at: Position) {
  const gateWords = { self: 'self gate', drillmaster: 'Drillmaster gate', owner: 'Owner gate' }
  const stages = workflow.stages.filter((stage) => inSession(stage) && stage.guid !== MIGRATION_STAGE_GUID)
  return [
    "**This session's work stages** (each step's instruction comes when you reach it):",
    ...stages.flatMap((stage) => [
      `- Stage "${stage.name}"${stage.if ? `, only when ${stage.if}` : ''}`,
      ...stage.steps.map((step) => {
        const details = [gateWords[step.gate], ...(step.if ? [`only when ${step.if}`] : []), ...(step.skippable ? [`skippable (${step.skippable === 'self' ? 'you decide' : `${step.skippable === 'owner' ? 'Owner' : 'Drillmaster'} decides`})`] : [])]
        const here = at.stage === stage.n && at.step === step.n ? ' <- you are here' : ''
        return `  - ${stage.n === 0 ? `${stepName(workflow, stage.n, step.n)} ` : ''}${step.name} (${details.join(', ')})${here}`
      }),
    ]),
  ].join('\n')
}

export function renderStarted(args: { workItemId: string; agentToken: string; name: string; key: string; workflow: WorkflowDocument; move: Move; sessionStages?: string; inSession: (stage: WorkStage) => boolean }) {
  return [
    `# Work item ${args.workItemId} started: ${args.name}`,
    '',
    `work_item_id: ${args.workItemId}`,
    `agent_token: ${args.agentToken}`,
    '',
    'Keep the token to yourself, and pass it to every work tool. Report as you go with `work_item_report`.',
    `Workflow version ${args.workflow.version}.${args.sessionStages ? ` This session works on ${args.sessionStages}, and stops when the last of them is done.` : ''}`,
    '',
    renderSessionOutline(args.workflow, args.inSession, args.move.next),
    '',
    renderMove(args.workflow, args.move, { key: args.key, work_item_id: args.workItemId }),
  ].join('\n')
}

const renderWaitList = (waits: readonly DescribedWait[]) => waits.map((wait) => `- \`${wait.label}\`${wait.description ? `: ${wait.description}` : ''} (${wait.needed_by} needs it)`).join('\n')

/**
 * The labels a work item waits for, as a result shows them after its step: which ones, what each
 * means, what needs it, and which call sends them.
 */
export function renderWaitingForLabels(waits: readonly DescribedWait[]) {
  return [
    '**Labels to report, not reported yet:** work can\'t go on past this step without them.',
    renderWaitList(waits),
    "Send them as `labels` (`{\"<name>\": true}` or false) with the call that moves the work item: when they make the step you are at not apply, with work_item_skip (the step need not be skippable for that); when they make it apply, do the step's work and send them with its gate (work_item_gate).",
  ].join('\n')
}

/** A gate or skip whose step the labels it reports make not apply: the step is skipped by its condition. */
export interface NoLongerApplies extends Move {
  no_longer_applies: string
  note: string
}

export function renderNoLongerApplies(workflow: WorkflowDocument, outcome: NoLongerApplies, resumeBy?: ResumeBy) {
  return [`**Step no longer applies.** ${outcome.no_longer_applies}`, '', outcome.note, '', renderMove(workflow, outcome, resumeBy)].join('\n')
}

export function renderResumed(args: {
  workItemId: string
  agentToken: string
  name: string
  workflow: WorkflowDocument
  item: WorkItemState
  sessionStages: string
  inSession: (stage: WorkStage) => boolean
  outsideSession: boolean
  move: Move
}) {
  const { item } = args
  const where = item.pending_gate
    ? `The ${item.pending_gate.gate} gate of step ${stepName(args.workflow, item.pending_gate.stage, item.pending_gate.step)} is pending. Check work_item_status for its verdict.`
    : item.pending_skip
      ? `The skip of step ${stepName(args.workflow, item.pending_skip.stage, item.pending_skip.step)} waits for a decision. Check work_item_status.`
      : item.status === 'delivered'
        ? 'The work item was delivered before keys and post mortems went together: only your workflow post mortem remains. Write it with work_item_deliver({token, post_mortem: {keep, change}}), which closes the work item.'
        : args.outsideSession && item.stage !== null
          ? `The work item is at step ${stepName(args.workflow, item.stage, item.step)}, which is not in the stages this session works on. Tell Owner, and don't go on.`
          : renderMove(args.workflow, args.move, item)
  return [
    `# Work item ${args.workItemId} resumed: ${args.name}`,
    '',
    `work_item_id: ${args.workItemId}`,
    `agent_token: ${args.agentToken}`,
    '',
    'This token replaces the earlier one, which no longer works. Keep it to yourself, and pass it to every work tool.',
    `Workflow version ${args.workflow.version}. This session works on ${args.sessionStages}, and stops when the last of them is done.`,
    // An old item already delivered needs no key: its delivery writes only the post mortem.
    ...(item.key === null && item.status === 'active' ? ['', 'The work item has no key: it was started before keys. Set its key before you deliver: work_item_update({token, patch: {key}}), with its ticket\'s key (create the ticket, or ask Owner for its key).'] : []),
    '',
    renderSessionOutline(args.workflow, args.inSession, { stage: item.stage, step: item.step }),
    '',
    where,
  ].join('\n')
}

export interface GateOutcome extends Partial<Move> {
  verdict: 'accepted' | 'rejected' | 'pending' | 'superseded'
  by?: string
  rule?: string | null
  why?: string
  stage?: number
  step?: number
  note?: string
}

export function renderGateOutcome(workflow: WorkflowDocument, outcome: GateOutcome, resumeBy?: ResumeBy) {
  const at = outcome.stage !== undefined ? ` (work step ${stepName(workflow, outcome.stage ?? null, outcome.step ?? null)})` : ''
  switch (outcome.verdict) {
    case 'accepted':
      return [
        `**Gate accepted** by ${outcome.by}${at}. ${outcome.why ?? ''}`.trim(),
        '',
        renderMove(workflow, { ...outcome, next: outcome.next!, done: outcome.done ?? false }, resumeBy),
      ].join('\n')
    case 'rejected':
      return [
        `**Gate rejected** by ${outcome.by}${at}${outcome.rule ? `, citing \`${ruleNamesOf([workflow], outcome.rule)}\`` : ''}: ${outcome.why ?? ''}`,
        '',
        'A rejection is an impediment: report what got in the way with `work_item_report` (kind impediment), fix it, and hand the gate in again.',
        '',
        renderNext(workflow, outcome.next!, false),
      ].join('\n')
    default:
      return `**Gate ${outcome.verdict}**${at}. ${outcome.note ?? ''}`.trim()
  }
}

export const renderReported = (workflow: WorkflowDocument, kind: string, position: Position, artifacts: readonly string[] = []) =>
  `Recorded your ${kind} report${position.stage !== null ? ` at work step ${stepName(workflow, position.stage, position.step)}` : ''}${artifacts.length ? `, with ${artifacts.join(', ')}` : ''}. Carry on.`

/** How Agent delivers: with its post mortem, in one call. */
export const DELIVERY_EXAMPLE = [
  '```json',
  JSON.stringify(
    {
      token: '<your agent_token>',
      post_mortem: {
        keep: [{ refs: ['step build "write tests"'], text: '<what in the workflow helped>' }],
        change: [{ refs: ['rule pr naming'], text: '<what got in the way, and how to change it>' }],
      },
    },
    null,
    2,
  ),
  '```',
  `Keep it short: two or three lines in all. In each keep and change entry, ${FEEDBACK_REFS_HELP}`,
].join('\n')

export function renderDelivered(answer: { delivered: string; key?: string; summary?: string; note?: string }) {
  if (answer.note) return `**Post mortem recorded** for ${answer.delivered}. ${answer.note}`
  return [
    `**Delivered** ${answer.delivered}${answer.key ? ` (${answer.key})` : ''}, with your workflow post mortem: the work item is closed.`,
    ...(answer.summary !== undefined ? ['', '**Summary** (your last accepted hand-in):', quoteBlock(answer.summary)] : []),
    '',
    'Drillmaster writes its own post mortem now, and judges the measures.',
  ].join('\n')
}

/** A work item Owner had abandoned (issue #44): closed early, keeping its key, counting in no measure. */
export function renderAbandoned(workflow: WorkflowDocument, item: WorkItemState) {
  const abandoned = item.abandoned!
  const where = abandoned.stage === null ? 'past its last step' : `at step ${stepName(workflow, abandoned.stage, abandoned.step)}`
  return [
    `**Abandoned** ${item.work_item_id}${item.key ? ` (${item.key})` : ''} ${where}, with your workflow post mortem: the work item is closed.`,
    '',
    '**Why:**',
    quoteBlock(abandoned.why),
    '',
    `It keeps its key${item.key ? ` ${item.key}` : ''}, and counts in no measure. Drillmaster writes its own post mortem now.`,
  ].join('\n')
}

/** What Owner already decided in Owner's own words, read by Drillmaster: supersedes anything above that still waits for Owner. */
export function renderDecidedInChat(lines: readonly string[]) {
  return ['**Owner already decided in chat**, as Drillmaster read it. This holds over anything above that still waits for Owner:', ...lines.map((line) => `- ${line}`)].join('\n')
}

/** What waits for Owner's decision, as information: Agent asks Owner in its own words. */
export function renderWaitingForOwner(waiting: readonly { header: string; question: string; still_waiting_because?: string }[]) {
  return [
    `**Waiting for Owner's decision.** Owner decides in Owner's own words, in chat or in your own question; Drillmaster reads Owner's answer when work_item_status is called (for a hand-in of the staged change, workflow_stage show).`,
    ...waiting.map(
      (question) => `- ${question.header}: ${question.question}${question.still_waiting_because ? `\n  Drillmaster read Owner's latest words and did not decide it: ${question.still_waiting_because}` : ''}`,
    ),
  ].join('\n')
}

export interface SkipOutcome extends Partial<Move> {
  skip: 'accepted' | 'rejected' | 'pending'
  by?: string
  decided_by?: string
  why?: string
  stage: number
  step: number
  note?: string
}

export function renderSkipOutcome(workflow: WorkflowDocument, outcome: SkipOutcome, resumeBy?: ResumeBy) {
  const at = `step ${stepName(workflow, outcome.stage ?? null, outcome.step ?? null)}`
  switch (outcome.skip) {
    case 'accepted':
      return [
        `**Skipped** ${at} (${outcome.by}): ${outcome.why}`,
        '',
        renderMove(workflow, { ...outcome, next: outcome.next!, done: outcome.done ?? false }, resumeBy),
      ].join('\n')
    case 'rejected':
      return [`**Skip rejected** by ${outcome.by}: ${outcome.why}`, '', 'Do the step.', '', renderNext(workflow, outcome.next!, false)].join('\n')
    default:
      return `**Skip of ${at} pending.** ${outcome.note ?? ''}`.trim()
  }
}

/** A gate or skip of a redone step, or a rejection that queued a redo (round 33, D9 to D13). */
export interface RedoOutcome {
  verdict?: 'accepted' | 'rejected' | 'pending' | 'superseded'
  skip?: 'accepted' | 'rejected' | 'pending'
  no_longer_applies?: string
  by?: string
  rule?: string | null
  why?: string
  stage?: number
  step?: number
  note?: string
  redo_queued?: string[]
  missing_redo?: string[]
}

/** The outcome, then the step the item works on now: the redo queue in full, else its own step. */
export function renderRedoOutcome(workflow: WorkflowDocument, item: Pick<WorkItemState, 'stage' | 'step' | 'gates_done' | 'redo' | 'redo_head'>, outcome: RedoOutcome) {
  const at = outcome.stage !== undefined ? `step ${stepName(workflow, outcome.stage ?? null, outcome.step ?? null)}` : 'the step'
  const head = (() => {
    if (outcome.no_longer_applies) return `**Step no longer applies.** ${outcome.no_longer_applies} ${outcome.note ?? ''}`.trim()
    if (outcome.skip === 'accepted') return `**${at[0]!.toUpperCase()}${at.slice(1)} is out of the redo queue** (${outcome.by}): ${outcome.why ?? ''}`.trim()
    if (outcome.skip === 'rejected') return `**Skip rejected** by ${outcome.by}: ${outcome.why ?? ''} The step stays in the redo queue: do it again.`
    if (outcome.skip === 'pending') return `**Skip of ${at} pending.** ${outcome.note ?? ''}`.trim()
    if (outcome.verdict === 'accepted') return `**Gate of the redo accepted** by ${outcome.by} (${at}). ${outcome.why ?? ''}`.trim()
    if (outcome.verdict === 'rejected') {
      return [
        `**Gate rejected** by ${outcome.by} (${at})${outcome.rule ? `, citing \`${ruleNamesOf([workflow], outcome.rule)}\`` : ''}: ${outcome.why ?? ''}`,
        ...(outcome.redo_queued?.length ? [`The gate asks to redo step ${outcome.redo_queued.join(', ')}: they are in the redo queue now. Then hand ${at} in again.`] : []),
        ...(outcome.missing_redo?.length ? [`The step text required a redo of step ${outcome.missing_redo.join(', ')}, which was not done: put them in the queue with work_item_redo.`] : []),
        'A rejection is an impediment: report what got in the way with `work_item_report` (kind impediment).',
      ].join('\n')
    }
    return `**Gate ${outcome.verdict}** (${at}). ${outcome.note ?? ''}`.trim()
  })()
  return [head, '', renderActive(workflow, item)].join('\n')
}
