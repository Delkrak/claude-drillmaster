// A copy of this checkout's plugin, as an install has it, under this version or another: what a
// sandbox and the upgrade's tests use as a next release.
import { cpSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const REPO = path.resolve(import.meta.dirname, '../..')
const PARTS = ['.claude-plugin', 'hooks', 'scripts', 'skills', 'types', 'server/bundle']
const VERSION = JSON.parse(readFileSync(path.join(REPO, '.claude-plugin', 'plugin.json'), 'utf8')).version

/** A version after this one, of the same major version, that no release has. */
export const laterVersion = () => `${VERSION.split('.')[0]}.99.0`

export function copyBuild(target, version = VERSION) {
  for (const part of PARTS) cpSync(path.join(REPO, part), path.join(target, part), { recursive: true })
  if (version === VERSION) return
  const bundle = path.join(target, 'server', 'bundle')
  const manifests = ['plugin.json', 'marketplace.json'].map((name) => path.join(target, '.claude-plugin', name))
  for (const file of [...manifests, ...readdirSync(bundle).filter((name) => name.endsWith('.js')).map((name) => path.join(bundle, name))]) {
    writeFileSync(file, readFileSync(file, 'utf8').split(VERSION).join(version))
  }
}
