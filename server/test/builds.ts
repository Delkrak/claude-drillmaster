import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { copyBuild, laterVersion } from '../scripts/copyBuild.mjs'
import { VERSION } from '../src/version.js'

const REPOSITORY_ROOT = path.resolve(import.meta.dirname, '../..')
/** What of the plugin a session runs. */
const PARTS = ['.claude-plugin', 'hooks', 'scripts', 'server/bundle']

/** A later release of the same major version, which no real one has yet. */
export const LATER: string = laterVersion()

/** Installs this checkout's committed build beside others, as Claude Code keeps its versions: `<cache>/<version>/`. */
export function installBuild(cache: string, version = VERSION) {
  copyBuild(path.join(cache, version), version)
}

/** The commit that released 0.31.0, the last build without a bridge. */
const COMMIT_0_31_0 = '66d6b26204e7f4825a269ba1c92f42e4f2d4adc5'

/** Installs the real 0.31.0 from git, fetched first in a shallow clone, such as CI's; false when it can't be had. */
export function installOldBuild(cache: string) {
  const root = path.join(cache, '0.31.0')
  const list = () => execFileSync('git', ['ls-tree', '-r', '--name-only', COMMIT_0_31_0, '--', ...PARTS], { cwd: REPOSITORY_ROOT, stdio: ['ignore', 'pipe', 'ignore'] }).toString().split('\n').filter(Boolean)
  let files: string[]
  try {
    files = list()
  } catch {
    try {
      execFileSync('git', ['fetch', '--quiet', '--depth', '1', 'origin', COMMIT_0_31_0], { cwd: REPOSITORY_ROOT, stdio: 'ignore' })
      files = list()
    } catch {
      return false
    }
  }
  for (const file of files.filter((name) => !name.startsWith('server/bundle/viewer/'))) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), execFileSync('git', ['show', `${COMMIT_0_31_0}:${file}`], { cwd: REPOSITORY_ROOT, maxBuffer: 50_000_000 }))
  }
  return true
}
