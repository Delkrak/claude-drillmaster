import { compareVersions } from './core/workflow.js'
import { VERSION } from './version.js'

/** What Owner types to get the newest plugin and move the project, and its open sessions, to it. */
export const UPGRADE_SKILL = '/drillmaster:upgrade'

const majorOf = (version: string) => version.split('.')[0]

export type PinStanding = 'current' | 'behind' | 'newer' | 'other major'

/** Where a pin stands against this build's version. */
export function pinStanding(pinnedVersion: string): PinStanding {
  const order = compareVersions(pinnedVersion, VERSION)
  if (order === 0) return 'current'
  if (order > 0) return 'newer'
  return majorOf(pinnedVersion) === majorOf(VERSION) ? 'behind' : 'other major'
}

/** The tools that answer whatever the pin: they only read (round 34, D6). */
export const TOOLS_FOR_ANY_PIN: ReadonlySet<string> = new Set(['workflow_get', 'workflow_find', 'work_item_find', 'query_logs'])
const READS_THAT_WORK = `Until then only the reads work (${[...TOOLS_FOR_ANY_PIN].join(', ')}, and the viewer).`

/** What Owner does so that Drillmaster works again under this pin. */
export function wayForward(pinnedVersion: string) {
  const command = `Owner types ${UPGRADE_SKILL} in this session. It needs a network connection.`
  return pinStanding(pinnedVersion) === 'newer' ? `${command} It gets that version for this machine, and work goes on here.` : `${command} Then Owner types it on each other machine too.`
}

/** Why a server of this build does no work under this pin (round 34, D5 and D6); undefined when the pin is its own version. */
export function heldBecause(pinnedVersion: string) {
  const standing = pinStanding(pinnedVersion)
  if (standing === 'current') return undefined
  if (standing === 'newer') return `the project is pinned to Drillmaster ${pinnedVersion}, newer than this ${VERSION}`
  return `the project is pinned to Drillmaster ${pinnedVersion}, and this server is ${VERSION}`
}

/** The refusal of a call that does work, while the pin is not this build's version. */
export const refusalUnderPin = (pinnedVersion: string) => `Drillmaster takes no work now: ${heldBecause(pinnedVersion)}. ${wayForward(pinnedVersion)} ${READS_THAT_WORK}`

/** What Owner and Agent are told at session start when the project's pin is not this build's version. */
export const pinNotice = (pinnedVersion: string) =>
  `${refusalUnderPin(pinnedVersion)} Drillmaster still records this session, on this machine, and writes nothing to the Drillmaster repository.`

export { refusesPinMove } from './core/versions.js'

/**
 * Whether Owner's words are the upgrade command, as Claude Code passes a typed skill command on:
 * the command first, maybe words after it. Only the plugin's own name: a bare /upgrade is Claude
 * Code's own command, about Owner's plan.
 */
export const isUpgradeCommand = (words: string) => /^\/drillmaster:upgrade(\s|$)/.test(words.trim())
