import type { AgentRow, AgentsView } from '../types'

/** The form of the server's list that this mod knows. Of another one it shows nothing. */
const FORMAT = 1

/** What one message of the server says: who needs Owner; that it is not known yet; or something this mod does not know. */
export type Message = Extract<AgentsView, { kind: 'agents' }> | 'not known' | 'other form'

/** Takes messages out of a stream's pieces: one piece can hold half a message, or several. */
export const messageReader = () => {
  let rest = ''
  return (piece: string): Message[] => {
    const parts = (rest + piece).replace(/\r\n/g, '\n').split('\n\n')
    rest = parts.pop() ?? ''
    return parts.flatMap((part) => {
      const data = part.split('\n').filter((line) => line.startsWith('data:')).map((line) => line.slice('data:'.length).trim()).join('\n')
      return data ? [messageOf(data)] : []
    })
  }
}

const messageOf = (data: string): Message => {
  try {
    const list = JSON.parse(data) as { format?: unknown; need_you?: unknown; agents?: unknown }
    if (list.format !== FORMAT || !Array.isArray(list.agents)) return 'other form'
    return typeof list.need_you === 'number' ? { kind: 'agents', need_you: list.need_you, agents: list.agents as AgentRow[] } : 'not known'
  } catch {
    return 'other form'
  }
}

export const NO_ANSWER = 'Drillmaster does not answer: agents unknown'

/** The text of the row above the prompt; undefined hides it. */
export const rowText = (view: AgentsView): string | undefined => {
  if (view.kind === 'no answer') return NO_ANSWER
  if (view.kind === 'nothing' || view.need_you === 0) return undefined
  return view.need_you === 1 ? '1 agent needs you' : `${view.need_you} agents need you`
}

/** The agents in the two groups of the panel; the server sends them in order, the longest wait first. */
export const groupsOf = (agents: readonly AgentRow[]) => ({ waiting: agents.filter(needsYou), others: agents.filter((agent) => !needsYou(agent)) })
const needsYou = (agent: AgentRow) => agent.state === 'needs_you'

/** At most this many have a line of their own above the prompt. */
const MOST_LINES = 3

/** Who has a line above the prompt, where `rows` lines fit, and how many more wait. */
export const linesAbovePrompt = (view: AgentsView, rows: number) => {
  if (view.kind !== 'agents') return { shown: [], more: 0 }
  const { waiting } = groupsOf(view.agents)
  const shown = waiting.slice(0, Math.max(0, Math.min(MOST_LINES, rows - 1)))
  return { shown, more: waiting.length - shown.length }
}

/** The app's id of the session to open: none for a session in a terminal, nor for the one Owner is in. */
export const canOpen = (agent: AgentRow, here: string) => (agent.session_id !== here && /^local_[0-9a-f-]{8,64}$/.test(agent.app_session ?? '') ? agent.app_session! : undefined)

export const nameOf = (agent: AgentRow) => (agent.key ? `${agent.key}  ${agent.title}` : agent.title)

/** What an agent waits for, as a sentence. */
export const whyText = (agent: AgentRow) => (agent.why ? agent.why[0]!.toUpperCase() + agent.why.slice(1) : 'Needs you')

const STATES: Record<AgentRow['state'], string> = { needs_you: 'needs you', background: 'in background', ended: 'ended', unknown: 'silent', working: 'works' }
export const stateText = (agent: AgentRow) => STATES[agent.state]

/** How long it has been so. */
export const sinceText = (agent: AgentRow, now: number) => durationText(now - Date.parse(agent.since))

export const durationText = (ms: number) => {
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return '< 1 min'
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? `${hours} h ${minutes % 60} min` : `${Math.floor(hours / 24)} d ${hours % 24} h`
}
