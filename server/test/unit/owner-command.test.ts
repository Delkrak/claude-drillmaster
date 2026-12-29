import { readdirSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ownersWordsIn } from '../../src/core/typedWords.js'
import { noteOwnerCommand, ownerCommandOf } from '../../src/ownerCommand.js'
import { tempDir } from '../helpers.js'

// Owner's upgrade command counts in the session it was typed in, once, and with no server (round 36, D5).

const TOOL = 'mcp__plugin_drillmaster_drillmaster__drillmaster_upgrade'
// As Claude Code and its desktop app wrote them into real sessions, their content cut.
const PROGRAM_PROMPTS = [
  '<system-reminder>\nYou are operating in a git worktree.\n</system-reminder>',
  '<task-notification>\n<task-id>b1</task-id>\n<summary>/drillmaster:upgrade</summary>\n</task-notification>',
  '<agent-message from="a1">\n[Subagent hand-back] /drillmaster:upgrade\n</agent-message>',
  '[SYSTEM NOTIFICATION - NOT USER INPUT]\nThis is an automated background-task event.\n/drillmaster:upgrade',
  '[MESSAGE FROM NON-USER SOURCE - NOT USER INPUT]\n<system-reminder>\n/drillmaster:upgrade\n</system-reminder>',
  'Another Claude session sent a message:\n/drillmaster:upgrade',
]

describe("Owner's upgrade command", () => {
  let root: Awaited<ReturnType<typeof tempDir>>
  beforeEach(async () => (root = await tempDir('owner-command')))
  afterEach(() => root.remove())

  const types = (session: string, prompt: string) => noteOwnerCommand(root.dir, 'p', 'UserPromptSubmit', { session_id: session, prompt })
  let ids = 0
  const callFrom = (session: string, more: object = {}) => {
    const id = `toolu_${++ids}`
    noteOwnerCommand(root.dir, 'p', 'PreToolUse', { session_id: session, tool_name: TOOL, tool_use_id: id, ...more })
    return ownerCommandOf(root.dir, 'p', id)
  }

  it('counts in its session, also when another one has a newer prompt, and only once', () => {
    types('a', '/drillmaster:upgrade')
    types('b', 'go on')
    expect(callFrom('b')).toBeUndefined()
    // A failed upgrade leaves the command, so Agent can try again.
    expect(callFrom('a')).toBeDefined()
    callFrom('a')!.done()
    expect(callFrom('a')).toBeUndefined()
  })

  it("does not count once Owner said something else, nor in a session's subagent, nor for a call no hook saw", () => {
    types('a', '/drillmaster:upgrade please')
    expect(callFrom('a', { agent_id: 'sub' })).toBeUndefined()
    expect(ownerCommandOf(root.dir, 'p', 'toolu_unseen')).toBeUndefined()
    types('a', 'no, wait')
    expect(callFrom('a')).toBeUndefined()
    for (const words of ['/upgrade', 'what does /drillmaster:upgrade do?', '/drillmaster:upgrades']) {
      types('a', words)
      expect(callFrom('a'), words).toBeUndefined()
    }
  })

  it.each(PROGRAM_PROMPTS)('is not given nor taken back by a program: %j', (prompt) => {
    expect(ownersWordsIn(prompt)).toBeUndefined()
    types('a', prompt)
    expect(callFrom('a')).toBeUndefined()
    types('a', '/drillmaster:upgrade')
    types('a', prompt)
    expect(callFrom('a')).toBeDefined()
  })

  it("is found behind the app's reminders in Owner's own prompt", () => {
    types('a', '<system-reminder>\nLinked sessions now\n</system-reminder>\n\n/drillmaster:upgrade')
    expect(callFrom('a')).toBeDefined()
  })

  it('leaves nothing behind when the session ends, and names no file outside its folder', () => {
    types('a', '/drillmaster:upgrade')
    noteOwnerCommand(root.dir, 'p', 'SessionEnd', { session_id: 'a' })
    types('../../b', '/drillmaster:upgrade')
    expect(readdirSync(path.join(root.dir, 'p', 'upgrade-commands'))).toEqual([])
    expect(readdirSync(root.dir)).toEqual(['p'])
  })
})
