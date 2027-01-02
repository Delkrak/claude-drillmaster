import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { redactTokens } from '../core/redact.js'

/**
 * Hook events that found no server (round 36, D8), such as while an upgrade replaces it: one file
 * each in the project's folder of the Drillmaster home, until a server stores them. Every version's
 * hooks write these files and every later version's server reads them, so a change of their form
 * needs a new format number.
 */
export const WAITING_HOOK_FORMAT = 1
const FOLDER = 'waiting-hooks'
/** The events heard only for presence (round 42, 1.11): apart, as a server before 0.38.0 would store them as unknown. */
export const WAITING_PRESENCE_FOLDER = 'waiting-presence'

export interface WaitingHook {
  /** The file's name without its ending: what the ids of its events are made of. */
  name: string
  at: string
  hookEvent: string
  payload: Record<string, unknown>
}

export interface WaitingHookFiles {
  /** Those waiting, oldest first; `unknown`: how many files are in no form this version reads. */
  list(projectKey: string): { waiting: WaitingHook[]; unknown: number }
  remove(projectKey: string, name: string): void
}

export const waitingHooksFolder = (projectsRoot: string, projectKey: string, folder = FOLDER) => path.join(projectsRoot, projectKey, folder)

/** Keeps a hook's event for the next server, without its secrets. The file appears whole, or not at all. */
export function keepHookWaiting(projectsRoot: string, projectKey: string, hookEvent: string, payload: unknown, at = new Date(), folderName = FOLDER) {
  const folder = waitingHooksFolder(projectsRoot, projectKey, folderName)
  mkdirSync(folder, { recursive: true })
  const name = `${String(at.getTime()).padStart(15, '0')}-${process.pid}-${randomBytes(4).toString('hex')}`
  const unfinished = path.join(folder, `${name}.tmp`)
  writeFileSync(unfinished, JSON.stringify({ format: WAITING_HOOK_FORMAT, at: at.toISOString(), hook_event: hookEvent, payload: redactTokens(payload) }), { mode: 0o600 })
  renameSync(unfinished, path.join(folder, `${name}.json`))
}

export class NodeWaitingHooks implements WaitingHookFiles {
  constructor(
    private readonly projectsRoot: string,
    private readonly folder = FOLDER,
  ) {}

  list(projectKey: string) {
    const folder = waitingHooksFolder(this.projectsRoot, projectKey, this.folder)
    let names: string[]
    try {
      names = readdirSync(folder).filter((name) => name.endsWith('.json')).sort()
    } catch {
      return { waiting: [], unknown: 0 }
    }
    const waiting: WaitingHook[] = []
    let unknown = 0
    for (const file of names) {
      const read = readWaitingHook(path.join(folder, file))
      if (read) waiting.push({ name: file.slice(0, -'.json'.length), ...read })
      else unknown++
    }
    return { waiting, unknown }
  }

  remove(projectKey: string, name: string) {
    rmSync(path.join(waitingHooksFolder(this.projectsRoot, projectKey, this.folder), `${name}.json`), { force: true })
  }
}

function readWaitingHook(file: string): Omit<WaitingHook, 'name'> | undefined {
  try {
    const { format, at, hook_event, payload } = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    if (format !== WAITING_HOOK_FORMAT || typeof at !== 'string' || Number.isNaN(Date.parse(at)) || typeof hook_event !== 'string' || typeof payload !== 'object' || payload === null) return undefined
    return { at, hookEvent: hook_event, payload: payload as Record<string, unknown> }
  } catch {
    return undefined
  }
}
