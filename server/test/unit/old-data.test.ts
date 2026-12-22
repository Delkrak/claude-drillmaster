import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { Drillmaster } from '../../src/app.js'
import { folderKey } from '../../src/adapters/projects.js'
import { MemoryStore } from '../../src/adapters/stores.js'
import { CONVERSIONS, convertLog, LogConverter, type Conversion } from '../../src/core/deprecated/index.js'
import { migrateWorkflow } from '../../src/core/deprecated/workflow.js'
import type { DrillmasterEvent } from '../../src/core/events.js'
import { queryLog } from '../../src/core/logQuery.js'
import { buildMeasuresPrompt } from '../../src/core/retro.js'
import { foldState, replay } from '../../src/core/state.js'
import { workItemView } from '../../src/core/views.js'
import { workflowOfWorkItem } from '../../src/core/work.js'
import type { WorkflowDocument } from '../../src/core/workflow.js'
import { workingSecondsOf } from '../../src/core/workingTime.js'
import { ProjectLog } from '../../src/projectLog.js'
import { VERSION } from '../../src/version.js'
import { OLD_LOGS, resultsOf } from '../fixtures/oldLogs.js'
import { WORKFLOW_030 } from '../fixtures/workflow030.js'
import { testPorts } from '../helpers.js'

// Round 34: what an older Drillmaster wrote is converted as it enters memory, in one place, or it
// becomes deprecated: it then changes nothing, and stays findable.

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value))
const OLD_RESULTS = JSON.parse(readFileSync(new URL('../fixtures/oldLogResults.json', import.meta.url), 'utf8')) as Record<keyof typeof OLD_LOGS, any>
/**
 * A workflow of 0.31.0 as 0.30.0 kept it, to compare with its results: a rule's name is the number
 * it had, a step's rules are the ones its last line lists, and no stage of the migration (round 35).
 */
function asBefore031(value: any): any {
  if (Array.isArray(value)) return value.map(asBefore031)
  if (!value || typeof value !== 'object') return value
  if (!value.stages || !value.policies) return Object.fromEntries(Object.entries(value).map(([key, each]) => [key, asBefore031(each)]))
  const refs = new Map<string, string>(value.policies.flatMap((policy: any) => policy.rules.map((rule: any) => [rule.guid, `${policy.name} ${rule.name}`])))
  return {
    ...value,
    policies: value.policies.map((policy: any) => ({ ...policy, rules: policy.rules.map(({ name, ...rule }: any) => ({ ...rule, id: name })) })),
    stages: value.stages
      .filter((stage: any) => stage.name !== 'migration (please delete)')
      .map((stage: any) => ({
        ...stage,
        steps: stage.steps.map((step: any) => {
          const [instruction, list = ''] = step.instruction.split('\n\nPolicies to follow: ')
          return { ...step, instruction, rules: [...list.matchAll(/\{\{([^}]+)\}\}/g)].map((match: any) => refs.get(match[1])) }
        }),
      })),
  }
}
const LOG_NAMES = Object.keys(OLD_LOGS) as (keyof typeof OLD_LOGS)[]

const V1 = migrateWorkflow(clone(WORKFLOW_030))
const at = (n: number) => `2026-10-01T10:${String(n).padStart(2, '0')}:00.000Z`
/** An event of an older release; 0.28.2 unless it says otherwise. */
const old = (id: string, n: number, fields: Record<string, unknown>) => ({ id, at: at(n), workflow_version: '3.0.0', drillmaster_version: '0.28.2', ...fields }) as unknown as DrillmasterEvent
const init = (fields: Record<string, unknown> = {}) => old('init', 0, { type: 'project_initialized', dir: '/p', workflow: V1, ...fields })
const started = old('start', 1, { type: 'work_item_started', work_item_id: 'wi_1', issue: '#1', key: '#1', title: 't', description: 'd', token_hash: 'secret-hash', stage: 1, step: 1 })
const byId = (events: readonly DrillmasterEvent[], id: string) => events.find((event) => event.id === id)!

describe('the logs older Drillmasters wrote (T1)', () => {
  for (const name of LOG_NAMES) {
    it(`${name}: the same versions, items, times, measures and work still to do as 0.29.0 gave`, () => {
      const events = convertLog(OLD_LOGS[name]())
      const now = asBefore031(clone(resultsOf(events, foldState(events))))
      const then = OLD_RESULTS[name]
      // What inputs of before labels said is gone from the items (D4).
      if (name === 'reviewedRun') for (const item of [...now.items, ...then.items]) delete item.labels
      expect(now).toEqual(then)
    })

    it(`${name}: the same state added one by one, loaded, and imported out of order`, async () => {
      const written = OLD_LOGS[name]()
      const full = replay(convertLog(written))
      const appended = new ProjectLog(new MemoryStore(), 'p', true)
      for (const event of written) await appended.append(event)
      expect((await appended.snapshot()).state).toStrictEqual(full)
      const imported = new ProjectLog(new MemoryStore(), 'p', true)
      const half = Math.floor(written.length / 2)
      for (const event of written.slice(0, half)) await imported.append(event)
      // Events of one moment keep their order: nothing else orders them on one machine.
      await imported.importEvents([...written.slice(half)].sort((a, b) => b.at.localeCompare(a.at)))
      expect((await imported.snapshot()).state).toStrictEqual(full)
    })

    it(`${name}: every deprecated event is found by its work item, and by a word of its text (T9)`, () => {
      const events = convertLog(OLD_LOGS[name]())
      const log = { events, state: foldState(events), toolNames: [] }
      const deprecated = events.filter((event) => event.type === 'deprecated')
      const find = (query: Record<string, unknown>) => {
        const records: { id: string }[] = []
        let next: string | undefined
        do {
          const page = queryLog(log, { kinds: ['deprecated'], limit: 200, ...query, ...(next ? { next } : {}) } as never) as { records: { id: string }[]; next?: string }
          records.push(...page.records)
          next = page.next
        } while (next)
        return records.map((record) => record.id)
      }
      expect(find({}).sort()).toEqual(deprecated.map((event) => event.id).sort())
      for (const event of deprecated) {
        if (event.type !== 'deprecated') continue
        if (event.about.work_item_id) expect(find({ items: [event.about.work_item_id] })).toContain(event.id)
        expect(find({ text: event.was })).toContain(event.id)
      }
    })
  }

  it('deprecates only types that are gone', () => {
    const was = LOG_NAMES.flatMap((name) => convertLog(OLD_LOGS[name]())).flatMap((event) => (event.type === 'deprecated' ? [event.was] : []))
    expect(new Set(was)).toEqual(new Set(['input_set', 'plan_decided', 'retrospective_planned', 'owner_decided', 'complaints_grouped', 'owner_inputs_judged', 'friction_placed', 'change_staged', 'stage_handed_in', 'stage_decided', 'stage_noted'].filter((type) => was.includes(type))))
    expect(was.length).toBeGreaterThan(0)
  })

  it('is loaded without a change to a stored event, and stores no deprecated event', async () => {
    const ports = testPorts()
    const dir = '/projects/full-log'
    const recorded = OLD_LOGS.recordedFullLog()
    for (const event of recorded) await ports.store.append(folderKey(dir), clone(event))
    const app = new Drillmaster(ports)
    await app.hook(dir, 'SessionStart', { session_id: 'new', source: 'startup' })
    const stored = await ports.store.read(folderKey(dir))
    const written = stored.filter((event) => event.drillmaster_version === VERSION)
    expect(written.length).toBeGreaterThan(0)
    expect(written.filter((event) => event.type === 'work_item_updated')).toEqual([])
    expect(stored.filter((event) => !written.includes(event))).toEqual(expect.arrayContaining(recorded))
    expect(stored.some((event) => event.type === 'deprecated')).toBe(false)
  })
})

describe('an open item from before 0.29.0 (T1)', () => {
  const [G11, G12] = V1.stages[0]!.steps.map((step) => step.guid)
  const G21 = V1.stages[1]!.steps[0]!.guid
  const verdict = (id: string, n: number, step: [number, number, string], fields: Record<string, unknown>) =>
    old(id, n, { type: 'gate_verdict', work_item_id: 'wi_1', stage: step[0], step: step[1], step_guid: step[2], rule: null, why: 'w', done: false, accepted: true, by: 'agent', ...fields })
  const V2 = { ...V1, version: '3.1.0', stages: V1.stages.map((stage) => (stage.n === 1 ? { ...stage, steps: stage.steps.map((step) => (step.n === 1 ? { ...step, instruction: 'Run npm test twice.' } : step)) } : stage)) }

  it('waits at its gate for the one it was handed in for, and goes on', () => {
    const waiting = [init(), started, verdict('v11', 2, [1, 1, G11!], { next: { stage: 1, step: 2 } }), old('sub', 3, { type: 'gate_submitted', work_item_id: 'wi_1', stage: 1, step: 2, step_guid: G12, gate: 'drillmaster', self_check: [], text: 'x' })]
    const item = foldState(convertLog(waiting)).workItems.wi_1!
    expect(item).toMatchObject({ stage: 1, step: 2, pending_gate: { gate: 'drillmaster' } })
    const judged = foldState(convertLog([...waiting, verdict('v12', 4, [1, 2, G12!], { by: 'drillmaster', next: { stage: 2, step: 1 }, drillmaster_version: VERSION })])).workItems.wi_1!
    expect(judged).toMatchObject({ stage: 2, step: 1, pending_gate: null })
  })

  it('that an old update moved has a step in its version, and goes on from it', () => {
    const moved = [
      init(),
      started,
      verdict('v11', 2, [1, 1, G11!], { next: { stage: 1, step: 2 } }),
      verdict('v12', 3, [1, 2, G12!], { next: { stage: 2, step: 1 } }),
      old('wc', 4, { type: 'workflow_changed', workflow: V2, reason: 'r', staged: { hand_in: 1, retro_ids: [], changes: [{ change: 'c', purpose: 'p', open_items: 'redo' }] }, go_through: [] }),
      old('upd', 5, { type: 'work_item_updated', work_item_id: 'wi_1', from_version: '3.0.0', to_version: '3.1.0', resumes_at: { stage: 1, step: 1, step_guid: G11 }, kept: [G12, G21], done: false }),
    ]
    const state = foldState(convertLog(moved))
    const item = state.workItems.wi_1!
    expect(item.workflow_version).toBe('3.1.0')
    expect(state.ignoredItemEvents).toEqual([])
    expect(workflowOfWorkItem(state, item).stages[item.stage! - 1]!.steps[item.step! - 1]).toBeDefined()
  })
})

/** Two releases that change data, after 0.29.0: a rename in the first, and a removal in the second. */
const seenByFirst: (string | undefined)[] = []
const FIRST: Conversion = {
  release: '0.40.0',
  workflow: (document, _previous, report) => {
    const workflow = document as ReturnType<typeof migrateWorkflow> & { broken?: boolean }
    if (workflow.broken) report('stage 9 is left out')
    return { ...workflow, labels: workflow.labels.map((label) => ({ ...label, name: `${label.name}-now` })) }
  },
  event: (event, versions) => {
    if (event.type === 'work_reported' && event.text === 'throws') throw new Error('bad data')
    if (event.type !== 'labels_reported') return event
    const name = (version: ReturnType<typeof versions.after>, guid: string) => version?.labels.find((label) => label.guid === guid)?.name
    seenByFirst.push(name(versions.before(event.workflow_version), event.labels[0]!.guid))
    return { ...event, labels: event.labels.map((label) => ({ ...label, name: name(versions.after(event.workflow_version), label.guid) ?? label.name })) }
  },
}
const SECOND: Conversion = {
  release: '0.41.0',
  event: (event) => (event.type === 'owner_commented' ? undefined : event.type === 'labels_reported' ? { ...event, labels: event.labels.map((label) => ({ ...label, name: `${label.name}!` })) } : event),
}
const TWO = [...CONVERSIONS, FIRST, SECOND]

describe('the three results of a conversion (T3)', () => {
  const withLabel = { ...V1, labels: [{ guid: 'g-ui', name: 'ui', description: 'It changes a screen.' }] }
  const labels = (id: string, n: number, version: string) => old(id, n, { type: 'labels_reported', work_item_id: 'wi_1', stage: 1, step: 1, labels: [{ guid: 'g-ui', name: 'ui', value: true }], drillmaster_version: version })
  const report = (id: string, n: number, text: string) => old(id, n, { type: 'work_reported', work_item_id: 'wi_1', stage: 1, step: 1, kind: 'decision', text })
  const written = [
    init({ workflow: withLabel }),
    started,
    labels('l1', 2, '0.28.2'),
    labels('l2', 3, '0.40.0'),
    labels('l3', 4, '0.41.0'),
    report('stays', 5, 'fine'),
    report('fails', 6, 'throws'),
    old('gone', 7, { type: 'owner_commented', work_item_id: 'wi_1', question: 'q', comment: 'keep the export small', prompt: 'p' }),
    old('unknown', 8, { type: 'never_heard_of', work_item_id: 'wi_1', session_id: 's1', why: 'x' }),
  ]

  it('stays, is converted by each release after the one that wrote it, or becomes deprecated', () => {
    const events = new LogConverter(TWO).all(written)
    expect(byId(events, 'stays')).toBe(byId(written, 'stays'))
    const name = (id: string) => (byId(events, id) as { labels: { name: string }[] }).labels[0]!.name
    expect([name('l1'), name('l2'), name('l3')]).toEqual(['ui-now!', 'ui!', 'ui'])
    expect(seenByFirst).toContain('ui')
    for (const id of ['fails', 'gone', 'unknown']) expect(byId(events, id), id).toMatchObject({ id, type: 'deprecated', was: byId(written, id).type, about: { work_item_id: 'wi_1' }, written: byId(written, id) })
    expect(foldState(events).workItems.wi_1).toMatchObject({ stage: 1, step: 1 })
  })

  it('converts data that is in the new form already to itself', () => {
    for (const name of LOG_NAMES) {
      const once = convertLog(OLD_LOGS[name]())
        .filter((event) => event.type !== 'deprecated')
        .map((event) => ({ ...event, drillmaster_version: VERSION }))
      expect(clone(convertLog(clone(once)))).toEqual(clone(once))
    }
  })

  it('converts the events of a workflow version again when that version arrives late', async () => {
    const late = written.slice(1, 3)
    const log = new ProjectLog(new MemoryStore(), 'p', true, undefined, TWO)
    for (const event of late) await log.append(event)
    const name = async () => (byId(await log.events(), 'l1') as { labels: { name: string }[] }).labels[0]!.name
    expect(await name()).toBe('ui!')
    await log.importEvents([written[0]!])
    expect(await name()).toBe('ui-now!')
    expect((await log.writtenSnapshot()).events.map(clone)).toEqual(clone(written.slice(0, 3)))
  })

  it('leaves out a part of a workflow it cannot convert, and says so', () => {
    const converter = new LogConverter()
    const events = converter.all([init({ workflow: { ...WORKFLOW_030, policies: [...WORKFLOW_030.policies, null] } }), started])
    expect(foldState(events).workflow!.policies).toHaveLength(WORKFLOW_030.policies.length)
    expect(converter.problems).toEqual([expect.stringMatching(/^workflow 3\.0\.0: policy \d+ could not be converted/)])
    const named = new LogConverter(TWO)
    named.all([init({ workflow: { ...withLabel, broken: true } })])
    expect(named.problems).toEqual(['workflow 3.0.0: stage 9 is left out'])
  })
})

describe('an old workflow document with a malformed part (T3)', () => {
  const withOld = (fields: Record<string, unknown>, version = '3.0.0') => ({ ...V1, labels: undefined, inputs: [{ name: 'kind', description: 'k', options: [{ value: 'bug', description: 'a bug' }, { value: 'feature', description: 'new' }], instruction: 'i' }], stages: V1.stages.map((stage) => ({ ...stage, if: "kind == 'bug'" })), ...fields, version })
  it.each([
    ['an experiment that is nothing', { experiments: [null] }],
    ['experiments that are no list', { experiments: {} }],
    ['a measure with no name', { measures: [{ short: 'X' }] }],
    ['measures of the objective as text', { objective: { ...V1.objective, measures: 'speed' } }],
  ])('converts the rest of it, and the next version too: %s', (_name, fields) => {
    const converter = new LogConverter()
    const next = old('changed', 1, { type: 'workflow_changed', reason: 'r', level: 'patch', workflow: withOld({}, '3.0.1') })
    const converted = converter.all([init({ workflow: withOld(fields) }), next])
    expect(converter.problems.filter((problem) => problem.includes('used as it was written'))).toEqual([])
    expect(converter.problems.length).toBeGreaterThan(0)
    expect(converted).toHaveLength(2)
    for (const event of converted) {
      const version = (event as DrillmasterEvent & { workflow: WorkflowDocument }).workflow
      const names = version.labels.map((label) => label.name)
      expect(names).toEqual(expect.arrayContaining(['bug', 'feature']))
      expect(version.stages[0]!.if).toBe('bug')
    }
  })
})

describe('what 0.29.0 changed, from each older form', () => {
  const converted = (fields: Record<string, unknown>) => convertLog([init(), old('x', 2, fields)])[1]!

  it('reads a post mortem written as text, or on metrics, as lists', () => {
    expect(converted({ type: 'post_mortem_written', work_item_id: 'wi_1', author: 'agent', keep: 'the tests', change: '', free_text: 'more time', drillmaster_version: '0.3.0' })).toMatchObject({
      keep: [{ refs: [], text: 'the tests' }],
      change: [{ refs: [], text: 'more time' }],
    })
    expect(converted({ type: 'post_mortem_written', work_item_id: 'wi_1', author: 'agent', keep: [{ refs: [{ ref: 'metric size' }], text: 'k' }], change: [], experiment_reflections: [] })).not.toHaveProperty('experiment_reflections')
  })

  it("reads Drillmaster's own post mortem as the judgement it held, also when it held none", () => {
    const pm = { type: 'post_mortem_written', work_item_id: 'wi_1', author: 'drillmaster', keep: [], change: [] }
    expect(converted({ ...pm, measured: [{ measure: 'a', occurrences: [] }] })).toMatchObject({ type: 'measures_judged', work_item_id: 'wi_1', measured: [{ measure: 'a', occurrences: [] }] })
    expect(converted(pm)).toMatchObject({ type: 'measures_judged', measured: [] })
  })

  it('deprecates each staged change: it named its parts by numbers (round 35, D20)', () => {
    const staged = { type: 'change_staged', base: null, edit: 'add', change: 'c', purpose: 'p', on_version: '3.0.0' }
    for (const ops of [[{ op: 'remove_input', input: 'kind' }], [{ op: 'change_step', step: '1.1', if: "kind == 'bug'" }], [{ op: 'change_step', step: '1.1', instruction: 'x' }], []])
      expect(converted({ ...staged, ops, drillmaster_version: '0.30.0' }).type).toBe('deprecated')
  })
})

describe('a staged change that is dropped at an upgrade (T10)', () => {
  const op = { op: 'change_step', step: 'build "run the tests"', instruction: 'x' }
  const staged = (id: string, n: number, base: string | null, fields: Record<string, unknown> = {}) => old(id, n, { type: 'change_staged', base, edit: 'add', change: `change ${id}`, purpose: 'p', ops: [op], on_version: '3.0.0', ...fields })
  const handedIn = old('h1', 4, { type: 'stage_handed_in', base: 's2', hand_in: 3, review: 'fine', version: '3.0.1' })
  const log = [init(), staged('s1', 2, null), staged('s2', 3, 's1'), handedIn]

  it('stages nothing, says so, counts the hand-in, and starts Owner\'s words again', () => {
    const state = foldState(convertLog(log))
    expect(state).toMatchObject({ staged: null, stageAsk: null, latestStagingEvent: 'h1', handIns: 3, stagingWordsSince: 'h1', stagingWordsUsed: {}, stagedLost: { event: 's2' } })
    expect(state.ignoredStaging).toEqual([])
  })

  it('drops the staged change when one event of its chain has no form, and stages the next on top of it', () => {
    const broken = [init(), staged('s1', 2, null), staged('s2', 3, 's1', { ops: [{ op: 'remove_input', input: 'x' }] })]
    expect(foldState(convertLog(broken))).toMatchObject({ staged: null, latestStagingEvent: 's2', stagedLost: { event: 's2' } })
    const s3 = staged('s3', 4, 's2', { drillmaster_version: VERSION })
    const again = foldState(convertLog([...broken, s3]))
    expect(again.staged!.changes.map((change) => change.change)).toEqual(['change s3'])
    expect(foldState(convertLog([...broken, s3, old('drop', 5, { type: 'stage_dropped', base: 's3', why: 'w' })])).stagedLost).toBeNull()
  })

  const gone = (id: string, n: number, base: string | null) => staged(id, n, base, { ops: [{ op: 'remove_input', input: 'x' }] })
  const approved = old('yes', 5, { type: 'stage_decided', base: 'h1', hand_in: 3, approved: true, quote: 'yes' })

  it('drops all that was built on a part with no form: no yes to the whole approves the rest', () => {
    const spanning = [init(), gone('s1', 2, null), staged('s2', 3, 's1', { drillmaster_version: '0.29.0' }), handedIn, approved]
    expect(foldState(convertLog(spanning))).toMatchObject({ staged: null, handIns: 3, latestStagingEvent: 'yes', stagedLost: { event: 's2' } })
  })

  it('keeps what was staged after Owner dropped such a change', () => {
    const drop = old('drop', 6, { type: 'stage_dropped', base: 'yes', why: 'w' })
    const events = [init(), gone('s1', 2, null), staged('s2', 3, 's1'), handedIn, approved, drop, staged('s3', 7, 'drop', { drillmaster_version: VERSION }), old('h2', 8, { drillmaster_version: VERSION, type: 'stage_handed_in', base: 's3', hand_in: 4, review: 'fine', version: '3.0.1' })]
    const state = foldState(convertLog(events))
    expect(state.staged!.changes.map((change) => change.change)).toEqual(['change s3'])
    expect(state).toMatchObject({ staged: { hand_in: { n: 4 } }, handIns: 4, latestStagingEvent: 'h2', stagedLost: null })
  })

  it('drops it too when the part with no form arrives last', async () => {
    const source = { writer: 'w_a', read: async () => ({ events: [], waitingFor: [], ownWaitingFor: [] }) }
    const late = new ProjectLog(new MemoryStore(), 'p', true, source)
    const keyed = (event: DrillmasterEvent, line: number) => ({ event, key: { writer: 'w_b', path: 'staged/w_b.jsonl', line } })
    await late.importEvents([init(), staged('s2', 3, 's1'), handedIn].map(keyed))
    await late.importEvents([keyed(gone('s1', 2, null), 9)])
    expect((await late.snapshot()).state).toMatchObject({ staged: null, handIns: 3, latestStagingEvent: 'h1' })
  })

  it('changes nothing by a late one made on an older staging event', () => {
    const late = old('late', 5, { type: 'change_staged', base: 's1', edit: 'add', change: 'late', purpose: 'p', ops: [{ op: 'remove_input', input: 'x' }], on_version: '3.0.0' })
    const before = foldState(convertLog(log))
    const { eventCount: _now, ...after } = foldState(convertLog([...log, late]))
    const { eventCount: _then, ...expected } = before
    expect(after).toEqual(expected)
  })
})

describe('a deprecated event is not shown (T11)', () => {
  const log = convertLog([init(), started, old('dep', 20, { type: 'input_set', work_item_id: 'wi_1', session_id: 's1', name: 'audience', value: 'internal', token_hash: 'secret-hash', writer: 'w_secret' })])
  const state = foldState(log)

  it('in the timeline, the measures prompt or the working time', () => {
    expect(workItemView(log, 'wi_1')!.timeline.map((event) => event.id)).not.toContain('dep')
    expect(buildMeasuresPrompt(state.workItems.wi_1!, state.workflow!, log)).not.toContain('audience')
    expect(workingSecondsOf(log, 'wi_1', state)).toBe(0)
  })

  it('and its record holds no token hash and no writer', () => {
    const answer = queryLog({ events: log, state, toolNames: [] }, { kinds: ['deprecated'] } as never) as { records: Record<string, unknown>[] }
    expect(answer.records).toMatchObject([{ id: 'dep', kind: 'deprecated', was: 'input_set', written: { name: 'audience', value: 'internal' } }])
    expect(JSON.stringify(answer)).not.toMatch(/secret/)
    // Left out unless it is asked for.
    expect(JSON.stringify(queryLog({ events: log, state, toolNames: [] }, {} as never))).not.toContain('audience')
  })
})

describe('only the deprecated folder reads the old forms', () => {
  const REMOVED = /owner_gates_for_drillmaster|owner_approved_step_guids|last_update|OWNER_APPROVED_ONCE|ownerApprovedOnceLines|go_through|goThrough|went_through|updateOnReaching|openItemsAnswer|goThroughSteps|levelBetween|backToThisOrEarlierStep|back_to|late_measures_judged|metric_recorded|legacy[A-Z]/
  const filesUnder = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const full = path.join(dir, name)
      return statSync(full).isDirectory() ? filesUnder(full) : /\.tsx?$/.test(name) ? [full] : []
    })
  const root = path.resolve(import.meta.dirname, '../..')
  const folder = path.join(root, 'src', 'core', 'deprecated')
  const linesWith = (pattern: RegExp, allowed: string[] = []) =>
    [...filesUnder(path.join(root, 'src')), ...filesUnder(path.join(root, 'viewer', 'src'))]
      .filter((file) => !file.startsWith(folder) && !allowed.includes(path.basename(file)))
      .flatMap((file) => readFileSync(file, 'utf8').split(/\r?\n/).flatMap((line, index) => (pattern.test(line) ? [`${path.relative(root, file)}:${index + 1}: ${line.trim()}`] : [])))

  it('finds no use of a removed name outside it', () => {
    // The files of old events keep their place by their old types.
    expect(linesWith(REMOVED, ['repositoryLayout.ts'])).toEqual([])
  })

  it('has a README that gives the rule for the next plans', () => {
    expect(readFileSync(path.join(folder, 'README.md'), 'utf8')).toMatch(/The upgrade transition handles old data and old plugins/)
  })
})
