import { createHash } from 'node:crypto'

/**
 * What each Claude Code session does now (round 42, issue #120), worked out from the events its hooks
 * hear and nothing else. It is no part of the project's log: it says how things are, not what happened.
 */

/** Hook events heard only for presence: they store nothing. Apart from HOOK_EVENTS, whose events also make traces. */
export const PRESENCE_HOOK_EVENTS = ['PermissionRequest', 'PostToolBatch', 'StopFailure', 'Interrupt'] as const

/** Something in a call that only Owner can answer. */
export interface Wait {
  for: 'question' | 'plan' | 'permission'
  since: string
}

export interface OpenCall {
  id: string
  /** The subagent that made it; null for the main agent. */
  agent: string | null
  tool: string
  /** Of its input, the hash only: presence holds nothing of what Owner and Agent say. */
  input: string
  waits: Wait | null
  /** It was allowed and runs, so it no longer waits for a permission. */
  ran?: true
}

export interface SessionPresence {
  turn: 'working' | 'ended'
  turn_since: string
  last_heard: string
  /** Its id in Claude's desktop app, which opens it there; none for a session in a terminal. */
  app_session?: string
  calls: OpenCall[]
  /** Each subagent heard, with the main agent's Agent calls that were open then: one of them may have started it. */
  agents: Record<string, { agent_calls: string[] }>
  /** The background work that still ran when a turn last ended. */
  background: string[]
  /** The session ended: only its next start, prompt or call brings it back, never an event that comes late. */
  gone?: true
}

/** By session id. */
export type Presence = Readonly<Record<string, SessionPresence>>

export type AgentState = 'needs_you' | 'background' | 'ended' | 'unknown' | 'working'

/** A working agent not heard for this long may have died: what it does is not known. */
export const UNKNOWN_AFTER_MS = 10 * 60_000

/** As the desktop app names its sessions. */
export const APP_SESSION = /^local_[0-9a-f-]{8,64}$/

const QUESTION_TOOLS: Readonly<Record<string, Wait['for']>> = { AskUserQuestion: 'question', ExitPlanMode: 'plan' }
/** The tool that starts a subagent, under its name now and before. */
const AGENT_TOOLS = new Set(['Agent', 'Task'])
/** What brings a session back that ended. */
const REVIVING = new Set(['SessionStart', 'UserPromptSubmit', 'PreToolUse'])

const textOf = (value: unknown) => (typeof value === 'string' && value ? value : undefined)
const listOf = (value: unknown) => (Array.isArray(value) ? (value as unknown[]) : [])
const idOf = (value: unknown, field: string) => (value && typeof value === 'object' ? textOf((value as Record<string, unknown>)[field]) : undefined)

/**
 * What a hook event heard only for presence is sent and kept as: who, which tool and which calls, and of
 * the input its hash. What was asked and answered stays where it is.
 */
export const presencePayload = ({ session_id, agent_id, tool_name, tool_input, tool_calls }: Readonly<Record<string, unknown>>) => ({
  session_id,
  ...(agent_id === undefined ? {} : { agent_id }),
  ...(tool_name === undefined ? {} : { tool_name, tool_input_hash: inputHash(tool_input) }),
  ...(tool_calls === undefined ? {} : { tool_calls: listOf(tool_calls).map((call) => ({ tool_use_id: idOf(call, 'tool_use_id') })) }),
})

/** The same for the same input, whatever the order of its fields. */
const inputHash = (input: unknown) => {
  const ordered = JSON.stringify(input ?? null, (_key, value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))) : value,
  )
  return createHash('sha256').update(ordered).digest('hex').slice(0, 16)
}

const newSession = (at: string): SessionPresence => ({ turn: 'ended', turn_since: at, last_heard: at, calls: [], agents: {}, background: [] })

/** What a hook event changes, for the event's own session. Returns the same object when it changes nothing. */
export function presenceAfter(presence: Presence, hookEvent: string, payload: Readonly<Record<string, unknown>>, at: string): Presence {
  const sessionId = textOf(payload.session_id)
  if (!sessionId) return presence
  const known = presence[sessionId]
  if (known?.gone && !REVIVING.has(hookEvent)) return presence
  if (!known && hookEvent === 'SessionEnd') return presence
  const session: SessionPresence = structuredClone(known && !known.gone ? known : newSession(at))
  if (at > session.last_heard) session.last_heard = at
  // It ends up in a command that opens it, so nothing else is kept.
  const appSession = textOf(payload.app_session)
  if (appSession && APP_SESSION.test(appSession)) session.app_session = appSession
  const agent = textOf(payload.agent_id) ?? null
  if (agent && !session.agents[agent]) {
    session.agents[agent] = { agent_calls: session.calls.filter((call) => call.agent === null && AGENT_TOOLS.has(call.tool)).map((call) => call.id) }
  }
  change(session, hookEvent, payload, agent, at)
  return { ...presence, [sessionId]: session }
}

function change(session: SessionPresence, hookEvent: string, payload: Readonly<Record<string, unknown>>, agent: string | null, at: string) {
  const turnIs = (turn: SessionPresence['turn']) => {
    // One that waited for a server can be older than what the turn did since.
    if (agent || at < session.turn_since || (session.turn === turn && turn === 'working')) return
    session.turn = turn
    session.turn_since = at
  }
  const closeCalls = (isClosed: (call: OpenCall) => boolean) => void (session.calls = session.calls.filter((call) => !isClosed(call)))
  switch (hookEvent) {
    case 'SessionStart':
      // A compact comes in the middle of a turn, which goes on.
      if (payload.source === 'compact') return
      session.calls = []
      session.agents = {}
      session.background = []
      return turnIs('ended')
    case 'SessionEnd':
      session.calls = []
      session.agents = {}
      session.background = []
      session.gone = true
      return
    case 'UserPromptSubmit':
      if (!agent) closeCalls((call) => call.agent === null)
      return turnIs('working')
    case 'PreToolUse': {
      const [id, tool] = [textOf(payload.tool_use_id), textOf(payload.tool_name)]
      if (id && tool) {
        const waits = QUESTION_TOOLS[tool]
        closeCalls((call) => call.id === id)
        session.calls.push({ id, agent, tool, input: inputHash(payload.tool_input), waits: waits ? { for: waits, since: at } : null })
      }
      return turnIs('working')
    }
    case 'PostToolUse':
    case 'PostToolUseFailure':
      return closeCalls((call) => call.id === payload.tool_use_id)
    case 'PostToolBatch': {
      // A call that was refused is named nowhere else.
      const done = new Set(listOf(payload.tool_calls).map((call) => idOf(call, 'tool_use_id')))
      return closeCalls((call) => done.has(call.id))
    }
    case 'PermissionRequest': {
      const call = askedCall(session, agent, textOf(payload.tool_name), textOf(payload.tool_input_hash) ?? inputHash(payload.tool_input))
      if (call && !call.waits) call.waits = { for: 'permission', since: at }
      return
    }
    case 'SubagentStop':
      if (!agent) return
      delete session.agents[agent]
      session.background = session.background.filter((id) => id !== agent)
      return closeCalls((call) => call.agent === agent)
    case 'Stop': {
      if (agent) return
      const tasks = Array.isArray(payload.background_tasks) ? payload.background_tasks.map((task) => idOf(task, 'id')).filter((id) => id !== undefined) : undefined
      const isOver = (id: string) => tasks !== undefined && !tasks.includes(id)
      closeCalls((call) => call.agent === null || isOver(call.agent))
      for (const id of Object.keys(session.agents)) if (isOver(id)) delete session.agents[id]
      session.background = tasks ?? []
      return turnIs('ended')
    }
    case 'StopFailure':
    case 'Interrupt': {
      if (agent) return
      // A subagent in the foreground ends with the turn: the Agent call it came from is still open.
      const open = new Set(session.calls.map((call) => call.id))
      const ended = new Set(Object.entries(session.agents).filter(([, { agent_calls }]) => agent_calls.some((id) => open.has(id))).map(([id]) => id))
      closeCalls((call) => call.agent === null || ended.has(call.agent))
      for (const id of ended) delete session.agents[id]
      return turnIs('ended')
    }
  }
}

/**
 * The call a permission prompt is about, which does not say so: one with the same input that has not
 * run. Have all of those run, the prompt was answered before it was heard. Without one, the latest call
 * of that tool that has not run: another plugin may have changed the input.
 */
function askedCall(session: SessionPresence, agent: string | null, tool: string | undefined, input: string) {
  const ofTool = session.calls.filter((call) => call.agent === agent && call.tool === tool)
  const same = ofTool.filter((call) => call.input === input)
  return same.length ? same.find((call) => !call.ran && !call.waits) ?? same.find((call) => !call.ran) : ofTool.findLast((call) => !call.ran)
}

/** A call was allowed and is about to run, as the mod heard: it waits no more, but is not done. */
export function presenceAfterRan(presence: Presence, sessionId: string, toolUseId: string): Presence {
  const session = presence[sessionId]
  const call = session?.calls.find((call) => call.id === toolUseId)
  if (!session || !call || call.ran) return presence
  const calls = session.calls.map((one) => (one === call ? { ...one, ran: true as const, waits: one.waits?.for === 'permission' ? null : one.waits } : one))
  return { ...presence, [sessionId]: { ...session, calls } }
}

const WAITS_FOR: Readonly<Record<Wait['for'], (tool: string) => string>> = {
  question: () => 'asks a question',
  plan: () => 'has a plan for you to approve',
  permission: (tool) => `wants permission for ${readableTool(tool)}`,
}

/** `mcp__server__tool` as people say it. */
const readableTool = (tool: string) => {
  const [, server, name] = /^mcp__(.+?)__(.+)$/.exec(tool) ?? []
  return server && name ? `${name} (${server})` : tool
}

export interface StateNow {
  state: AgentState
  /** What needs Owner; null when nothing does. */
  why: string | null
  since: string
}

/**
 * What a session does now. `decision`: what Owner decides on its work item, if anything waits: it
 * counts only once the turn has ended, as Agent may still be telling Owner about it.
 */
export function stateNow(session: SessionPresence, decision: string | null, now: string): StateNow {
  const [waiting] = session.calls.filter((call) => call.waits).sort((a, b) => (a.waits!.since < b.waits!.since ? -1 : 1))
  if (waiting) return { state: 'needs_you', why: WAITS_FOR[waiting.waits!.for](waiting.tool), since: waiting.waits!.since }
  if (session.turn === 'ended') {
    if (decision) return { state: 'needs_you', why: decision, since: session.turn_since }
    return { state: session.background.length ? 'background' : 'ended', why: null, since: session.turn_since }
  }
  if (Date.parse(now) - Date.parse(session.last_heard) >= UNKNOWN_AFTER_MS) return { state: 'unknown', why: null, since: session.last_heard }
  return { state: 'working', why: null, since: session.turn_since }
}
