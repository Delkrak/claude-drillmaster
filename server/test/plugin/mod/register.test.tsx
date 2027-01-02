import { expect, mock, test } from 'claude-code/testing'

// The mod as Claude Code runs it, on a server that stands in for the project's (round 42, V5).
// Run by mod.test.ts with `claude plugin test`, which holds a stream back until it ends: how the mod
// reads one piece by piece is in listen.test.ts.
const BAND = { plugin: 'drillmaster', component: 'AbovePrompt', requestId: 'above', props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 80, scroll: { offset: 0, bodyRows: 10 }, view: {} } } as const
const PANE = { plugin: 'drillmaster', component: 'Pane', requestId: 'drillmaster-agents', props: { title: 'Agents', isFocused: false, bodyColumns: 40, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} } } as const

const T0 = Date.parse('2027-01-02T10:00:00Z')
const row = (key: string, state: string, why: string | null) => ({ session_id: key, app_session: key === 'ABC-2' ? 'local_4d433c8d-52b1-450c-96e8-07abde19360a' : null, key, title: 'a title', step: 'build "test"', state, why, since: '2027-01-02T09:56:00Z', last_heard: '2027-01-02T09:56:00Z' })
const message = (need_you: number, agents: object[] = []) => `event: agents\ndata: ${JSON.stringify({ format: 1, need_you, agents })}\n\n`

/** Starts the mod in a project whose server answers `text`. */
const begin = async ($: any, on: any, { text = '', status = 200, server = true, project = true } = {}) => {
  const clock = mock.clock(on, { now: T0 })
  const posts: any[] = []
  const opened: string[] = []
  const ran: string[] = []
  let connections = 0
  on('command.register', () => ({ value: { command: 'drillmaster-agents' } }))
  on('ui.open', (_: unknown, e: any) => {
    opened.push(e.id)
    return { value: { isPlaced: true } }
  })
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 's1' }))
  on('process.hookEnv', () => ({ value: { CLAUDE_PROJECT_DIR: '/work' } }))
  on('fs.exists', () => ({ value: project }))
  on('process.run', (_: unknown, e: any) => {
    if (e.argv[1].endsWith('open-session.mjs')) ran.push(e.argv[2])
    return { value: { exitCode: 0, stdout: JSON.stringify({ key: 'p', ...(server ? { url: 'http://127.0.0.1:1' } : {}) }), stderr: '' } }
  })
  on('http.fetch', async (_: unknown, e: any) => {
    if (e.init?.method === 'POST') {
      posts.push([e.url, JSON.parse(e.init.body)])
      // A server that takes the call and never answers.
      await clock.sleep(1_000_000)
    } else if (connections++) await clock.sleep(1_000_000)
    return { value: { status, ok: status === 200, headers: {}, text } }
  })
  on('tool.call', () => ({ result: {} }))
  on('tool.run', () => ({ result: 'ran' }))
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  await clock.settle()
  return { clock, posts, opened, ran }
}

for (const surface of ['terminal', 'desktop'] as const) {
  test(`the row counts who needs Owner, and its button opens the panel, on ${surface}`, async ($, on) => {
    const { opened, ran } = await begin($, on, { text: message(2, [row('ABC-1', 'needs_you', 'asks a question'), row('ABC-2', 'needs_you', 'waits at an Owner gate'), row('ABC-3', 'working', null)]) })
    const band = await $.ui.mount({ ...BAND, surface })
    expect((await band.find({ type: 'Text', text: /agents need/ }))?.text).toBe('2 agents need you')
    await band.press({ key: 'show' })
    expect(opened).toEqual(['drillmaster-agents'])
    expect(await band.find({ type: 'Text', text: /^ABC-1  a title asks a question, 4 min$/ })).toBeDefined()
    expect(await band.find({ key: 'open-ABC-1' })).toBeUndefined()
    await band.press({ key: 'open-ABC-2' })
    expect(ran).toEqual(['local_4d433c8d-52b1-450c-96e8-07abde19360a'])
    await band.unmount()
    const pane = await $.ui.mount({ ...PANE, surface })
    expect(await pane.find({ type: 'Text', text: /^ABC-1  a title$/ })).toBeDefined()
    expect(await pane.find({ type: 'Text', text: /^Asks a question$/ })).toBeDefined()
    expect(await pane.find({ type: 'Text', text: /^works, 4 min$/ })).toBeDefined()
    expect(await pane.find({ type: 'Text', text: /^2 need you$/ })).toBeDefined()
    expect(await pane.find({ type: 'Text', text: /^1 other$/ })).toBeDefined()
    await pane.press({ key: 'open-ABC-2' })
    expect(ran).toHaveLength(2)
    expect(await pane.find({ key: 'open-ABC-1' })).toBeUndefined()
    await pane.unmount()
  })

  test(`the row is hidden at 0, for a survey, without a project and for an older server, on ${surface}`, async ($, on) => {
    await begin($, on, { text: message(0) })
    const band = await $.ui.mount({ ...BAND, surface })
    expect(await band.find({ type: 'Button' })).toBeUndefined()
    await band.unmount()
  })
}

test('the row yields to a survey', async ($, on) => {
  await begin($, on, { text: message(1) })
  const band = await $.ui.mount({ ...BAND, props: { ...BAND.props, hasSurvey: true }, surface: 'desktop' })
  expect(await band.find({ type: 'Button' })).toBeUndefined()
  await band.unmount()
})

for (const [what, options] of [['a folder that is no project', { project: false }], ['an older server', { status: 404 }]] as const) {
  test(`${what} shows no row, and the panel says so`, async ($, on) => {
    await begin($, on, options)
    const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
    expect(await band.find({ type: 'Button' })).toBeUndefined()
    await band.unmount()
    const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
    expect(await pane.find({ type: 'Text', text: /No agents to show/ })).toBeDefined()
    await pane.unmount()
  })
}

test('no server for a minute is said, and no number', async ($, on) => {
  const { clock } = await begin($, on, { server: false })
  await clock.advance(61_000)
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await band.find({ type: 'Text', text: /./ }))?.text).toBe('Drillmaster does not answer: agents unknown')
  await band.unmount()
})

test('an allowed call is told to the server, and never waits for it', async ($, on) => {
  const { posts } = await begin($, on, { text: message(1) })
  // The stand-in server never answers the post: a call that waited for it would never end.
  await $.tool.run({ tool: 'Bash', command: 'ls', tool_use_id: 't1' } as any)
  await $.tool.run({ tool: 'mcp__files__write', tool_use_id: 't2' } as any)
  await $.tool.run({ tool: 'WebFetch', url: 'https://example.com', prompt: 'x', tool_use_id: 't3' } as any)
  expect(posts).toEqual([['http://127.0.0.1:1/api/projects/p/agents/ran', { session: 's1', tool_use_id: 't1' }], ['http://127.0.0.1:1/api/projects/p/agents/ran', { session: 's1', tool_use_id: 't2' }]])
})

test('the command opens the panel', async ($, on) => {
  const { opened } = await begin($, on, { text: message(0) })
  await $.command.run({ command: 'drillmaster-agents', args: '' } as any)
  expect(opened).toEqual(['drillmaster-agents'])
})
