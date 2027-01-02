import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FilePresenceStore } from '../../src/adapters/presenceStore.js'
import { folderKey } from '../../src/adapters/projects.js'
import { keepHookWaiting, NodeWaitingHooks, WAITING_PRESENCE_FOLDER, waitingHooksFolder } from '../../src/adapters/waitingHooks.js'
import { Agents, RECONNECT_AFTER_START_MS, RECONNECT_MS, SILENT_WITHOUT_MOD_MS, type AgentList } from '../../src/agents.js'
import { Drillmaster } from '../../src/app.js'
import { listen, type RunningServer } from '../../src/daemon/http.js'
import { OBJECTIVE, ownerDecides, seedWorkflow, TEST_REPOSITORY, tempDir, testPorts, WORKFLOW_2 } from '../helpers.js'

// Which agents need Owner (round 42, issue #120): what the server tells the mod of each session.
const TOOL = (name: string) => `mcp__plugin_drillmaster_drillmaster__${name}`
const T0 = Date.parse('2027-01-02T10:00:00Z')

let root: Awaited<ReturnType<typeof tempDir>>
let ports: ReturnType<typeof testPorts>
let app: Drillmaster
let project = ''
let key = ''
let projectCount = 0
let callCount = 0
let holds = true

const newServer = () => new Drillmaster({ ...ports }, { mayTrim: () => holds })

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'], now: T0 })
  holds = true
  root = await tempDir('agents')
  ports = { ...testPorts(), waitingHooks: new NodeWaitingHooks(root.dir), waitingPresence: new NodeWaitingHooks(root.dir, WAITING_PRESENCE_FOLDER), presence: new FilePresenceStore(root.dir) }
  project = `/projects/agents-${++projectCount}`
  key = folderKey(project)
  await seedWorkflow(ports, project, WORKFLOW_2)
  app = newServer()
})
afterEach(async () => {
  vi.useRealTimers()
  await app.idle()
  // A save under way ends before its folder is removed.
  await app.saveAgents(key)
  await root.remove()
})

const hook = (session: string, event: string, payload: Record<string, unknown> = {}, of = app) => of.hook(project, event, { session_id: session, ...payload })
async function call(session: string, name: string, args: Record<string, unknown>) {
  const ids = { tool_use_id: `toolu_${++callCount}` }
  await hook(session, 'PreToolUse', { tool_name: TOOL(name), tool_input: args, ...ids })
  const result = await app.callTool(project, name, args, ids.tool_use_id)
  expect(result.isError, result.content[0]!.text as string).not.toBe(true)
  await hook(session, 'PostToolUse', { tool_name: TOOL(name), tool_input: args, tool_response: [{ type: 'text', text: result.content[0]!.text }], ...ids })
  return result.structuredContent as { agent_token: string }
}
const start = (session: string, name: string) => call(session, 'work_item_start', { key: name, title: `work on ${name}`, description: 'd' })
const asks = (session: string, id = 'q1', of = app) => hook(session, 'PreToolUse', { tool_name: 'AskUserQuestion', tool_input: {}, tool_use_id: id }, of)
const answered = (session: string, id = 'q1', of = app) => hook(session, 'PostToolUse', { tool_name: 'AskUserQuestion', tool_input: {}, tool_response: {}, tool_use_id: id }, of)

/** Lets what was started run: the lists are made after a few turns of the event loop. */
const settle = async () => {
  for (let turn = 0; turn < 20; turn++) await new Promise((resolve) => setImmediate(resolve))
}
const pass = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms)
  await settle()
}

/** A mod that listens, for a session of its own unless one is named. */
function listenAs(session = 'watcher', of = app) {
  const lists: AgentList[] = []
  const stop = of.watchAgents(key, session, (list) => lists.push(list))
  return {
    lists,
    stop,
    async now() {
      await settle()
      return lists.at(-1)
    },
    async rows() {
      return (await this.now())!.agents.map((row) => `${row.key} ${row.state}${row.why ? `: ${row.why}` : ''}`)
    },
  }
}

describe('the list', () => {
  it('has the sessions that hold a work item, and no others', async () => {
    const mod = listenAs()
    expect(await mod.now()).toEqual({ format: 1, need_you: 0, agents: [] })
    await start('s1', 'ABC-1')
    await hook('free', 'UserPromptSubmit', { prompt: 'hi' })
    await asks('free')
    const list = (await mod.now())!
    expect(list).toMatchObject({ need_you: 0, agents: [{ session_id: 's1', key: 'ABC-1', title: 'work on ABC-1', step: 'build "run the tests"', state: 'working', why: null }] })
    expect(list.agents).toHaveLength(1)
    await call('s1', 'work_item_stop', { token: (await call('s1', 'work_item_resume', { key: 'ABC-1' })).agent_token, why: 'later' })
    expect(await mod.rows()).toEqual([])
  })

  it('has the id the desktop app knows a session by, when it is one', async () => {
    const mod = listenAs()
    await start('s1', 'ABC-1')
    const appSession = async () => (await mod.now())!.agents[0]!.app_session
    expect(await appSession()).toBeNull()
    for (const wrong of ['local_1234abcd" & calc', 'https://example.com', 7]) await app.hook(project, 'PreToolUse', { session_id: 's1', app_session: 'local_11111111' }, wrong)
    expect(await appSession()).toBeNull()
    await app.hook(project, 'PreToolUse', { session_id: 's1' }, 'local_4d433c8d-52b1-450c-96e8-07abde19360a')
    await hook('s1', 'Stop')
    expect(await appSession()).toBe('local_4d433c8d-52b1-450c-96e8-07abde19360a')
  })

  it('names no step in a project whose workflow has none', async () => {
    ports.store = testPorts().store
    app = newServer()
    await app.init(project, OBJECTIVE, { url: TEST_REPOSITORY })
    key = app.projectKeyOf(project)!
    const mod = listenAs()
    await start('s1', 'ABC-1')
    expect((await mod.now())!.agents).toMatchObject([{ key: 'ABC-1', step: null }])
  })

  it('counts a question until it is answered, the longest wait first', async () => {
    const mod = listenAs()
    for (const [session, name] of [['s1', 'ABC-1'], ['s2', 'ABC-2'], ['s3', 'ABC-3']] as const) await start(session, name)
    vi.setSystemTime(T0 + 1000)
    await asks('s3')
    vi.setSystemTime(T0 + 2000)
    await asks('s2')
    expect(await mod.rows()).toEqual(['ABC-3 needs_you: asks a question', 'ABC-2 needs_you: asks a question', 'ABC-1 working'])
    expect((await mod.now())!.need_you).toBe(2)
    await answered('s3')
    expect((await mod.now())!.need_you).toBe(1)
  })

  it('counts an Owner gate after the turn, and not while the agent works', async () => {
    const mod = listenAs()
    const { agent_token: token } = await start('s1', 'ABC-1')
    await call('s1', 'work_item_gate', { token, step: 'build "run the tests"', text: 'green', self_check_report: [] })
    await call('s1', 'work_item_gate', { token, step: 'build "say what the pull request changes"', text: 'PR #1' })
    expect(await mod.rows()).toEqual(['ABC-1 working'])
    await hook('s1', 'Stop', { background_tasks: [] })
    expect(await mod.rows()).toEqual(['ABC-1 needs_you: waits at an Owner gate'])
    await ownerDecides(app, project, () => 'Approve')
    await hook('s1', 'Stop', { background_tasks: [] })
    expect(await mod.rows()).toEqual(['ABC-1 ended'])
  })

  it('is sent again only when it changed, and as an agent becomes unknown with time alone', async () => {
    const mod = listenAs()
    await start('s1', 'ABC-1')
    listenAs('s1')
    await mod.now()
    const before = mod.lists.length
    await hook('s1', 'PostToolUse', { tool_name: 'Read', tool_input: {}, tool_response: 'x', tool_use_id: 't9' })
    await settle()
    expect(mod.lists).toHaveLength(before)
    await pass(10 * 60_000 + 30_000)
    expect(await mod.rows()).toEqual(['ABC-1 unknown'])
  })

  it('comes while the project is locked', async () => {
    await start('s1', 'ABC-1')
    let free = () => {}
    const held = (app as unknown as { withProjectLock(dir: string, work: () => Promise<void>): Promise<void> }).withProjectLock(project, () => new Promise<void>((resolve) => (free = resolve)))
    const mod = listenAs()
    await settle()
    // The hook waits for the lock; what the agent does is known at once.
    const waiting = asks('s1')
    expect(await mod.rows()).toEqual(['ABC-1 needs_you: asks a question'])
    free()
    await held
    await waiting
  })

  it('stores nothing for the events that only presence hears', async () => {
    await start('s1', 'ABC-1')
    const before = (await app.events(project)).length
    for (const event of ['PermissionRequest', 'PostToolBatch', 'StopFailure', 'Interrupt']) {
      expect(await hook('s1', event, { tool_name: 'Bash', tool_input: {}, tool_calls: [] })).toEqual({ stored: 0, output: undefined })
    }
    expect(await app.events(project)).toHaveLength(before)
    await expect(hook('s1', 'Nonsense')).rejects.toThrow('Unknown hook event')
  })

  it('a failure in it never changes the answer of a hook', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(ports.waitingPresence!, 'list').mockImplementation(() => {
      throw new Error('broken')
    })
    expect(await hook('s1', 'UserPromptSubmit', { prompt: 'x' })).toMatchObject({ stored: 2 })
    expect(error).toHaveBeenCalled()
    vi.restoreAllMocks()
  })
})

describe('a connection', () => {
  const question = async () => {
    await start('s1', 'ABC-1')
    await asks('s1')
  }

  it('that closes takes its session off after 10 seconds, unless it comes back', async () => {
    await question()
    const mod = listenAs()
    const own = listenAs('s1')
    own.stop()
    await pass(RECONNECT_MS - 1)
    expect(await mod.rows()).toHaveLength(1)
    const again = listenAs('s1')
    await pass(RECONNECT_MS)
    expect(await mod.rows()).toHaveLength(1)
    again.stop()
    await pass(RECONNECT_MS)
    expect(await mod.rows()).toEqual([])
    listenAs('s1')
    expect(await mod.rows()).toHaveLength(1)
  })

  it('that closes changes nothing while another of the session is open', async () => {
    await question()
    const mod = listenAs()
    const old = listenAs('s1')
    listenAs('s1')
    old.stop()
    old.stop()
    await pass(RECONNECT_MS * 2)
    expect(await mod.rows()).toHaveLength(1)
  })

  it('that closed while the session goes on without its mod hides nothing', async () => {
    await start('s1', 'ABC-1')
    const mod = listenAs()
    listenAs('s1').stop()
    vi.setSystemTime(Date.now() + 5000)
    await asks('s1')
    await pass(RECONNECT_MS * 2)
    expect(await mod.rows()).toEqual(['ABC-1 needs_you: asks a question'])
    await pass(SILENT_WITHOUT_MOD_MS)
    expect(await mod.rows()).toEqual([])
  })

  it('of a session that is not known, or that ended, makes no row', async () => {
    await question()
    const mod = listenAs()
    await hook('s1', 'SessionEnd', { reason: 'other' })
    listenAs('s1')
    listenAs('nobody')
    expect(await mod.rows()).toEqual([])
  })
})

describe('after a restart', () => {
  /** The server stops as it should, and another takes the project. */
  const restart = async ({ saved = true } = {}) => {
    if (saved) await app.saveAgents(key)
    await app.idle()
    app = newServer()
    return app
  }

  it('a question that is still open counts, and one answered meanwhile does not', async () => {
    await start('s1', 'ABC-1')
    await start('s2', 'ABC-2')
    await asks('s1', 'q1')
    await asks('s2', 'q2')
    await restart()
    keepHookWaiting(root.dir, key, 'PostToolUse', { session_id: 's1', tool_name: 'AskUserQuestion', tool_input: {}, tool_response: {}, tool_use_id: 'q1' })
    expect(await listenAs().rows()).toEqual(['ABC-2 needs_you: asks a question', 'ABC-1 working'])
  })

  it('an answer kept in a file counts also when the first visitor is a tool call, which removes the file', async () => {
    await start('s1', 'ABC-1')
    await asks('s1')
    await restart()
    keepHookWaiting(root.dir, key, 'PostToolUse', { session_id: 's1', tool_name: 'AskUserQuestion', tool_input: {}, tool_response: {}, tool_use_id: 'q1' })
    await app.callTool(project, 'work_item_find', {}, 'toolu_any')
    expect(readdirSync(waitingHooksFolder(root.dir, key))).toEqual([])
    expect(await listenAs().rows()).toEqual(['ABC-1 working'])
  })

  it('a question kept in a file counts, and its answer that comes live ends it', async () => {
    await start('s1', 'ABC-1')
    await restart()
    keepHookWaiting(root.dir, key, 'PreToolUse', { session_id: 's1', tool_name: 'AskUserQuestion', tool_input: {}, tool_use_id: 'q1' })
    const mod = listenAs()
    expect(await mod.rows()).toEqual(['ABC-1 needs_you: asks a question'])
    await answered('s1')
    expect(await mod.rows()).toEqual(['ABC-1 working'])
  })

  it('a file that stays is taken in once, also by the next server', async () => {
    await start('s1', 'ABC-1')
    vi.spyOn(ports.waitingHooks!, 'remove').mockImplementation(() => {
      throw new Error('EBUSY')
    })
    keepHookWaiting(root.dir, key, 'PreToolUse', { session_id: 's1', tool_name: 'AskUserQuestion', tool_input: {}, tool_use_id: 'q1' })
    await answered('s1')
    await restart()
    expect(await listenAs().rows()).toEqual(['ABC-1 working'])
    vi.restoreAllMocks()
  })

  it('a prompt and a refusal kept for presence alone count, and their files go once they are saved', async () => {
    await start('s1', 'ABC-1')
    await start('s2', 'ABC-2')
    for (const session of ['s1', 's2']) await hook(session, 'PreToolUse', { tool_name: 'Bash', tool_input: { command: 'x' }, tool_use_id: `b-${session}` })
    await hook('s2', 'PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'x' } })
    await restart()
    const keep = (event: string, payload: object) => keepHookWaiting(root.dir, key, event, payload, new Date(), WAITING_PRESENCE_FOLDER)
    keep('PermissionRequest', { session_id: 's1', tool_name: 'Bash', tool_input: { command: 'x' } })
    keep('Interrupt', { session_id: 's2', reason: 'permission_denied' })
    expect(await listenAs().rows()).toEqual(['ABC-1 needs_you: wants permission for Bash', 'ABC-2 ended'])
    await app.saveAgents(key)
    expect(readdirSync(waitingHooksFolder(root.dir, key, WAITING_PRESENCE_FOLDER))).toEqual([])
  })

  it('a session that crashed does not come back, also when its mod connected before its start was heard', async () => {
    const own = listenAs('s1')
    await hook('s1', 'SessionStart', { source: 'startup' })
    await start('s1', 'ABC-1')
    await asks('s1')
    await app.saveAgents(key)
    own.stop()
    await restart({ saved: false })
    const mod = listenAs()
    expect(await mod.rows()).toHaveLength(1)
    await pass(RECONNECT_AFTER_START_MS)
    expect(await mod.rows()).toEqual([])
  })

  it('an agent that has waited for a day is still there, while its mod comes back', async () => {
    const own = listenAs('s1')
    await start('s1', 'ABC-1')
    await asks('s1')
    await pass(24 * 60 * 60_000)
    await app.saveAgents(key)
    own.stop()
    // The stop ends every stream, then saves once more.
    await app.saveAgents(key, { stopping: true })
    await restart({ saved: false })
    app.takeUpAgents(key)
    await app.saveAgents(key)
    listenAs('s1')
    expect(await listenAs().rows()).toEqual(['ABC-1 needs_you: asks a question'])
  })

  it('what is heard before the server holds the project waits, and comes after what was saved', async () => {
    await start('s1', 'ABC-1')
    await asks('s1')
    await app.saveAgents(key)
    holds = false
    app = newServer()
    await answered('s1')
    const mod = listenAs()
    expect(await mod.now()).toMatchObject({ need_you: null })
    holds = true
    app.takeUpAgents(key)
    expect(await mod.rows()).toEqual(['ABC-1 working'])
  })

  it('a server that no longer holds the project saves only when it is asked to as it stops', async () => {
    await start('s1', 'ABC-1')
    await app.saveAgents(key)
    const saved = () => readFileSync(path.join(root.dir, key, 'presence.json'), 'utf8')
    const before = saved()
    holds = false
    await asks('s1')
    await app.saveAgents(key)
    expect(saved()).toBe(before)
    await app.saveAgents(key, { stopping: true })
    expect(saved()).not.toBe(before)
  })

  it('saves by itself within a second', async () => {
    await start('s1', 'ABC-1')
    await pass(1000)
    await vi.waitFor(() => expect(new FilePresenceStore(root.dir).load(key)?.sessions).toHaveProperty('s1'))
  })

  it('a saved file of another form, or a broken one, is as none', async () => {
    mkdirSync(path.join(root.dir, key), { recursive: true })
    for (const text of ['{', '{"format":99}', '[]', 'null']) {
      writeFileSync(path.join(root.dir, key, 'presence.json'), text)
      expect(new FilePresenceStore(root.dir).load(key)).toBeUndefined()
    }
  })
})

describe('a log that is not loaded', () => {
  it('gives "not known", never 0, and the list once it is in', async () => {
    let state: Awaited<ReturnType<Drillmaster['state']>> | undefined
    await start('s1', 'ABC-1')
    const loaded = await app.state(project)
    const agents = new Agents({ state: async () => state, holds: () => true })
    const lists: AgentList[] = []
    agents.heard(key, 'UserPromptSubmit', { session_id: 's1' })
    agents.connect(key, 's1', (list) => lists.push(list))
    await settle()
    expect(lists).toEqual([{ format: 1, need_you: null, agents: [] }])
    state = loaded
    agents.look(key)
    await settle()
    expect(lists.at(-1)).toMatchObject({ need_you: 0, agents: [{ key: 'ABC-1' }] })
  })
})

describe('over HTTP', () => {
  let server: RunningServer
  beforeEach(async () => {
    vi.useRealTimers()
    server = await listen(app, 0, key)
  })
  afterEach(() => server.close())

  const open = (session = 'watcher') => fetch(`${server.url}/api/projects/${key}/agents/stream?session=${session}`)
  const ran = (body: unknown) => fetch(`${server.url}/api/projects/${key}/agents/ran`, { method: 'POST', body: JSON.stringify(body) })

  it('sends the list as an event at once, and again when it changes', async () => {
    await start('s1', 'ABC-1')
    const response = await open()
    expect(response.headers.get('content-type')).toBe('text/event-stream')
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
    let text = ''
    const until = async (part: string) => {
      while (!text.includes(part)) text += (await reader.read()).value ?? ''
    }
    await until('"need_you":0')
    expect(text).toContain('event: agents\ndata: {"format":1,')
    await hook('s1', 'PreToolUse', { tool_name: 'Bash', tool_input: { command: 'x' }, tool_use_id: 't1' })
    await hook('s1', 'PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'x' } })
    await until('"why":"wants permission for Bash"')
    text = ''
    expect((await ran({ session: 's1', tool_use_id: 't1' })).status).toBe(200)
    await until('"need_you":0')
    await reader.cancel()
  })

  it('ends when the server stops', async () => {
    const response = await open()
    const all = response.text()
    await server.close()
    expect(await all).toContain(': stream open')
  })

  it('refuses a stream with no session, another project, and a call that says too little', async () => {
    expect((await fetch(`${server.url}/api/projects/${key}/agents/stream`)).status).toBe(400)
    expect((await fetch(`${server.url}/api/projects/other/agents/stream?session=s`)).status).toBe(404)
    expect((await ran({ session: 's1' })).status).toBe(400)
  })
})
