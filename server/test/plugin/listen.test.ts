import { describe, expect, it } from 'vitest'
import type { AgentsView } from '../../../types/index.js'
import { canOpen, durationText, groupsOf, linesAbovePrompt, messageReader, nameOf, rowText, sinceText, stateText, whyText } from '../../../hooks/agents.js'
import { listening, type Server, type World } from '../../../hooks/listen.js'

// How the mod finds the server, listens to it, and what it shows (round 42, 3.2 to 3.6).
const agent = { session_id: 's1', app_session: null, key: 'ABC-1', title: 'a title', step: null, state: 'needs_you' as const, why: 'asks a question', since: '2027-01-02T10:00:00.000Z', last_heard: '2027-01-02T10:00:00.000Z' }
const list = (need_you: number | null, more: object = {}) => `event: agents\ndata: ${JSON.stringify({ format: 1, need_you, agents: [], ...more })}\n\n`

describe('a message', () => {
  it('can come in two pieces, and two can come in one', () => {
    const read = messageReader()
    const text = list(1)
    expect(read(`: stream open\n\n${text.slice(0, 30)}`)).toEqual([])
    expect(read(text.slice(30) + list(2))).toMatchObject([{ need_you: 1 }, { need_you: 2 }])
    expect(read(': still here\n\n')).toEqual([])
  })

  it('that is not known, or of another form, is told apart', () => {
    expect(messageReader()(list(null) + list(1, { format: 2 }) + 'data: {\n\n')).toEqual(['not known', 'other form', 'other form'])
  })
})

describe('what is shown', () => {
  it('in the row: nothing for 0, one and many, and no answer', () => {
    const agents = (need_you: number): AgentsView => ({ kind: 'agents', need_you, agents: [] })
    expect([agents(0), agents(1), agents(3), { kind: 'nothing' } as const, { kind: 'no answer' } as const].map(rowText)).toEqual([undefined, '1 agent needs you', '3 agents need you', undefined, 'Drillmaster does not answer: agents unknown'])
  })

  it('of an agent', () => {
    expect(nameOf(agent)).toBe('ABC-1  a title')
    expect(nameOf({ ...agent, key: null })).toBe('a title')
    expect([whyText(agent), sinceText(agent, Date.parse(agent.since) + 4 * 60_000)]).toEqual(['Asks a question', '4 min'])
    expect((['background', 'ended', 'unknown', 'working'] as const).map((state) => stateText({ ...agent, state }))).toEqual(['in background', 'ended', 'silent', 'works'])
    expect([0, 59_999, 60_000, 90 * 60_000, 50 * 60 * 60_000].map(durationText)).toEqual(['< 1 min', '< 1 min', '1 min', '1 h 30 min', '2 d 2 h'])
  })

  it('above the prompt: the three that wait longest, as far as there is room', () => {
    const agents = [1, 2, 3, 4].map((n) => ({ ...agent, session_id: `s${n}` })).concat({ ...agent, session_id: 's5', state: 'working' as never })
    const view: AgentsView = { kind: 'agents', need_you: 4, agents }
    const shown = (rows: number) => { const { shown, more } = linesAbovePrompt(view, rows); return [shown.map((one) => one.session_id).join(), more] }
    expect([10, 3, 1, 0].map(shown)).toEqual([['s1,s2,s3', 1], ['s1,s2', 2], ['', 4], ['', 4]])
    expect(linesAbovePrompt({ kind: 'no answer' }, 10)).toEqual({ shown: [], more: 0 })
    expect(groupsOf(agents)).toMatchObject({ waiting: agents.slice(0, 4), others: agents.slice(4) })
  })

  it('has Open for a session of the app that is not this one, and for nothing else', () => {
    const app_session = 'local_4d433c8d-52b1-450c-96e8-07abde19360a'
    expect(canOpen({ ...agent, app_session }, 'other')).toBe(app_session)
    expect(canOpen({ ...agent, app_session }, 's1')).toBeUndefined()
    expect(canOpen(agent, 'other')).toBeUndefined()
    expect(canOpen({ ...agent, app_session: 'local_1234abcd" & calc' }, 'other')).toBeUndefined()
  })
})

/** What one connection does: its pieces, each after a wait, then its status; or it fails. */
type Connection = { pieces?: [afterMs: number, text: string][]; status?: number; fails?: true }

/** A world with a clock that jumps to what is waited for next, so an hour passes at once. */
function worldWith({ servers, connections, isProject = () => true, session = () => 's1' }: { servers: (Server | undefined | 'fails')[]; connections: Connection[]; isProject?: (at: number) => boolean; session?: (at: number) => string }) {
  let at = 0
  const shown: [at: number, view: string][] = []
  const urls: [at: number, url: string][] = []
  const looks: number[] = []
  let checked = 0
  let listener: ReturnType<typeof listening>
  /** Time passes, with the check every 5 seconds as the mod makes it. */
  const pass = async (ms: number) => {
    const end = at + ms
    while (checked + 5_000 <= end) {
      at = checked += 5_000
      await listener.check()
    }
    at = end
  }
  const world: World = {
    now: async () => at,
    sleep: pass,
    session: async () => session(at),
    isProject: async () => isProject(at),
    async findServer() {
      looks.push(at)
      const found = servers.length > 1 ? servers.shift() : servers[0]
      if (found === 'fails') throw new Error('no node')
      return found
    },
    async *stream(url) {
      urls.push([at, url])
      const { pieces = [], status = 200, fails } = connections.shift() ?? { fails: true }
      for (const [after, text] of pieces) {
        await pass(after)
        yield text
      }
      if (fails) throw new Error('refused')
      return status
    },
    show: async (view) => void shown.push([at, view.kind === 'agents' ? String(view.need_you) : view.kind]),
  }
  listener = listening(world)
  return { listener, shown, urls, looks, async until(end: number) { await listener.run(() => at >= end) } }
}
const SERVER = { key: 'p', url: 'http://server' }

describe('listening', () => {
  it('shows each list, and names its session', async () => {
    const world = worldWith({ servers: [SERVER], connections: [{ pieces: [[0, ': stream open\n\n'], [0, list(0)], [4000, list(2)]] }] })
    await world.until(4000)
    expect(world.urls[0]).toEqual([0, 'http://server/api/projects/p/agents/stream?session=s1'])
    expect(world.shown).toEqual([[0, '0'], [4000, '2']])
    expect(world.listener.ranTo()).toEqual({ url: 'http://server/api/projects/p/agents/ran', session: 's1' })
  })

  it('connects again at once after a connection that lasted, also one that was cut', async () => {
    const lasting: Connection = { pieces: [[0, list(1)], [30_000, ': still here\n\n']], fails: true }
    const world = worldWith({ servers: [SERVER], connections: [lasting, lasting, lasting] })
    await world.until(90_000)
    expect(world.urls.map(([at]) => at)).toEqual([0, 30_000, 60_000])
    expect(world.looks).toEqual([0])
  })

  it('looks for the server again when it is gone, and not without a pause', async () => {
    const other = { key: 'p', url: 'http://other' }
    const world = worldWith({ servers: [SERVER, { key: 'p' }, other], connections: [{ pieces: [[0, list(1)], [9000, ': still here\n\n']] }, { fails: true }, { pieces: [[0, list(0)], [9000, '']] }] })
    await world.until(20_000)
    expect(world.looks).toEqual([0, 12_000, 17_000])
    expect(world.urls.map(([, url]) => url.split('/api')[0])).toEqual(['http://server', 'http://server', 'http://other'])
    expect(world.shown.map(([, view]) => view)).toEqual(['1', '0'])
  })

  it('says that nobody answers after a minute without a word, never an old number', async () => {
    const world = worldWith({ servers: [SERVER, { key: 'p' }], connections: [{ pieces: [[0, list(2)], [10_000, ': still here\n\n']] }] })
    await world.until(200_000)
    expect(world.shown.map(([, view]) => view)).toEqual(['2', 'no answer', 'no answer'])
    expect(world.shown[1]![0]).toBe(70_000)
    expect(world.looks.at(-1)! - world.looks.at(-2)!).toBe(30_000)
  })

  it('says it too when the server itself does not know for a minute', async () => {
    const beats = (count: number): [number, string][] => Array.from({ length: count }, () => [25_000, ': still here\n\n'])
    const world = worldWith({ servers: [SERVER], connections: [{ pieces: [[0, list(2)], [0, list(null)], ...beats(3), [0, list(1)]] }] })
    await world.until(75_000)
    expect(world.shown).toEqual([[0, '2'], [60_000, 'no answer'], [75_000, '1']])
  })

  it('keeps a list that heartbeats confirm', async () => {
    const world = worldWith({ servers: [SERVER], connections: [{ pieces: [[0, list(2)], ...Array.from({ length: 10 }, (): [number, string] => [25_000, ': still here\n\n'])] }] })
    await world.until(250_000)
    expect(world.shown).toEqual([[0, '2']])
  })

  it('shows nothing for an older Drillmaster or a form it does not know, and seldom looks again', async () => {
    for (const connection of [{ pieces: [[0, '{"error":"No route"}']] as [number, string][], status: 404 }, { pieces: [[0, list(1, { format: 2 })]] as [number, string][] }]) {
      const world = worldWith({ servers: [SERVER], connections: [connection, structuredClone(connection), structuredClone(connection)] })
      await world.until(600_000)
      expect(world.shown.every(([, view]) => view === 'nothing')).toBe(true)
      expect(world.looks).toEqual([0, 300_000])
    }
  })

  it('asks the script before it believes a 404: another project can have the port now', async () => {
    const world = worldWith({ servers: [SERVER, { key: 'p', url: 'http://new' }], connections: [{ pieces: [[0, list(1)], [5000, '']] }, { status: 404 }, { pieces: [[0, list(3)], [5000, '']] }] })
    await world.until(9000)
    expect(world.shown.map(([, view]) => view)).toEqual(['1', '3'])
  })

  it('names the new session after a /clear', async () => {
    const world = worldWith({ servers: [SERVER], session: (at) => (at < 5000 ? 's1' : 's2'), connections: [{ pieces: [[0, list(0)], [6000, ': still here\n\n'], [99_000, '']] }, { pieces: [[4000, list(0)]] }] })
    await world.until(10_000)
    expect(world.urls.map(([at, url]) => [at, url.split('session=')[1]])).toEqual([[0, 's1'], [6000, 's2']])
  })

  it('shows nothing where .drillmaster names no project, and that nobody answers where the script fails', async () => {
    const none = worldWith({ servers: [undefined], connections: [] })
    await none.until(120_000)
    expect(new Set(none.shown.map(([, view]) => view))).toEqual(new Set(['nothing']))
    const broken = worldWith({ servers: ['fails'], connections: [] })
    await broken.until(120_000)
    expect(new Set(broken.shown.map(([, view]) => view))).toEqual(new Set(['no answer']))
  })

  it('starts no program in a folder that is no project, and sees when it becomes one', async () => {
    const world = worldWith({ servers: [SERVER], isProject: (at) => at >= 60_000, connections: [{ pieces: [[0, list(0)], [5000, '']] }] })
    await world.until(65_000)
    expect(world.looks).toEqual([60_000])
    expect(world.shown.map(([, view]) => view)).toEqual(['nothing', 'nothing', '0'])
  })
})
