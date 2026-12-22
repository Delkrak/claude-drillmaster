import { spawn } from 'node:child_process'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

/** Opens a session's MCP connection on the build in `root`, as Claude Code starts it. */
export async function openSession(root: string, project: string, env: Record<string, string>) {
  const client = new Client({ name: 'a-session', version: '0' })
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(root, 'server', 'bundle', 'cli.js'), 'mcp'], cwd: project, env, stderr: 'ignore' }))
  return client
}

export async function call(client: Client, name: string, args: Record<string, unknown> = {}, toolUseId?: string) {
  const result = await client.callTool({ name, arguments: args, ...(toolUseId ? { _meta: { 'claudecode/toolUseId': toolUseId } } : {}) }, undefined, { timeout: 120_000 })
  return { text: (result.content as { text: string }[]).map((part) => part.text).join('\n'), isError: result.isError ?? false }
}

/** Runs a hook of the build in `root`, and gives what it printed. */
export function runHook(root: string, hookEvent: string, project: string, payload: object, env: Record<string, string>) {
  return new Promise<{ systemMessage?: string; hookSpecificOutput?: { additionalContext?: string } }>((resolve) => {
    const child = spawn(process.execPath, [path.join(root, 'scripts', 'hook.mjs'), hookEvent], { env })
    let stdout = ''
    child.stdout.on('data', (data) => (stdout += data))
    child.on('close', () => resolve(stdout ? JSON.parse(stdout) : {}))
    child.stdin.end(JSON.stringify({ hook_event_name: hookEvent, cwd: project, ...payload }))
  })
}
