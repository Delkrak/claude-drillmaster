/**
 * What 0.36.0 and earlier wrote, in the form of 0.37.0 (round 41, D10): the judge of the measures read
 * only the last events of a work item, Agent's tool calls among them. Its numbers stay, with that said.
 */
import type { Conversion } from './index.js'

/** How many of the last events of a work item the judge read. */
const LAST_EVENTS_JUDGED = 200

export const before037: Conversion = {
  release: '0.37.0',
  event(event) {
    // A failed judgement has no number, and one with no measures compares with nothing.
    if (event.type !== 'measures_judged' || !event.measured?.length) return event
    return { ...event, last_events: LAST_EVENTS_JUDGED }
  },
}
