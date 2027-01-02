import http from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { foldState } from '../../src/core/state.js'
import type { AgentList } from '../../src/agents.js'
import { readProjectServerInfo } from '../../src/projectLocator.js'
import { findOrStartProjectServer, stopProjectServer } from '../../src/projectServer.js'
import { fromSources, OBJECTIVE } from '../helpers.js'
import { env, infoDir, key, place, stopRealServer, until, work } from './projectServerWorld.js'

// What each session does outlives the project's server (round 42, 1.12), with real servers.
const start = () => findOrStartProjectServer({ key, place }, env, fromSources)
const post = (url: string, route: string, body: object) => fetch(`${url}${route}`, { method: 'POST', body: JSON.stringify(body) }).then((answer) => answer.json())
const hook = (url: string, event: string, payload: object) => post(url, `/hooks/${event}`, { project: work, payload: { session_id: 's1', ...payload } })
/** Empty until the server saved for the first time, at most a second after it heard something. */
const saved = () => {
  const file = path.join(infoDir(), 'presence.json')
  return existsSync(file) ? readFileSync(file, 'utf8') : ''
}

/** A request whose end is held back until `end` is called: in flight as long as the test wants. */
function heldRequest(url: string, route: string, body: object) {
  const text = JSON.stringify(body)
  const request = http.request(`${url}${route}`, { method: 'POST', headers: { 'content-length': Buffer.byteLength(text) } })
  const answered = new Promise<number | undefined>((resolve, reject) => request.on('response', (response) => resolve(response.resume().statusCode)).on('error', reject))
  request.write(text.slice(0, 10))
  return { answered, end: () => request.end(text.slice(10)) }
}

/** The list as a mod gets it, once the server knows it. */
async function listOf(url: string): Promise<AgentList> {
  const abort = new AbortController()
  const response = await fetch(`${url}/api/projects/${key}/agents/stream?session=watcher`, { signal: abort.signal })
  let text = ''
  for await (const piece of response.body!.pipeThrough(new TextDecoderStream())) {
    text += piece
    const lists = [...text.matchAll(/^data: (.*)\n\n/gm)].map(([, data]) => JSON.parse(data!) as AgentList)
    if (lists.at(-1)?.need_you != null) {
      abort.abort()
      return lists.at(-1)!
    }
  }
  throw new Error(`The stream ended: ${text}`)
}

afterEach(stopRealServer)

describe('a server that stops', () => {
  it('saves what it heard, also from a request it still answers, and the next one lists it', async () => {
    const url = await start()
    await post(url, '/projects/init', { project: work, drillmaster_repository: place.url, folder: place.folder, objective: OBJECTIVE })
    await hook(url, 'SessionStart', { source: 'startup' })
    await hook(url, 'PreToolUse', { tool_name: 'mcp__plugin_drillmaster_drillmaster__work_item_start', tool_input: {}, tool_use_id: 't1' })
    expect(await post(url, '/tools/call', { project: work, name: 'work_item_start', arguments: { key: 'ABC-1', title: 'a title', description: 'd' }, tool_use_id: 't1' })).not.toHaveProperty('isError')
    const { events } = (await (await fetch(`${url}/state?project=${encodeURIComponent(work)}`)).json()) as { events: never[] }
    expect(Object.values(foldState(events).workItems).map((item) => item.held_by)).toEqual(['s1'])
    await hook(url, 'PreToolUse', { tool_name: 'AskUserQuestion', tool_input: {}, tool_use_id: 'q1' })
    expect(await listOf(url)).toMatchObject({ need_you: 1, agents: [{ key: 'ABC-1', why: 'asks a question' }] })

    const answer = heldRequest(url, '/hooks/PostToolUse', { project: work, payload: { session_id: 's1', tool_name: 'AskUserQuestion', tool_input: {}, tool_response: {}, tool_use_id: 'q1' } })
    // It reaches the server before the stop does.
    await new Promise((resolve) => setTimeout(resolve, 200))
    await hook(url, 'PreToolUse', { tool_name: 'Bash', tool_input: {}, tool_use_id: 'last' })
    const stopped = stopProjectServer(key, env)
    // Saved as the stop begins: another server may take the project over while this one still answers.
    expect(await until(() => saved().includes('"last"'), 800)).toBe(true)
    expect(saved()).toContain('"q1"')
    answer.end()
    expect(await answer.answered).toBe(200)
    expect(await stopped).toMatchObject({ stopped: true, exited: true })
    expect(saved()).not.toContain('"q1"')
    expect(await readProjectServerInfo(key, env)).toBeUndefined()

    expect(await listOf(await start())).toMatchObject({ need_you: 0, agents: [{ key: 'ABC-1', state: 'working' }] })
  }, 60_000)
})
