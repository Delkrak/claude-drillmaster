import { mkdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { expect } from 'vitest'
import type { Drillmaster } from '../../src/app.js'
import type { DrillmasterEvent } from '../../src/core/events.js'
import { pendingOwnerQuestions, shownKeyOf } from '../../src/core/questions.js'
import { VERSION } from '../../src/version.js'
import { ownerAsksToStage, pinByHand } from '../helpers.js'
import { check, git, textOf, world } from './localBufferWorld.js'

// Round 34, D5 to D7: a server works on a project only when the pin is its own version, and the pin
// it just fetched keeps it from writing. A server is an older one here when the pin moves past it.

const [MAJOR, MINOR] = VERSION.split('.').map(Number) as [number, number]
export const NEWER = `${MAJOR}.${MINOR + 1}.0`
export const OLDER = `${MAJOR}.${MINOR - 1}.0`

export type World = Awaited<ReturnType<typeof world>>

export async function pinTo(w: World, version: string) {
  const scratch = path.join(w.dir, 'pin-scratch')
  await mkdir(scratch, { recursive: true })
  await pinByHand(w.remote, 'shop', version, scratch)
  // A pin goes back only by hand, and then this machine's own file of it must go too.
  await rm(path.join(w.projectDir(), 'pin.json'), { force: true })
}
export const mainOf = (w: World) => git(w.remote, 'rev-parse', 'main')
export const session = async (w: World, app: Drillmaster, id = 's1', work = w.work) => {
  const { output } = await app.hook(work, 'SessionStart', { session_id: id, source: 'startup' })
  await app.idle()
  return JSON.stringify(output)
}
export const gate = (w: World, app: Drillmaster, token: string, work = w.work) => app.callTool(work, 'work_item_gate', { token, step: 'build "run the tests"', self_check_report: check('test green'), text: 'green' })
export const typesSince = async (w: World, app: Drillmaster, before: readonly DrillmasterEvent[]) => {
  const known = new Set(before.map((event) => event.id))
  return (await app.events(w.work)).filter((event) => !known.has(event.id)).map((event) => event.type)
}

/** A staged change, handed in, that Owner has just approved in chat: the next workflow_stage call stores that. */
export async function approvedButNotRead(w: World, app: Drillmaster) {
  await ownerAsksToStage(app, w.work, 's1')
  const add = await app.callTool(w.work, 'workflow_stage', { action: 'add', change: 'a check stage', purpose: 'p', ops: [{ op: 'add_stage', name: 'check', purpose: 'c', steps: [{ name: 'look', instruction: 'Look.', gate: 'self', report: [] }] }] })
  expect(add.isError, textOf(add)).toBeUndefined()
  const handIn = await app.callTool(w.work, 'workflow_stage', { action: 'hand_in' })
  expect(handIn.isError, textOf(handIn)).toBeUndefined()
  const question = pendingOwnerQuestions(await app.state(w.work)).find((one) => one.question.startsWith('Hand-in '))!
  await app.hook(w.work, 'UserPromptSubmit', { session_id: 's1', prompt: `decide ${shownKeyOf(await app.state(w.work), question)}: accepted` })
}

