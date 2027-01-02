import { spawn } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { projectKey } from '../../src/adapters/projects.js'
import { Drillmaster } from '../../src/app.js'
import { PRESENCE_HOOK_EVENTS } from '../../src/core/presence.js'
import { listen, type RunningServer } from '../../src/daemon/http.js'
import { keepLocalPin } from '../../src/localPin.js'
import { VERSION } from '../../src/version.js'
import { OBJECTIVE, TEST_REPOSITORY, tempDir, testPorts, withoutClaudeConfig } from '../helpers.js'

const HOOK = path.resolve(import.meta.dirname, '../../../scripts/hook.mjs')
const FIXTURES = path.join(import.meta.dirname, 'fixtures')

let server: RunningServer
let home: Awaited<ReturnType<typeof tempDir>>
let project: Awaited<ReturnType<typeof tempDir>>

function runHook(event: string, payload: unknown, env: Record<string, string> = {}) {
  return new Promise<{ code: number | null; stdout: string; ms: number }>((resolve) => {
    const started = Date.now()
    const child = spawn(process.execPath, [HOOK, event], {
      env: { ...withoutClaudeConfig(process.env, path.join(home.dir, 'claude-config')), DRILLMASTER_HOME: home.dir, CLAUDE_PROJECT_DIR: project.dir, ...env },
    })
    let stdout = ''
    child.stdout.on('data', (d) => (stdout += d))
    child.on('close', (code) => resolve({ code, stdout, ms: Date.now() - started }))
    child.stdin.end(JSON.stringify(payload))
  })
}

beforeAll(async () => {
  home = await tempDir('hook-home')
  project = await tempDir('hook-project')
  server = await listen(new Drillmaster(testPorts()))
  // The project's .drillmaster, and its server announced where hook.mjs looks for it.
  const place = { url: TEST_REPOSITORY, folder: 'hooks' }
  await writeFile(path.join(project.dir, '.drillmaster'), JSON.stringify({ drillmaster_repository: place.url, folder: place.folder }))
  await mkdir(path.join(home.dir, 'projects', projectKey(place)), { recursive: true })
  await writeFile(path.join(home.dir, 'projects', projectKey(place), 'daemon.json'), JSON.stringify({ port: server.port, pid: process.pid, url: server.url, version: VERSION }))
  await fetch(`${server.url}/projects/init`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ project: project.dir, drillmaster_repository: TEST_REPOSITORY, objective: OBJECTIVE }),
  })
})

afterAll(async () => {
  await server.close()
  await home.remove()
  await project.remove()
})

describe('hook.mjs', () => {
  it('prints the SessionStart brief', async () => {
    const { code, stdout } = await runHook('SessionStart', { session_id: 'h1', source: 'startup', hook_event_name: 'SessionStart' })
    expect(code).toBe(0)
    expect(JSON.parse(stdout).hookSpecificOutput.additionalContext).toMatch(/Drillmaster runs this project/)
  })

  it.each(readdirSync(FIXTURES).filter((f) => f.endsWith('.json')))('sends the recorded payload %s, which is stored unless only presence hears it', async (file) => {
    const { event, payload } = JSON.parse(readFileSync(path.join(FIXTURES, file), 'utf8')) as { event: string; payload: { session_id: string } }
    const before = await count()
    const { code, stdout } = await runHook(event, payload)
    expect(code).toBe(0)
    if (!(PRESENCE_HOOK_EVENTS as readonly string[]).includes(event)) return expect(await count()).toBeGreaterThan(before)
    expect(stdout).toBe('')
    expect(await count()).toBe(before)
  })

  it('stays silent and quick when no server answers', async () => {
    const { code, stdout, ms } = await runHook('PreToolUse', { session_id: 'h1' }, { DRILLMASTER_HOME: path.join(home.dir, 'nowhere') })
    expect(code).toBe(0)
    expect(stdout).toBe('')
    expect(ms).toBeLessThan(5000)
  })

  it('keeps an event that reaches no server, for the next one (round 36, D8)', async () => {
    const place = { url: TEST_REPOSITORY, folder: 'hooks' }
    const gone = path.join(home.dir, 'gone')
    const folder = path.join(gone, 'projects', projectKey(place))
    const waiting = () => readdirSync(path.join(folder, 'waiting-hooks')).map((file) => JSON.parse(readFileSync(path.join(folder, 'waiting-hooks', file), 'utf8')) as { format: number; hook_event: string; payload: { prompt: string } })
    await runHook('UserPromptSubmit', { session_id: 'h1', prompt: 'none announced' }, { DRILLMASTER_HOME: gone })
    // A port nothing listens on any more, as after a stop.
    const closed = await listen(new Drillmaster(testPorts()))
    await closed.close()
    await writeFile(path.join(folder, 'daemon.json'), JSON.stringify({ port: closed.port, pid: 1, url: closed.url, version: VERSION }))
    const { code, stdout } = await runHook('UserPromptSubmit', { session_id: 'h1', prompt: 'refused' }, { DRILLMASTER_HOME: gone })
    expect({ code, stdout }).toEqual({ code: 0, stdout: '' })
    expect(waiting().map(({ format, hook_event, payload }) => [format, hook_event, payload.prompt])).toEqual([[1, 'UserPromptSubmit', 'none announced'], [1, 'UserPromptSubmit', 'refused']])
  })

  it('sends of a batch of calls their ids alone, and does no harm to a server that does not know it', async () => {
    const posted: { url: string; body: { payload: unknown; app_session?: string } }[] = []
    const old = createServer((request, response) => {
      let body = ''
      request.on('data', (chunk) => (body += chunk))
      request.on('end', () => {
        posted.push({ url: request.url!, body: JSON.parse(body) as { payload: unknown; app_session?: string } })
        response.writeHead(404).end('{}')
      })
    })
    await new Promise<void>((resolve) => old.listen(0, '127.0.0.1', resolve))
    const oldHome = path.join(home.dir, 'old')
    const folder = path.join(oldHome, 'projects', projectKey({ url: TEST_REPOSITORY, folder: 'hooks' }))
    await mkdir(folder, { recursive: true })
    await writeFile(path.join(folder, 'daemon.json'), JSON.stringify({ url: `http://127.0.0.1:${(old.address() as { port: number }).port}`, pid: process.pid, version: '0.37.0' }))
    const { payload } = JSON.parse(readFileSync(path.join(FIXTURES, 'recorded-posttoolbatch-refused.json'), 'utf8')) as { payload: { session_id: string; cwd: string; tool_calls: { tool_use_id: string }[] } }
    const app = { CLAUDE_CODE_HOST_SESSION_ID: 'local_1234abcd' }
    expect(await runHook('PostToolBatch', payload, { DRILLMASTER_HOME: oldHome, ...app, CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' })).toMatchObject({ code: 0, stdout: '' })
    await runHook('PostToolBatch', payload, { DRILLMASTER_HOME: oldHome, ...app, CLAUDE_CODE_ENTRYPOINT: 'cli' })
    await new Promise((resolve) => old.close(resolve))
    // Only a session of the app says which one it is.
    expect(posted.map(({ body }) => body.app_session)).toEqual(['local_1234abcd', undefined])
    expect(posted[0]!.url).toBe('/hooks/PostToolBatch')
    expect(posted[0]!.body.payload).toEqual({ session_id: payload.session_id, tool_calls: [{ tool_use_id: payload.tool_calls[0]!.tool_use_id }] })
    expect(readdirSync(folder)).toEqual(['daemon.json'])
  })

  it('keeps what only presence hears apart, and not for a build that would never read it', async () => {
    const place = { url: TEST_REPOSITORY, folder: 'hooks' }
    const major = Number(VERSION.split('.')[0])
    const kept = async (pin?: string) => {
      const oldHome = path.join(home.dir, `pin-${pin ?? 'none'}`)
      const folder = path.join(oldHome, 'projects', projectKey(place))
      await mkdir(folder, { recursive: true })
      if (pin) keepLocalPin(path.join(oldHome, 'projects'), projectKey(place), pin)
      expect(await runHook('Interrupt', { session_id: 'h1', reason: 'stop' }, { DRILLMASTER_HOME: oldHome })).toMatchObject({ code: 0, stdout: '' })
      expect(readdirSync(folder)).not.toContain('waiting-hooks')
      return readdirSync(folder).includes('waiting-presence')
    }
    expect(await kept()).toBe(true)
    expect(await kept(VERSION)).toBe(true)
    expect(await kept(`${major}.99.0`)).toBe(true)
    expect(await kept('0.37.0')).toBe(false)
  })

  it('traces nothing in a folder without .drillmaster', async () => {
    const before = await count()
    const { code, stdout } = await runHook('SessionStart', { session_id: 'h9', source: 'startup' }, { CLAUDE_PROJECT_DIR: home.dir })
    expect({ code, stdout }).toEqual({ code: 0, stdout: '' })
    expect(await count()).toBe(before)
  })

  it('stays silent on garbage input', async () => {
    const child = await new Promise<number | null>((resolve) => {
      const p = spawn(process.execPath, [HOOK, 'PreToolUse'], { env: { ...withoutClaudeConfig(process.env, path.join(home.dir, 'claude-config')), DRILLMASTER_HOME: home.dir } })
      p.on('close', resolve)
      p.stdin.end('not json')
    })
    expect(child).toBe(0)
  })
})

async function count() {
  const res = await fetch(`${server.url}/state?project=${encodeURIComponent(project.dir)}`)
  return ((await res.json()) as { events: unknown[] }).events.length
}
