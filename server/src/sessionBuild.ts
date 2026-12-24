import path from 'node:path'
import { buildOf, ownBuild, type Build } from './builds.js'
import { compareVersions } from './core/workflow.js'
import { localPin } from './localPin.js'
import { drillmasterHome, runningProjectServerOf, type ProjectToServe } from './projectLocator.js'
import { pinnedVersion } from './projectServer.js'

/** How long the read of the pin may hold up a session's start: past it, what this machine knows counts. */
const PIN_READ_MS = 10_000

export const projectsRootOf = (env: NodeJS.ProcessEnv = process.env) => path.join(drillmasterHome(env), 'projects')

/**
 * The build a session works on (round 36): the one its project is pinned to, when it is on this
 * machine; else its own, which says what to do. At a session's start (`first`) the pin is read from
 * the repository when this machine has none, or when no server runs that would have kept it fresh:
 * without that, a pin another machine moved would have the old build chosen again and again.
 */
export async function buildForSession(project: ProjectToServe | undefined, env: NodeJS.ProcessEnv = process.env, { first = false }: { first?: boolean } = {}): Promise<Build> {
  const own = ownBuild()
  if (!project) return own
  const known = localPin(projectsRootOf(env), project.key)
  if (first) {
    const running = await runningProjectServerOf(project.key, env)
    // A server of this build keeps the file itself, at this same session start.
    if (!running || (!known && running.version !== own.version)) await readPinInTime(project, env)
  }
  const pin = localPin(projectsRootOf(env), project.key)
  return (pin && buildOf(pin, own)) || own
}

/** Reads the pin from the repository, which keeps it on this machine too. Offline, nothing changes. */
async function readPinInTime(project: ProjectToServe, env: NodeJS.ProcessEnv) {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<void>((resolve) => (timer = setTimeout(resolve, PIN_READ_MS)))
  await Promise.race([pinnedVersion(project.key, project.place, env).then(() => {}, () => {}), late])
  clearTimeout(timer)
}

/** Told once at a session's start when a newer plugin is installed than the project is pinned to (Q1 of round 36). */
export function newerWaitsNotice(build: Build, own: Build = ownBuild()) {
  if (compareVersions(build.version, own.version) >= 0) return undefined
  return `Drillmaster ${own.version} is installed here, and this project is on ${build.version}. Work goes on with ${build.version}. To move the project and its open sessions to ${own.version}, Owner types /drillmaster:upgrade in any session.`
}
