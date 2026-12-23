import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { localPin } from '../../src/localPin.js'
import { VERSION } from '../../src/version.js'
import { remoteIds, world } from '../api/localBufferWorld.js'
import { LATER } from '../builds.js'
import { pinByHand } from '../helpers.js'
import { claudeCalls, eventsOf, machine, pinOf, servedBy, session, UPGRADE } from './upgradeWorld.js'

// Owner types the command in one session, and that machine goes on with the new build (round 36, D5 to D7, D10).

describe('/drillmaster:upgrade', { timeout: 150_000 }, () => {
  it('downloads nothing and moves nothing without the command, then does all of it, once', async () => {
    const w = await world('all')
    const on = machine(w, 'w_a')
    const a = await session(on, 's-a')
    await a.types('what would an upgrade do?')
    const refused = await a.upgrade()
    expect(refused).toMatchObject({ isError: true })
    expect(refused.text).toMatch(/only when Owner's latest message in this session is the command/)
    expect(claudeCalls(on)).toBe('')

    await a.types(UPGRADE)
    const done = await a.upgrade()
    expect(done.text).toContain(`Upgraded this project from Drillmaster ${VERSION} to ${LATER}`)
    expect(done.text).toContain(`changed from ${VERSION} to ${LATER} without a restart`)
    expect(done.isError).toBe(false)
    expect(pinOf(w.remote)).toBe(LATER)
    expect(servedBy(on)).toBe(LATER)
    expect(localPin(on.projects, on.key)).toBe(LATER)
    expect(existsSync(path.join(on.projects, on.key, 'upgrading.json'))).toBe(false)
    expect((await a.upgrade()).text).toMatch(/only once for it/)
    await a.types(UPGRADE)
    expect((await a.upgrade()).text).toBe(`Nothing to move: this project is pinned to Drillmaster ${LATER}, and the newest in the marketplace test-market is ${LATER}. This session works on ${LATER}.`)
  })

  it('typed in two sessions at the same moment, upgrades once and works in both', async () => {
    const w = await world('two-at-once')
    const on = machine(w, 'w_a')
    const [a, b] = [await session(on, 's-a'), await session(on, 's-b')]
    await Promise.all([a.types(UPGRADE), b.types(UPGRADE)])
    // Which servers of the new build there were: a second one would mean the first was stopped again.
    const started = new Set<number>()
    const watch = setInterval(() => {
      try {
        const { pid, version } = JSON.parse(readFileSync(path.join(on.projects, on.key, 'daemon.json'), 'utf8')) as { pid: number; version: string }
        if (version === LATER) started.add(pid)
      } catch {
        // None at the moment.
      }
    }, 20)
    const answers = await Promise.all([a.upgrade(), b.upgrade()]).finally(() => clearInterval(watch))
    expect(started.size).toBe(1)
    for (const answer of answers) {
      expect(answer.isError, answer.text).toBe(false)
      expect(answer.text).toContain(`changed from ${VERSION} to ${LATER} without a restart`)
    }
    expect(pinOf(w.remote)).toBe(LATER)
    expect(servedBy(on)).toBe(LATER)
    for (const one of [a, b]) expect((await one.call('work_item_find')).isError).toBe(false)
  })

  it('lets a second machine, whose plugin is behind the pin and where no server can run, work again', async () => {
    const w = await world('second')
    await pinByHand(w.remote, 'shop', LATER, w.dir)
    const on = machine(w, 'w_c')
    const a = await session(on, 's-a')
    const refused = await a.call('work_item_start', { key: '#1', title: 't', description: 'd' })
    expect(refused.text).toMatch(/newer than this plugin's .*Owner types \/drillmaster:upgrade in this session/)
    await a.types(UPGRADE)
    const done = await a.upgrade()
    expect(done.isError, done.text).toBe(false)
    expect(done.text).toMatch(/Nothing to move.*without a restart/s)
    const started = await a.call('work_item_start', { key: '#1', title: 't', description: 'd' })
    expect(started.isError, started.text).toBe(false)
    expect(servedBy(on)).toBe(LATER)
    // What the refused session's hooks stored while no server ran is there now.
    const events = await eventsOf(on)
    expect(events.filter((event) => event.hook === 'UserPromptSubmit' && event.session_id === 's-a')).toHaveLength(1)
    expect(remoteIds(w.remote).size).toBeGreaterThan(0)
  })
})
