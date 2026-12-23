import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { world } from '../api/localBufferWorld.js'
import { LATER } from '../builds.js'
import { pinByHand } from '../helpers.js'
import { machine, servedBy, session, until } from './upgradeWorld.js'
import { VERSION } from '../../src/version.js'
import { openSession } from './sessions.js'

// The MCP program of the pinned build hangs, though its server works (round 36, D1): a new session
// still opens, in the time Claude Code gives it, and harms no other session. Its own plugin is newer than
// the pin, as after an update of the plugin: only then could its build replace the pinned one's server.

/** Claude Code gives up on an MCP server that takes longer to open. */
const CLAUDE_CODE_WAITS_MS = 30_000

const runs = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** Makes a build's `cli.js mcp` neither answer nor end with its input; gives the pids of those started. */
function hang(root: string) {
  const bundle = path.join(root, 'server', 'bundle')
  const pids = path.join(root, 'hanging.txt')
  renameSync(path.join(bundle, 'cli.js'), path.join(bundle, 'cli-real.js'))
  writeFileSync(
    path.join(bundle, 'cli.js'),
    `import { appendFileSync } from 'node:fs'
if (process.argv[2] === 'mcp') {
  appendFileSync(${JSON.stringify(pids)}, process.pid + '\\n')
  setInterval(() => {}, 60_000)
} else await import('./cli-real.js')
`,
  )
  return () => readFileSync(pids, 'utf8').split('\n').filter(Boolean).map(Number)
}

describe('a pinned build whose MCP program hangs', { timeout: 120_000 }, () => {
  it('lets a new session open in time with its tools, leaves the server alone, and is not left running', async () => {
    const w = await world('hangs')
    await pinByHand(w.remote, 'shop', VERSION, w.dir)
    const on = machine(w, 'w_a', { installed: [VERSION, LATER] })
    const other = await session(on, 's-other', VERSION)
    expect((await other.call('work_item_find')).isError).toBe(false)
    expect(servedBy(on)).toBe(VERSION)
    const serverOf = () => (JSON.parse(readFileSync(path.join(on.projects, on.key, 'daemon.json'), 'utf8')) as { pid: number }).pid
    const server = serverOf()

    const hanging = hang(path.join(on.market, 'cache', VERSION))
    const from = Date.now()
    const client = await openSession(path.join(on.market, 'cache', LATER), on.project, on.env)
    on.clients.push(client)
    const { tools } = await client.listTools()
    expect(Date.now() - from).toBeLessThan(CLAUDE_CODE_WAITS_MS)
    expect(tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(['work_item_start', 'drillmaster_upgrade']))
    expect(serverOf()).toBe(server)
    expect(runs(server)).toBe(true)
    expect(hanging()).toHaveLength(1)
    await until(() => hanging().every((pid) => !runs(pid)))
  })
})
