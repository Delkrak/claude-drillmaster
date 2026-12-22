import { afterEach, describe, expect, it, vi } from 'vitest'
import { GitRepository } from '../../src/adapters/gitRepository.js'
import { VERSION } from '../../src/version.js'
import { useRepositoryTimeout } from '../repositoryTimeout.js'
import { remoteIds, textOf, world } from './localBufferWorld.js'
import { approvedButNotRead, gate, mainOf, NEWER, pinTo, session } from './pinFenceWorld.js'

useRepositoryTimeout()
afterEach(() => void vi.restoreAllMocks())

describe('a running server whose pin moved past it (T5)', () => {
  it('publishes nothing, by the pin its publish fetched, and then refuses work', async () => {
    const w = await world('fence-publish')
    await session(w, w.app)
    const { agent_token } = await w.start(w.app, '#1')
    await w.app.idle()
    await pinTo(w, NEWER)
    const [main, ids] = [mainOf(w), remoteIds(w.remote)]
    // In memory the pin is still this version: the call is taken, and what it stores waits here.
    expect((await gate(w, w.app, agent_token)).isError).toBeUndefined()
    await w.app.idle()
    expect(mainOf(w)).toBe(main)
    expect(remoteIds(w.remote)).toEqual(ids)
    expect((await w.buffer()).some((event) => event.type === 'gate_verdict')).toBe(true)
    const refused = await w.app.callTool(w.work, 'work_item_status', { token: agent_token })
    expect(textOf(refused)).toMatch(new RegExp(`takes no work now.*pinned to Drillmaster ${NEWER.replaceAll('.', '\\.')}, newer than this.*Owner types /drillmaster:upgrade in this session`, 's'))
  })

  it('pushes no work item branch either when the fetch of its publish failed', async () => {
    const w = await world('fence-fetch')
    await session(w, w.app)
    const { agent_token } = await w.start(w.app, '#1')
    await w.app.idle()
    await pinTo(w, NEWER)
    const ids = remoteIds(w.remote)
    vi.spyOn(GitRepository.prototype, 'fetch').mockRejectedValueOnce(new Error('no network for a moment'))
    expect((await gate(w, w.app, agent_token)).isError).toBeUndefined()
    await w.app.idle()
    expect(remoteIds(w.remote)).toEqual(ids)
  })

  it('imports nothing, refuses work at once after the import, and does no fetch for it', async () => {
    const w = await world('fence-import')
    await session(w, w.app)
    const other = w.server('w_b')
    await session(w, other, 's2')
    await w.start(other, '#2')
    await other.idle()
    await pinTo(w, NEWER)
    const imports = vi.spyOn(GitRepository.prototype, 'readJsonlEntries')
    expect(await session(w, w.app, 's3')).toMatch(/takes no work now/)
    expect(imports).not.toHaveBeenCalled()
    const fetches = [vi.spyOn(GitRepository.prototype, 'fetch'), vi.spyOn(GitRepository.prototype, 'fetchMainWithoutLock')]
    const refused = await w.app.callTool(w.work, 'work_item_start', { key: '#3', title: 't' })
    expect(textOf(refused)).toMatch(/takes no work now/)
    for (const fetch of fetches) expect(fetch).not.toHaveBeenCalled()
  })

  it('pushes no workflow version, and keeps what Owner approved', async () => {
    const w = await world('fence-workflow')
    await session(w, w.app)
    await approvedButNotRead(w, w.app)
    await w.app.idle()
    await pinTo(w, NEWER)
    const main = mainOf(w)
    const applied = await w.app.callTool(w.work, 'workflow_stage', { action: 'apply' })
    expect(textOf(applied)).toMatch(/takes no work now.*approval stands/s)
    await w.app.idle()
    expect(mainOf(w)).toBe(main)
    await pinTo(w, VERSION)
    await session(w, w.app, 's4')
    const again = await w.app.callTool(w.work, 'workflow_stage', { action: 'apply' })
    expect(again.isError, textOf(again)).toBeUndefined()
  })
})
