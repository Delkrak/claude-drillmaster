/** One agent that holds a work item, as Drillmaster's server lists it. */
export type AgentRow = {
  session_id: string
  /** Its id in Claude's desktop app, which can open it; null for a session in a terminal. */
  app_session: string | null
  key: string | null
  title: string
  step: string | null
  state: 'needs_you' | 'background' | 'ended' | 'unknown' | 'working'
  why: string | null
  since: string
  last_heard: string
}

/**
 * What the row and the panel show: nothing (no Drillmaster project, or one that runs an older
 * Drillmaster), that the server does not answer, or the agents as the server last sent them.
 */
export type AgentsView = { kind: 'nothing' } | { kind: 'no answer' } | { kind: 'agents'; need_you: number; agents: AgentRow[] }

declare module 'claude-code' {
  interface PluginState {
    drillmaster: { agents: Shaped<AgentsView>; now: number }
  }
}
