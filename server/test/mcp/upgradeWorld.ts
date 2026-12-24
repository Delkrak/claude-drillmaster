import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { afterEach, beforeAll } from 'vitest'
import { stopProjectServer } from '../../src/projectServer.js'
import { VERSION } from '../../src/version.js'
import { git, type world } from '../api/localBufferWorld.js'
import { installBuild, installOldBuild, LATER } from '../builds.js'
import { tempDir, withoutClaudeConfig } from '../helpers.js'
import { call, openSession, runHook } from './sessions.js'

// Machines and sessions for the whole upgrade, with real processes and a stand-in for `claude` (round 36, D5 to D7): Owner types
// the command in one session, and every open session goes on with the new build.

export const OLD = '0.31.0'
const FAKE_CLAUDE = path.join(import.meta.dirname, '..', 'fakeClaude.mjs')
export const UPGRADE = '/drillmaster:upgrade'
let releases: Awaited<ReturnType<typeof tempDir>>
export let hasOld: boolean

beforeAll(async () => {
  releases = await tempDir('releases')
  installBuild(releases.dir)
  installBuild(releases.dir, LATER)
  hasOld = installOldBuild(releases.dir)
  return () => releases.remove()
}, 120_000)

interface Machine {
  market: string
  env: Record<string, string>
  project: string
  projects: string
  key: string
  clients: Client[]
}
const machines: Machine[] = []
afterEach(async () => {
  for (const { clients, key, env } of machines.splice(0)) {
    await Promise.all(clients.map((client) => client.close()))
    await stopProjectServer(key, env, undefined, { exitWithinMs: 60_000, waitForSilent: true }).catch(() => {})
  }
}, 90_000)

/** A machine with the plugin installed at `installed`, and a marketplace that has `newest`. */
export function machine(w: Awaited<ReturnType<typeof world>>, name: string, { installed = [VERSION], newest = LATER, env = {} }: { installed?: string[]; newest?: string; env?: Record<string, string> } = {}): Machine {
  const market = path.join(w.dir, `market-${name}`)
  for (const version of installed) cpSync(path.join(releases.dir, version), path.join(market, 'cache', version), { recursive: true })
  mkdirSync(path.join(market, 'marketplace', '.claude-plugin'), { recursive: true })
  writeFileSync(path.join(market, 'marketplace', '.claude-plugin', 'marketplace.json'), JSON.stringify({ plugins: [{ name: 'drillmaster', version: newest, source: './' }] }))
  if (!existsSync(path.join(market, 'releases'))) cpSync(path.join(releases.dir, LATER), path.join(market, 'releases', LATER), { recursive: true })
  const home = path.dirname(w.homeOf(name))
  const made: Machine = {
    market,
    project: w.work,
    projects: w.homeOf(name),
    key: w.key,
    clients: [],
    env: { ...(withoutClaudeConfig(process.env, path.join(w.dir, 'claude')) as Record<string, string>), DRILLMASTER_HOME: home, CLAUDE_PROJECT_DIR: w.work, DRILLMASTER_REVIEWER: 'claude', DRILLMASTER_CLAUDE: FAKE_CLAUDE, DRILLMASTER_BROWSER: 'none', FAKE_MARKET: market, ...env },
  }
  machines.push(made)
  return made
}

/** One Claude Code session: its connection and its hooks, both of the plugin version it started on. */
export async function session(on: Machine, id: string, version = VERSION) {
  const root = path.join(on.market, 'cache', version)
  const client = await openSession(root, on.project, on.env)
  on.clients.push(client)
  let calls = 0
  const hook = (event: string, payload: object = {}) => runHook(root, event, on.project, { session_id: id, ...payload }, on.env)
  return {
    hook,
    call: (name: string, args: Record<string, unknown> = {}) => call(client, name, args),
    types: (prompt: string) => hook('UserPromptSubmit', { prompt }),
    /** Agent calls the upgrade tool: its hook runs first. */
    async upgrade(more: object = {}) {
      const toolUseId = `toolu_${id}_${++calls}`
      await hook('PreToolUse', { tool_name: 'mcp__plugin_drillmaster_drillmaster__drillmaster_upgrade', tool_use_id: toolUseId, tool_input: {}, ...more })
      return call(client, 'drillmaster_upgrade', {}, toolUseId)
    },
  }
}

export const servedBy = (on: Machine) => (JSON.parse(readFileSync(path.join(on.projects, on.key, 'daemon.json'), 'utf8')) as { version: string }).version
export const pinOf = (remote: string) => (JSON.parse(git(remote, 'show', 'main:shop/drillmaster.json')) as { drillmaster_version: string }).drillmaster_version
export const claudeCalls = (on: Machine) => (existsSync(path.join(on.market, 'calls.log')) ? readFileSync(path.join(on.market, 'calls.log'), 'utf8') : '')
export const until = async (condition: () => boolean) => {
  for (const deadline = Date.now() + 30_000; !condition(); ) {
    if (Date.now() > deadline) throw new Error('timed out')
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}
export const tokenIn = (text: string) => /agent_token: (\S+)/.exec(text)![1]!
export const eventsOf = async (on: Machine) => {
  const { url } = JSON.parse(readFileSync(path.join(on.projects, on.key, 'daemon.json'), 'utf8')) as { url: string }
  return ((await (await fetch(`${url}/state?idle=1&project=${encodeURIComponent(on.project)}`)).json()) as { events: { id: string; type: string; session_id?: string; hook?: string; prompt?: string }[] }).events
}
