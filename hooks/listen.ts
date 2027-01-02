import type { AgentsView } from '../types'
import { messageReader, type Message } from './agents'

/** The project's server, as `scripts/agents-server.mjs` prints it; no `url` when none runs. */
export type Server = { key: string; url?: string }

/** All that listening needs of the world, so a test can stand in for it. */
export type World = {
  now(): Promise<number>
  sleep(ms: number): Promise<void>
  session(): Promise<string>
  /** Whether the session's folder has a `.drillmaster`. */
  isProject(): Promise<boolean>
  /** Runs the script that finds the server; undefined when it finds that the folder is no project. Fails when it can't run. */
  findServer(): Promise<Server | undefined>
  /** A stream's text, piece by piece, then its status. */
  stream(url: string): AsyncGenerator<string, number>
  show(view: AgentsView): Promise<unknown>
}

/** A connection that lasted this long was a good one: the next is made at once. */
const GOOD_AFTER_MS = 3_000
const RETRY_MS = 3_000
/** How long to wait before the script runs again: soon at first, as the session's start may still start the server. */
const LOOK_AFTER_MS = [2_000, 5_000, 10_000, 30_000]
const NO_PROJECT_LOOK_MS = 30_000
/** The project runs a Drillmaster that knows no agents: an upgrade is rare. */
const OLD_SERVER_LOOK_MS = 5 * 60_000
/** With no word for this long, heartbeats included, the last list may be wrong. */
export const SILENT_AFTER_MS = 60_000

/**
 * Keeps the view true to the server, for the life of the session: finds it, listens, and does so again
 * when the connection ends. `ranTo` gives where a call that runs is told, while a server is known.
 */
export const listening = (world: World) => {
  let server: Server | undefined
  let session: string | undefined
  /** When the server last said, or confirmed, a list that is still the one shown. */
  let trueAt: number | undefined
  let looks = 0
  /** Where calls that run are told: the last server known, also while the connection is down. */
  let toldTo: string | undefined

  const nothing = async () => {
    trueAt = undefined
    await world.show({ kind: 'nothing' })
  }

  /** One connection. Returns why the next one may not be made with this server, if so. */
  const listenOnce = async (to: Required<Server>): Promise<'no agents here' | undefined> => {
    const read = messageReader()
    let last: Message | undefined
    const mine = await world.session()
    session = mine
    const stream = world.stream(`${to.url}/api/projects/${to.key}/agents/stream?session=${encodeURIComponent(mine)}`)
    for (;;) {
      const next = await stream.next()
      if (next.done) return next.value === 404 ? 'no agents here' : undefined
      const messages = read(next.value)
      last = messages.at(-1) ?? last
      if (last === 'other form') {
        await stream.return(0)
        return 'no agents here'
      }
      if (last && last !== 'not known') {
        looks = 0
        trueAt = await world.now()
        if (messages.length) await world.show(last)
      }
      // A /clear gave the session another id: the next connection names it.
      if ((await world.session()) !== mine) {
        await stream.return(0)
        return undefined
      }
    }
  }

  /** The server was just found by the script, which asks it for its project: a 404 is then its own. */
  let isFresh = false

  /** Finds the server when none is known, and listens to it once. Returns how long to wait before the next time. */
  const turn = async (): Promise<number> => {
    if (!server?.url) {
      if (!(await world.isProject())) {
        await nothing()
        return NO_PROJECT_LOOK_MS
      }
      trueAt ??= await world.now()
      const found = await world.findServer().catch(() => 'not run' as const)
      // A `.drillmaster` that names no repository, such as the folder of before 0.5.
      if (!found) {
        await nothing()
        return NO_PROJECT_LOOK_MS
      }
      server = found === 'not run' ? undefined : found
      isFresh = true
      if (!server?.url) return nextLook()
      toldTo = `${server.url}/api/projects/${server.key}/agents/ran`
    }
    const from = await world.now()
    const refused = await listenOnce(server as Required<Server>).catch(() => undefined)
    const wasGood = (await world.now()) - from >= GOOD_AFTER_MS
    const isOwnAnswer = isFresh
    isFresh = false
    if (!refused && wasGood) return 0
    // A server that is gone, or whose port another has now: it is looked for again.
    server = undefined
    if (!refused) return Math.max(RETRY_MS, nextLook())
    if (!isOwnAnswer) return 0
    await nothing()
    return OLD_SERVER_LOOK_MS
  }

  const nextLook = () => LOOK_AFTER_MS[Math.min(looks++, LOOK_AFTER_MS.length - 1)]!

  /** Goes on until the world ends, which then refuses to wait. */
  const run = async (isOver: () => boolean = () => false) => {
    while (!isOver()) {
      const wait = await turn().catch(() => RETRY_MS)
      if (wait) await world.sleep(wait)
    }
  }

  return {
    run,
    /** Called every few seconds: a list that nothing confirmed for a minute is shown no more. */
    async check() {
      if (trueAt === undefined || (await world.now()) - trueAt < SILENT_AFTER_MS) return
      trueAt = undefined
      await world.show({ kind: 'no answer' })
    },
    ranTo: () => (toldTo && session ? { url: toldTo, session } : undefined),
  }
}
