/**
 * Old data (round 34): the one place where a log's events get the forms the code reads now. An event
 * an older Drillmaster wrote stays as it is, gets a current form, or becomes `deprecated`: it then
 * changes nothing, and `query_logs` still finds it. The stored logs never change.
 */
import type { DeprecatedEvent, DrillmasterEvent } from '../events.js'
import { isStagingEvent } from '../state.js'
import { compareVersions, toSemver } from '../versions.js'
import type { WorkflowDocument } from '../workflow.js'
import { before029 } from './before029.js'
import { before031 } from './before031.js'
import { before037 } from './before037.js'

/** The workflow versions of the log around one conversion: as they were before it, and after it. */
export interface ConvertedVersions {
  before(version: string | undefined): WorkflowDocument | undefined
  after(version: string | undefined): WorkflowDocument | undefined
}

/** What one release does with the forms before it. */
export interface Conversion {
  /** The first Drillmaster version that writes the new forms: the events before it are converted. */
  release: string
  /**
   * The first version with this conversion, when a later one than `release`. Until it, Drillmaster
   * read the older forms by other means, so what it built on them is part of them.
   */
  since?: string
  /**
   * A workflow document in the new form. `previous`: the version before it in the log, converted.
   * It leaves a part it can't convert out, and reports it; it never gives up on the document.
   */
  workflow?(document: unknown, previous: WorkflowDocument | undefined, report: (problem: string) => void): WorkflowDocument
  /**
   * Any other event in the new form, or undefined when it has none. It must take an event that is in
   * the new form already: 0.29.0 and older could publish events they had converted.
   */
  event?(event: DrillmasterEvent, versions: ConvertedVersions): DrillmasterEvent | undefined
}

/** The conversions, oldest release first. */
export const CONVERSIONS: readonly Conversion[] = [before029, before031, before037]

/** Every event type there is now: an event of any other type becomes deprecated. */
const TYPES: Readonly<Record<DrillmasterEvent['type'], true>> = {
  project_initialized: true,
  workflow_changed: true,
  session_registered: true,
  session_transcript: true,
  tokens_used: true,
  reviewer_used: true,
  work_item_started: true,
  work_item_resumed: true,
  work_item_updated: true,
  work_item_update_told: true,
  redo_queued: true,
  work_item_goto: true,
  step_skip_requested: true,
  step_skip_decided: true,
  session_bound: true,
  work_trace: true,
  work_reported: true,
  gate_submitted: true,
  gate_verdict: true,
  review_failed: true,
  work_item_delivered: true,
  work_item_abandoned: true,
  work_item_stopped: true,
  take_up_refused: true,
  work_item_edited: true,
  labels_reported: true,
  labels_checked: true,
  labels_needed: true,
  post_mortem_written: true,
  measures_judged: true,
  retrospective_noted: true,
  retrospective_ran: true,
  owner_asked: true,
  owner_commented: true,
  owner_words_judged: true,
  change_staged: true,
  stage_rebased: true,
  stage_handed_in: true,
  stage_decided: true,
  stage_dropped: true,
  stage_noted: true,
  stage_advised: true,
  stage_asked: true,
  stage_ask_answered: true,
  stage_hand_in_refused: true,
  stage_overruled: true,
  deprecated: true,
}

/** An old event with no current form: what it is about, and the event as it was written. */
export function deprecate(written: DrillmasterEvent): DeprecatedEvent {
  const text = (value: unknown) => (typeof value === 'string' ? value : undefined)
  const old = written as unknown as Record<string, unknown>
  const about = Object.fromEntries(
    Object.entries({ work_item_id: text(old.work_item_id), session_id: text(old.session_id), workflow_version: text(old.workflow_version) }).filter(([, value]) => value !== undefined),
  )
  return { id: written.id, at: written.at, ...(written.writer !== undefined ? { writer: written.writer } : {}), type: 'deprecated', was: String(old.type), about, written: old }
}

const SEMVER = /^\d+\.\d+\.\d+$/

type WorkflowEvent = Extract<DrillmasterEvent, { type: 'project_initialized' | 'workflow_changed' }>
export const isWorkflowEvent = (event: DrillmasterEvent): event is WorkflowEvent => event.type === 'project_initialized' || event.type === 'workflow_changed'

/** Whether an event was written before a release; one that names no version is from the oldest. */
const writtenBefore = (event: DrillmasterEvent, release: string) =>
  !event.drillmaster_version || !SEMVER.test(event.drillmaster_version) || compareVersions(event.drillmaster_version, release) < 0

/**
 * Converts the events of one log. `all` takes the whole log, in its order, and learns its workflow
 * versions; `next` converts one more event against them. A workflow event changes what the events
 * around it convert to, so the log is converted again as a whole when one arrives.
 */
export class LogConverter {
  /** The staging events with no form now, and those made on them, each with the version whose conversion ended it. */
  private readonly endedStaging = new Map<string, string>()
  private versionsOf: Map<string, WorkflowDocument>[] = []
  /** The parts of workflow documents that no conversion could read, for Owner. */
  problems: string[] = []

  constructor(private readonly conversions: readonly Conversion[] = CONVERSIONS) {}

  all(written: readonly DrillmasterEvent[]): DrillmasterEvent[] {
    // versionsOf[0] is before the first conversion, versionsOf[n] after the nth.
    this.versionsOf = [new Map(), ...this.conversions.map(() => new Map<string, WorkflowDocument>())]
    this.problems = []
    this.endedStaging.clear()
    const latest: (WorkflowDocument | undefined)[] = this.conversions.map(() => undefined)
    const documents = new Map<string, WorkflowDocument>()
    for (const event of written) {
      if (!isWorkflowEvent(event) || !event.workflow) continue
      let document = event.workflow
      const keep = (stage: number) => {
        const version = versionOf(document)
        if (version !== undefined && !this.versionsOf[stage]!.has(version)) this.versionsOf[stage]!.set(version, document)
      }
      keep(0)
      this.conversions.forEach((conversion, index) => {
        // One that could not be converted is no example for the next one.
        let readable = true
        if (conversion.workflow && writtenBefore(event, conversion.release)) {
          const converted = this.converted(conversion, document, latest[index])
          readable = converted !== undefined
          document = converted ?? document
        }
        if (readable) latest[index] = document
        keep(index + 1)
      })
      if (document !== event.workflow) documents.set(event.id, document)
    }
    const convertAll = () => written.map((event) => (documents.has(event.id) ? ({ ...event, workflow: documents.get(event.id)! } as DrillmasterEvent) : this.next(event)))
    // An event can stand before the one it was made on, by another machine's clock: until no more end.
    for (;;) {
      const ended = this.endedStaging.size
      const converted = convertAll()
      if (this.endedStaging.size === ended) return converted
    }
  }

  /** Whether an event, arriving, changes what others convert to: the log is then converted again as a whole. */
  changesOthers(written: DrillmasterEvent) {
    return isWorkflowEvent(written) || (isStagingEvent(written) && this.next(written).type === 'deprecated')
  }

  next(written: DrillmasterEvent): DrillmasterEvent {
    if (isWorkflowEvent(written)) return written
    if (this.madeOnEnded(written)) return deprecate(written)
    let event: DrillmasterEvent | undefined = written
    for (const [index, conversion] of this.conversions.entries()) {
      if (!conversion.event || !writtenBefore(written, conversion.release)) continue
      try {
        event = conversion.event(event, {
          before: (version) => this.version(index, version),
          after: (version) => this.version(index + 1, version),
        })
      } catch {
        // One bad old event must not make a project unreadable.
        event = undefined
      }
      if (!event) {
        if (isStagingEvent(written) && written.type !== 'stage_dropped') this.endedStaging.set(written.id, conversion.since ?? conversion.release)
        return deprecate(written)
      }
    }
    return Object.hasOwn(TYPES, event.type) ? event : deprecate(written)
  }

  /**
   * Whether a staging event continues a staged change of which a part has no form now. The staged
   * change is dropped as a whole, also what was added to it, its hand-in and Owner's yes to it: that
   * was a yes to all of it. A drop ends it, and so does what is staged after the upgrade.
   */
  private madeOnEnded(event: DrillmasterEvent) {
    if (!isStagingEvent(event) || event.type === 'stage_dropped' || !event.base) return false
    const since = this.endedStaging.get(event.base)
    if (since === undefined || !writtenBefore(event, since)) return false
    this.endedStaging.set(event.id, since)
    return true
  }

  private version(stage: number, version: string | undefined) {
    return version === undefined ? undefined : this.versionsOf[stage]?.get(toSemver(version))
  }

  private converted(conversion: Conversion, document: WorkflowDocument, previous: WorkflowDocument | undefined) {
    const report = (problem: string) => {
      this.problems.push(`workflow ${versionOf(document) ?? '(no version)'}: ${problem}`)
    }
    try {
      return conversion.workflow!(document, previous, report)
    } catch (error) {
      report(`it could not be read in the form of ${conversion.release}, so it is used as it was written: ${error instanceof Error ? error.message : String(error)}`)
      return undefined
    }
  }
}

const versionOf = (document: { version?: unknown }) => (document.version === undefined || document.version === null ? undefined : toSemver(document.version))

/** A whole log, converted: for readers that hold no log in memory, such as the tests. */
export const convertLog = (written: readonly DrillmasterEvent[]) => new LogConverter().all(written)
