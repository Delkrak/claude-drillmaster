import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { DrillmasterEvent } from '../../src/core/events.js'
import { convertLog } from '../../src/core/deprecated/index.js'
import { workItemPageView, workItemsListView } from '../../src/core/workItemPage.js'

// The labels the work item page shows (issue #39), on the recorded run: an old-format history, whose
// workflow's inputs read as labels, and whose work items lost what they set them to (round 34, D4).
const fixture = convertLog(JSON.parse(readFileSync(path.join(import.meta.dirname, 'fixtures', 'reviewed-run.json'), 'utf8')) as DrillmasterEvent[])
const idOf = (issue: string) => workItemsListView(fixture).items.find((item) => item.issue === issue)!.work_item_id

describe('the labels of a work item', () => {
  it('are every label of its workflow, with what it reported', () => {
    const id = idOf('#4')
    const workflow = fixture.find((event) => event.type === 'workflow_changed')!.workflow
    const reported = workflow.labels.map((label) => ({ guid: label.guid, name: label.name, value: label.name === 'bug' }))
    const at = fixture.findLast((event) => 'work_item_id' in event && event.work_item_id === id)!.at
    const report = { id: 'ev_labels', at, type: 'labels_reported', work_item_id: id, stage: null, step: null, labels: reported } as unknown as DrillmasterEvent
    expect(workItemPageView([...fixture, report], id)!.labels).toEqual([
      { name: 'bug', description: expect.stringContaining('existing behaviour is wrong'), value: true },
      { name: 'feature', description: expect.any(String), value: false },
      { name: 'user_visible', description: expect.any(String), value: false },
    ])
  })

  it('are not reported before it reports them', () => {
    const started = fixture.find((event) => event.type === 'work_item_started' && event.work_item_id === idOf('#4'))!
    expect(workItemPageView(fixture, idOf('#4'), started.at)!.labels.map((label) => [label.name, label.value])).toEqual([
      ['bug', null],
      ['feature', null],
      ['user_visible', null],
    ])
  })
})
