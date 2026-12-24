import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { compareVersions, SEMVER } from './core/workflow.js'

/**
 * The project's pin as this machine last knew it (round 36, D2): a small file that every read of the
 * pin from the repository writes, so a session's bridge and hooks know it without git or network.
 * As the pin itself, it never goes back: a slow read that ends after a move can't undo it.
 */
const fileOf = (projectsRoot: string, projectKey: string) => path.join(projectsRoot, projectKey, 'pin.json')

export function localPin(projectsRoot: string, projectKey: string): string | undefined {
  try {
    const { drillmaster_version: version } = JSON.parse(readFileSync(fileOf(projectsRoot, projectKey), 'utf8')) as { drillmaster_version?: unknown }
    return typeof version === 'string' && SEMVER.test(version) ? version : undefined
  } catch {
    return undefined
  }
}

/** Never throws: the file only saves a read of the repository, and the next read writes it again. */
export function keepLocalPin(projectsRoot: string, projectKey: string, version: string) {
  if (!SEMVER.test(version)) return
  const known = localPin(projectsRoot, projectKey)
  if (known && compareVersions(version, known) <= 0) return
  const file = fileOf(projectsRoot, projectKey)
  const unfinished = `${file}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`
  try {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(unfinished, JSON.stringify({ drillmaster_version: version }) + '\n')
    renameSync(unfinished, file)
  } catch {
    rmSync(unfinished, { force: true })
  }
}
