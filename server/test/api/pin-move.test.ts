import { describe, expect, it } from 'vitest'
import { Drillmaster } from '../../src/app.js'
import { VERSION } from '../../src/version.js'
import { OLD_UPGRADE_COMMAND } from '../oldNames.js'
import { stageAndApply } from '../helpers.js'
import { useRepositoryTimeout } from '../repositoryTimeout.js'
import { drillmasterRepository, folder, filesOnMain, git, machine, MAJOR, MINOR, newProject, pin, scripted, timeIt, work } from './pinHoldWorld.js'

useRepositoryTimeout()

// A server whose pin is behind its build moves it when Owner says so, and only then.

describe("moving the pin on Owner's words", () => {
  const prompt = (app: Drillmaster, sessionId: string, words: string) => app.hook(work, 'UserPromptSubmit', { session_id: sessionId, prompt: words })

  it("moves nothing unless Owner's latest message is the upgrade command", async () => {
    await newProject('words')
    await pin('0.4.0')
    const behind = machine('w_f')
    await behind.hook(work, 'SessionStart', { session_id: 's_f', source: 'startup' })
    await behind.idle()
    await expect(behind.movePin(work)).rejects.toThrow(/only when Owner's latest message is the command \/drillmaster:upgrade\. Nothing moved/)
    // Claude Code's own /upgrade is about Owner's plan, not Drillmaster.
    await prompt(behind, 's_f', '/upgrade')
    await expect(behind.movePin(work)).rejects.toThrow(/Owner's latest message is "\/upgrade"/)
    await prompt(behind, 's_f', '/drillmaster:upgrade')
    await prompt(behind, 's_f', 'and fix the tests')
    await expect(behind.movePin(work)).rejects.toThrow(/Owner's latest message is "and fix the tests"/)
    expect(JSON.parse(git(drillmasterRepository, 'show', 'main:words/drillmaster.json'))).toEqual({ drillmaster_version: '0.4.0' })
  })

  it('moves the pin to its version, publishes what it held at once, and serves on', async () => {
    await newProject('upgrade')
    await pin('0.4.0')
    const behind = machine('w_g')
    await behind.hook(work, 'SessionStart', { session_id: 's_g', source: 'startup' })
    await behind.idle()
    const held = await stageAndApply(behind, scripted, work, timeIt(5), { sessionId: 's_g' })
    expect(held.isError).toBe(true)
    expect(filesOnMain().filter((file) => file.includes('w_g'))).toEqual([])
    await prompt(behind, 's_g', '/drillmaster:upgrade')
    expect(await behind.movePin(work)).toEqual({ from: '0.4.0', to: VERSION, moved: true, published: true })
    expect(JSON.parse(git(drillmasterRepository, 'show', 'main:upgrade/drillmaster.json'))).toMatchObject({ drillmaster_version: VERSION })
    expect(filesOnMain().some((file) => file.includes('w_g'))).toBe(true)
    // The approval stands: the held workflow change applies now.
    const applied = await behind.callTool(work, 'workflow_stage', { action: 'apply' })
    expect(applied.isError).toBeUndefined()
  })

  it('never moves a pin back', async () => {
    await newProject('back')
    await pin(`${MAJOR}.${MINOR + 1}.0`)
    const older = machine('w_h')
    await older.hook(work, 'SessionStart', { session_id: 's_h', source: 'startup' })
    await older.idle()
    await prompt(older, 's_h', '/drillmaster:upgrade')
    await expect(older.movePin(work)).rejects.toThrow(/never moves back/)
  })

  // Keeper is pinned to 0.14.0, the last version before the plugin's rename; round 17 is 0.15.0.
  it.each(['0.14.0', '0.15.0'])('moves a pin of %s, from before the rename, to its version on /drillmaster:upgrade alone', async (pinned) => {
    await newProject(`renamed-${pinned.replaceAll('.', '-')}`)
    await pin(pinned)
    const behind = machine(`w_r${pinned.split('.')[1]}`)
    await behind.hook(work, 'SessionStart', { session_id: 's_r', source: 'startup' })
    await behind.idle()
    await prompt(behind, 's_r', OLD_UPGRADE_COMMAND)
    await expect(behind.movePin(work)).rejects.toThrow(/only when Owner's latest message is the command \/drillmaster:upgrade.*Nothing moved/s)
    await prompt(behind, 's_r', '/drillmaster:upgrade')
    expect(await behind.movePin(work)).toMatchObject({ from: pinned, to: VERSION, moved: true })
    expect(JSON.parse(git(drillmasterRepository, 'show', `main:${folder}/drillmaster.json`))).toMatchObject({ drillmaster_version: VERSION })
  })
})
