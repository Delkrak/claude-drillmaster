import { existsSync } from 'node:fs'
import { appendFile, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { OBJECTIVE } from '../helpers.js'
import { useRepositoryTimeout } from '../repositoryTimeout.js'
import { check, git, remoteIds, textOf, world } from './localBufferWorld.js'

// What local-buffer.test.ts starts: the buffer after a stop, an old log and a broken clone.

useRepositoryTimeout()

describe('the local events.jsonl keeps only what the remote lacks (issue #68)', () => {
  it('pushes and trims at the next start what a stopped server left: pushed but not trimmed, or committed but not pushed', async () => {
    const w = await world('crash')
    const noTrim = w.server('w_a', { mayTrim: () => false })
    const item = await w.start(noTrim, '#1')
    await noTrim.callTool(w.work, 'work_item_gate', { token: item.agent_token, step: 'build "run the tests"', self_check_report: check('test green'), text: 'green' })
    await noTrim.idle()
    expect(remoteIds(w.remote).has((await w.buffer()).at(-1)!.id)).toBe(true)

    // Committed on the clone, but the remote couldn't be reached.
    const away = `${w.remote}-away`
    await rename(w.remote, away)
    const stop = await noTrim.callTool(w.work, 'work_item_stop', { token: item.agent_token, why: 'lunch' })
    expect(stop.isError, textOf(stop)).toBeUndefined()
    await noTrim.idle()
    await rename(away, w.remote)
    const stopped = (await w.buffer()).find((event) => event.type === 'work_item_stopped')!
    expect(remoteIds(w.remote).has(stopped.id)).toBe(false)

    const next = w.server()
    await next.hook(w.work, 'SessionStart', { session_id: 's2', source: 'startup' })
    await next.idle()
    expect(remoteIds(w.remote).has(stopped.id)).toBe(true)
    const onRemote = remoteIds(w.remote)
    expect((await w.buffer()).filter((event) => onRemote.has(event.id))).toEqual([])
  })

  it('shrinks an old log whose events the remote has, pushes this writer\'s it lacks, and keeps another machine\'s it lacks', async () => {
    const w = await world('old')
    const old = w.server('w_a', { mayTrim: () => false })
    const item = await w.start(old, '#1')
    await old.callTool(w.work, 'work_item_gate', { token: item.agent_token, step: 'build "run the tests"', self_check_report: check('test green'), text: 'green' })
    await old.idle()
    const lines = (await w.buffer()).length
    // A 0.24 log also holds what it imported, and events written before writers had names.
    const unnamed = { id: 'ev_unnamed', at: '2026-11-09T11:00:00.000Z', type: 'session_registered', session_id: 's_old', source: 'startup', drillmaster_version: '0.9.0' }
    const otherMachine = { id: 'ev_lost', at: '2026-11-09T11:00:01.000Z', type: 'session_registered', session_id: 's_lost', source: 'startup', writer: 'w_gone', drillmaster_version: '0.24.0' }
    await appendFile(path.join(w.projectDir(), 'events.jsonl'), JSON.stringify(unnamed) + '\n' + JSON.stringify(otherMachine) + '\n')
    expect(lines).toBeGreaterThan(1)

    const upgraded = w.server()
    const brief = await upgraded.hook(w.work, 'SessionStart', { session_id: 's2', source: 'startup' })
    expect(brief.stored).toBeGreaterThan(0)
    await upgraded.idle()
    expect(remoteIds(w.remote).has('ev_unnamed')).toBe(true)
    expect(git(w.remote, 'show', 'main:shop/sessions/w_a.jsonl')).toContain('ev_unnamed')
    await upgraded.hook(w.work, 'SessionStart', { session_id: 's3', source: 'startup' })
    await upgraded.idle()
    expect((await w.buffer()).map((event) => event.id)).toContain('ev_lost')
    const onRemote = remoteIds(w.remote)
    expect((await w.buffer()).filter((event) => onRemote.has(event.id))).toEqual([])
    const later = await upgraded.hook(w.work, 'SessionStart', { session_id: 's4', source: 'startup' })
    expect(JSON.stringify(later.output)).toMatch(/1 event that the Drillmaster repository doesn't have is kept on this machine/)
    expect((await upgraded.events(w.work)).some((event) => event.id === 'ev_lost')).toBe(true)
    expect(existsSync(path.join(w.projectDir(), 'buffered.json'))).toBe(true)
  })

  it('stores nothing while the clone can\'t be read, says why, and goes on once it can', async () => {
    const w = await world('broken')
    const item = await w.start(w.app, '#1')
    await w.app.idle()
    // A clone whose objects are gone, and a remote out of reach, so no fetch mends it.
    const clone = path.join(w.projectDir(), 'repository.git')
    await rename(path.join(clone, 'objects'), path.join(clone, 'objects-away'))
    await mkdir(path.join(clone, 'objects'))
    await rename(w.remote, `${w.remote}-away`)

    const broken = w.server()
    const brief = await broken.hook(w.work, 'SessionStart', { session_id: 's2', source: 'startup' })
    expect(brief.stored).toBe(0)
    expect(JSON.stringify(brief.output)).toMatch(/can't read this project's clone of its Drillmaster repository/)
    expect((await broken.hook(w.work, 'PreToolUse', { session_id: 's2', tool_name: 'Bash', tool_use_id: 'tu_x', tool_input: { command: 'ls' } })).stored).toBe(0)
    expect(textOf(await broken.callTool(w.work, 'work_item_start', { key: '#2', title: 't', description: 'd' }))).toMatch(/stores nothing until it can/)
    // query_logs answers nothing from a partial log either (issue #74).
    expect(textOf(await broken.callTool(w.work, 'query_logs', {}))).toMatch(/stores nothing until it can/)
    await writeFile(path.join(w.work, 'shot.png'), Buffer.from([1, 2, 3]))
    const handIn = await broken.callTool(w.work, 'work_item_report', { token: item.agent_token, kind: 'assumption', text: 'a', artifacts: ['shot.png'] })
    expect(textOf(handIn)).toMatch(/stores nothing until it can/)
    expect(existsSync(path.join(w.projectDir(), 'artifacts'))).toBe(false)
    await broken.hook(w.work, 'UserPromptSubmit', { session_id: 's2', prompt: '/drillmaster:upgrade' })
    await expect(broken.movePin(w.work)).rejects.toThrow(/stores nothing until it can.*Nothing moved/)
    const setupAgain = await broken.callTool(w.work, 'workflow_setup', { objective: 'x', measures: OBJECTIVE.measures, drillmaster_repository: w.remote, folder: 'shop' })
    expect(textOf(setupAgain)).toMatch(/stores nothing until it can/)

    // A clone made again is read at the next session's start.
    await rename(`${w.remote}-away`, w.remote)
    await rm(clone, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    const fixed = await broken.hook(w.work, 'SessionStart', { session_id: 's3', source: 'startup' })
    expect(fixed.stored).toBeGreaterThan(0)
    await broken.idle()
    expect((await broken.state(w.work)).workItems[item.work_item_id]?.key).toBe('#1')
    expect((await broken.callTool(w.work, 'work_item_start', { key: '#2', title: 't', description: 'd' })).isError).toBeUndefined()
  })
})
