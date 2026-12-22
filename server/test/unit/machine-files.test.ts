import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { NodeWaitingHooks } from '../../src/adapters/waitingHooks.js'
import { localPin } from '../../src/localPin.js'
import { ownerCommandOf } from '../../src/ownerCommand.js'
import { isUpgrading } from '../../src/upgradeMark.js'
import { tempDir } from '../helpers.js'

// Bridges, hooks and servers of several versions share these files on a machine, so each later
// version reads them as 0.32.0 wrote them (round 36, T2). Never change the fixture: a new form gets a new format.
const FILES = JSON.parse(readFileSync(path.join(import.meta.dirname, '..', 'fixtures', 'machineFiles032.json'), 'utf8')) as Record<string, Record<string, unknown>>

let root: Awaited<ReturnType<typeof tempDir>>
beforeEach(async () => (root = await tempDir('machine-files')))
afterEach(() => root.remove())

it('reads the files of 0.32.0 on this machine', () => {
  for (const [name, content] of Object.entries(FILES)) {
    const file = path.join(root.dir, 'p', name)
    mkdirSync(path.dirname(file), { recursive: true })
    // Its process and its time are of the moment.
    writeFileSync(file, JSON.stringify(name === 'upgrading.json' ? { ...content, pid: process.pid, started_at: new Date().toISOString() } : content))
  }
  expect(localPin(root.dir, 'p')).toBe('0.32.0')
  expect(isUpgrading(root.dir, 'p')).toBe(true)
  expect(ownerCommandOf(root.dir, 'p', 'toolu_1')).toBeDefined()
  expect(new NodeWaitingHooks(root.dir).list('p')).toEqual({
    waiting: [{ name: '001798000000000-4711-0a1b2c3d', at: '2026-12-22T09:00:00.000Z', hookEvent: 'UserPromptSubmit', payload: { session_id: 's1', prompt: 'kept by 0.32.0' } }],
    unknown: 0,
  })
})
