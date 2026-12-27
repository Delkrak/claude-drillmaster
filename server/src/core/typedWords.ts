/**
 * How Claude Code and its apps begin a prompt that a program wrote, as recorded from real sessions.
 * A form not listed counts as Owner's words.
 */
const PROGRAM_PROMPTS = ['<task-notification>', '<agent-message ', '[SYSTEM NOTIFICATION - NOT USER INPUT]', '[MESSAGE FROM NON-USER SOURCE - NOT USER INPUT]', 'Another Claude session sent a message']
/** The desktop app may put reminders before what Owner typed, in the same prompt. */
const LEADING_REMINDERS = /^(\s*<system-reminder>[\s\S]*?<\/system-reminder>)+/

/** What Owner typed in a prompt; undefined when a program wrote it. */
export function ownersWordsIn(prompt: string): string | undefined {
  const words = prompt.replace(LEADING_REMINDERS, '').trim()
  return words === '' || PROGRAM_PROMPTS.some((start) => words.startsWith(start)) ? undefined : words
}
