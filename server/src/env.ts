import { claudeProgram } from './claudeProgram.js'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { ClaudeReviewer } from './adapters/claudeReviewer.js'
import { randomIds, steppingClock, systemClock } from './adapters/clocks.js'
import { ScriptedReviewer, UnavailableReviewer } from './adapters/reviewers.js'
import { FileArtifactStore } from './adapters/artifacts.js'
import { FilePresenceStore } from './adapters/presenceStore.js'
import { NodeWaitingHooks, WAITING_PRESENCE_FOLDER } from './adapters/waitingHooks.js'
import { DotDrillmasterResolver } from './adapters/projects.js'
import { drillmasterHome } from './projectLocator.js'
import { JsonlStore } from './adapters/stores.js'
import type { Ports } from './ports.js'



/** This server's name in Drillmaster repositories: made once per Drillmaster home, so a machine keeps it. */
export function repositoryOptionsFromEnv(env: NodeJS.ProcessEnv = process.env) {
  const home = drillmasterHome(env)
  const writerFile = path.join(home, 'writer.json')
  let writer: string
  try {
    writer = (JSON.parse(readFileSync(writerFile, 'utf8')) as { writer: string }).writer
  } catch {
    writer = `w_${randomUUID().slice(0, 8)}`
    mkdirSync(home, { recursive: true })
    writeFileSync(writerFile, JSON.stringify({ writer }) + '\n')
  }
  return { writer, projectsRoot: path.join(home, 'projects') }
}

const DEFAULT_TOOL_CALL_CHARACTERS = 200
/** A trace keeps no more of a tool call's input than this (hooks.ts). */
const MOST_TOOL_CALL_CHARACTERS = 2000

/** How many characters of each tool call the judge of the measures gets (round 41, D13); 0 for no tool calls. A wrong value gives the default. */
export function measureToolCharactersFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  if (env.DRILLMASTER_MEASURE_USE_TOOL_CALLS?.trim().toLowerCase() !== 'true') return 0
  const characters = env.DRILLMASTER_MEASURE_TOOL_CALL_CHARACTERS?.trim() ?? ''
  return /^\d+$/.test(characters) && Number(characters) > 0 ? Math.min(Number(characters), MOST_TOOL_CALL_CHARACTERS) : DEFAULT_TOOL_CALL_CHARACTERS
}

const secondsToMs = (seconds: string | undefined) => (seconds ? Number(seconds) * 1000 : undefined)

export function portsFromEnv(env: NodeJS.ProcessEnv = process.env): Ports {
  const clockSetting = env.DRILLMASTER_CLOCK ?? 'system'
  const reviewerSetting = env.DRILLMASTER_REVIEWER ?? 'claude'
  return {
    store: new JsonlStore(path.join(drillmasterHome(env), 'projects')),
    artifacts: new FileArtifactStore(path.join(drillmasterHome(env), 'projects')),
    clock: clockSetting.startsWith('fixed:') ? steppingClock(clockSetting.slice('fixed:'.length)) : systemClock,
    ids: randomIds,
    reviewer: reviewerSetting.startsWith('scripted:')
      ? ScriptedReviewer.fromFile(reviewerSetting.slice('scripted:'.length))
      : reviewerSetting === 'claude'
        ? new ClaudeReviewer({
            ...claudeProgram(env),
            model: env.DRILLMASTER_REVIEW_MODEL,
            timeoutPerAttemptMs: secondsToMs(env.DRILLMASTER_REVIEW_TIMEOUT),
            attempts: env.DRILLMASTER_REVIEW_ATTEMPTS ? Number(env.DRILLMASTER_REVIEW_ATTEMPTS) : undefined,
          })
        : new UnavailableReviewer(),
    projects: new DotDrillmasterResolver(),
    waitingHooks: new NodeWaitingHooks(path.join(drillmasterHome(env), 'projects')),
    waitingPresence: new NodeWaitingHooks(path.join(drillmasterHome(env), 'projects'), WAITING_PRESENCE_FOLDER),
    presence: new FilePresenceStore(path.join(drillmasterHome(env), 'projects')),
  }
}
