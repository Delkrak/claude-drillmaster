import { rename } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import type { Drillmaster } from '../../src/app.js'
import { TOOLS_FOR_ANY_PIN } from '../../src/pins.js'
import { VERSION } from '../../src/version.js'
import { useRepositoryTimeout } from '../repositoryTimeout.js'
import { remoteIds, textOf, world } from './localBufferWorld.js'
import { approvedButNotRead, gate, NEWER, OLDER, pinTo, session, typesSince } from './pinFenceWorld.js'

useRepositoryTimeout()

describe('a server whose pin is still behind it (T6)', () => {
  it('answers only the reads, stores only what hooks record, and goes on after the upgrade', async () => {
    const w = await world('before')
    await session(w, w.app)
    const { agent_token } = await w.start(w.app, '#1')
    await approvedButNotRead(w, w.app)
    await w.app.idle()
    await pinTo(w, OLDER)
    const updated = w.server()
    const before = await updated.events(w.work)
    const brief = await session(w, updated, 's2')
    expect(brief).toMatch(/takes no work now.*Owner types \/drillmaster:upgrade/)
    expect(brief).not.toMatch(/work_item_start|work_item_resume/)

    for (const { name } of updated.tools()) {
      const result = await updated.callTool(w.work, name, name === 'workflow_stage' ? { action: 'show' } : name === 'work_item_status' ? { token: agent_token } : name === 'query_logs' ? { kinds: ['trace'] } : {})
      if (TOOLS_FOR_ANY_PIN.has(name)) expect(textOf(result), name).not.toMatch(/takes no work now/)
      else expect(textOf(result), name).toMatch(/takes no work now/)
    }
    for (const [event, payload] of [
      ['PreToolUse', { tool_name: 'Bash', tool_input: { command: 'npm test' } }],
      ['PostToolUse', { tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_response: { stdout: 'ok' } }],
      ['Stop', { last_assistant_message: 'Done.' }],
      ['SessionEnd', {}],
    ] as const)
      await updated.hook(w.work, event, { session_id: 's1', transcript_path: '/t/s1.jsonl', ...payload })
    const reminder = JSON.stringify((await updated.hook(w.work, 'UserPromptSubmit', { session_id: 's1', prompt: 'go on' })).output)
    expect(reminder).toMatch(/decision waits for Owner.*takes no work now/)
    expect(reminder).not.toMatch(/when workflow_stage show is called/)
    await updated.idle()
    expect([...new Set(await typesSince(w, updated, before))].sort()).toEqual(['session_registered', 'session_transcript', 'work_trace'])

    await updated.hook(w.work, 'UserPromptSubmit', { session_id: 's1', prompt: '/drillmaster:upgrade' })
    expect(await updated.movePin(w.work)).toMatchObject({ from: OLDER, to: VERSION, moved: true, published: true })
    expect((await gate(w, updated, agent_token)).isError).toBeUndefined()
    await updated.idle()
    expect([...remoteIds(w.remote)]).toEqual(expect.arrayContaining((await updated.events(w.work)).filter((event) => event.type === 'gate_verdict').map((event) => event.id)))
  })

  it('goes by the pin as last fetched when there is no network', async () => {
    const w = await world('offline')
    await session(w, w.app)
    await pinTo(w, OLDER)
    await session(w, w.app, 's2')
    await rename(w.remote, `${w.remote}.away`)
    const restarted = w.server()
    const refused = await restarted.callTool(w.work, 'work_item_start', { key: '#1', title: 't' })
    expect(textOf(refused)).toMatch(/takes no work now/)
    await rename(`${w.remote}.away`, w.remote)
  })
})

describe('what an older plugin stored late (T4, T7)', () => {
  it('waits on its machine, and arrives once the plugin there is updated: both machines then have the same state', async () => {
    const w = await world('late')
    const old = w.server('w_b')
    await session(w, old, 's2')
    const { agent_token, work_item_id } = await w.start(old, '#2')
    await old.idle()
    // The pin moves while this machine is offline and hands in a gate.
    await pinTo(w, NEWER)
    await rename(w.remote, `${w.remote}.away`)
    expect((await gate(w, old, agent_token)).isError).toBeUndefined()
    await old.idle()
    await rename(`${w.remote}.away`, w.remote)
    await session(w, old, 's3')
    const waits = (await w.buffer('w_b')).filter((event) => event.type === 'gate_verdict').map((event) => event.id)
    expect(waits).toHaveLength(1)
    expect(remoteIds(w.remote).has(waits[0]!)).toBe(false)
    // The plugin there is updated: the pin is that server's version now.
    await pinTo(w, VERSION)
    const updated = w.server('w_b')
    await session(w, updated, 's4')
    expect(remoteIds(w.remote).has(waits[0]!)).toBe(true)
    await session(w, w.app, 's5')
    await session(w, updated, 's6')
    const itemOf = async (app: Drillmaster) => (await app.state(w.work)).workItems[work_item_id]
    expect((await itemOf(w.app))?.stage).toBe(2)
    expect(await itemOf(w.app)).toEqual(await itemOf(updated))
  })

  it('is published by the next server when the upgrade stopped right after the pin was pushed', async () => {
    const w = await world('stopped')
    await session(w, w.app)
    await pinTo(w, OLDER)
    const held = w.server()
    await session(w, held, 's2')
    const waits = (await w.buffer()).filter((event) => event.type === 'session_registered').map((event) => event.id)
    expect(waits.length).toBeGreaterThan(0)
    expect(waits.some((id) => remoteIds(w.remote).has(id))).toBe(false)
    await pinTo(w, VERSION)
    const next = w.server()
    await session(w, next, 's3')
    await session(w, next, 's4')
    for (const id of waits) expect(remoteIds(w.remote).has(id)).toBe(true)
  })
})
