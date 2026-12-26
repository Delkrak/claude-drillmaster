import { stepNameOf, versionsIn } from './refs.js'
import type { DrillmasterEvent, WorkTrace } from './events.js'

/**
 * A line of the conversation: something Owner said (a chat prompt, or Owner's answers and notes in
 * one AskUserQuestion), or what Agent said to Owner (its message at the end of a turn, or the
 * questions it asked in AskUserQuestion). Only Owner's lines decide; Agent's show what they answer.
 */
export interface OwnerWords {
  event_id: string
  at: string
  by: 'owner' | 'agent'
  words: string
  /** An Owner line an earlier staged edit already used: what it staged on the line, and with which words. */
  used?: readonly UsedQuote[]
  /** The step the line was said at ("1.1"); none before the work item reached a step. */
  at_step?: string
  /** An Owner line of a skip's window said before the work item last reached the step (issue #15). */
  in_advance?: true
  /** Owner's own words in an Owner line: the prompt, or Owner's answers and notes, without Agent's questions. */
  own_words?: string
  /** In an abandon's window (issue #44): the line was said in a session on that work item. */
  on_item?: true
  /** In a line of AskUserQuestion answers: each question with its answer, by its place in `words` (round 37). */
  answers?: readonly OwnerSpan[]
  /** For a patch or a remove of a staged change: its number when Owner said the line; null when it was not staged yet. */
  change_number?: number | null
}

/** A piece of an Owner line: a question of Agent's with Owner's answer, and what in it Owner said. */
export interface OwnerSpan {
  at: number
  end: number
  question?: string
  question_at?: { at: number; end: number }
  /** The answer and the note, without the words around them. */
  own: readonly { at: number; end: number }[]
}

/** The most of Owner's words a decision keeps as its quote. */
export const MAX_QUOTE_LENGTH = 200

/** A staged edit's quote in an Owner line it used: the change it staged, the words and where they start. */
export interface UsedQuote {
  change: string
  quote: string
  /** Where the quote starts in the line; -1 when unknown, which blocks the whole line. */
  at: number
  /** The number by which the line named the change, when it did (round 37): that number is used up. */
  number?: number
}

/**
 * Where Owner's words for a question start counting: since the work item started; since it last
 * reached a step (for an Owner gate or a skip, also since Owner last decided there); or since an
 * event (a hand-in, or the staged change's last edit), in every session.
 */
export type WordsWindow =
  | { since: 'start'; work_item_id: string }
  /**
   * `inAdvance` (a skip): from the start of the work item instead, still after Owner last decided
   * there; the lines from before the work item last reached the step are marked in advance.
   */
  /**
   * `opensAt` (a step of the redo queue, round 33, D10): the window opens after that event (its queueing
   * event, or the event that made it the head), not at the first trace at the step.
   */
  | { since: 'step'; work_item_id: string; stage: number; step: number; step_guid?: string; afterOwnerDecision: boolean; inAdvance?: boolean; opensAt?: string }
  /**
   * Since an event (a hand-in, or the staged change's last edit), in every session; `used` adds the
   * Owner lines an earlier staged edit used, marked, wherever they are; `item` (an abandon, issue
   * #44) marks the lines said in a session on that work item.
   */
  | { since: 'event'; event: string | null; used?: Readonly<Record<string, readonly UsedQuote[]>>; item?: string }

/** At most this many of Owner's latest lines are read, each with what Agent said just before it. */
export const MAX_OWNER_WORDS = 40
/** At most this many of Agent's lines are kept before each of Owner's. */
const AGENT_LINES_BEFORE_OWNER = 2

/** The words of a trace that records Owner speaking; undefined for any other trace. */
export function wordsOfTrace(trace: WorkTrace): string | undefined {
  if (trace.hook === 'UserPromptSubmit') return trace.prompt?.trim() || undefined
  if (trace.hook === 'PostToolUse' && trace.answers?.length) {
    return trace.answers.map((answer) => piecesOfAnswer(answer).map((piece) => piece.text).join('')).join('\n')
  }
  return undefined
}

/** An answer in AskUserQuestion as a line says it, piece by piece: Agent's question, what Owner said, and the words around them. */
function piecesOfAnswer(answer: NonNullable<WorkTrace['answers']>[number]): { text: string; by?: 'question' | 'owner' }[] {
  return [
    { text: 'In AskUserQuestion "' },
    { text: answer.question, by: 'question' },
    { text: '", Owner answered "' },
    answer.answer ? { text: answer.answer, by: 'owner' } : { text: '(no option)' },
    { text: '"' },
    ...(answer.notes ? [{ text: ' with the note "' }, { text: answer.notes, by: 'owner' as const }, { text: '"' }] : []),
  ]
}

/** Where each answer of an AskUserQuestion line stands in wordsOfTrace; undefined for any other trace. */
export function answersOfTrace(trace: WorkTrace): OwnerSpan[] | undefined {
  if (trace.hook !== 'PostToolUse' || !trace.answers?.length) return undefined
  let at = 0
  return trace.answers.map((answer) => {
    const start = at
    const own: { at: number; end: number }[] = []
    let question_at: { at: number; end: number } | undefined
    for (const piece of piecesOfAnswer(answer)) {
      const place = { at, end: at + piece.text.length }
      if (piece.by === 'owner') own.push(place)
      if (piece.by === 'question') question_at = place
      at = place.end
    }
    const end = at
    at += 1 // The line break between two answers.
    return { at: start, end, question: answer.question, ...(question_at ? { question_at } : {}), own }
  })
}

/** Owner's own words in a trace that records Owner speaking: an AskUserQuestion answer without Agent's question. */
export function ownWordsOfTrace(trace: WorkTrace): string | undefined {
  if (trace.hook === 'UserPromptSubmit') return trace.prompt?.trim() || undefined
  if (trace.hook === 'PostToolUse' && trace.answers?.length) return trace.answers.map((answer) => [answer.answer, answer.notes].filter(Boolean).join(' ')).join('\n')
  return undefined
}

const wordsOf = (text: string) => ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `

/**
 * Whether Owner's words name a step in full: its whole name as whole words, case and punctuation
 * aside. `stageName`: given when another stage has a step of that name, and then named too.
 */
export function namesStepInFull(text: string, name: string, stageName?: string) {
  const said = wordsOf(text)
  return [name, ...(stageName === undefined ? [] : [stageName])].every((part) => wordsOf(part).trim() !== '' && said.includes(wordsOf(part)))
}

/** What Agent said to Owner in a trace; undefined for any other trace. */
export function agentWordsOfTrace(trace: WorkTrace): string | undefined {
  if (trace.hook === 'Stop') return trace.agent_message || undefined
  if (trace.hook === 'PostToolUse' && (trace.asked?.length || trace.agent_answers?.length)) {
    return [
      ...(trace.asked ?? []).map((asked) => `Agent asked in AskUserQuestion "${asked.question}"${asked.options.length ? `, with the options: ${asked.options.join('; ')}` : ''}`),
      ...(trace.agent_answers ?? []).map((answer) => `Agent filled in the answer to "${answer.question}" itself: "${answer.answer}"`),
    ].join('\n')
  }
  return undefined
}

type AtStep = { stage: number | null; step: number | null; step_guid?: string }

const isAtStep = (event: AtStep, window: Extract<WordsWindow, { since: 'step' }>) =>
  event.step_guid && window.step_guid ? event.step_guid === window.step_guid : event.stage === window.stage && event.step === window.step

/**
 * The index of the first event in the window (events.length when it hasn't opened), and of the
 * first one at the step: lines before it are in advance.
 */
function windowBounds(events: readonly DrillmasterEvent[], window: WordsWindow): { start: number; atStep: number } {
  const start = windowStart(events, window)
  if (window.since !== 'step' || !window.inAdvance) return { start, atStep: start }
  // The last Owner decision at the step still cuts: an earlier "skip" can't undo a later "don't skip".
  const decided = window.afterOwnerDecision ? events.findLastIndex((event) => 'work_item_id' in event && event.work_item_id === window.work_item_id && isOwnerDecisionAt(event, window)) : -1
  return { start: decided + 1, atStep: start }
}

const isOwnerDecisionAt = (event: DrillmasterEvent, window: Extract<WordsWindow, { since: 'step' }>) =>
  (event.type === 'gate_verdict' || event.type === 'step_skip_decided') && event.by === 'owner' && isAtStep(event, window)

/** The index of the first event in the window; events.length when it hasn't opened. */
function windowStart(events: readonly DrillmasterEvent[], window: WordsWindow) {
  if (window.since === 'start') return 0
  if (window.since === 'event') {
    // No event to count from: every word so far counts.
    if (window.event === null) return 0
    const index = events.findIndex((event) => event.id === window.event)
    return index < 0 ? events.length : index + 1
  }
  if (window.opensAt !== undefined) {
    // A queued step: from its opening event, and after Owner's last decision at the step since (D10).
    const opened = events.findIndex((event) => event.id === window.opensAt)
    if (opened < 0) return events.length
    const decided = window.afterOwnerDecision ? events.findLastIndex((event, index) => index > opened && 'work_item_id' in event && event.work_item_id === window.work_item_id && isOwnerDecisionAt(event, window)) : -1
    return Math.max(opened, decided) + 1
  }
  let start = events.length
  let wasAtStep = false
  events.forEach((event, index) => {
    if (!('work_item_id' in event) || event.work_item_id !== window.work_item_id) return
    if (event.type === 'work_trace') {
      const atStep = isAtStep(event, window)
      if (atStep && !wasAtStep) start = index
      wasAtStep = atStep
    } else if (window.afterOwnerDecision && isOwnerDecisionAt(event, window)) {
      start = index + 1
    }
  })
  return start
}

/**
 * The conversation in a question's window, oldest first: Owner's latest MAX_OWNER_WORDS lines, each
 * after the Agent lines just before it, which show what Owner answered. Agent lines after Owner's
 * last line answer nothing and are left out. A work item's lines are those on it; since an event,
 * every session's.
 */
export function ownerWordsIn(events: readonly DrillmasterEvent[], window: WordsWindow): OwnerWords[] {
  const ofWorkItem = (trace: WorkTrace) => window.since === 'event' || trace.work_item_id === window.work_item_id
  const used = window.since === 'event' ? (window.used ?? {}) : {}
  const { start, atStep } = windowBounds(events, window)
  // Used lines can be before the window: read from the start then, keeping only them before it.
  const from = Object.keys(used).length ? 0 : start
  const versions = versionsIn(events)
  const turns: OwnerWords[][] = []
  let agentLines: OwnerWords[] = []
  for (const [offset, event] of events.slice(from).entries()) {
    if (event.type !== 'work_trace' || !ofWorkItem(event)) continue
    const agent = agentWordsOfTrace(event)
    if (agent) agentLines.push({ event_id: event.id, at: event.at, by: 'agent', words: agent })
    const owner = wordsOfTrace(event)
    if (owner) {
      const usedHere = used[event.id]
      const index = from + offset
      const own = ownWordsOfTrace(event)
      const answers = answersOfTrace(event)
      const line: OwnerWords = {
        event_id: event.id,
        at: event.at,
        by: 'owner',
        words: owner,
        ...(usedHere ? { used: usedHere } : {}),
        ...(event.stage !== null && event.step !== null ? { at_step: stepNameOf(versions, event) } : {}),
        ...(index >= start && index < atStep ? { in_advance: true as const } : {}),
        ...(own ? { own_words: own } : {}),
        ...(answers ? { answers } : {}),
        ...(window.since === 'event' && window.item !== undefined && event.work_item_id === window.item ? { on_item: true as const } : {}),
      }
      if (index >= start || usedHere) turns.push([...agentLines.slice(-AGENT_LINES_BEFORE_OWNER), line])
      agentLines = []
    }
  }
  return turns.slice(-MAX_OWNER_WORDS).flat()
}
