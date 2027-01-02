#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const POST_TIMEOUT_MS = 4000
// A session start waits up to 5 s for the project's pin to be read (a fetch, queued behind any publish
// running), and then still builds its brief. Later hooks keep 4 s: they must stay fast.
const SESSION_START_POST_TIMEOUT_MS = 10_000
/** A session's start is killed after 60 s, and an upgrade can wait minutes for a gate review: past this, it says so. */
const UPGRADE_WAIT_AT_SESSION_START_MS = Number(process.env.DRILLMASTER_TEST_UPGRADE_WAIT_MS) || 20_000
/** Claude Code ends a session start's hook after 60 s: the event is kept, and Owner told, before that. The post that follows has 10 s of its own. */
const START_LIMIT_MS = Number(process.env.DRILLMASTER_TEST_START_LIMIT_MS) || 45_000
const START_LATE = "Drillmaster's server did not start in time for this session's brief. Its tools find or start it when called: Agent calls work_item_status first."
const UPGRADE_RUNS =
  'An upgrade of Drillmaster runs in this project and waits for work that is under way. Drillmaster tools answer once it is done. Agent calls work_item_status then, as this session got no brief.'
// The plugin's committed bundle: a marketplace install has no build of its own.
const SERVER_BUILD = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'server', 'bundle')
const buildModule = (name) => import(pathToFileURL(path.join(SERVER_BUILD, name)).href)

const readHookPayload = () => {
  try {
    return JSON.parse(readFileSync(0, 'utf8') || '{}')
  } catch {
    return {}
  }
}

const postHookEvent = async (serverUrl, hookEvent, body) => {
  const response = await fetch(`${serverUrl}/hooks/${hookEvent}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(hookEvent === 'SessionStart' ? SESSION_START_POST_TIMEOUT_MS : POST_TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.json()
}

class NoServer extends Error {}

/** Whether a hook's request certainly reached no server: none is announced, or its port refused the connection. */
const reachedNoServer = (error) => error instanceof NoServer || error?.cause?.code === 'ECONNREFUSED'

/** The result of `work`, or `late` when it takes longer than what is left of the hook's time. */
const inTime = async (work, late) => {
  let timer
  const timeUp = new Promise((resolve) => (timer = setTimeout(() => resolve(late), Math.max(0, START_LIMIT_MS - process.uptime() * 1000))))
  // What it still says after that reaches nobody.
  work.catch(() => {})
  return Promise.race([work, timeUp]).finally(() => clearTimeout(timer))
}

const forwardHook = async () => {
  const hookEvent = process.argv[2]
  if (!hookEvent) return
  const heard = readHookPayload()
  const projectDir = process.env.CLAUDE_PROJECT_DIR ?? heard.cwd ?? process.cwd()
  const { projectToServe, readProjectServerInfo, oldPluginRuns, keepHookWaiting, WAITING_PRESENCE_FOLDER, PRESENCE_HOOK_EVENTS, presencePayload, compareVersions, drillmasterHome, localPin, buildOf, ownBuild, upgradeEnded, noteOwnerCommand } = await buildModule('projectLocator.js')
  // A folder without .drillmaster isn't traced.
  const project = projectToServe(projectDir)
  if (!project) return
  const isForPresence = PRESENCE_HOOK_EVENTS.includes(hookEvent)
  const payload = isForPresence ? presencePayload(heard) : heard
  // Which session of the desktop app this is, so that Owner can open it from another one (round 42, 4.4).
  const appSession = process.env.CLAUDE_CODE_ENTRYPOINT === 'claude-desktop' ? process.env.CLAUDE_CODE_HOST_SESSION_ID : undefined
  const body = { project: projectDir, payload, ...(appSession ? { app_session: appSession } : {}) }
  // An event that reached no server waits for the next one (round 36, D8). After a timeout it may have been stored.
  const projectsRoot = path.join(drillmasterHome(), 'projects')
  const keepIfNotSent = (error) => {
    if (!reachedNoServer(error)) return
    if (!isForPresence) return keepHookWaiting(projectsRoot, project.key, hookEvent, payload)
    // A server older than this plugin would never read these (round 42, 1.11).
    if (!pin || compareVersions(pin, ownBuild().version) >= 0) keepHookWaiting(projectsRoot, project.key, hookEvent, payload, new Date(), WAITING_PRESENCE_FOLDER)
  }
  // Owner's upgrade command is noted without a server (round 36, D5). A note that can't be written costs Owner a second try, never the event.
  try {
    noteOwnerCommand(projectsRoot, project.key, hookEvent, payload)
  } catch {}
  // The session works on the build its project is pinned to, when it is on this machine (round 36, D9).
  const pin = localPin(projectsRoot, project.key)
  let build = (pin && buildOf(pin)) || ownBuild()
  // Session start warns while the plugin of before the rename runs here too. Checked here, in the
  // session's own environment, not in the shared project server's. It never throws; a throw here
  // would still lose the whole session-start output, so it is caught as well.
  let oldPluginWarning
  if (hookEvent === 'SessionStart') {
    try {
      oldPluginWarning = oldPluginRuns(projectDir, process.env)
    } catch {
      oldPluginWarning = undefined
    }
  }

  let serverAnswer
  // A session start whose server can't start says why (a pin behind this version, the server says itself).
  let pinNotice
  let late = false
  try {
    // The fast path: the server named in daemon.json, which refuses a folder of another project.
    const announced = await readProjectServerInfo(project.key)
    if (!announced) throw new NoServer('no server')
    // A server of another version, left by an earlier plugin, is checked at the session's start.
    if (hookEvent === 'SessionStart' && announced.version !== build.version) throw new Error('another version')
    serverAnswer = await postHookEvent(announced.url, hookEvent, body)
  } catch (error) {
    // Only the session's first hook starts the project's server; later hooks must stay fast.
    if (hookEvent !== 'SessionStart') return keepIfNotSent(error)
    if (!(await upgradeEnded(projectsRoot, project.key, UPGRADE_WAIT_AT_SESSION_START_MS))) {
      keepIfNotSent(new NoServer('an upgrade runs'))
      pinNotice = UPGRADE_RUNS
    } else {
      const { buildForSession } = await buildModule('projectServer.js')
      const start = async () => {
        const { findOrStartProjectServer } = await import(pathToFileURL(path.join(build.root, 'server', 'bundle', 'projectServer.js')).href)
        return findOrStartProjectServer(project)
      }
      let serverUrl
      try {
        const startPinned = async () => {
          build = await buildForSession(project, process.env, { first: true })
          return start().catch(async (error) => {
            // The start read the pin again: another machine may have moved it to a build that is here too.
            const refused = build
            build = await buildForSession(project)
            if (build.root === refused.root) throw error
            return start()
          })
        }
        serverUrl = await inTime(startPinned(), undefined)
        late = !serverUrl
        if (late) throw new NoServer('late')
        serverAnswer = await postHookEvent(serverUrl, hookEvent, body)
      } catch (error) {
        keepIfNotSent(serverUrl ? error : new NoServer(error?.message))
        // Not silent: a server that can't start says why, and what to do.
        pinNotice = late ? START_LATE : `Drillmaster can't serve this project: ${error instanceof Error ? error.message : String(error)}`
      }
    }
  }
  if (hookEvent === 'SessionStart' && !pinNotice && build.root !== ownBuild().root) {
    const { newerWaitsNotice } = await buildModule('projectServer.js')
    pinNotice = newerWaitsNotice(build)
  }
  const output = withNotices(serverAnswer?.output, [pinNotice, oldPluginWarning])
  // A start that still runs would hold this process, and so the session, up.
  if (output) process.stdout.write(JSON.stringify(output), () => late && process.exit(0))
}

/**
 * The notices are shown to Owner after the server's own (a pin behind, say), each its own
 * paragraph, and added to what Agent is told at session start.
 */
const withNotices = (output, notices) => {
  const shown = notices.filter(Boolean)
  if (!shown.length) return output
  const context = output?.hookSpecificOutput?.additionalContext
  return {
    ...output,
    systemMessage: [output?.systemMessage, ...shown].filter(Boolean).join('\n\n'),
    hookSpecificOutput: { ...output?.hookSpecificOutput, hookEventName: 'SessionStart', additionalContext: [context, ...shown].filter(Boolean).join('\n') },
  }
}

forwardHook().catch(() => {
  // A hook only records: failing silently loses one trace, never the session.
})
