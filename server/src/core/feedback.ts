import { z } from 'zod'
import type { DrillmasterEvent } from './events.js'
import { InvalidReference, resolveRef } from './refs.js'
import { currentToolName } from './toolNames.js'
import type { WorkflowDocument } from './workflow.js'

/** A reference as feedback stores it: as it was written, and the GUID behind it (none for a tool). */
export interface RefMention {
  ref: string
  guid: string | null
}

/** One piece of feedback, and the components of the workflow, or the tools, it is about. */
export interface Feedback {
  refs: RefMention[]
  text: string
}

export const FeedbackInput = z.object({ refs: z.array(z.string().min(1)), text: z.string().min(1) }).strict()
export type FeedbackInput = z.infer<typeof FeedbackInput>

export const FEEDBACK_REFS_HELP =
  'refs name what it is about: step build \"write tests\", stage build, rule pr naming, policy pr, label bug, capture tests, or tool work_item_deliver for Drillmaster itself. Leave refs empty for the workflow as a whole.'

/**
 * Resolves each entry's references in `workflow`. With `unknownRefs: 'refuse'` a reference to
 * nothing is an error the writer must fix; with 'drop' it is left out, for answers no one can fix.
 */
export function resolveFeedback(workflow: WorkflowDocument, entries: readonly FeedbackInput[], toolNames: readonly string[], unknownRefs: 'refuse' | 'drop'): Feedback[] {
  return entries.map((entry) => ({
    text: entry.text,
    refs: entry.refs.flatMap((text) => {
      try {
        const resolved = resolveRef(workflow, text, { toolNames })
        return [{ ref: resolved.ref, guid: resolved.guid }]
      } catch (error) {
        if (unknownRefs === 'drop' && error instanceof InvalidReference) return []
        throw error
      }
    }),
  }))
}

export interface DrillmasterFeedback {
  at: string
  tool: string
  text: string
  from: string
  work_item_id: string | null
}

/**
 * The feedback each event holds, each entry with where it comes from: Agent's post mortems, and the
 * latest proposals Agent recorded for a retrospective (issue #66).
 */
export function feedbackOfEvents(events: readonly DrillmasterEvent[]) {
  const latestNoted = new Map<string, string>()
  for (const event of events) if (event.type === 'retrospective_noted') latestNoted.set(event.retro_id, event.id)
  return events.map((event) => {
    const entries: { entry: Feedback; from: string; workItemId: string | null }[] =
      event.type === 'post_mortem_written' && event.author === 'agent'
        ? [...event.keep, ...event.change].map((entry) => ({ entry, from: "agent's post mortem", workItemId: event.work_item_id }))
        : event.type === 'retrospective_noted' && latestNoted.get(event.retro_id) === event.id
          ? event.proposals.map((entry) => ({ entry, from: `retrospective ${event.retro_id}, proposed`, workItemId: null }))
          : []
    return { event, entries }
  })
}

/** Every piece of feedback that names one of Drillmaster's tools: feedback on Drillmaster itself. */
export function feedbackOnDrillmaster(events: readonly DrillmasterEvent[]): DrillmasterFeedback[] {
  return feedbackOfEvents(events).flatMap(({ event, entries }) => {
    return entries.flatMap(({ entry, from, workItemId }) =>
      entry.refs.filter((mention) => mention.ref.startsWith('tool ')).map((mention) => ({ at: event.at, tool: currentToolName(mention.ref.slice('tool '.length)), text: entry.text, from, work_item_id: workItemId })),
    )
  })
}
