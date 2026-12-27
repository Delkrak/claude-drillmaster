import type { DrillmasterEvent, MeasureJudgement } from './events.js'
import { nameOf, namedOf, type Named } from './issueKey.js'
import { deliveryCounts, firstClosingOf } from './closing.js'
import { costOf } from './prices.js'
import { tokensByItem, type ItemTokens } from './tokenBooking.js'
import { countsOf, totalTokens } from './tokens.js'
import { compareVersions, toSemver } from './versions.js'

/** The measures Drillmaster counts from every work item's events. */
export const COUNTED_MEASURES = {
  gate_rejections_per_item: 'Work gate rejections per work item',
  review_rounds_per_item: 'Drillmaster and Owner gate hand-ins per work item',
  minutes_per_item: 'Minutes from start to delivery',
  tool_calls_per_item: 'Tool calls per work item',
  agent_tokens_per_item: "Agent's tokens per work item, up to its delivery, every kind",
  agent_cost_per_item: "What Agent's tokens cost per work item, up to its delivery, in US dollars at list price",
  drillmaster_tokens_per_item: "Drillmaster's tokens per work item: its reviewer's calls on it, every kind",
  drillmaster_cost_per_item: "What Drillmaster's tokens cost per work item, in US dollars at list price",
} as const

export type CountedMeasure = keyof typeof COUNTED_MEASURES

/** The measures of the tokens spent on a work item (issue #69), read from tokens_used and reviewer_used. */
export const TOKEN_MEASURES = ['agent_tokens_per_item', 'agent_cost_per_item', 'drillmaster_tokens_per_item', 'drillmaster_cost_per_item'] as const
type TokenMeasure = (typeof TOKEN_MEASURES)[number]
/** The counted measures counted from a work item's own events, up to its delivery. */
type EventCountedMeasure = Exclude<CountedMeasure, TokenMeasure>

/** The first Drillmaster that records the tokens of a work item: an item started before has none to measure. */
export const FIRST_VERSION_COUNTING_TOKENS = '0.26.0'

/** Why a work item has no value for a token measure (issue #69): the scoreboard counts each. */
export const TOKENS_LEFT_OUT = {
  before: `started before Drillmaster ${FIRST_VERSION_COUNTING_TOKENS}`,
  unread: "no transcript of Agent's was read",
  unknownModel: 'a model not in the price table',
  unknownAttempts: "a reviewer call's tokens are not known",
} as const

/** Averages keep this many decimals; cost measures four, as a cent is too coarse for one item (issue #69). */
const MEASURE_DECIMALS: Partial<Record<string, number>> = { agent_cost_per_item: 4, drillmaster_cost_per_item: 4 }

export const COUNTED_MEASURE_NAMES = Object.keys(COUNTED_MEASURES) as CountedMeasure[]

export const isCountedMeasure = (name: string): name is CountedMeasure => Object.hasOwn(COUNTED_MEASURES, name)

/**
 * The measure Drillmaster judged with a friction judge of its own before workflows defined their
 * measures. A workflow that names it keeps it as a measure it defines.
 */
export const OWNER_FRICTION = {
  name: 'owner_friction_per_item',
  short: 'OF',
  color: 'orange',
  definition:
    "Owner's inputs on a work item that were friction: Owner had to correct, redirect or add to the work, rather than approve it or answer a question Agent asked. An Owner gate Owner rejected counts too.",
  show: true,
} as const

/** The first Drillmaster that judges a workflow's measures in its post mortem, instead of judging friction apart. */
const FIRST_VERSION_JUDGING_MEASURES = '0.4.0'

/** Measures as earlier Drillmasters named them. */
const OLD_MEASURE_NAMES: Record<string, string> = { owner_corrections_per_item: OWNER_FRICTION.name }

export const currentMeasureName = (name: string): string => OLD_MEASURE_NAMES[name] ?? name
export const isOldMeasureName = (name: string) => name in OLD_MEASURE_NAMES

export interface ItemMeasures {
  work_item_id: string
  issue: string
  workflow_version: string
  delivered_at: string
  /** By measure; a judged measure Drillmaster has not judged for the item is missing. */
  values: Record<string, number>
  /** Inputs set before labels (issue #39), by name. */
  /** Labels Agent reported, by label GUID. */
  labels: Record<string, boolean>
  /** GUIDs of the steps whose gate passed. */
  passed_step_guids: string[]
  /** Gate rejections by the rule they cite. */
  rejections_by_rule: Record<string, number>
  /**
   * Gate rejections by the GUID of their step; an old verdict without one under STEP_NOT_RECORDED. A
   * rejection of a redone step counts on the own step that called the redo (round 33, D16).
   */
  rejections_by_step: Record<string, number>
  /**
   * The parts of the redo work (round 33, D16): by the own step that called the redo, a part per redone
   * step, with its hand-ins and rejections. Absent when the item redid no step.
   */
  redo_parts?: Record<string, RedoPartCounts[]>
  /** The token measures it has no value for, each with why (TOKENS_LEFT_OUT, issue #69). */
  left_out?: Record<string, string>
  /** Its judged measures are from before 0.37.0, from the last events only: not comparable with the others (round 41, D10). */
  judged_from_last_events?: true
  /** Its measures were judged with this many characters of each tool call; 0 for none (round 41, D13). Absent when not judged, or judged in the old way. */
  tool_chars?: number
}

/** A part of the redo work of an own step (round 33, D16): one redone step's hand-ins and rejections. */
export interface RedoPartCounts {
  step_guid: string
  hand_ins: number
  rejections: number
}

/** The part of a redone step under its own step, made when it is first counted. */
export function redoPartOf(parts: Record<string, RedoPartCounts[]>, forStep: string, stepGuid: string): RedoPartCounts {
  const list = (parts[forStep] ??= [])
  let part = list.find((candidate) => candidate.step_guid === stepGuid)
  if (!part) list.push((part = { step_guid: stepGuid, hand_ins: 0, rejections: 0 }))
  return part
}

/** Where a gate rejection recorded before verdicts named their step counts. */
export const STEP_NOT_RECORDED = 'step not recorded'

const zeroCounts = (): Record<EventCountedMeasure, number> => ({
  gate_rejections_per_item: 0,
  review_rounds_per_item: 0,
  minutes_per_item: 0,
  tool_calls_per_item: 0,
})

const judgedValues = (judgements: readonly MeasureJudgement[]) => Object.fromEntries(judgements.map((judgement) => [judgement.measure, judgement.occurrences.length]))

/** Whether a Drillmaster that judged friction apart, before workflows defined their measures, wrote it. */
export const writtenBeforeMeasuresWereJudged = (drillmasterVersion: string | undefined) => drillmasterVersion === undefined || compareVersions(drillmasterVersion, FIRST_VERSION_JUDGING_MEASURES) < 0

/** The records of tokens spent (issue #69): bookkeeping, which no reviewer reads as the item's work. */
export const isTokenRecord = (event: DrillmasterEvent) => event.type === 'tokens_used' || event.type === 'reviewer_used' || event.type === 'session_transcript'

/** A work item's own events, without the records of the tokens spent on it (issue #69). */
export const eventsOfWorkItem = (events: readonly DrillmasterEvent[], workItemId: string) => events.filter((event) => 'work_item_id' in event && event.work_item_id === workItemId && !isTokenRecord(event))

/** The events that judged a work item's measures, with a judgement (issue #66). marksOf and judgedMeasuresOf both read these. */
export const measureJudgementEventsOf = (events: readonly DrillmasterEvent[]) =>
  events.filter((event): event is Extract<DrillmasterEvent, { type: 'measures_judged' }> & { measured: MeasureJudgement[] } => event.type === 'measures_judged' && event.measured !== undefined)

/** How each work item's measures were judged, by work item id; none for one whose workflow had no measures. */
function howJudged(events: readonly DrillmasterEvent[]) {
  const byItemId = new Map<string, Pick<ItemMeasures, 'judged_from_last_events' | 'tool_chars'>>()
  for (const event of measureJudgementEventsOf(events)) {
    if (event.measured.length) byItemId.set(event.work_item_id, event.last_events ? { judged_from_last_events: true } : { tool_chars: event.tool_chars ?? 0 })
  }
  return byItemId
}

/** How a work item's measures were judged, as the tools show it. */
export const howJudgedOf = (item: ItemMeasures) => ({
  ...(item.judged_from_last_events ? { judged_from_last_events: true as const } : {}),
  ...(item.tool_chars === undefined ? {} : { tool_chars: item.tool_chars }),
})

const LAST_EVENTS_IN_WORDS = 'judged in the old way, from the last 200 events'

/** Why the averages of a judged measure can't be compared (round 41, D10 and D13); undefined when they can. Counted measures always can. */
export function whyNotComparable(measure: string, groups: readonly { items: readonly ItemMeasures[]; of?: string }[]): string | undefined {
  if (isCountedMeasure(measure)) return undefined
  const old = groups.flatMap(({ items, of }) => {
    const count = items.filter((item) => item.judged_from_last_events).length
    return count ? [`${count} of ${of ?? items.length}`] : []
  })
  const settings = new Set(groups.flatMap(({ items }) => items.flatMap((item) => item.tool_chars ?? [])))
  const reasons = [...(old.length ? [`${old.join(' and ')} ${LAST_EVENTS_IN_WORDS}`] : []), ...(settings.size > 1 ? ['judged with different tool call settings'] : [])]
  return reasons.length ? `${reasons.join('; ')}: not comparable` : undefined
}

/** What the last five and all items of a judged measure say of how they were judged; nothing when they compare. */
export function comparabilityOfTrend(items: readonly ItemMeasures[], measure: string): { not_comparable?: string } {
  const last = lastItemsWithMeasure(items, measure)
  const all = itemsWithMeasure(items, measure)
  const why = whyNotComparable(measure, all.length > last.length ? [{ items: last, of: `the last ${last.length}` }, { items: all, of: `all ${all.length}` }] : [{ items: all }])
  return why ? { not_comparable: why } : {}
}

export function judgedMeasuresOf(events: readonly DrillmasterEvent[]) {
  const judgementsByItemId = new Map<string, MeasureJudgement[]>()
  for (const event of measureJudgementEventsOf(events)) judgementsByItemId.set(event.work_item_id, event.measured)
  return judgementsByItemId
}

export function measureDeliveredItems(events: readonly DrillmasterEvent[]): ItemMeasures[] {
  const items = new Map<
    string,
    {
      issue: string
      named: Named
      workflowVersion: string
      startedAt: string
      deliveredAt?: string
      deliveredBy?: string
      counts: Record<EventCountedMeasure, number>
      startedBy?: string
      labels: Record<string, boolean>
      passedSteps: string[]
      rejectionsByRule: Record<string, number>
      rejectionsByStep: Record<string, number>
      redoParts: Record<string, RedoPartCounts[]>
    }
  >()
  const closings = firstClosingOf(events)
  for (const event of events) {
    if (event.type === 'work_item_started') {
      items.set(event.work_item_id, { issue: nameOf(namedOf(event)), named: namedOf(event), workflowVersion: toSemver(event.workflow_version), startedAt: event.at, startedBy: event.drillmaster_version, counts: zeroCounts(), labels: {}, passedSteps: [], rejectionsByRule: {}, rejectionsByStep: {}, redoParts: {} })
      continue
    }
    if (event.type === 'work_item_updated') {
      const updated = items.get(event.work_item_id)
      // An update to a version that is not newer changes nothing (round 33, D4).
      if (updated && compareVersions(toSemver(event.to_version), updated.workflowVersion) > 0) updated.workflowVersion = toSemver(event.to_version)
      continue
    }
    if (event.type === 'work_item_edited') {
      const edited = items.get(event.work_item_id)
      if (edited) {
        if (event.changes.key) edited.named.key = event.changes.key.to
        if (event.changes.title) edited.named.title = event.changes.title.to
        edited.issue = nameOf(edited.named)
      }
      continue
    }
    if (event.type === 'labels_reported') {
      const measured = items.get(event.work_item_id)
      if (measured) for (const label of event.labels) measured.labels[label.guid] = label.value
      continue
    }
    if (!('work_item_id' in event) || !event.work_item_id) continue
    const item = items.get(event.work_item_id)
    if (!item) continue
    if (item.deliveredAt) continue
    switch (event.type) {
      case 'work_trace':
        if (event.hook === 'PostToolUse' || event.hook === 'PostToolUseFailure') item.counts.tool_calls_per_item++
        break
      case 'gate_submitted':
        if (event.gate !== 'self') item.counts.review_rounds_per_item++
        // A redo hand-in is a part of the own step that called the redo (round 33, D16).
        if (event.redo && event.for_step && event.step_guid) redoPartOf(item.redoParts, event.for_step, event.step_guid).hand_ins++
        break
      case 'gate_verdict': {
        if (event.accepted && event.step_guid && !item.passedSteps.includes(event.step_guid)) item.passedSteps.push(event.step_guid)
        if (!event.accepted) item.counts.gate_rejections_per_item++
        // A rejection of a redone step counts on the own step that called the redo, as a part of it (D16).
        const redoOf = event.redo && event.for_step && event.step_guid ? { forStep: event.for_step, stepGuid: event.step_guid } : undefined
        const rejectedAt = redoOf?.forStep ?? event.step_guid ?? STEP_NOT_RECORDED
        if (!event.accepted) item.rejectionsByStep[rejectedAt] = (item.rejectionsByStep[rejectedAt] ?? 0) + 1
        if (!event.accepted && redoOf) redoPartOf(item.redoParts, redoOf.forStep, redoOf.stepGuid).rejections++
        // An Owner verdict names its step's rules, not failed ones: it counts by step only (D34).
        if (!event.accepted && event.rule && event.by !== 'owner') for (const rule of event.rule.split(', ')) item.rejectionsByRule[rule] = (item.rejectionsByRule[rule] ?? 0) + 1
        break
      }
      case 'work_item_delivered':
        // A delivery after the item was abandoned changes nothing (issue #44): the item counts in no measure.
        if (!deliveryCounts(closings, event)) break
        item.deliveredAt = event.at
        item.deliveredBy = event.drillmaster_version
        item.counts.minutes_per_item = Math.round(((Date.parse(event.at) - Date.parse(item.startedAt)) / 60000) * 10) / 10
        break
    }
  }
  const judgedByItemId = judgedMeasuresOf(events)
  const howJudgedByItemId = howJudged(events)
  // Apart from the counts above (issue #69): a token is booked by the reply's or the call's own time,
  // and Drillmaster's measures call comes after the delivery.
  const tokens = tokensByItem(events)
  return [...items.entries()]
    .filter(([, item]) => item.deliveredAt)
    .map(([workItemId, item]) => {
      const measured = tokenMeasuresOf(tokens.get(workItemId), item.startedBy)
      return {
      work_item_id: workItemId,
      issue: item.issue,
      workflow_version: item.workflowVersion,
      delivered_at: item.deliveredAt!,
      values: {
        ...judgedValues(judgedByItemId.get(workItemId) ?? []),
        ...item.counts,
        ...measured.values,
      },
      labels: item.labels,
      passed_step_guids: item.passedSteps,
      rejections_by_rule: item.rejectionsByRule,
      rejections_by_step: item.rejectionsByStep,
      ...(Object.keys(item.redoParts).length ? { redo_parts: item.redoParts } : {}),
      ...(Object.keys(measured.leftOut).length ? { left_out: measured.leftOut } : {}),
      ...howJudgedByItemId.get(workItemId),
    }
    })
    .sort((a, b) => a.delivered_at.localeCompare(b.delivered_at))
}

/**
 * A delivered item's token measures (issue #69): Agent's up to the delivery, Drillmaster's every
 * call on it. A measure it can't be told for is left out, with why; no reviewer call is a true 0.
 */
export function tokenMeasuresOf(tokens: ItemTokens | undefined, startedBy: string | undefined) {
  const values: Partial<Record<TokenMeasure, number>> = {}
  const leftOut: Partial<Record<TokenMeasure, string>> = {}
  if (!startedBy || compareVersions(startedBy, FIRST_VERSION_COUNTING_TOKENS) < 0) {
    for (const measure of TOKEN_MEASURES) leftOut[measure] = TOKENS_LEFT_OUT.before
    return { values, leftOut }
  }
  if (!tokens?.agentRead) {
    leftOut.agent_tokens_per_item = TOKENS_LEFT_OUT.unread
    leftOut.agent_cost_per_item = TOKENS_LEFT_OUT.unread
  } else {
    values.agent_tokens_per_item = Math.round(totalTokens(countsOf(tokens.agent)))
    const cost = costOf(tokens.agent)
    if (cost.unknownModels.length) leftOut.agent_cost_per_item = TOKENS_LEFT_OUT.unknownModel
    else values.agent_cost_per_item = roundCost(cost.cost)
  }
  if (tokens && tokens.drillmasterUnknownAttempts > 0) {
    leftOut.drillmaster_tokens_per_item = TOKENS_LEFT_OUT.unknownAttempts
    leftOut.drillmaster_cost_per_item = TOKENS_LEFT_OUT.unknownAttempts
  } else {
    const usage = tokens?.drillmaster ?? []
    values.drillmaster_tokens_per_item = Math.round(totalTokens(countsOf(usage)))
    const cost = costOf(usage)
    if (cost.unknownModels.length) leftOut.drillmaster_cost_per_item = TOKENS_LEFT_OUT.unknownModel
    else values.drillmaster_cost_per_item = roundCost(cost.cost)
  }
  return { values, leftOut }
}

const roundCost = (cost: number) => Math.round(cost * 1_000_000) / 1_000_000

/** Gate rejections by the rule they cite, over the items. */
export function rejectionsByRule(items: readonly ItemMeasures[]) {
  const counts: Record<string, number> = {}
  for (const item of items) for (const [rule, count] of Object.entries(item.rejections_by_rule)) counts[rule] = (counts[rule] ?? 0) + count
  return counts
}

/** The items with a value for the measure: every item for a counted measure, the judged ones for a judged one. */
export const itemsWithMeasure = (items: readonly ItemMeasures[], measure: string) => items.filter((item) => item.values[measure] !== undefined)

export function averageMeasure(items: readonly ItemMeasures[], measure: string): number | null {
  const values = itemsWithMeasure(items, measure).map((item) => item.values[measure]!)
  if (values.length === 0) return null
  const scale = 10 ** (MEASURE_DECIMALS[measure] ?? 2)
  return Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * scale) / scale
}

export const BASELINE_WINDOW = 5

export const lastItemsWithMeasure = (items: readonly ItemMeasures[], measure: string) => itemsWithMeasure(items, measure).slice(-BASELINE_WINDOW)

export const measureBaseline = (items: readonly ItemMeasures[], measure: string) => averageMeasure(lastItemsWithMeasure(items, measure), measure) ?? 0

/** The value of a label for a delivered item; undefined if not reported. */
export const labelOfItem = (item: Pick<ItemMeasures, 'labels'>, label: { guid: string }): boolean | undefined => item.labels[label.guid]

export function splitMeasureByLabel(items: readonly ItemMeasures[], measure: string, label: { guid: string }) {
  const itemsByOption = new Map<string, ItemMeasures[]>()
  for (const item of itemsWithMeasure(items, measure)) {
    const value = labelOfItem(item, label)
    const option = value === undefined ? 'not reported' : String(value)
    itemsByOption.set(option, [...(itemsByOption.get(option) ?? []), item])
  }
  return [...itemsByOption.entries()].map(([option, optionItems]) => ({ option, items: optionItems.length, mean: averageMeasure(optionItems, measure) }))
}
