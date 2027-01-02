import { readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Presence } from '../core/presence.js'
import { renameWithRetry } from './stores.js'

/** A later form of the file needs a new number: a server that does not know it starts from nothing. */
export const PRESENCE_FORMAT = 1

export interface SavedPresence {
  sessions: Presence
  /** The sessions whose mod has connected: after a server's start each gets a while to come back. */
  connected: string[]
  /** The waiting hook events it holds already, while their files are there. */
  applied: string[]
}

export interface PresenceStore {
  load(projectKey: string): SavedPresence | undefined
  save(projectKey: string, saved: SavedPresence): Promise<void>
}

/** `presence.json` in the project's folder of the Drillmaster home: on this machine only, whole or not at all. */
export class FilePresenceStore implements PresenceStore {
  constructor(private readonly projectsRoot: string) {}

  private fileOf(projectKey: string) {
    return path.join(this.projectsRoot, projectKey, 'presence.json')
  }

  load(projectKey: string): SavedPresence | undefined {
    try {
      const { format, sessions, connected, applied } = JSON.parse(readFileSync(this.fileOf(projectKey), 'utf8')) as Record<string, unknown>
      if (format !== PRESENCE_FORMAT || typeof sessions !== 'object' || sessions === null || !Array.isArray(connected) || !Array.isArray(applied)) return undefined
      return { sessions: sessions as Presence, connected: connected as string[], applied: applied as string[] }
    } catch {
      return undefined
    }
  }

  async save(projectKey: string, saved: SavedPresence) {
    const file = this.fileOf(projectKey)
    const unfinished = `${file}.${process.pid}.tmp`
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(unfinished, JSON.stringify({ format: PRESENCE_FORMAT, ...saved }), { mode: 0o600 })
    await renameWithRetry(unfinished, file)
  }
}
