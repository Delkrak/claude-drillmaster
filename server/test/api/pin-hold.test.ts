import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { VERSION } from '../../src/version.js'
import { stageAndApply } from '../helpers.js'
import { useRepositoryTimeout } from '../repositoryTimeout.js'
import { drillmasterRepository, filesOnMain, git, machine, MAJOR, MINOR, newProject, pin, root, scripted, textOf, timeIt, work } from './pinHoldWorld.js'

useRepositoryTimeout()

describe('a server whose pin is behind its build', () => {
  it('records locally, pushes no events and no workflow, and says to run the skill', async () => {
    await newProject('behind')
    await pin('0.4.0')
    const behind = machine('w_b')
    const session = await behind.hook(work, 'SessionStart', { session_id: 's_b', source: 'startup' })
    await behind.idle()
    const applied = await stageAndApply(behind, scripted, work, timeIt(1), { sessionId: 's_b' })
    await behind.idle()
    expect(applied.isError).toBe(true)
    expect(textOf(applied)).toMatch(/writes nothing to the Drillmaster repository while the project is pinned to Drillmaster 0\.4\.0.*\/drillmaster:upgrade.*apply again/s)
    expect(filesOnMain().filter((file) => file.includes('w_b'))).toEqual([])
    expect((await behind.events(work)).some((event) => event.type === 'change_staged')).toBe(true)
    // A hold is no failure of the repository: the next session isn't told it couldn't be updated.
    const next = await behind.hook(work, 'SessionStart', { session_id: 's_b2', source: 'startup' })
    expect(JSON.stringify(next.output ?? session.output)).not.toMatch(/could not be updated/)
  })

  it("leaves a repository in an older layout as it is, until the pin moves (round 12's layout move waits too)", async () => {
    await newProject('layout')
    // As a 0.4.0 machine left it: layout 1, no layout in the pin.
    await pin('0.4.0')
    const pinOnMain = () => JSON.parse(git(drillmasterRepository, 'show', 'main:layout/drillmaster.json')) as Record<string, unknown>
    expect(pinOnMain()).toEqual({ drillmaster_version: '0.4.0' })
    const behind = machine('w_l')
    await behind.hook(work, 'SessionStart', { session_id: 's_l', source: 'startup' })
    await behind.idle()
    const held = await stageAndApply(behind, scripted, work, timeIt(6), { sessionId: 's_l' })
    await behind.idle()
    expect(held.isError).toBe(true)
    expect(pinOnMain()).toEqual({ drillmaster_version: '0.4.0' })
    expect(filesOnMain().filter((file) => file.includes('w_l'))).toEqual([])
    await behind.hook(work, 'UserPromptSubmit', { session_id: 's_l', prompt: '/drillmaster:upgrade' })
    expect(await behind.movePin(work)).toMatchObject({ from: '0.4.0', to: VERSION, moved: true, published: true })
    expect(pinOnMain()).toEqual({ drillmaster_version: VERSION, layout: 2 })
    expect(filesOnMain().some((file) => file.includes('w_l'))).toBe(true)
  })

  it('writes again once the pin is its version, read again at the next sync', async () => {
    await newProject('moved')
    await pin('0.4.0')
    const behind = machine('w_c')
    await behind.hook(work, 'SessionStart', { session_id: 's_c', source: 'startup' })
    await behind.idle()
    await pin(VERSION)
    // The session start syncs, and the sync reads the pin again.
    await behind.hook(work, 'SessionStart', { session_id: 's_c2', source: 'startup' })
    await behind.idle()
    const applied = await stageAndApply(behind, scripted, work, timeIt(2), { sessionId: 's_c2' })
    await behind.idle()
    expect(applied.isError).toBeUndefined()
    expect(filesOnMain().some((file) => file.includes('w_c'))).toBe(true)
  })

  it('holds its writes when another machine moved the pin past it while it runs', async () => {
    await newProject('passed')
    const current = machine('w_d')
    await current.hook(work, 'SessionStart', { session_id: 's_d', source: 'startup' })
    await current.idle()
    await pin(`${MAJOR}.${MINOR + 1}.0`)
    await current.hook(work, 'SessionStart', { session_id: 's_d2', source: 'startup' })
    await current.idle()
    const applied = await stageAndApply(current, scripted, work, timeIt(3), { sessionId: 's_d2' })
    expect(textOf(applied)).toMatch(/newer than this .*update the plugin/)
  })

  it('counts a repository with no pin file as current, as before', async () => {
    await newProject('unpinned')
    const clone = path.join(root.dir, 'unpin')
    git(root.dir, 'clone', '--quiet', drillmasterRepository, clone)
    git(clone, 'rm', '--quiet', 'unpinned/drillmaster.json')
    git(clone, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--quiet', '-m', 'no pin')
    git(clone, 'push', '--quiet', 'origin', 'main')
    const unpinned = machine('w_e')
    await unpinned.hook(work, 'SessionStart', { session_id: 's_e', source: 'startup' })
    await unpinned.idle()
    const applied = await stageAndApply(unpinned, scripted, work, timeIt(4), { sessionId: 's_e' })
    await unpinned.idle()
    expect(applied.isError).toBeUndefined()
  })
})
