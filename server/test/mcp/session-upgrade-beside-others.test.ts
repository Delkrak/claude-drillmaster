import { existsSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { localPin } from '../../src/localPin.js'
import { VERSION } from '../../src/version.js'
import { check, world } from '../api/localBufferWorld.js'
import { LATER } from '../builds.js'
import { pinByHand, stageAndApply } from '../helpers.js'
import { claudeCalls, eventsOf, hasOld, machine, OLD, pinOf, servedBy, session, tokenIn, until, UPGRADE } from './upgradeWorld.js'

// What other open sessions meet while Owner upgrades in one (round 36, D3, D6 and D8).

describe('/drillmaster:upgrade beside other sessions', { timeout: 150_000 }, () => {
  it('lets a running gate review finish, holds the calls of other sessions, and loses no event', async () => {
    const w = await world('three')
    await stageAndApply(w.app, { enqueue: () => undefined }, w.work, [
      { change: 'a check stage', purpose: 'it is right', ops: [{ op: 'add_stage', name: 'check', purpose: 'it is right', steps: [{ name: 'look', instruction: 'Look at it.', gate: 'drillmaster', report: ['result'] }] }] },
    ])
    await w.app.idle()
    const on = machine(w, 'w_a', { env: { FAKE_REVIEW_MS: '8000' } })
    const [a, b, c] = await Promise.all([session(on, 's-a'), session(on, 's-b'), session(on, 's-c')])
    await b.hook('SessionStart', { source: 'startup' })
    const token = tokenIn((await b.call('work_item_start', { key: '#1', title: 't', description: 'd' })).text)
    for (const step of [{ step: 'build "run the tests"', self_check_report: check('test green'), text: 'green' }, { step: 'ship "tag it"', text: 'tagged' }]) {
      const passed = await b.call('work_item_gate', { token, ...step })
      expect(passed.isError, passed.text).toBe(false)
    }
    const review = b.call('work_item_gate', { token, step: 'check "look"', text: 'it is right' })
    await until(() => claudeCalls(on).includes('-p '))

    await a.types(UPGRADE)
    const upgrade = a.upgrade()
    await until(() => existsSync(path.join(on.projects, on.key, 'upgrading.json')))
    const waiting = c.call('work_item_start', { key: '#2', title: 't', description: 'd' })
    await until(() => !existsSync(path.join(on.projects, on.key, 'daemon.json')) || localPin(on.projects, on.key) === LATER).catch(() => {})
    await c.types('typed during the upgrade')

    const reviewed = await review
    expect(reviewed.isError, reviewed.text).toBe(false)
    expect((await upgrade).text).toContain(`Upgraded this project from Drillmaster ${VERSION} to ${LATER}`)
    const started = await waiting
    expect(started.isError, started.text).toBe(false)
    expect(started.text).toContain('without a restart')
    const status = await b.call('work_item_status', { token })
    expect(status.isError, status.text).toBe(false)
    expect(status.text).toContain('without a restart')
    expect(servedBy(on)).toBe(LATER)
    await c.types('typed after it')

    const events = await eventsOf(on)
    expect(new Set(events.map((event) => event.id)).size).toBe(events.length)
    expect(events.filter((event) => event.type === 'gate_verdict')).toHaveLength(3)
    const prompts = events.filter((event) => event.hook === 'UserPromptSubmit' && event.session_id === 's-c').map((event) => JSON.stringify(event))
    expect(prompts).toHaveLength(2)
    expect(prompts[0]).toContain('typed during the upgrade')
  })

  it('completes beside an open 0.31.0 session, which knows no mark and may start its own server meanwhile', async (context) => {
    if (!hasOld) context.skip()
    const w = await world('from-old')
    await pinByHand(w.remote, 'shop', OLD, w.dir)
    const on = machine(w, 'w_b', { installed: [OLD, VERSION], newest: VERSION })
    const a = await session(on, 's-a')
    const old = await session(on, 's-old', OLD)
    const token = tokenIn((await a.call('work_item_start', { key: '#1', title: 't', description: 'd' })).text)
    expect(servedBy(on)).toBe(OLD)
    await a.types(UPGRADE)
    const upgrade = a.upgrade()
    await until(() => existsSync(path.join(on.projects, on.key, 'upgrading.json')))
    await old.call('work_item_find')
    const done = await upgrade
    expect(done.text).toContain(`Upgraded this project from Drillmaster ${OLD} to ${VERSION}`)
    expect(pinOf(w.remote)).toBe(VERSION)
    expect((await a.call('work_item_status', { token })).isError).toBe(false)
    expect(servedBy(on)).toBe(VERSION)
    // 0.31.0 has no bridge: its first call finds its server gone, and the next says why. But when its own
    // start of a server lost to the new one, it was given that one's address, and its calls run there.
    await old.call('work_item_find')
    const late = await old.call('work_item_start', { key: '#2', title: 't', description: 'd' })
    // Either way the old version does no work: only the new server answers for the project.
    expect(servedBy(on)).toBe(VERSION)
    const stored = (await eventsOf(on)).filter((event) => event.type === 'work_item_started').length
    if (late.isError) expect(late.text).toMatch(/newer than/)
    expect(stored).toBe(late.isError ? 1 : 2)
  })
})
