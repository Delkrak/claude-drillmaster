import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { HOOK_EVENTS } from '../../src/core/hooks.js'
import { PRESENCE_HOOK_EVENTS } from '../../src/core/presence.js'
import { tempDir } from '../helpers.js'

// The mod (round 42, V5): a row above the prompt and a panel, beside the plugin's command hooks.
const REPOSITORY = path.resolve(import.meta.dirname, '../../..')
const json = (file: string) => JSON.parse(readFileSync(path.join(REPOSITORY, file), 'utf8'))

describe('the files of the mod', () => {
  it('name the module beside the command hooks, and its types', () => {
    const { modules, hooks } = json('hooks/hooks.json') as { modules: string[]; hooks: Record<string, unknown> }
    expect(modules).toEqual(['./register.tsx'])
    expect(json('.claude-plugin/plugin.json').types).toBe('./types/index.d.ts')
    expect(Object.keys(hooks)).toEqual([...HOOK_EVENTS, ...PRESENCE_HOOK_EVENTS])
  })
})

// Claude Code itself checks and runs the mod where it is installed; CI has none.
const hasClaude = (() => {
  try {
    return execFileSync('claude', ['--version'], { encoding: 'utf8', shell: process.platform === 'win32', stdio: ['ignore', 'pipe', 'ignore'] }).includes('Claude Code')
  } catch {
    return false
  }
})()

describe.skipIf(!hasClaude)('the mod in Claude Code', () => {
  let copy: Awaited<ReturnType<typeof tempDir>>
  const claude = (...args: string[]) => {
    const { status, stdout, stderr } = spawnSync('claude', ['plugin', ...args, copy.dir], { encoding: 'utf8', shell: process.platform === 'win32' })
    return { status, text: `${stdout}${stderr}` }
  }
  beforeAll(async () => {
    // The plugin alone: `claude plugin test` runs every test file below the folder it is given.
    copy = await tempDir('mod')
    for (const part of ['.claude-plugin', 'hooks', 'scripts', 'types']) cpSync(path.join(REPOSITORY, part), path.join(copy.dir, part), { recursive: true })
    mkdirSync(path.join(copy.dir, 'tests'))
    cpSync(path.join(import.meta.dirname, 'mod', 'register.test.tsx'), path.join(copy.dir, 'tests', 'register.test.tsx'))
  })
  afterAll(() => copy.remove())

  it('is valid, types included', () => {
    const { status, text } = claude('validate')
    expect(text).not.toMatch(/error TS\d+/)
    expect({ status, text }).toMatchObject({ status: 0 })
  }, 60_000)

  it('passes its tests in Claude Code', () => {
    const { status, text } = claude('test')
    expect({ status, text }).toMatchObject({ status: 0 })
  }, 60_000)
})
