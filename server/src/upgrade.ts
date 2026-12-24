import { spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { NOT_A_PROJECT, type ToolDefinition } from './app.js'
import { buildOf, inBundle, ownBuild, type Build } from './builds.js'
import { compareVersions } from './core/workflow.js'
import { ownerCommandOf } from './ownerCommand.js'
import { UPGRADE_SKILL } from './pins.js'
import { updateCommands, updatePlugin } from './pluginUpdate.js'
import { projectToServe, runningProjectServerOf, type ProjectToServe } from './projectLocator.js'
import { cannotServeReason, findOrStartProjectServer, ownCliCommand, pinnedVersion } from './projectServer.js'
import { projectsRootOf } from './sessionBuild.js'

export const UPGRADE_TOOL: ToolDefinition = {
  name: 'drillmaster_upgrade',
  description: `Upgrades Drillmaster for this project, only when Owner's latest message in this session is the command ${UPGRADE_SKILL}: gets the newest plugin, moves the project's pin (drillmaster.json in its Drillmaster repository) to it, and moves every open session, this one too, without a restart. Running calls finish first, so it can take some minutes. Says what it did, or what stands in the way. Call it only from the ${UPGRADE_SKILL} skill.`,
  inputSchema: { type: 'object', properties: {} },
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
const AGAIN = `It is safe that Owner types ${UPGRADE_SKILL} again.`

/**
 * All of an upgrade (round 36, D6), done by the session's bridge, so it works whatever the pin and
 * with no server: Owner's command, the newest plugin, then that build's own `upgrade`, and its server.
 */
export async function upgradeInSession(projectDir: string, env: NodeJS.ProcessEnv, toolUseId: string | undefined): Promise<{ text: string; isError?: boolean }> {
  const project = projectToServe(projectDir)
  if (!project) return { text: NOT_A_PROJECT, isError: true }
  if (!toolUseId) {
    return { text: `Claude Code did not say which call this is, so Drillmaster can't see whether Owner asked for it. Nothing moved. Owner can upgrade from a terminal, in ${projectDir}: ${updateCommands('claude-drillmaster', '<user or project>')}, then node "<folder of the new version>/server/bundle/cli.js" upgrade. "claude plugin list --json" names that folder (installPath).`, isError: true }
  }
  const command = ownerCommandOf(projectsRootOf(env), project.key, toolUseId)
  if (!command) {
    return { text: `Drillmaster upgrades only when Owner's latest message in this session is the command ${UPGRADE_SKILL}, and only once for it. Nothing moved. Ask Owner to type it (again, if Owner just did).`, isError: true }
  }
  const outcome = await upgradeToNewest(project, projectDir, env)
  if (!outcome.isError) command.done()
  return outcome
}

async function upgradeToNewest(project: ProjectToServe, projectDir: string, env: NodeJS.ProcessEnv): Promise<{ text: string; isError?: boolean }> {
  const { build, newestIn, problem } = await updatePlugin(projectDir, env)
  const failed = (text: string) => ({ text: [text, problem].filter(Boolean).join(' '), isError: true })
  let pin: string
  try {
    // From a fetch that worked: never "already pinned" from an old view (round 30, D5e).
    pin = await pinnedVersion(project.key, project.place, env, { strict: true })
  } catch (error) {
    return failed(`Drillmaster could not read the pin in ${project.place.url}: ${messageOf(error)}. Nothing moved.`)
  }
  const order = compareVersions(pin, build.version)
  if (order >= 0 && buildOf(pin)) {
    if (problem) return failed(`Nothing moved: this project is pinned to Drillmaster ${pin}, the newest on this machine, and this session works on it.`)
    return { text: `Nothing to move: this project is pinned to Drillmaster ${pin}, and the newest in ${newestIn} is ${build.version}. This session works on ${pin}.` }
  }
  if (order > 0) return failed(`Nothing moved: this project is pinned to Drillmaster ${pin}, which is not on this machine, and the newest in ${newestIn ?? 'its plugin folder'} is ${build.version}.`)
  if (pin.split('.')[0] !== build.version.split('.')[0]) return failed(`Nothing moved. ${cannotServeReason(pin)}`)
  try {
    await runUpgradeOf(build, projectDir, env)
  } catch (error) {
    return failed(`The pin did not move to Drillmaster ${build.version}, and work goes on as before: ${messageOf(error)} ${AGAIN}`)
  }
  const moved = `Upgraded this project from Drillmaster ${pin} to ${build.version}, in ${project.place.url} (${project.place.folder}/drillmaster.json). Every open session goes on with ${build.version} at its next call, without a restart; only one started on 0.31.0 or older must be started anew.`
  const others = `On each other machine, Owner types ${UPGRADE_SKILL} too: until then Drillmaster takes no work there, and what is stored there waits.`
  const rest = [others, problem].filter(Boolean).join(' ')
  try {
    await startServerOf(build, project, env)
  } catch (error) {
    return { text: `${moved} Its server did not start yet: ${messageOf(error)} The next call tries it again. ${rest}` }
  }
  return { text: `${moved} ${rest}` }
}

/** The build's own `drillmaster upgrade`: how a build checks and moves a project to itself is its own to know. */
function runUpgradeOf(build: Build, projectDir: string, env: NodeJS.ProcessEnv): Promise<void> {
  const cli = build.root === ownBuild().root ? [...process.execArgv, ownCliCommand()] : [inBundle(build, 'cli.js')]
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...cli, 'upgrade', '--project', projectDir], { env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr.on('data', (chunk) => (stderr += chunk))
    child.on('error', reject)
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(stderr.trim() || `its upgrade ended with code ${code}.`))))
  })
}

async function startServerOf(build: Build, project: ProjectToServe, env: NodeJS.ProcessEnv) {
  const { findOrStartProjectServer: start } = build.root === ownBuild().root ? { findOrStartProjectServer } : ((await import(pathToFileURL(inBundle(build, 'projectServer.js')).href)) as { findOrStartProjectServer: typeof findOrStartProjectServer })
  await start(project, env)
  const running = await runningProjectServerOf(project.key, env)
  if (running?.version !== build.version) throw new Error(`Drillmaster ${running?.version ?? '(none)'} answers for the project.`)
}
