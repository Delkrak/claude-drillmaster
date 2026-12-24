import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { VERSION } from '../../src/version.js'
import { pinByHand } from '../helpers.js'
import { useRepositoryTimeout } from '../repositoryTimeout.js'
import { check, git, postMortem, remoteIds, textOf, world } from './localBufferWorld.js'

// Issue #68: the Drillmaster repository is the only lasting store. The local events.jsonl keeps
// only what this machine hasn't pushed yet, and pushed artifacts leave the machine too.

useRepositoryTimeout()

describe('the local events.jsonl keeps only what the remote lacks (issue #68)', () => {
  it('empties at a stage end, a stop and a delivery; the remote has every event; a restart gives the same events and state', async () => {
    const w = await world('stages')
    const item = await w.start(w.app, '#1')
    await w.app.idle()
    await w.app.hook(w.work, 'UserPromptSubmit', { session_id: 's1', prompt: 'work on #1' })
    for (let i = 0; i < 4; i++) await w.app.hook(w.work, 'PreToolUse', { session_id: 's1', tool_name: 'Bash', tool_use_id: `tu_${i}`, tool_input: { command: 'ls' } })
    expect((await w.buffer()).some((event) => event.type === 'work_trace')).toBe(true)

    const gate = await w.app.callTool(w.work, 'work_item_gate', { token: item.agent_token, step: 'build "run the tests"', self_check_report: check('test green'), text: 'green' })
    expect(gate.isError, textOf(gate)).toBeUndefined()
    await w.app.idle()
    const onRemote = remoteIds(w.remote)
    const afterStage = await w.buffer()
    expect(afterStage.filter((event) => onRemote.has(event.id))).toEqual([])
    for (const event of await w.app.events(w.work)) expect(onRemote.has(event.id) || afterStage.some((kept) => kept.id === event.id), `${event.type} ${event.id}`).toBe(true)

    await w.app.callTool(w.work, 'work_item_gate', { token: item.agent_token, step: 'ship "tag it"', self_check_report: [], text: 'tagged' })
    const delivered = await w.app.callTool(w.work, 'work_item_deliver', { token: item.agent_token, post_mortem: postMortem })
    expect(delivered.isError, textOf(delivered)).toBeUndefined()
    await w.app.idle()
    expect(await w.buffer()).toEqual([])
    expect(git(w.remote, 'ls-tree', '-r', '--name-only', 'main')).toContain(`shop/items/${item.work_item_id}/events/w_a.jsonl`)

    const before = { events: await w.app.events(w.work), state: await w.app.state(w.work) }
    const restarted = w.server()
    expect(await restarted.events(w.work)).toStrictEqual(before.events)
    expect(await restarted.state(w.work)).toStrictEqual(before.state)
    expect(JSON.parse(await readFile(path.join(w.projectDir(), 'buffered.json'), 'utf8'))).toEqual({ since: VERSION })
  })

  it('takes a pushed artifact off the machine, and still serves it from the clone', async () => {
    const w = await world('artifacts')
    const item = await w.start(w.app, '#1')
    await writeFile(path.join(w.work, 'shot.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]))
    const gate = await w.app.callTool(w.work, 'work_item_gate', { token: item.agent_token, step: 'build "run the tests"', self_check_report: check('test green'), text: 'green', artifacts: ['shot.png'] })
    expect(gate.isError, textOf(gate)).toBeUndefined()
    await w.app.idle()
    const handIn = (await w.app.events(w.work)).find((event) => event.type === 'gate_submitted' && event.artifacts?.length)!
    const name = handIn.type === 'gate_submitted' ? handIn.artifacts![0]!.name : ''
    expect(existsSync(path.join(w.projectDir(), 'artifacts', item.work_item_id, name))).toBe(false)
    expect(existsSync(path.join(w.projectDir(), 'artifacts', item.work_item_id))).toBe(false)
    expect((await w.app.artifact(w.key, item.work_item_id, name)).bytes).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]))
    // The next publish keeps the artifact on the item's branch, and its merge puts it on main.
    await w.app.callTool(w.work, 'work_item_gate', { token: item.agent_token, step: 'ship "tag it"', self_check_report: [], text: 'tagged' })
    await w.app.callTool(w.work, 'work_item_deliver', { token: item.agent_token, post_mortem: postMortem })
    await w.app.idle()
    expect(git(w.remote, 'cat-file', '-s', `main:shop/items/${item.work_item_id}/artifacts/${name}`)).toBe('10')
    expect((await w.server().artifact(w.key, item.work_item_id, name)).bytes).toHaveLength(10)
  })

  it('trims nothing while the pin holds writes, and everything once Owner moves it', async () => {
    const w = await world('pin')
    await mkdir(path.join(w.dir, 'pin-scratch'))
    await pinByHand(w.remote, 'shop', '0.10.0', path.join(w.dir, 'pin-scratch'))
    const behind = w.server()
    await behind.hook(w.work, 'SessionStart', { session_id: 's1', source: 'startup' })
    await behind.idle()
    await behind.hook(w.work, 'Stop', { session_id: 's1', last_assistant_message: 'Done.' })
    await behind.idle()
    const held = await w.buffer()
    expect(held.some((event) => event.type === 'work_trace')).toBe(true)
    await pinByHand(w.remote, 'shop', VERSION, path.join(w.dir, 'pin-scratch'))
    const next = w.server()
    await next.hook(w.work, 'SessionStart', { session_id: 's2', source: 'startup' })
    await next.idle()
    await behind.idle()
    const onRemote = remoteIds(w.remote)
    expect((await w.buffer()).filter((event) => onRemote.has(event.id))).toEqual([])
    const left = new Set((await w.buffer()).map((event) => event.id))
    expect(held.filter((event) => left.has(event.id))).toEqual([])
  })
})
