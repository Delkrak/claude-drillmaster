import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { useRepositoryTimeout } from '../repositoryTimeout.js'
import { check, git, remoteIds, textOf, world } from './localBufferWorld.js'

// What local-buffer.test.ts starts: the buffer when two machines write to one repository.

useRepositoryTimeout()

describe('the local events.jsonl keeps only what the remote lacks (issue #68)', () => {
  it("puts on main the events another machine left out when it merged and deleted their item's branch, and doesn't bring the branch back", async () => {
    const w = await world('merged-elsewhere')
    const item = await w.start(w.app, '#1')
    await w.app.callTool(w.work, 'work_item_gate', { token: item.agent_token, step: 'build "run the tests"', self_check_report: check('test green'), text: 'green' })
    await w.app.idle()
    const branch = `drillmaster/${item.work_item_id}`
    // What another machine saw of the branch: everything up to here.
    const seenElsewhere = git(w.remote, 'rev-parse', branch)

    // This machine pushes its last events to the branch, and they leave its buffer.
    await w.app.hook(w.work, 'PreToolUse', { session_id: 's1', tool_name: 'Bash', tool_use_id: 'tu_last', tool_input: { command: 'ls' } })
    const stop = await w.app.callTool(w.work, 'work_item_stop', { token: item.agent_token, why: 'lunch' })
    expect(stop.isError, textOf(stop)).toBeUndefined()
    await w.app.idle()
    const stopped = (await w.app.events(w.work)).find((event) => event.type === 'work_item_stopped')!
    expect(remoteIds(w.remote).has(stopped.id)).toBe(true)
    expect((await w.buffer()).map((event) => event.id)).not.toContain(stopped.id)

    // The other machine merges the branch as it saw it into main, and deletes the branch.
    const elsewhere = path.join(w.dir, 'elsewhere')
    git(w.dir, 'clone', '--quiet', w.remote, elsewhere)
    git(elsewhere, 'checkout', '--quiet', seenElsewhere, '--', `shop/items/${item.work_item_id}`)
    git(elsewhere, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--quiet', '-m', `${item.work_item_id} merged on another machine`)
    git(elsewhere, 'push', '--quiet', 'origin', 'main', `:${branch}`)
    expect(git(w.remote, 'show', `main:shop/items/${item.work_item_id}/events/w_a.jsonl`)).not.toContain(stopped.id)

    // This machine's next push puts its events on main, and the branch stays deleted.
    await w.start(w.app, '#2')
    await w.app.idle()
    expect(git(w.remote, 'show', `main:shop/items/${item.work_item_id}/events/w_a.jsonl`)).toContain(stopped.id)
    expect(git(w.remote, 'for-each-ref', '--format=%(refname:short)').split('\n')).not.toContain(branch)
    const onRemote = remoteIds(w.remote)
    for (const event of await w.app.events(w.work)) expect(onRemote.has(event.id) || (await w.buffer()).some((kept) => kept.id === event.id), `${event.type} ${event.id}`).toBe(true)
  })

  it('keeps two machines apart: neither trims the other\'s events, and each sees both', async () => {
    const w = await world('two')
    const second = path.join(w.dir, 'second')
    await mkdir(second)
    await writeFile(path.join(second, '.drillmaster'), await readFile(path.join(w.work, '.drillmaster'), 'utf8'))
    const machineB = w.server('w_b')
    await machineB.hook(second, 'SessionStart', { session_id: 'b1', source: 'startup' })
    await machineB.idle()
    const a = await w.start(w.app, '#1')
    const b = await w.start(machineB, '#2', second)
    await w.app.callTool(w.work, 'work_item_gate', { token: a.agent_token, step: 'build "run the tests"', self_check_report: check('test green'), text: 'green' })
    await machineB.callTool(second, 'work_item_gate', { token: b.agent_token, step: 'build "run the tests"', self_check_report: check('test green'), text: 'green' })
    await Promise.all([w.app.idle(), machineB.idle()])
    await w.app.hook(w.work, 'SessionStart', { session_id: 'a2', source: 'startup' })
    await machineB.hook(second, 'SessionStart', { session_id: 'b2', source: 'startup' })
    await Promise.all([w.app.idle(), machineB.idle()])
    const onRemote = remoteIds(w.remote)
    for (const writer of ['w_a', 'w_b']) expect((await w.buffer(writer)).filter((event) => onRemote.has(event.id))).toEqual([])
    expect(Object.keys((await w.app.state(w.work)).workItems).sort()).toEqual([a.work_item_id, b.work_item_id].sort())
    expect(Object.keys((await machineB.state(second)).workItems).sort()).toEqual([a.work_item_id, b.work_item_id].sort())
    expect(git(w.remote, 'show', `drillmaster/${b.work_item_id}:shop/items/${b.work_item_id}/events/w_b.jsonl`)).toContain('"gate_verdict"')
    expect(await readdir(w.homeOf('w_b'))).toHaveLength(1)
  })
})
