import type { SavedPresence, PresenceStore } from './adapters/presenceStore.js'
import type { WaitingHook, WaitingHookFiles } from './adapters/waitingHooks.js'
import { presenceAfter, presenceAfterRan, stateNow, type AgentState, type Presence } from './core/presence.js'
import { pendingOwnerQuestions } from './core/questions.js'
import { stepName } from './core/refs.js'
import { heldItemOf, type ProjectState } from './core/state.js'
import { workflowOfWorkItem } from './core/work.js'

/** What the mod is sent (round 42, 2.1). A change of its form needs a new number: a mod shows nothing of a form it does not know. */
export const AGENTS_FORMAT = 1

export interface AgentRow {
  session_id: string
  /** Its id in Claude's desktop app; null for a session in a terminal. */
  app_session: string | null
  key: string | null
  title: string
  /** Null too in a project whose workflow has no stages: the built-in step says nothing. */
  step: string | null
  state: AgentState
  /** What it needs Owner for, as what the agent does, such as "asks a question"; null when it needs nothing. */
  why: string | null
  since: string
  last_heard: string
}

/** `need_you` is null while the project's log is not loaded: who needs Owner is not known then, which is not 0. */
export interface AgentList {
  format: typeof AGENTS_FORMAT
  need_you: number | null
  agents: AgentRow[]
}

const SAVE_EVERY_MS = 1000
/** How long a session whose connection closed may take to connect again before it is left out. */
export const RECONNECT_MS = 10_000
/** The same after this server started: each session's mod must find the new server first. */
export const RECONNECT_AFTER_START_MS = 60_000
/** A session without the mod says nothing when it crashes: it is left out this long after it was last heard. */
export const SILENT_WITHOUT_MOD_MS = 12 * 60 * 60_000
/** "Unknown" comes with time alone. */
const LOOK_AGAIN_MS = 30_000

/** A session whose mod is not connected any more. */
interface Parting {
  /** It is left out from then on, unless it connects again. */
  until: number
  /** An event from then on says that it lives, without its mod. */
  lives_from: number
}

/** A hook of a session that crashed can still arrive this long after its connection closed. */
const LATE_HOOK_MS = 2_000

interface Subscriber {
  send(list: AgentList): void
  /** What it was last sent, without `last_heard`. */
  sent?: string
}

interface ProjectAgents {
  /** Events heard before this server held the project; undefined once what was saved is read. */
  queue: (() => void)[] | undefined
  sessions: Presence
  /** How many connections each session's mod has open. */
  open: Map<string, number>
  /** The sessions whose mod has connected, with what happens to each whose connection closed; null while it is connected. */
  connected: Map<string, Parting | null>
  applied: Set<string>
  /** Of `applied`, those whose file only presence reads, and so removes once it is saved. */
  own: Set<string>
  subscribers: Set<Subscriber>
  ticking: NodeJS.Timeout | undefined
  saving: Promise<void>
  saveTimer: NodeJS.Timeout | undefined
  refreshing: boolean
  again: boolean
}

export interface AgentsHost {
  /** The project's state from memory; undefined while its log is not loaded, which it then starts to load. */
  state(projectKey: string): Promise<ProjectState | undefined>
  /** Whether this server holds the project: only then it reads and writes what is saved. */
  holds(): boolean
  store?: PresenceStore
  waiting?: WaitingHookFiles
  waitingPresence?: WaitingHookFiles
}

/**
 * Which agents need Owner (round 42, issue #120): what each session does, from its hook events, kept
 * through a restart, and the list of those that hold a work item, sent to each mod that listens.
 */
export class Agents {
  private readonly projects = new Map<string, ProjectAgents>()

  constructor(private readonly host: AgentsHost) {}

  private of(key: string): ProjectAgents {
    let project = this.projects.get(key)
    if (!project) {
      project = { queue: [], sessions: {}, open: new Map(), connected: new Map(), applied: new Set(), own: new Set(), subscribers: new Set(), ticking: undefined, saving: Promise.resolve(), saveTimer: undefined, refreshing: false, again: false }
      this.projects.set(key, project)
    }
    this.start(key, project)
    return project
  }

  /** This server holds the project now: what was saved and heard before is taken in, in order. */
  open(key: string) {
    this.of(key)
  }

  private start(key: string, project: ProjectAgents) {
    if (!project.queue || !this.host.holds()) return
    const queue = project.queue
    project.queue = undefined
    const saved = this.host.store?.load(key)
    if (saved) {
      project.sessions = saved.sessions
      project.applied = new Set(saved.applied)
      for (const session of saved.connected) if (!project.open.has(session)) this.leaveOutAfter(key, project, session, RECONNECT_AFTER_START_MS, 0)
    }
    this.takeWaiting(key, project)
    for (const change of queue) change()
    this.changed(key, project)
  }

  /** Runs `change` once what was saved is read: at once, or when this server holds the project. */
  private inOrder(key: string, change: (project: ProjectAgents) => void) {
    const project = this.of(key)
    if (project.queue) {
      project.queue.push(() => change(project))
      return
    }
    this.takeWaiting(key, project)
    change(project)
    this.changed(key, project)
  }

  /** A hook event, as it arrives: nothing here waits, so events count in the order they came. */
  heard(key: string, hookEvent: string, payload: Readonly<Record<string, unknown>>, at = new Date().toISOString()) {
    this.inOrder(key, (project) => this.take(project, hookEvent, payload, at))
  }

  private take(project: ProjectAgents, hookEvent: string, payload: Readonly<Record<string, unknown>>, at: string) {
    const before = project.sessions
    project.sessions = presenceAfter(before, hookEvent, payload, at)
    const session = payload.session_id
    if (typeof session !== 'string' || project.sessions === before || project.open.has(session)) return
    // It starts anew, or runs on without its mod: then only its events say that it lives.
    const startsAnew = hookEvent === 'SessionEnd' || (hookEvent === 'SessionStart' && payload.source !== 'compact')
    if (startsAnew || Date.parse(at) >= (project.connected.get(session)?.lives_from ?? Infinity)) project.connected.delete(session)
  }

  /** The mod heard that a call was allowed and runs. */
  ran(key: string, sessionId: string, toolUseId: string) {
    this.inOrder(key, (project) => void (project.sessions = presenceAfterRan(project.sessions, sessionId, toolUseId)))
  }

  /** Takes in the events that waited for a server, oldest first and each once. */
  private takeWaiting(key: string, project: ProjectAgents) {
    const files = this.host.waiting?.list(key).waiting ?? []
    const own = this.host.waitingPresence?.list(key).waiting ?? []
    const names = new Set([...files, ...own].map(({ name }) => name))
    for (const name of project.applied) if (!names.has(name)) project.applied.delete(name)
    for (const { name } of own) project.own.add(name)
    for (const file of [...files, ...own].sort((a, b) => (a.name < b.name ? -1 : 1))) this.takeFile(project, file)
  }

  private takeFile(project: ProjectAgents, { name, hookEvent, payload, at }: WaitingHook) {
    if (project.applied.has(name)) return
    project.applied.add(name)
    this.take(project, hookEvent, payload, at)
  }

  /** A waiting event about to be removed by the one who stored it: taken in first, when it is new here. */
  beforeRemoval(key: string, file: WaitingHook) {
    if (this.of(key).applied.has(file.name)) return
    this.inOrder(key, (project) => this.takeFile(project, file))
  }

  /** A mod listens for the session: it lives while this is open. Returns how to close it. */
  connect(key: string, sessionId: string, send: (list: AgentList) => void) {
    const project = this.of(key)
    const subscriber: Subscriber = { send }
    project.subscribers.add(subscriber)
    project.open.set(sessionId, (project.open.get(sessionId) ?? 0) + 1)
    project.connected.set(sessionId, null)
    project.ticking ??= setInterval(() => this.refresh(key, project), LOOK_AGAIN_MS).unref()
    if (!project.queue) this.takeWaiting(key, project)
    this.changed(key, project)
    let closed = false
    return () => {
      if (closed) return
      closed = true
      project.subscribers.delete(subscriber)
      const left = project.open.get(sessionId)! - 1
      if (left) project.open.set(sessionId, left)
      else {
        project.open.delete(sessionId)
        this.leaveOutAfter(key, project, sessionId, RECONNECT_MS, LATE_HOOK_MS)
      }
      if (!project.subscribers.size) {
        clearInterval(project.ticking)
        project.ticking = undefined
      }
      this.changed(key, project)
    }
  }

  private leaveOutAfter(key: string, project: ProjectAgents, sessionId: string, ms: number, lateHookMs: number) {
    const now = Date.now()
    project.connected.set(sessionId, { until: now + ms, lives_from: now + lateHookMs })
    setTimeout(() => this.refresh(key, project), ms).unref()
  }

  private lives(project: ProjectAgents, sessionId: string, now: number) {
    const session = project.sessions[sessionId]!
    if (session.gone) return false
    const parting = project.connected.get(sessionId)
    if (parting === null) return true
    return now < (parting ? parting.until : Date.parse(session.last_heard) + SILENT_WITHOUT_MOD_MS)
  }

  private async listOf(key: string, project: ProjectAgents): Promise<AgentList> {
    const state = project.queue ? undefined : await this.host.state(key)
    if (!state) return { format: AGENTS_FORMAT, need_you: null, agents: [] }
    const now = new Date()
    const decisions = new Map<string, string>()
    for (const question of pendingOwnerQuestions(state)) {
      if (question.kind === 'owner_gate') decisions.set(question.work_item_id, 'waits at an Owner gate')
      if (question.kind === 'step_skip') decisions.set(question.work_item_id, 'waits for you to decide a skip')
    }
    const agents = Object.entries(project.sessions).flatMap(([sessionId, session]): AgentRow[] => {
      const item = heldItemOf(state, sessionId)
      if (!item || !this.lives(project, sessionId, now.getTime())) return []
      const step = !item.stage || item.step === null ? null : stepName(workflowOfWorkItem(state, item), item.stage, item.step)
      return [{ session_id: sessionId, app_session: session.app_session ?? null, key: item.key, title: item.title, step, ...stateNow(session, decisions.get(item.work_item_id) ?? null, now.toISOString()), last_heard: session.last_heard }]
    })
    const needsYou = (row: AgentRow) => row.state === 'needs_you'
    agents.sort((a, b) => Number(needsYou(b)) - Number(needsYou(a)) || (a.since < b.since ? -1 : a.since > b.since ? 1 : 0))
    return { format: AGENTS_FORMAT, need_you: agents.filter(needsYou).length, agents }
  }

  /** Something of the project changed that is not presence: an event was stored, or its log loaded. */
  look(key: string) {
    const project = this.projects.get(key)
    if (project) this.refresh(key, project)
  }

  private changed(key: string, project: ProjectAgents) {
    this.saveSoon(key, project)
    this.refresh(key, project)
  }

  /** Makes the list again and sends it to each mod that has another one. One at a time: what changes meanwhile makes it once more. */
  private refresh(key: string, project: ProjectAgents) {
    if (!project.subscribers.size) return
    if (project.refreshing) {
      project.again = true
      return
    }
    project.refreshing = true
    void this.sendLists(key, project)
  }

  private async sendLists(key: string, project: ProjectAgents) {
    try {
      do {
        project.again = false
        const list = await this.listOf(key, project)
        const text = JSON.stringify({ ...list, agents: list.agents.map(({ last_heard: _, ...row }) => row) })
        for (const subscriber of project.subscribers) {
          if (subscriber.sent === text) continue
          subscriber.sent = text
          subscriber.send(list)
        }
      } while (project.again)
    } catch (error) {
      console.error('Drillmaster could not list the agents:', error)
    } finally {
      project.refreshing = false
    }
  }

  private saveSoon(key: string, project: ProjectAgents) {
    if (project.queue) return
    project.saveTimer ??= setTimeout(() => void this.save(key), SAVE_EVERY_MS).unref()
  }

  /** Writes what each session does, after any write running. `stopping`: the last one, asked by the server that stops. */
  save(key: string, { stopping = false } = {}): Promise<void> {
    const project = this.projects.get(key)
    if (!project || project.queue) return Promise.resolve()
    clearTimeout(project.saveTimer)
    project.saveTimer = undefined
    project.saving = project.saving.then(async () => {
      if (!stopping && !this.host.holds()) return
      this.forgetOld(project)
      const own = [...project.own]
      const saved: SavedPresence = { sessions: project.sessions, connected: [...project.connected.keys()], applied: [...project.applied] }
      await this.host.store?.save(key, saved)
      for (const name of own) {
        try {
          this.host.waitingPresence?.remove(key, name)
          project.own.delete(name)
        } catch {
          // Held by another program for a moment: it is known as taken in, and the next save removes it.
        }
      }
    }).catch((error: unknown) => console.error('Drillmaster could not save what the agents do:', error))
    return project.saving
  }

  /** A session not heard for so long is shown no more, and one that left is not kept. */
  private forgetOld(project: ProjectAgents) {
    const now = Date.now()
    // One whose mod is connected, or may yet come back, can have waited for days without a word.
    const mayLive = (id: string) => {
      const parting = project.connected.get(id)
      return parting === null || (parting !== undefined && parting.until > now)
    }
    const kept = Object.entries(project.sessions).filter(([id, session]) => mayLive(id) || now - Date.parse(session.last_heard) < SILENT_WITHOUT_MOD_MS)
    if (kept.length < Object.keys(project.sessions).length) project.sessions = Object.fromEntries(kept)
    for (const [id, parting] of project.connected) if (!project.sessions[id] && parting && parting.until < now) project.connected.delete(id)
  }
}
