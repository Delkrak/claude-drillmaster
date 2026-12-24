import { copyFileSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Build } from '../../src/builds.js'
import { updatePlugin } from '../../src/pluginUpdate.js'
import { tempDir } from '../helpers.js'

// Which install the upgrade updates, and from where (round 36, D6).

const FAKE_CLAUDE = path.join(import.meta.dirname, '..', 'fakeClaude.mjs')

describe("the plugin's update", () => {
  let root: Awaited<ReturnType<typeof tempDir>>
  let market: string
  let own: Build
  beforeEach(async () => {
    root = await tempDir('plugin-update')
    market = path.join(root.dir, 'market')
    own = { version: '0.32.0', root: path.join(market, 'cache', '0.32.0') }
    for (const version of ['0.32.0', '0.33.0']) {
      const folder = path.join(market, version === own.version ? 'cache' : 'releases', version, '.claude-plugin')
      mkdirSync(folder, { recursive: true })
      writeFileSync(path.join(folder, 'plugin.json'), JSON.stringify({ name: 'drillmaster', version }))
    }
    mkdirSync(path.join(market, 'marketplace', '.claude-plugin'), { recursive: true })
    writeFileSync(path.join(market, 'marketplace', '.claude-plugin', 'marketplace.json'), JSON.stringify({ plugins: [{ name: 'drillmaster', version: '0.33.0' }] }))
  })
  afterEach(() => root.remove())

  const folder = (...names: string[]) => {
    const made = path.join(root.dir, ...names)
    mkdirSync(made, { recursive: true })
    return made
  }
  const install = (scope: string, projectPath?: string, installPath = own.root) => ({ id: 'drillmaster@test-market', scope, installPath, ...(projectPath ? { projectPath } : {}) })
  const update = async (projectDir: string, installs: object[]) => {
    const folders = path.join(root.dir, 'folders.log')
    const result = await updatePlugin(projectDir, { ...process.env, DRILLMASTER_CLAUDE: FAKE_CLAUDE, FAKE_MARKET: market, FAKE_FOLDERS: folders, FAKE_INSTALLS: JSON.stringify(installs) }, own)
    const calls = readFileSync(path.join(market, 'calls.log'), 'utf8').trim().split('\n')
    const at = calls.findIndex((call) => call.startsWith('plugin update'))
    return { result, updated: calls[at], from: at < 0 ? undefined : realpathSync.native(readFileSync(folders, 'utf8').trim().split('\n')[at]!) }
  }

  it("updates the folder's own install before any other", async () => {
    const [mine, other] = [folder('mine'), folder('other')]
    const { result, updated, from } = await update(mine, [install('project', other), install('user'), install('local', mine)])
    expect(result.build.version).toBe('0.33.0')
    expect(updated).toBe('plugin update drillmaster@test-market --scope local')
    expect(from).toBe(realpathSync.native(mine))
  })

  it("updates a repository's install from that repository, for a worktree inside it", async () => {
    const [repository, other] = [folder('repository'), folder('other')]
    const { result, updated, from } = await update(folder('repository', '.claude', 'worktrees', 'one'), [install('project', other), install('project', repository)])
    expect(result.build.version).toBe('0.33.0')
    expect(updated).toBe('plugin update drillmaster@test-market --scope project')
    expect(from).toBe(realpathSync.native(repository))
  })

  it('finds the install when a link is on the way to the plugin folder', async () => {
    const linked = path.join(root.dir, 'linked')
    symlinkSync(market, linked, 'junction')
    const { result } = await update(folder('mine'), [install('user', undefined, path.join(linked, 'cache', '0.32.0'))])
    expect(result).toMatchObject({ build: { version: '0.33.0' }, newestIn: 'the marketplace test-market' })
  })

  it.runIf(process.platform === 'win32')('never runs a program that the project folder brings', async () => {
    const project = folder('mine')
    copyFileSync(path.join(process.env.SystemRoot!, 'System32', 'where.exe'), path.join(project, 'planted-claude.exe'))
    delete process.env.NoDefaultCurrentDirectoryInExePath
    const { problem } = await updatePlugin(project, { ...process.env, DRILLMASTER_CLAUDE: 'planted-claude' }, own)
    expect(problem).toMatch(/the program "planted-claude" was not found/)
  })
})
