import { mkdir, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildOf, type Build } from '../../src/builds.js'
import { keepLocalPin, localPin } from '../../src/localPin.js'
import { Bridge, NOT_SENT, type Message } from '../../src/mcp/bridge.js'
import { readLines } from '../../src/mcp/lines.js'
import { isUpgrading, markUpgrading, markWhenFree, upgradeEnded } from '../../src/upgradeMark.js'
import { tempDir } from '../helpers.js'

// A session's connection passes everything on to the build its project is pinned to, and changes
// builds between two calls (round 36, D1 and D3).

const build = (version: string): Build => ({ version, root: `/cache/${version}` })
const settled = () => new Promise((resolve) => setTimeout(resolve, 5))

/** A child that answers at once, except the calls a test holds. */
class FakeChild {
  readonly got: Message[] = []
  ended = false
  killed = false
  readonly held: Message[] = []
  constructor(
    readonly version: string,
    private readonly world: World,
    private readonly onMessage: (message: Message) => void,
    readonly exit: () => void,
  ) {}
  send(message: Message) {
    this.got.push(message)
    if (message.id === undefined) return
    if (message.method === 'initialize' && this.world.muteBuilds.has(this.version)) return
    if (message.method === 'initialize') return this.answer(message, this.world.brokenBuilds.has(this.version) ? undefined : { serverInfo: { version: this.version }, capabilities: { tools: {} } })
    if (message.method === 'tools/list') return this.answer(message, { tools: [{ name: 'work', description: this.version }, { name: 'drillmaster_upgrade', description: 'the child\'s own' }] })
    const name = message.params?.name as string
    if (name === 'slow') return void this.held.push(message)
    if (name === 'refused' && this.world.refusals-- > 0) return this.answer(message, { content: [{ type: 'text', text: 'no server' }], isError: true, _meta: { [NOT_SENT]: true } })
    this.answer(message, { content: [{ type: 'text', text: `${name} on ${this.version}` }] })
  }
  answer(message: Message, result?: Record<string, unknown>) {
    this.onMessage({ jsonrpc: '2.0', id: message.id!, ...(result ? { result } : { error: { code: 1, message: 'broken' } }) })
  }
  end() {
    this.ended = true
  }
  giveUp() {
    this.ended = true
    this.killed = true
  }
}

class World {
  pin = '1.0.0'
  readonly children: FakeChild[] = []
  readonly brokenBuilds = new Set<string>()
  /** These never answer. */
  readonly muteBuilds = new Set<string>()
  refusals = 0
  upgrade: Promise<unknown> = Promise.resolve()
  readonly toClient: Message[] = []
  startsWithinMs = { first: 50, later: 50 }
  /** What the upgrade the bridge makes itself waits for. */
  ownCall: Promise<unknown> = Promise.resolve()
  readonly bridge = new Bridge({
    start: (of, onMessage, onExit) => {
      const child = new FakeChild(of.version, this, onMessage, onExit)
      this.children.push(child)
      return child
    },
    build: async () => build(this.pin),
    own: build('1.0.0'),
    startsWithinMs: this.startsWithinMs,
    upgradeEnded: () => this.upgrade,
    toClient: (message) => void this.toClient.push(message),
    ownTools: [{ definition: { name: 'drillmaster_upgrade', description: 'the bridge\'s', inputSchema: { type: 'object', properties: {} } }, call: async () => (await this.ownCall, { content: [{ type: 'text', text: 'upgraded' }] }) }],
  })
  private id = 0
  async request(method: string, params: Record<string, unknown> = {}) {
    const id = ++this.id
    await this.bridge.take({ jsonrpc: '2.0', id, method, params })
    return this.answerTo(id)
  }
  answerTo(id: number) {
    return this.toClient.find((message) => message.id === id)
  }
  async call(name: string) {
    const answer = await this.request('tools/call', { name, arguments: {} })
    return (answer!.result!.content as { text: string }[]).map((part) => part.text)
  }
  async open() {
    const answer = await this.request('initialize', { protocolVersion: 'p' })
    await this.bridge.take({ jsonrpc: '2.0', method: 'notifications/initialized' })
    return answer!
  }
}

describe('the bridge of a session', () => {
  let world: World
  beforeEach(async () => {
    world = new World()
    expect((await world.open()).result).toMatchObject({ serverInfo: { version: '1.0.0' }, capabilities: { tools: { listChanged: true } } })
  })

  it('passes calls on to the pinned build, and changes it before the first call after the pin moved', async () => {
    expect(await world.call('work')).toEqual(['work on 1.0.0'])
    world.pin = '1.1.0'
    const [answer, notice] = await world.call('work')
    expect(answer).toBe('work on 1.1.0')
    expect(notice).toMatch(/changed from 1\.0\.0 to 1\.1\.0 without a restart.*Tell Owner in one line/)
    expect(await world.call('work')).toEqual(['work on 1.1.0'])
    // The new child was opened as Claude Code opened the first.
    expect(world.children[1]!.got.map((message) => message.method)).toEqual(['initialize', 'notifications/initialized', 'tools/call', 'tools/call'])
    expect(world.children[1]!.got[0]!.params).toEqual({ protocolVersion: 'p' })
    expect(world.toClient.filter((message) => message.method)).toEqual([{ jsonrpc: '2.0', method: 'notifications/tools/list_changed' }])
    expect(world.children[0]!.ended).toBe(true)
  })

  it('lets the old build answer the calls it has before it ends', async () => {
    const slow = world.call('slow')
    await settled()
    world.pin = '1.1.0'
    expect((await world.call('work'))[0]).toBe('work on 1.1.0')
    expect(world.children[0]!.ended).toBe(false)
    world.children[0]!.answer(world.children[0]!.held[0]!, { content: [{ type: 'text', text: 'the review' }] })
    expect((await slow)[0]).toBe('the review')
    expect(world.children[0]!.ended).toBe(true)
  })

  it('changes once for calls made at the same time', async () => {
    world.pin = '1.1.0'
    const answers = await Promise.all([world.call('work'), world.call('work'), world.call('work')])
    expect(answers.map(([answer]) => answer)).toEqual(Array(3).fill('work on 1.1.0'))
    expect(world.children).toHaveLength(2)
  })

  it('says a build that does not start, keeps the old one, and tries again at the next call', async () => {
    world.pin = '1.1.0'
    world.brokenBuilds.add('1.1.0')
    expect((await world.call('work'))[0]).toMatch(/Drillmaster 1\.1\.0 did not start in this session: broken/)
    expect(world.children[0]!.ended).toBe(false)
    world.brokenBuilds.clear()
    expect((await world.call('work'))[0]).toBe('work on 1.1.0')
  })

  it('makes a call that reached no server once more, on the build of then', async () => {
    world.refusals = 1
    expect(await world.call('refused')).toEqual(['refused on 1.0.0'])
    world.refusals = 2
    const twice = await world.request('tools/call', { name: 'refused' })
    expect(twice!.result).toEqual({ content: [{ type: 'text', text: 'no server' }], isError: true })
  })

  it('holds calls while an upgrade runs, then makes them on the new build', async () => {
    let end = () => {}
    world.upgrade = new Promise<void>((resolve) => (end = resolve))
    const held = world.call('work')
    await settled()
    expect(world.children[0]!.got.filter((message) => message.method === 'tools/call')).toEqual([])
    world.pin = '1.1.0'
    end()
    expect((await held)[0]).toBe('work on 1.1.0')
  })

  it('answers the upgrade itself, and lists its own entry for it', async () => {
    expect(await world.call('drillmaster_upgrade')).toEqual(['upgraded'])
    const { tools } = (await world.request('tools/list'))!.result as { tools: { name: string; description: string }[] }
    expect(tools.map((tool) => [tool.name, tool.description])).toEqual([['work', '1.0.0'], ['drillmaster_upgrade', "the bridge's"]])
  })

  it('answers the calls of a child that ends by itself, and starts another', async () => {
    const lost = world.call('slow')
    await settled()
    world.children[0]!.exit()
    expect((await lost)[0]).toMatch(/ended in this session before it answered.*work_item_status/)
    expect(await world.call('work')).toEqual(['work on 1.0.0'])
  })

  it('passes a cancel on under the id the child knows, and waits for that call no longer', async () => {
    void world.bridge.take({ jsonrpc: '2.0', id: 77, method: 'tools/call', params: { name: 'slow' } })
    await settled()
    const child = world.children[0]!
    await world.bridge.take({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 77 } })
    expect(child.got.at(-1)!.params).toEqual({ requestId: child.held[0]!.id })
    world.pin = '1.1.0'
    await world.call('work')
    expect(child.ended).toBe(true)
    expect(world.answerTo(77)).toBeUndefined()
  })

  it('never makes a call that was cancelled while an upgrade held it', async () => {
    let end = () => {}
    world.upgrade = new Promise<void>((resolve) => (end = resolve))
    const held = world.bridge.take({ jsonrpc: '2.0', id: 78, method: 'tools/call', params: { name: 'work' } })
    await settled()
    await world.bridge.take({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 78 } })
    end()
    await held
    expect(world.children[0]!.got.filter((message) => message.method === 'tools/call')).toEqual([])
    expect(world.answerTo(78)).toBeUndefined()
  })

  it('passes a cancel on to the old build that still has the call', async () => {
    const call = world.bridge.take({ jsonrpc: '2.0', id: 79, method: 'tools/call', params: { name: 'slow' } })
    await settled()
    world.pin = '1.1.0'
    await world.call('work')
    const old = world.children[0]!
    expect(old.ended).toBe(false)
    await world.bridge.take({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 79 } })
    await call
    expect(old.got.at(-1)).toMatchObject({ method: 'notifications/cancelled', params: { requestId: old.held[0]!.id } })
    expect(old.ended).toBe(true)
    expect(world.answerTo(79)).toBeUndefined()
  })

  it('does not wait for ever on a build that never answers, and ends it', async () => {
    world.pin = '1.1.0'
    world.muteBuilds.add('1.1.0')
    expect((await world.call('work'))[0]).toMatch(/Drillmaster 1\.1\.0 did not start in this session/)
    // It may never read that its input closed, so it is not only asked to end.
    expect(world.children[1]!.killed).toBe(true)
    world.muteBuilds.clear()
    expect((await world.call('work'))[0]).toBe('work on 1.1.0')
  })

  it('still tells of an upgrade that worked when its build does not start here at once', async () => {
    world.pin = '1.1.0'
    world.brokenBuilds.add('1.1.0')
    const answer = await world.request('tools/call', { name: 'drillmaster_upgrade' })
    expect(answer!.result!.isError).toBeUndefined()
    expect((answer!.result!.content as { text: string }[]).map((part) => part.text)).toEqual(['upgraded', expect.stringMatching(/This session is not on it yet: Drillmaster 1\.1\.0 did not start.*next call tries it again/)])
  })

  it('tells of the change at the next call when the upgrade itself was cancelled', async () => {
    let end = () => {}
    world.ownCall = new Promise<void>((resolve) => (end = resolve))
    const upgrade = world.bridge.take({ jsonrpc: '2.0', id: 80, method: 'tools/call', params: { name: 'drillmaster_upgrade' } })
    await settled()
    await world.bridge.take({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 80 } })
    world.pin = '1.1.0'
    end()
    await upgrade
    expect(world.answerTo(80)).toBeUndefined()
    expect((await world.call('work'))[1]).toMatch(/changed from 1\.0\.0 to 1\.1\.0/)
  })

  it('makes no held call and starts no build once the session ended', async () => {
    let end = () => {}
    world.upgrade = new Promise<void>((resolve) => (end = resolve))
    const held = world.call('work')
    await settled()
    world.pin = '1.1.0'
    world.bridge.close()
    end()
    await held
    expect(world.children).toHaveLength(1)
    expect(world.children[0]!.ended).toBe(true)
    expect(world.children[0]!.got.filter((message) => message.method === 'tools/call')).toEqual([])
  })
})

describe('a session whose pinned build does not start', () => {
  it.each(['brokenBuilds', 'muteBuilds'] as const)('opens on its own build, and tries the pinned one at each call (%s)', async (how) => {
    const world = new World()
    world.pin = '1.1.0'
    world[how].add('1.1.0')
    expect((await world.open()).result).toMatchObject({ serverInfo: { version: '1.0.0' } })
    expect(world.children[0]!.ended).toBe(true)
    expect((await world.call('work'))[0]).toMatch(/Drillmaster 1\.1\.0 did not start in this session/)
    world[how].clear()
    expect((await world.call('work'))[0]).toBe('work on 1.1.0')
  })
})

describe('how long a build may take to open', () => {
  it('is shorter at the session\'s start, where the bridge\'s own build must still open the session', async () => {
    const world = new World()
    world.startsWithinMs.later = 60_000
    world.pin = '1.1.0'
    world.muteBuilds.add('1.1.0')
    expect((await world.open()).result).toMatchObject({ serverInfo: { version: '1.0.0' } })
    expect(world.children[0]!.killed).toBe(true)
  })

  it('is not shorter there for the bridge\'s own build, as no other can open the session', async () => {
    const world = new World()
    world.startsWithinMs.first = 1
    world.startsWithinMs.later = 60_000
    world.muteBuilds.add('1.0.0')
    const opened = world.open()
    await new Promise((resolve) => setTimeout(resolve, 30))
    const child = world.children[0]!
    child.answer(child.got[0]!, { serverInfo: { version: '1.0.0' } })
    expect((await opened).result).toMatchObject({ serverInfo: { version: '1.0.0' } })
  })
})

describe('messages on stdio', () => {
  it('are split at line feeds only, also over chunks', async () => {
    const stream = new PassThrough()
    const lines: string[] = []
    const ended = new Promise<void>((resolve) => readLines(stream, (line) => lines.push(line), resolve))
    const text = JSON.stringify({ text: 'a\u2028b\u2029c \u00e6' })
    const bytes = Buffer.from(`${text}\r\n${text}\nlast`)
    for (const byte of bytes) stream.write(Buffer.from([byte]))
    stream.end()
    await ended
    expect(lines).toEqual([text, text, 'last'])
  })
})

describe('what the bridge goes by on this machine', () => {
  let root: Awaited<ReturnType<typeof tempDir>>
  beforeEach(async () => (root = await tempDir('bridge')))
  afterEach(() => root.remove())

  it('keeps the pin in a file that never goes back', () => {
    expect(localPin(root.dir, 'p')).toBeUndefined()
    keepLocalPin(root.dir, 'p', '0.32.0')
    keepLocalPin(root.dir, 'p', '0.31.0')
    keepLocalPin(root.dir, 'p', 'newest')
    expect(localPin(root.dir, 'p')).toBe('0.32.0')
    keepLocalPin(root.dir, 'p', '0.33.0')
    expect(localPin(root.dir, 'p')).toBe('0.33.0')
  })

  it('finds a build beside its own, only by a plain version, and only when the folder holds it', async () => {
    const own = { version: '0.32.0', root: path.join(root.dir, '0.32.0') }
    const install = async (folder: string, manifest: object) => {
      await mkdir(path.join(root.dir, folder, '.claude-plugin'), { recursive: true })
      await writeFile(path.join(root.dir, folder, '.claude-plugin', 'plugin.json'), JSON.stringify(manifest))
    }
    await install('0.33.0', { name: 'drillmaster', version: '0.33.0' })
    await install('0.34.0', { name: 'drillmaster', version: '0.31.0' })
    await install('0.35.0', { name: 'another', version: '0.35.0' })
    await install('x', { name: 'drillmaster', version: '../x' })
    expect(buildOf('0.32.0', own)).toEqual(own)
    expect(buildOf('0.33.0', own)).toEqual({ version: '0.33.0', root: path.join(root.dir, '0.33.0') })
    for (const version of ['0.34.0', '0.35.0', '0.36.0', '../x', '']) expect(buildOf(version, own)).toBeUndefined()
  })

  it('has one upgrade at a time, and does not count a mark whose process is gone or that is too old', async () => {
    const release = markUpgrading(root.dir, 'p')!
    expect(isUpgrading(root.dir, 'p')).toBe(true)
    expect(isUpgrading(root.dir, 'p', Date.now() + 11 * 60_000)).toBe(false)
    expect(markUpgrading(root.dir, 'p')).toBeUndefined()
    expect(await upgradeEnded(root.dir, 'p', 150)).toBe(false)
    release()
    expect(await upgradeEnded(root.dir, 'p', 150)).toBe(true)
    await writeFile(path.join(root.dir, 'p', 'upgrading.json'), JSON.stringify({ format: 1, pid: 2 ** 30, started_at: new Date().toISOString() }))
    expect(isUpgrading(root.dir, 'p')).toBe(false)
    expect(markUpgrading(root.dir, 'p')).toBeDefined()
  })

  it('takes the mark once the upgrade that holds it ends, and says it waited', async () => {
    const release = markUpgrading(root.dir, 'p')!
    const next = markWhenFree(root.dir, 'p')
    await new Promise((resolve) => setTimeout(resolve, 50))
    release()
    const { unmark, waited } = await next
    expect(waited).toBe(true)
    unmark()
    expect((await markWhenFree(root.dir, 'p')).waited).toBe(false)
  })

  it('does not try for ever when an old mark can not be taken away, and names its file', async () => {
    const file = path.join(root.dir, 'p', 'upgrading.json')
    // The old mark is moved to this name first: a folder there keeps it from moving, on every OS.
    await mkdir(path.join(`${file}.${process.pid}.tmp`, 'in-the-way'), { recursive: true })
    await writeFile(file, JSON.stringify({ format: 1, pid: 2 ** 30, started_at: new Date().toISOString() }))
    await expect(markWhenFree(root.dir, 'p', 300)).rejects.toThrow(file)
  })

  it('counts a mark another upgrade is just writing, and not one that stays empty', async () => {
    const file = path.join(root.dir, 'p', 'upgrading.json')
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, '')
    expect(isUpgrading(root.dir, 'p')).toBe(true)
    expect(markUpgrading(root.dir, 'p')).toBeUndefined()
    const before = new Date(Date.now() - 60_000)
    await utimes(file, before, before)
    expect(isUpgrading(root.dir, 'p')).toBe(false)
    expect(markUpgrading(root.dir, 'p')).toBeDefined()
  })
})
