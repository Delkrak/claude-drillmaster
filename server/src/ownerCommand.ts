import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { isUpgradeCommand } from './pins.js'

/**
 * Owner's upgrade command, noted by the hooks of the session it was typed in (round 36, D5). The
 * session's bridge reads the note, so it needs no server, also where none can run. A session's
 * hooks and its bridge can be of different versions after a /reload-plugins, so the note's form
 * (`format` 1: `at`, and `call` once the tool is called) must stay readable.
 */
const FORMAT = 1
interface CommandNote {
  format: number
  at: string
  /** The id of the upgrade tool's call, which the bridge gets too: `/clear` gives the session a new id, but not its bridge. */
  call?: string
}

export interface HookPayload {
  session_id?: unknown
  prompt?: unknown
  tool_name?: unknown
  tool_use_id?: unknown
  agent_id?: unknown
}

const UPGRADE_CALL = /(^|__)drillmaster_upgrade$/
const SESSION_ID = /^[\w-]{1,100}$/

const folderOf = (projectsRoot: string, projectKey: string) => path.join(projectsRoot, projectKey, 'upgrade-commands')

/**
 * How Claude Code and its apps begin a prompt that a program wrote, as recorded from real sessions.
 * A form not listed counts as Owner's words, which can only take a command back.
 */
const PROGRAM_PROMPTS = ['<task-notification>', '<agent-message ', '[SYSTEM NOTIFICATION - NOT USER INPUT]', '[MESSAGE FROM NON-USER SOURCE - NOT USER INPUT]', 'Another Claude session sent a message']
/** The desktop app may put reminders before what Owner typed, in the same prompt. */
const LEADING_REMINDERS = /^(\s*<system-reminder>[\s\S]*?<\/system-reminder>)+/

/** What Owner typed in a prompt; undefined when a program wrote it. */
export function ownersWordsIn(prompt: string): string | undefined {
  const words = prompt.replace(LEADING_REMINDERS, '').trim()
  return words === '' || PROGRAM_PROMPTS.some((start) => words.startsWith(start)) ? undefined : words
}

function writeNote(file: string, note: CommandNote) {
  mkdirSync(path.dirname(file), { recursive: true })
  const unfinished = `${file}.${process.pid}.tmp`
  writeFileSync(unfinished, JSON.stringify(note), { mode: 0o600 })
  renameSync(unfinished, file)
}

function readNote(file: string): CommandNote | undefined {
  try {
    const note = JSON.parse(readFileSync(file, 'utf8')) as CommandNote
    return note.format === FORMAT ? note : undefined
  } catch {
    return undefined
  }
}

/** Keeps the note as a hook event tells: Owner's prompt writes or deletes it, the tool's call gets its id in it. */
export function noteOwnerCommand(projectsRoot: string, projectKey: string, hookEvent: string, payload: HookPayload) {
  if (typeof payload.session_id !== 'string' || !SESSION_ID.test(payload.session_id)) return
  const file = path.join(folderOf(projectsRoot, projectKey), `${payload.session_id}.json`)
  if (hookEvent === 'SessionEnd') return rmSync(file, { force: true })
  if (hookEvent === 'UserPromptSubmit' && typeof payload.prompt === 'string') {
    const words = ownersWordsIn(payload.prompt)
    if (words === undefined) return
    if (isUpgradeCommand(words)) writeNote(file, { format: FORMAT, at: new Date().toISOString() })
    else rmSync(file, { force: true })
  }
  if (hookEvent === 'PreToolUse' && typeof payload.tool_name === 'string' && UPGRADE_CALL.test(payload.tool_name) && typeof payload.tool_use_id === 'string' && !payload.agent_id) {
    const note = readNote(file)
    if (note) writeNote(file, { ...note, call: payload.tool_use_id })
  }
}

/** Owner's command behind this call of the upgrade tool; `done` takes it back, so it counts once. */
export function ownerCommandOf(projectsRoot: string, projectKey: string, toolUseId: string): { done(): void } | undefined {
  const folder = folderOf(projectsRoot, projectKey)
  let names: string[]
  try {
    names = readdirSync(folder)
  } catch {
    return undefined
  }
  const file = names.filter((name) => name.endsWith('.json')).map((name) => path.join(folder, name)).find((one) => readNote(one)?.call === toolUseId)
  return file ? { done: () => rmSync(file, { force: true }) } : undefined
}
