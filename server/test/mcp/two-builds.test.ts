import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { projectKey } from '../../src/adapters/projects.js'
import { keepLocalPin, localPin } from '../../src/localPin.js'
import { stopProjectServer } from '../../src/projectServer.js'
import { markUpgrading } from '../../src/upgradeMark.js'
import { VERSION } from '../../src/version.js'
import { installBuild, installOldBuild, LATER } from '../builds.js'
import { call, openSession, runHook } from './sessions.js'
import { OBJECTIVE, pinByHand, tempDir, withoutClaudeConfig } from '../helpers.js'

// Sessions on real builds side by side, as Claude Code keeps a plugin's versions (round 36): each
// works on the build its project is pinned to, whatever build it started from.

const OLD = '0.31.0'
let cache: Awaited<ReturnType<typeof tempDir>>
let hasOld: boolean
let root: Awaited<ReturnType<typeof tempDir>>
let project: string
let place: { url: string; folder: string }
const clients: Client[] = []

const home = () => path.join(root.dir, 'home')
const projects = () => path.join(home(), 'projects')
const key = () => projectKey(place)
const env = () => ({ ...(withoutClaudeConfig(process.env, path.join(root.dir, 'claude')) as Record<string, string>), DRILLMASTER_HOME: home(), CLAUDE_PROJECT_DIR: project, DRILLMASTER_REVIEWER: 'none', DRILLMASTER_BROWSER: 'none' })
const stopServer = () => stopProjectServer(key(), env(), undefined, { exitWithinMs: 60_000, waitForSilent: true })
const servedBy = () => (JSON.parse(readFileSync(path.join(projects(), key(), 'daemon.json'), 'utf8')) as { version: string }).version
const pin = (version: string) => pinByHand(place.url, place.folder, version, root.dir)

const session = async (version: string) => {
  const client = await openSession(path.join(cache.dir, version), project, env())
  clients.push(client)
  return client
}
const start = (client: Client, ticket: string) => call(client, 'work_item_start', { key: ticket, title: 'an item', description: 'under test' })
const hook = (version: string, hookEvent: string, payload: object, extra: Record<string, string> = {}) => runHook(path.join(cache.dir, version), hookEvent, project, payload, { ...env(), ...extra })

beforeAll(async () => {
  cache = await tempDir('two-builds')
  installBuild(cache.dir)
  installBuild(cache.dir, LATER)
  hasOld = installOldBuild(cache.dir)
  return () => cache.remove()
}, 120_000)

beforeEach(async () => {
  root = await tempDir('two-builds-home')
  project = path.join(root.dir, 'work')
  mkdirSync(project)
  place = { url: path.join(root.dir, 'drillmaster.git'), folder: 'two' }
  execFileSync('git', ['init', '--bare', '--quiet', '--initial-branch=main', place.url])
}, 60_000)
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()))
  await stopServer().catch(() => {})
  await root.remove()
}, 90_000)

const setUp = async (version = VERSION) => {
  const client = await session(version)
  const done = await call(client, 'workflow_setup', { objective: OBJECTIVE.text, measures: OBJECTIVE.measures, drillmaster_repository: place.url, folder: place.folder })
  expect(done.isError).toBe(false)
  return client
}

describe('sessions on builds side by side', { timeout: 120_000 }, () => {
  it('an open session goes on, with its work item, on the build the pin moved to', async () => {
    const open = await setUp()
    expect(localPin(projects(), key())).toBe(VERSION)
    const token = /agent_token: (\S+)/.exec((await start(open, '#1')).text)![1]!
    await stopServer()
    await pin(LATER)
    keepLocalPin(projects(), key(), LATER)
    const status = await call(open, 'work_item_status', { token })
    expect(status).toMatchObject({ isError: false })
    expect(status.text).toContain(`changed from ${VERSION} to ${LATER} without a restart`)
    expect(servedBy()).toBe(LATER)
    expect((await call(open, 'work_item_status', { token })).text).not.toContain('without a restart')
  })

  it('a session on a newer plugin works on the pinned build, does not replace its server, and says a newer one waits', async () => {
    const open = await setUp()
    const brief = await hook(LATER, 'SessionStart', { session_id: 's-new', source: 'startup' })
    expect(brief.systemMessage).toContain(`Drillmaster ${LATER} is installed here, and this project is on ${VERSION}. Work goes on with ${VERSION}.`)
    expect(brief.hookSpecificOutput?.additionalContext).toMatch(/Drillmaster runs this project/)
    const newer = await session(LATER)
    expect(await start(newer, '#2')).toMatchObject({ isError: false })
    expect(servedBy()).toBe(VERSION)
    expect(await call(open, 'work_item_find')).toMatchObject({ isError: false })
  })

  it("an old session's start hook, as after a compaction, gives the usual brief once the pin moved", async () => {
    await setUp()
    await stopServer()
    await pin(LATER)
    keepLocalPin(projects(), key(), LATER)
    const brief = await hook(VERSION, 'SessionStart', { session_id: 's-old', source: 'compact' })
    expect(brief.systemMessage).toBeUndefined()
    expect(brief.hookSpecificOutput?.additionalContext).toMatch(/Drillmaster runs this project/)
    expect(servedBy()).toBe(LATER)
  })

  it('a session whose machine knows only an old pin finds the build another machine moved to', async () => {
    await setUp()
    await stopServer()
    await pin(LATER)
    expect(localPin(projects(), key())).toBe(VERSION)
    const fresh = await session(VERSION)
    expect(await start(fresh, '#3')).toMatchObject({ isError: false })
    expect(servedBy()).toBe(LATER)
    expect(localPin(projects(), key())).toBe(LATER)
  })

  it('without the pinned build on the machine, work is refused, as before', async () => {
    await setUp()
    await stopServer()
    const missing = `${VERSION.split('.')[0]}.100.0`
    await pin(missing)
    const refused = await start(await session(VERSION), '#4')
    expect(refused.isError).toBe(true)
    expect(refused.text).toContain(`pinned to Drillmaster ${missing}, newer than this plugin's ${VERSION}`)
  })

  it('holds a call while an upgrade runs, and says so at a session start that waited long enough', async () => {
    const open = await setUp()
    const release = markUpgrading(projects(), key())!
    try {
      let answered = false
      const held = call(open, 'work_item_find').then((result) => ((answered = true), result))
      await stopServer()
      const brief = await hook(VERSION, 'SessionStart', { session_id: 's-during', source: 'startup' }, { DRILLMASTER_TEST_UPGRADE_WAIT_MS: '500' })
      expect(brief.systemMessage).toMatch(/An upgrade of Drillmaster runs in this project/)
      expect(answered).toBe(false)
      // A session that opens meanwhile has its tools at once: without them it would never call, so never change.
      const opened = await session(VERSION)
      expect((await opened.listTools(undefined, { timeout: 15_000 })).tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(['work_item_status', 'drillmaster_upgrade']))
      expect(answered).toBe(false)
      expect(existsSync(path.join(projects(), key(), 'daemon.json'))).toBe(false)
      release()
      expect(await held).toMatchObject({ isError: false })
    } finally {
      release()
    }
    const { events } = (await (await fetch(`${JSON.parse(readFileSync(path.join(projects(), key(), 'daemon.json'), 'utf8')).url}/state?project=${encodeURIComponent(project)}`)).json()) as { events: { type: string; session_id?: string }[] }
    expect(events.filter((event) => event.session_id === 's-during').map((event) => event.type)).toContain('session_registered')
  })

  it('a session start that takes too long says so, and loses no event', async () => {
    await setUp()
    await stopServer()
    const brief = await hook(VERSION, 'SessionStart', { session_id: 's-late', source: 'startup' }, { DRILLMASTER_TEST_START_LIMIT_MS: '1' })
    expect(brief.systemMessage).toMatch(/Drillmaster's server did not start in time/)
    await call(await session(VERSION), 'work_item_find')
    const { events } = (await (await fetch(`${JSON.parse(readFileSync(path.join(projects(), key(), 'daemon.json'), 'utf8')).url}/state?project=${encodeURIComponent(project)}`)).json()) as { events: { type: string; session_id?: string }[] }
    expect(events.filter((event) => event.session_id === 's-late').map((event) => event.type)).toContain('session_registered')
  })

  it('passes on text with the line separators U+2028 and U+2029', async () => {
    const open = await setUp()
    const started = await call(open, 'work_item_start', { key: '#9', title: 'a\u2028b\u2029c', description: 'under test' })
    expect(started).toMatchObject({ isError: false })
    expect((await call(open, 'work_item_find')).text).toMatch(/a(\u2028|\\u2028)b/)
  })

  it('carries the real 0.31.0, which has no bridge, and follows the pin away from it', async (context) => {
    if (!hasOld) context.skip()
    const old = await setUp(OLD)
    await old.close()
    clients.splice(0)
    await stopServer()
    const newer = await session(VERSION)
    const token = /agent_token: (\S+)/.exec((await start(newer, '#5')).text)![1]!
    expect(servedBy()).toBe(OLD)
    expect(localPin(projects(), key())).toBe(OLD)
    // Another machine moves the pin; 0.31.0 keeps no file, so the next session must read it itself.
    await stopServer()
    await pin(VERSION)
    const next = await session(VERSION)
    expect(await call(next, 'work_item_status', { token })).toMatchObject({ isError: false })
    expect(servedBy()).toBe(VERSION)
  })
})
