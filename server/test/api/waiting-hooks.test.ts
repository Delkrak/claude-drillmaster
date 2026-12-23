import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { keepHookWaiting, NodeWaitingHooks, waitingHooksFolder } from '../../src/adapters/waitingHooks.js'
import { Drillmaster } from '../../src/app.js'
import { OBJECTIVE, TEST_REPOSITORY, tempDir, testPorts } from '../helpers.js'

// Hook events that found no server wait in files, and the next server stores them (round 36, D8).
let root: Awaited<ReturnType<typeof tempDir>>
let dir: Awaited<ReturnType<typeof tempDir>>
let ports: ReturnType<typeof testPorts>
let app: Drillmaster
let key: string
const T0 = Date.parse('2026-11-09T09:00:00Z')

const newServer = (options = {}) => new Drillmaster(ports, options)
const wait = (hookEvent: string, payload: object, seconds: number) => keepHookWaiting(root.dir, key, hookEvent, payload, new Date(T0 + seconds * 1000))
const traces = async (of = app) => (await of.events(dir.dir)).filter((event) => event.type === 'work_trace')
const files = () => readdirSync(waitingHooksFolder(root.dir, key))

beforeEach(async () => {
  root = await tempDir('waiting-root')
  dir = await tempDir('waiting-project')
  ports = { ...testPorts(), waitingHooks: new NodeWaitingHooks(root.dir) }
  app = newServer()
  key = (await app.init(dir.dir, OBJECTIVE, { url: TEST_REPOSITORY })).project.key
})
afterEach(async () => {
  await app.idle()
  await root.remove()
  await dir.remove()
})

describe('hook events that found no server', () => {
  it('are stored before the next hook, once, in order, at their own time', async () => {
    wait('UserPromptSubmit', { session_id: 's1', prompt: 'second' }, 20)
    wait('UserPromptSubmit', { session_id: 's1', prompt: 'first' }, 10)
    await app.hook(dir.dir, 'UserPromptSubmit', { session_id: 's1', prompt: 'third' })
    await app.hook(dir.dir, 'UserPromptSubmit', { session_id: 's1', prompt: 'fourth' })
    const stored = await traces()
    expect(stored.map((event) => event.prompt)).toEqual(['first', 'second', 'third', 'fourth'])
    expect(Math.floor((Date.parse(stored[0]!.at) - T0) / 1000)).toBe(10)
    expect(files()).toEqual([])
  })

  it('are stored before the next tool call too, also one written after the server started', async () => {
    await app.hook(dir.dir, 'UserPromptSubmit', { session_id: 's1', prompt: 'before' })
    wait('PreToolUse', { session_id: 's1', tool_name: 'Bash', tool_input: { command: 'ls' }, tool_use_id: 'toolu_late' }, 5)
    await app.callTool(dir.dir, 'work_item_find', {}, 'toolu_late')
    expect((await traces()).map((event) => event.tool_use_id)).toContain('toolu_late')
  })

  it('stored half by a server that stopped are completed, with nothing twice', async () => {
    wait('UserPromptSubmit', { session_id: 'new-session', prompt: 'the words', transcript_path: '/t/new.jsonl' }, 10)
    const append = ports.store.append.bind(ports.store)
    let left = 1
    ports.store.append = async (...args) => {
      if (left-- <= 0) throw new Error('stopped')
      return append(...args)
    }
    await expect(app.hook(dir.dir, 'UserPromptSubmit', { session_id: 's2', prompt: 'x' })).rejects.toThrow('stopped')
    ports.store.append = append
    app = newServer()
    await app.hook(dir.dir, 'UserPromptSubmit', { session_id: 's2', prompt: 'after' })
    const ofSession = (await app.events(dir.dir)).filter((event) => 'session_id' in event && event.session_id === 'new-session').map((event) => event.type)
    expect(ofSession).toEqual(['session_registered', 'session_transcript', 'work_trace'])
    expect((await traces()).map((event) => event.prompt)).toEqual(['the words', 'after'])
  })

  it('are left alone by a server that no longer holds the project', async () => {
    wait('UserPromptSubmit', { session_id: 's1', prompt: 'waits' }, 10)
    const stopping = newServer({ mayTrim: () => false })
    await stopping.hook(dir.dir, 'UserPromptSubmit', { session_id: 's1', prompt: 'last' })
    expect(files()).toHaveLength(1)
  })

  it('hold no secret', () => {
    wait('UserPromptSubmit', { session_id: 's1', prompt: 'use password=hunter2 and ghp_abcdefghijklmnopqrstuvwxyz' }, 10)
    const text = readFileSync(path.join(waitingHooksFolder(root.dir, key), files()[0]!), 'utf8')
    expect(text).not.toMatch(/hunter2|ghp_abc/)
    expect(text).toContain('[redacted]')
  })

  it('in a form this version does not know are kept, and told at session start', async () => {
    wait('UserPromptSubmit', { session_id: 's1', prompt: 'known' }, 10)
    writeFileSync(path.join(waitingHooksFolder(root.dir, key), '000000000000001-1-aa.json'), JSON.stringify({ format: 99, at: 'later' }))
    const { output } = await app.hook(dir.dir, 'SessionStart', { session_id: 's1', source: 'startup' })
    expect(JSON.stringify(output)).toMatch(/1 hook event on this machine waits in a form/)
    expect(files()).toEqual(['000000000000001-1-aa.json'])
  })

  it('that can not be stored hold nothing else up: they are kept, and told at session start', async () => {
    wait('PostToolUse', { session_id: 's1', tool_name: 'AskUserQuestion', tool_input: { questions: [] }, tool_response: { answers: null } }, 5)
    wait('UserPromptSubmit', { session_id: 's1', prompt: 'the next' }, 10)
    await app.hook(dir.dir, 'UserPromptSubmit', { session_id: 's1', prompt: 'live' })
    expect((await traces()).map((event) => event.prompt)).toEqual(['the next', 'live'])
    expect(files()).toHaveLength(1)
    const { output } = await app.hook(dir.dir, 'SessionStart', { session_id: 's1', source: 'startup' })
    expect(JSON.stringify(output)).toMatch(/1 hook event on this machine waits in a form/)
  })

  it('whose file can not be removed yet are stored once', async () => {
    const waitingHooks = ports.waitingHooks!
    const remove = waitingHooks.remove.bind(waitingHooks)
    waitingHooks.remove = () => {
      throw new Error('EBUSY')
    }
    wait('UserPromptSubmit', { session_id: 's1', prompt: 'busy' }, 10)
    await app.hook(dir.dir, 'UserPromptSubmit', { session_id: 's1', prompt: 'live' })
    waitingHooks.remove = remove
    await app.hook(dir.dir, 'UserPromptSubmit', { session_id: 's1', prompt: 'after' })
    expect((await traces()).map((event) => event.prompt)).toEqual(['busy', 'live', 'after'])
    expect(files()).toEqual([])
  })

  it('whose file can not be removed yet do not stop the work the session took up since', async () => {
    const started = async (key: string) => (await app.callTool(dir.dir, 'work_item_start', { key, title: 't', description: 'd' })).content[0]!.text!
    const takesUp = (text: string) => ({ session_id: 's1', tool_name: 'mcp__plugin_drillmaster_drillmaster__work_item_start', tool_input: {}, tool_response: [{ type: 'text', text }] })
    const [first, second] = [await started('#1'), await started('#2')]
    const waitingHooks = ports.waitingHooks!
    const remove = waitingHooks.remove.bind(waitingHooks)
    waitingHooks.remove = () => {
      throw new Error('EBUSY')
    }
    wait('PostToolUse', takesUp(first), 10)
    await app.hook(dir.dir, 'PostToolUse', takesUp(second))
    await app.hook(dir.dir, 'UserPromptSubmit', { session_id: 's1', prompt: 'later' })
    const stopped = async () => (await app.events(dir.dir)).filter((event) => event.type === 'work_item_stopped').map((event) => event.work_item_id)
    // Read again, the waiting event would say that the session left the second item for the first.
    expect(await stopped()).toEqual([])
    waitingHooks.remove = remove
    await app.hook(dir.dir, 'UserPromptSubmit', { session_id: 's1', prompt: 'last' })
    expect(await stopped()).toEqual([])
    expect(files()).toEqual([])
  })
})
