import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs'
import path from 'node:path'

/**
 * The mark of a running upgrade (round 36, D6): while it is there, no build starts a server of the
 * project, and each session's bridge holds its calls. It names its process and its start, so one left
 * by a crash does not count: not once that process is gone, nor past the longest an upgrade may take.
 */
export const UPGRADE_WAIT_MS = 5 * 60_000
const MARK_COUNTS_MS = UPGRADE_WAIT_MS + 60_000
const POLL_MS = 100
const FORMAT = 1

interface UpgradeMark {
  format: number
  pid: number
  started_at: string
}

const fileOf = (projectsRoot: string, projectKey: string) => path.join(projectsRoot, projectKey, 'upgrading.json')

const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function readMark(file: string): UpgradeMark | undefined {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as UpgradeMark
  } catch {
    return undefined
  }
}

const counts = (mark: UpgradeMark, now: number) => {
  const age = now - Date.parse(mark.started_at)
  return age >= -MARK_COUNTS_MS && age < MARK_COUNTS_MS && Number.isInteger(mark.pid) && isRunning(mark.pid)
}

export function isUpgrading(projectsRoot: string, projectKey: string, now = Date.now()) {
  const mark = readMark(fileOf(projectsRoot, projectKey))
  return mark !== undefined && counts(mark, now)
}

/** Waits until no upgrade of the project runs; false when one still runs after `withinMs`. */
export async function upgradeEnded(projectsRoot: string, projectKey: string, withinMs = MARK_COUNTS_MS) {
  const deadline = Date.now() + withinMs
  while (isUpgrading(projectsRoot, projectKey)) {
    if (Date.now() >= deadline) return false
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
  }
  return true
}

/** Makes the mark: gives how to remove it, or undefined when another upgrade holds it. */
export function markUpgrading(projectsRoot: string, projectKey: string): (() => void) | undefined {
  const file = fileOf(projectsRoot, projectKey)
  mkdirSync(path.dirname(file), { recursive: true })
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = openSync(file, 'wx')
      writeSync(handle, JSON.stringify({ format: FORMAT, pid: process.pid, started_at: new Date().toISOString() } satisfies UpgradeMark))
      closeSync(handle)
      return () => {
        if (readMark(file)?.pid === process.pid) rmSync(file, { force: true })
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      if (isUpgrading(projectsRoot, projectKey)) return undefined
      // Left by an upgrade that ended without removing it.
      rmSync(file, { force: true })
    }
  }
  return undefined
}
