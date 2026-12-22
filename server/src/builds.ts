import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { SEMVER } from './core/workflow.js'
import { VERSION } from './version.js'

/**
 * The Drillmaster builds on this machine (round 36, D1). Claude Code keeps each version of a plugin
 * in a folder of its own, side by side: `<plugin cache>/<version>/`. A session finds the build its
 * project is pinned to beside its own.
 */
export interface Build {
  version: string
  /** The plugin's folder. */
  root: string
}

/** This build: its modules are in server/bundle, or in server/src when run from the sources. */
export const ownBuild = (): Build => ({ version: VERSION, root: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..') })

/**
 * The build of `version` beside this one, or this one itself; undefined when it isn't there. The
 * version comes from a repository, so only a plain version names a folder, and only a folder that
 * holds that version of this plugin is one.
 */
export function buildOf(version: string, own: Build = ownBuild()): Build | undefined {
  if (version === own.version) return own
  if (!SEMVER.test(version)) return undefined
  const root = path.join(path.dirname(own.root), version)
  try {
    const manifest = JSON.parse(readFileSync(path.join(root, '.claude-plugin', 'plugin.json'), 'utf8')) as { name?: unknown; version?: unknown }
    return manifest.name === 'drillmaster' && manifest.version === version ? { version, root } : undefined
  } catch {
    return undefined
  }
}

/** A module or the CLI of a build: another build always runs from its bundle. */
export const inBundle = (build: Build, file: string) => path.join(build.root, 'server', 'bundle', file)
