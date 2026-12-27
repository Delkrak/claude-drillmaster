import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { DrillmasterEvent } from '../../src/core/events.js'
import { convertLog } from '../../src/core/deprecated/index.js'
import { workItemView } from '../../src/core/views.js'
import { workItemsListView } from '../../src/core/workItemPage.js'
import type { ItemLabelRecord, WorkItemTimelineEvent } from '../../viewer/src/types.js'
import {
  buildTimeline,
  estimateTokensFromChars,
  formatExactTokens,
  formatTokens,
  measureEventPayload,
} from '../../viewer/src/views/item/timeline.js'

const fixture = convertLog(JSON.parse(readFileSync(path.join(import.meta.dirname, 'fixtures', 'reviewed-run.json'), 'utf8')) as DrillmasterEvent[])
const idOf = (issue: string) => workItemsListView(fixture).items.find((item) => item.issue === issue)!.work_item_id

describe('work item timeline & approximate token usage', () => {
  it('approximates tokens at ~4 characters per token and formats them cleanly', () => {
    expect(estimateTokensFromChars(0)).toBe(0)
    expect(estimateTokensFromChars(1)).toBe(1)
    expect(estimateTokensFromChars(4)).toBe(1)
    expect(estimateTokensFromChars(5)).toBe(2)
    expect(estimateTokensFromChars(400)).toBe(100)

    expect(formatTokens(0)).toBe('0 tok')
    expect(formatTokens(42)).toBe('~42 tok')
    expect(formatTokens(1250)).toBe('~1.3k tok')
    expect(formatTokens(125_000)).toBe('~125k tok')
    expect(formatExactTokens(1250)).toBe('~1,250 tok')
  })

  it('excludes envelope metadata when measuring gathered payload tokens', () => {
    const bare = measureEventPayload({
      id: 'ev_1234567890abcdef',
      at: '2026-11-20T18:51:07.806Z',
      workflow_version: '1.0.0',
      drillmaster_version: '0.20.0',
      writer: 'w_25cba89c',
      work_item_id: 'wi_11bd3cdd',
      session_id: '09217f0c-6e31-47b4-bb19-d895646fd484',
      step_guid: '83a37ea2-b24c-57fa-bc7a-e89319d08ab6',
      tool_use_id: 'toolu_01Aos4pHbTf2wczxQjRwDsiJ',
      type: 'session_bound',
    })
    expect(bare.tokens).toBeLessThan(10)

    const rich = measureEventPayload({
      id: 'ev_2',
      at: '2026-11-20T18:51:08.000Z',
      type: 'work_reported',
      kind: 'assumption',
      text: 'x'.repeat(400),
    })
    expect(rich.tokens).toBeGreaterThanOrEqual(100)
  })

  it('says from what the measures were judged (round 41)', () => {
    const measured = [{ measure: 'policy friction', occurrences: [] }]
    const judgedFrom = (fields: object) => {
      const { entries } = buildTimeline([{ id: 'ev_1', at: '2026-12-01T10:00:00.000Z', type: 'measures_judged', measured, ...fields } as unknown as WorkItemTimelineEvent])
      const block = entries[0]!.blocks.find((candidate) => candidate.label === 'judged from')
      return block?.kind === 'kv' ? block.items.map((item) => `${item.key}: ${item.value}`) : undefined
    }
    expect(judgedFrom({ last_events: 200 })).toEqual(['judged: in the old way, from the last 200 events: not comparable'])
    expect(judgedFrom({ tool_chars: 0 })).toEqual(['tool calls: not shown to the judge'])
    expect(judgedFrom({ tool_chars: 200, texts_cut: 1 })).toEqual(['tool calls: the first 200 characters of each', 'texts cut: 1 too long for the judge, cut in the middle'])
  })

  it('builds a chronological timeline from recorded events with consistent token totals and categories', () => {
    const view = workItemView(fixture, idOf('#1'))!
    const summary = buildTimeline(view.timeline as unknown as WorkItemTimelineEvent[])

    expect(summary.entries.length).toBe(view.timeline.length)
    expect(summary.totalTokens).toBeGreaterThan(0)
    expect(summary.maxTokens).toBeGreaterThan(0)

    // Sorted chronologically and cumulative tokens strictly accumulate to totalTokens
    let prevAt = ''
    let running = 0
    for (const entry of summary.entries) {
      expect(entry.at >= prevAt).toBe(true)
      prevAt = entry.at
      running += entry.tokens
      expect(entry.cumulativeTokens).toBe(running)
      expect(entry.tokens).toBeGreaterThan(0)
      expect(entry.blocks.length).toBeGreaterThan(0)
    }
    expect(running).toBe(summary.totalTokens)

    // Category sums equal overall totals
    const catCount = Object.values(summary.byCategory).reduce((sum, c) => sum + c.count, 0)
    const catTokens = Object.values(summary.byCategory).reduce((sum, c) => sum + c.tokens, 0)
    expect(catCount).toBe(summary.entries.length)
    expect(catTokens).toBe(summary.totalTokens)

    // Classifies owner prompts under conversation and tool traces under traces
    expect(summary.byCategory.conversation.count).toBeGreaterThan(0)
    expect(summary.byCategory.traces.count).toBeGreaterThan(0)
    expect(summary.byCategory.reports.count).toBeGreaterThan(0)
    expect(summary.byCategory.lifecycle.count).toBeGreaterThan(0)
    expect(summary.byCategory.reviews.count).toBeGreaterThan(0)
  })

  it('respects the `at` cutoff and merges at-start label records chronologically without duplicating', () => {
    const events: WorkItemTimelineEvent[] = [
      { id: 'ev_1', at: '2026-12-01T10:00:05.000Z', type: 'work_item_started', issue: '#9', description: 'Fix bug' },
      { id: 'ev_2', at: '2026-12-01T10:01:00.000Z', type: 'work_reported', stage: 'build', step: 'build capture', kind: 'assumption', text: 'Assumed UTF-8' },
      { id: 'ev_3', at: '2026-12-01T10:05:00.000Z', type: 'work_item_delivered', summary: 'Done' },
    ]
    const startLabelRecords: ItemLabelRecord[] = [
      {
        type: 'labels_checked',
        at: '2026-12-01T10:00:01.000Z',
        at_start: true,
        step: null,
        labels: [{ name: 'bug', value: true }],
        accepted: true,
        why: '',
        error: null,
      },
      {
        type: 'labels_needed',
        at: '2026-12-01T10:02:00.000Z',
        at_start: false,
        step: 'build capture',
        labels: [{ name: 'ui' }],
        needed_by: { kind: 'step', name: 'check UI' },
      },
    ]

    const full = buildTimeline(events, {
      startLabelRecords,
    })
    expect(full.entries.map((e) => e.type)).toEqual(['labels_checked', 'work_item_started', 'work_reported', 'work_item_delivered'])
    expect(full.entries[2]!.stepRef).toBe('build capture')

    const cut = buildTimeline(events, { at: '2026-12-01T10:01:00.000Z', startLabelRecords })
    expect(cut.entries.map((e) => e.type)).toEqual(['labels_checked', 'work_item_started', 'work_reported'])
  })

  it('handles unknown event types gracefully with a fallback block', () => {
    const timeline = buildTimeline([{ id: 'ev_x', at: '2026-12-01T12:00:00.000Z', type: 'future_event', payload: 'hello world' }])
    expect(timeline.entries).toHaveLength(1)
    expect(timeline.entries[0]!.badge).toBe('future event')
    expect(timeline.entries[0]!.tokens).toBeGreaterThan(0)
    expect(timeline.entries[0]!.blocks[0]!.kind).toBe('code')
  })
})

describe('the timeline of a redo and an upgrade (round 33, D17, T13)', () => {
  const at = (second: number) => `2026-12-21T10:00:${String(second).padStart(2, '0')}.000Z`
  const events: WorkItemTimelineEvent[] = [
    { id: 'e1', at: at(1), type: 'work_item_update_told', work_item_id: 'wi_1', version: '26.0.0' },
    { id: 'e2', at: at(2), type: 'redo_queued', work_item_id: 'wi_1', steps: [{ stage: 'build', step: 'build "say what the PR changes"', name: 'say what the PR changes' }], gate: null, by: 'agent', why: 'Owner asked for a change' },
    { id: 'e3', at: at(3), type: 'gate_verdict', work_item_id: 'wi_1', stage: 'build', step: 'build "say what the PR changes"', accepted: false, by: 'drillmaster', why: 'Stale.', rule: 'pr described', next: { stage: 'review', step: 'review "Owner approves"' }, done: false, redo: true, redo_steps: [{ stage: 'build', step: 'build "run the tests"', name: 'run the tests' }] },
    { id: 'e4', at: at(4), type: 'work_item_updated', work_item_id: 'wi_1', from_version: '25.0.0', to_version: '26.0.0', kept: [], resumes_at: { stage: 'build', step: 'build "run the tests"' }, done: false, own_step_removed: true, withdrawn_gate: { event: 'e0', stage: 'review', step: 'review "Owner approves"', gate: 'drillmaster' } },
  ]
  const entries = buildTimeline(events).entries
  const of = (type: string) => entries.find((entry) => entry.type === type)!

  it('shows the upgrade notice, the redo with who asked and why, and a redo verdict that asks for another redo', () => {
    expect(of('work_item_update_told')).toMatchObject({ badge: 'upgrade notice', summary: 'Agent got the upgrade notice of workflow v26.0.0' })
    expect(of('redo_queued')).toMatchObject({ badge: 'redo', category: 'lifecycle', summary: 'Redo of step build "say what the PR changes": Owner asked for a change' })
    expect(of('redo_queued').blocks[0]).toMatchObject({ kind: 'kv', items: expect.arrayContaining([{ key: 'steps', value: 'build "say what the PR changes"' }, { key: 'asked by', value: 'Agent' }]) })
    const verdict = of('gate_verdict')
    expect(verdict.badge).toBe('sent back · redo · drillmaster')
    expect(verdict.blocks[0]).toMatchObject({ items: expect.arrayContaining([{ key: 'asks to redo', value: 'build "run the tests"', tone: 'sand' }]) })
  })

  it('shows an upgrade that removed the own step, with the withdrawn hand-in', () => {
    const upgrade = of('work_item_updated')
    expect(upgrade).toMatchObject({ badge: 'upgraded', tone: 'sand', summary: 'Moved to workflow v26.0.0 from v25.0.0, at step build "run the tests"; the waiting hand-in was withdrawn' })
    expect(upgrade.blocks[0]).toMatchObject({ items: expect.arrayContaining([{ key: 'withdrawn', value: 'the hand-in of step review "Owner approves" (not rejected)' }]) })
  })
})
