import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeSync } from 'node:fs'
import path from 'node:path'

/**
 * The mark of a running upgrade (round 36, D6): while it is there, no build starts a server of the
 * project, and each session's bridge holds its calls. It names its process and its start, so one left
 * by a crash does not count: not once that process is gone, nor past the longest an upgrade may take.
 */
export const UPGRADE_WAIT_MS = 5 * 60_000
/** After the wait the pin is pushed, whose git commands have a minute each. */
const MARK_COUNTS_MS = UPGRADE_WAIT_MS + 5 * 60_000
/** A mark appears empty, and its text a moment later. */
const EMPTY_COUNTS_MS = 5_000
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

const isJustMade = (file: string, now: number) => {
  try {
    return Math.abs(now - statSync(file).mtimeMs) < EMPTY_COUNTS_MS
  } catch {
    return false
  }
}

function fileCounts(file: string, now: number) {
  const mark = readMark(file)
  return mark ? counts(mark, now) : isJustMade(file, now)
}

export const isUpgrading = (projectsRoot: string, projectKey: string, now = Date.now()) => fileCounts(fileOf(projectsRoot, projectKey), now)

/** Takes a mark away that an upgrade left when it ended without removing it. Moved first, so that of two upgrades only one takes it, and a new mark of the other is put back. */
function takeAway(file: string) {
  const taken = `${file}.${process.pid}.tmp`
  try {
    renameSync(file, taken)
    if (fileCounts(taken, Date.now())) renameSync(taken, file)
    else rmSync(taken, { force: true })
  } catch {
    // Another upgrade took it: the next attempt sees what is there now.
  }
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

/** How long an old mark may resist being taken away, held by another program for a moment. */
const TAKEN_WITHIN_MS = 10_000

/** Makes the mark once no other upgrade holds it; `waited`: another one did. */
export async function markWhenFree(projectsRoot: string, projectKey: string, takenWithinMs = TAKEN_WITHIN_MS): Promise<{ unmark: () => void; waited: boolean }> {
  let waited = false
  let resistsSince: number | undefined
  for (;;) {
    const unmark = markUpgrading(projectsRoot, projectKey)
    if (unmark) return { unmark, waited }
    waited = true
    if (isUpgrading(projectsRoot, projectKey)) {
      await upgradeEnded(projectsRoot, projectKey)
      resistsSince = undefined
      continue
    }
    resistsSince ??= Date.now()
    if (Date.now() - resistsSince >= takenWithinMs) throw new Error(`An upgrade that ended left ${fileOf(projectsRoot, projectKey)}, and it can't be taken away: another program may hold it. Close that program, or remove the file.`)
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
  }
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
      takeAway(file)
    }
  }
  return undefined
}
