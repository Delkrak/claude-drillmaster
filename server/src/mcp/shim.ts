import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { defaultFolderOf } from '../adapters/projects.js'
import { NOT_A_PROJECT, refusalOfOldCall, TOOLS, type ToolDefinition, type ToolResult } from '../app.js'
import { ownBuild } from '../builds.js'
import { requestJson } from '../client.js'
import { projectToServe } from '../projectLocator.js'
import { CannotServeProject, findOrStartProjectServer } from '../projectServer.js'
import { localPin } from '../localPin.js'
import { buildForSession, projectsRootOf } from '../sessionBuild.js'
import { isUpgrading } from '../upgradeMark.js'
import { NOT_SENT } from './bridge.js'
import { VERSION } from '../version.js'
import { openViewer, systemBrowserOf, VIEWER_OPEN_ARGUMENTS, VIEWER_OPEN_TOOL } from '../viewer.js'

/** Claude Code gives up on a list of tools that takes too long, and the session then has none. */
const LIST_WITHIN_MS = 20_000

const errorResult = (text: string): CallToolResult => ({ content: [{ type: 'text', text }], isError: true })

/**
 * Whether a failed call certainly reached no server, so the session's bridge may make it again (round
 * 36, D3): its port refused it, or this build no longer serves the project because the pin moved.
 */
const reachedNoServer = (error: unknown, projectKey: string, env: NodeJS.ProcessEnv) =>
  (error as { cause?: { code?: string } }).cause?.code === 'ECONNREFUSED' || (error instanceof CannotServeProject && (localPin(projectsRootOf(env), projectKey) ?? VERSION) !== VERSION)

/** The Drillmaster repository a setup call names, so its project can be served before .drillmaster exists. */
function setupPlaceOf(projectDir: string, toolName: string, toolArgs: Record<string, unknown>) {
  if (toolName !== 'workflow_setup' || typeof toolArgs.drillmaster_repository !== 'string') return undefined
  return { url: toolArgs.drillmaster_repository, folder: typeof toolArgs.folder === 'string' ? toolArgs.folder : defaultFolderOf(projectDir) }
}

/**
 * This build's MCP program for one work folder, behind the session's bridge (see bridge.ts), which adds
 * the upgrade tool. It forwards to the server of the folder's project, which runs at the version the
 * project pins; in a folder that isn't a project yet, only setup works.
 */
export async function runShim(env: NodeJS.ProcessEnv = process.env) {
  const projectDir = env.CLAUDE_PROJECT_DIR ?? process.cwd()
  const serverUrlByProject = new Map<string, string>()
  const serverUrlOf = async (project: NonNullable<ReturnType<typeof projectToServe>>) => {
    const known = serverUrlByProject.get(project.key)
    if (known) return known
    const url = await findOrStartProjectServer(project, env)
    serverUrlByProject.set(project.key, url)
    return url
  }

  const mcp = new Server({ name: 'drillmaster', version: VERSION }, { capabilities: { tools: {} } })

  /** Answered here, not by the project's server, so it works whatever version the project pins. */
  const viewerOpen = async (args: Record<string, unknown>): Promise<CallToolResult> => {
    const asked = systemBrowserOf(args)
    if (!asked) return errorResult(VIEWER_OPEN_ARGUMENTS)
    try {
      const { text } = await openViewer(projectDir, env, asked)
      const project = projectToServe(projectDir)
      // The server may have been started again: find it afresh on the next call.
      if (project) serverUrlByProject.delete(project.key)
      return { content: [{ type: 'text', text }] }
    } catch (error) {
      return errorResult(`Drillmaster could not open the viewer: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  mcp.setRequestHandler(ListToolsRequestSchema, async () => {
    const project = projectToServe(projectDir)
    const ownTools = { tools: [...TOOLS, VIEWER_OPEN_TOOL] }
    // The start of a server waits for an upgrade, minutes long.
    if (!project || isUpgrading(projectsRootOf(env), project.key)) return ownTools
    // It stands in for the pinned build, which did not start in this session: that one's server is for the other sessions.
    if ((await buildForSession(project, env)).root !== ownBuild().root) return ownTools
    // When no server can serve the project (its pin, say), the tools are still listed, and each says why when called.
    const fromServer = serverUrlOf(project)
      .then((url) => requestJson<{ tools: ToolDefinition[] }>(url, 'GET', '/tools'))
      .then(({ tools }) => ({ tools: [...tools, VIEWER_OPEN_TOOL] }))
      .catch(() => ownTools)
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<typeof ownTools>((resolve) => (timer = setTimeout(() => resolve(ownTools), LIST_WITHIN_MS)))
    return Promise.race([fromServer, late]).finally(() => clearTimeout(timer))
  })

  mcp.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
    if (request.params.name === VIEWER_OPEN_TOOL.name) return viewerOpen(request.params.arguments ?? {})
    const toolArgs = request.params.arguments ?? {}
    const project = projectToServe(projectDir, setupPlaceOf(projectDir, request.params.name, toolArgs))
    // An old setup call names the new one, also where there is no project yet (issue #39).
    if (!project) return errorResult(refusalOfOldCall(request.params.name, toolArgs) ?? NOT_A_PROJECT)
    try {
      // Claude Code shows the model structuredContent instead of the text when both are there, and
      // the text is the rendering Agent should read.
      const { structuredContent: _structured, ...result } = await requestJson<ToolResult & CallToolResult>(await serverUrlOf(project), 'POST', '/tools/call', {
        project: projectDir,
        name: request.params.name,
        arguments: toolArgs,
        ...toolUseIdOf(request.params._meta),
      })
      return result
    } catch (error) {
      // The server may have stopped, for example after `drillmaster upgrade`: find or start it again on the next call.
      serverUrlByProject.delete(project.key)
      const result = errorResult(`Drillmaster server error: ${error instanceof Error ? error.message : String(error)}`)
      return reachedNoServer(error, project.key, env) ? { ...result, _meta: { [NOT_SENT]: true } } : result
    }
  })

  await mcp.connect(new StdioServerTransport())
}

/**
 * Claude Code's id of the call, which it sends in `_meta` (not documented; checked in Claude Code
 * 2.1.346): the server finds the call's session by it, from the PreToolUse hook's trace (issue #54).
 */
export function toolUseIdOf(meta: Record<string, unknown> | undefined): { tool_use_id?: string } {
  const id = meta?.['claudecode/toolUseId']
  return typeof id === 'string' && id ? { tool_use_id: id } : {}
}
