import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { AgentRow, AgentsView } from '../types'
import { canOpen, groupsOf, linesAbovePrompt, nameOf, NO_ANSWER, rowText, sinceText, stateText, whyText } from './agents'
import { listening, type Server, type World } from './listen'

// Which agents need Owner (round 42, issue #120): a row above the prompt, and a panel. What each agent
// does comes from Drillmaster's server alone; this only shows it.
const PANE = { id: 'drillmaster-agents', title: 'Agents' }
const COMMAND = 'drillmaster-agents'
const CHECK_EVERY_MS = 5_000
/** How long each has waited is drawn again this often. */
const TICK_MS = 30_000
/** The longest a stream may last; the next one follows at once. */
const STREAM_MS = 600_000
const RAN_TIMEOUT_MS = 5_000
/** Tools that can run long once allowed. Not the web tools: to hook one keeps it from moving to the background. */
const LONG_TOOLS = ['Bash', 'PowerShell', /^mcp__/] as const

const agents = atom({ plugin: 'drillmaster', key: 'agents' } as const, { kind: 'nothing' } as AgentsView, { shape: 'agents-1' })
const now = atom({ plugin: 'drillmaster', key: 'now' } as const, 0)

const worldOf = ($: EngineInterface): World => ({
  now: () => $.clock.now(),
  sleep: ms => $.clock.sleep(ms),
  session: () => $.session.id(),
  async isProject() {
    const { CLAUDE_PROJECT_DIR } = await $.process.hookEnv()
    return CLAUDE_PROJECT_DIR !== undefined && (await $.fs.exists(`${CLAUDE_PROJECT_DIR}/.drillmaster`))
  },
  async findServer() {
    const { stdout } = await $.process.run(['node', `${$.plugin.root}/scripts/agents-server.mjs`], { env: await $.process.hookEnv() })
    return stdout.trim() ? (JSON.parse(stdout) as Server) : undefined
  },
  async *stream(url) {
    const feed = $.http.stream(url, { timeoutMs: STREAM_MS })
    for await (const { text } of feed) yield text ?? ''
    return (await feed.result).status
  },
  async show(view) {
    await tick($)
    await update($, agents, () => view)
  },
})

const tick = async ($: EngineInterface) => {
  const at = await $.clock.now()
  await update($, now, () => at)
}

/** Shows the agent's session in the desktop app. A mod has no function for it, so the system opens the app's own link. */
const open = ($: EngineInterface, appSession: string) => $.process.run(['node', `${$.plugin.root}/scripts/open-session.mjs`, appSession])

export const register: Register = on => {
  let listener: ReturnType<typeof listening> | undefined

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({ name: COMMAND, description: 'Show which agents of this project need you' })
    listener = listening(worldOf($))
    // It ends only when the mod is unloaded.
    void listener.run().catch(() => {})
    $.clock.every(CHECK_EVERY_MS, () => void listener?.check().catch(() => {}))
    $.clock.every(TICK_MS, () => void tick($).catch(() => {}))
    return started
  })

  // A call that was allowed waits no more, and no settings hook says so. Nothing here holds the call up.
  on('tool.run', { tool: LONG_TOOLS }, ($, e, next) => {
    const to = listener?.ranTo()
    if (to) {
      const body = JSON.stringify({ session: to.session, tool_use_id: e.tool_use_id })
      void $.http.fetch(to.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body, timeoutMs: RAN_TIMEOUT_MS }).catch(() => {})
    }
    return next(e)
  })

  on('command.run', { command: COMMAND }, async $ => {
    await $.ui.open(PANE)
    return { text: 'The agents are in the panel.' }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const view = await read($, agents)
    const text = rowText(view)
    if (e.props.hasSurvey || !text) return next(e)
    const { Box, Button, Text } = $.ui.resolve(e)
    const at = await read($, now)
    const here = await $.session.id()
    const { shown, more } = linesAbovePrompt(view, e.props.maxRows)
    const line = (agent: AgentRow) => {
      const appSession = canOpen(agent, here)
      return (
        <Box gap="sm" alignItems="center">
          <Text wrap="truncate-end">
            {nameOf(agent)} <Text dimColor>{agent.why}, {sinceText(agent, at)}</Text>
          </Text>
          {appSession && <Button key={`open-${agent.session_id}`} label="Open" onPress={() => open($, appSession)} />}
        </Box>
      )
    }
    return (
      <Box flexDirection="column" gap="xs">
        <Box gap="sm" alignItems="center">
          <Text bold={text !== NO_ANSWER} dimColor={text === NO_ANSWER} color={text === NO_ANSWER ? undefined : 'warning'}>
            {text}
          </Text>
          <Button key="show" label={more > 0 && shown.length > 0 ? `Show ${more} more` : 'Show'} onPress={() => $.ui.open(PANE)} />
        </Box>
        {shown.map(line)}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE.id }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const view = await read($, agents)
    const at = await read($, now)
    if (view.kind === 'no answer') return <Text>{NO_ANSWER}</Text>
    if (view.kind === 'nothing') return <Text dimColor>No agents to show: this folder is no Drillmaster project, or it runs an older Drillmaster.</Text>
    if (!view.agents.length) return <Text dimColor>No agent works on a work item now.</Text>

    const here = await $.session.id()
    const { waiting, others } = groupsOf(view.agents)
    const opener = (agent: AgentRow, isMain: boolean) => {
      const appSession = canOpen(agent, here)
      if (appSession) return <Button key={`open-${agent.session_id}`} label="Open" variant={isMain ? 'primary' : 'secondary'} onPress={() => open($, appSession)} />
      return agent.session_id === here ? <Text dimColor>this session</Text> : undefined
    }
    const card = (agent: AgentRow) => (
      <Box flexDirection="column" gap="xs" borderStyle="round" borderColor="warning" paddingX="md" paddingY="sm">
        <Box justifyContent="space-between" alignItems="center" gap="md">
          <Box flexShrink={1}>
            <Text bold wrap="truncate-end">{nameOf(agent)}</Text>
          </Box>
          <Text bold tabular color="warning">{sinceText(agent, at)}</Text>
        </Box>
        {agent.step !== null && <Text dimColor wrap="truncate-end">{agent.step}</Text>}
        <Box justifyContent="space-between" alignItems="center" gap="md">
          <Box flexShrink={1}>
            <Text>{whyText(agent)}</Text>
          </Box>
          {opener(agent, true)}
        </Box>
      </Box>
    )
    const quiet = (agent: AgentRow) => (
      <Box justifyContent="space-between" alignItems="center" gap="md">
        <Box flexShrink={1}>
          <Text wrap="truncate-end">{nameOf(agent)}</Text>
        </Box>
        <Box gap="md" alignItems="center">
          <Text dimColor tabular>{stateText(agent)}, {sinceText(agent, at)}</Text>
          {opener(agent, false)}
        </Box>
      </Box>
    )
    return (
      <Box flexDirection="column" gap="lg">
        {waiting.length > 0 && (
          <Box flexDirection="column" gap="sm">
            <Text bold size="heading" color="warning">{waiting.length === 1 ? '1 needs you' : `${waiting.length} need you`}</Text>
            {waiting.map(card)}
          </Box>
        )}
        {others.length > 0 && (
          <Box flexDirection="column" gap="sm">
            <Text bold dimColor>{waiting.length === 0 ? 'Nobody needs you' : others.length === 1 ? '1 other' : `${others.length} others`}</Text>
            {others.map(quiet)}
          </Box>
        )}
      </Box>
    )
  })
}
