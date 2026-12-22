import { spawn } from 'node:child_process'
import readline from 'node:readline'
import { inBundle, ownBuild, type Build } from '../builds.js'
import { projectToServe } from '../projectLocator.js'
import { ownCliCommand } from '../projectServer.js'
import { buildForSession, projectsRootOf } from '../sessionBuild.js'
import { upgradeInSession, UPGRADE_TOOL } from '../upgrade.js'
import { upgradeEnded } from '../upgradeMark.js'
import { Bridge, type ChildProcess, type Message } from './bridge.js'
import { toolUseIdOf } from './shim.js'

/** Set for a bridge's child, so that it runs the MCP program itself and starts no bridge of its own. */
export const BRIDGED = 'DRILLMASTER_BRIDGED'

/** This build runs as this process does (from the sources, say); any other from its bundle. */
const mcpCommandOf = (build: Build) => (build.root === ownBuild().root ? [...process.execArgv, ownCliCommand(), 'mcp'] : [inBundle(build, 'cli.js'), 'mcp'])

function startChild(build: Build, env: NodeJS.ProcessEnv, onMessage: (message: Message) => void, onExit: () => void): ChildProcess {
  const child = spawn(process.execPath, mcpCommandOf(build), { env: { ...env, [BRIDGED]: '1' }, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true })
  let ended = false
  const end = () => {
    if (ended) return
    ended = true
    onExit()
  }
  child.on('error', end)
  // After 'close' its output is read to the end: an answer it gave last is not lost.
  child.on('close', end)
  child.stdin.on('error', () => {})
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const message = parsed(line)
    if (message) onMessage(message)
  })
  return { send: (message) => void child.stdin.write(`${JSON.stringify(message)}\n`), end: () => child.stdin.end() }
}

function parsed(line: string): Message | undefined {
  try {
    return JSON.parse(line) as Message
  } catch {
    return undefined
  }
}

/** Claude Code's MCP server for one session: the bridge (see bridge.ts), on this process's stdio. */
export function runBridge(env: NodeJS.ProcessEnv = process.env) {
  const projectDir = env.CLAUDE_PROJECT_DIR ?? process.cwd()
  const project = () => projectToServe(projectDir)
  const bridge = new Bridge({
    start: (build, onMessage, onExit) => startChild(build, env, onMessage, onExit),
    build: (first) => buildForSession(project(), env, { first }),
    upgradeEnded: async () => {
      const served = project()
      if (served) await upgradeEnded(projectsRootOf(env), served.key)
    },
    toClient: (message) => void process.stdout.write(`${JSON.stringify(message)}\n`),
    ownTools: [
      {
        definition: UPGRADE_TOOL,
        call: async (message) => {
          const { text, isError } = await upgradeInSession(projectDir, env, toolUseIdOf(message.params?._meta as Record<string, unknown> | undefined).tool_use_id)
          return { content: [{ type: 'text', text }], ...(isError ? { isError } : {}) }
        },
      },
    ],
  })
  const input = readline.createInterface({ input: process.stdin })
  input.on('line', (line) => {
    const message = parsed(line)
    if (message) void bridge.take(message)
  })
  // The children end with their input; this process ends once they have, as nothing else keeps it.
  input.on('close', () => bridge.close())
}
