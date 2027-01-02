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

export const nameOf = (agent: AgentRow) => (agent.key ? `${agent.key} ${agent.title}` : agent.title)

const DOES: Record<AgentRow['state'], string> = { needs_you: 'needs you', background: 'waits for background work', ended: 'ended its turn', unknown: 'not heard from', working: 'works' }

/** What an agent does, and for how long, such as "needs you: a question, 4 min". */
export const doesText = (agent: AgentRow, now: number) => `${DOES[agent.state]}${agent.why ? `: ${agent.why}` : ''}, ${durationText(now - Date.parse(agent.since))}`

export const durationText = (ms: number) => {
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return 'less than a minute'
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? `${hours} h ${minutes % 60} min` : `${Math.floor(hours / 24)} d ${hours % 24} h`
}
