import { describe, expect, it } from 'vitest'
import { Drillmaster, type DrillmasterOptions } from '../../src/app.js'
import type { MeasuresJudged } from '../../src/core/events.js'
import { workflowZero } from '../../src/core/workflow.js'
import { EMPTY_POST_MORTEM, OBJECTIVE, seedWorkflow, testPorts, WORKFLOW_3 } from '../helpers.js'

// One call for each stage where Owner spoke, however long the work item is (round 41, issue #118).

const DIR = '/projects/by-stage'
const FRICTION = { name: 'policy friction', short: 'PF', color: 'orange' as const, definition: 'Owner caught what a rule should have caught.', show: true }
const workflow = {
  ...WORKFLOW_3,
  objective: { ...WORKFLOW_3.objective, measures: ['policy friction'] },
  measures: [FRICTION],
  stages: ['build', 'polish', 'review'].map((name, index) => ({ ...WORKFLOW_3.stages[0]!, guid: `0000000${index}-0000-4000-8000-000000000000`, n: index + 1, name, steps: [{ ...WORKFLOW_3.stages[0]!.steps[0]!, guid: `1000000${index}-0000-4000-8000-000000000000`, name: `do the ${name}`, instruction: 'Do it.' }] })),
}
const SAID = ['you forgot the tests', 'the colours are wrong', 'the pull request says nothing']

/** A work item with some tool calls in each of three stages, where Owner spoke once at the start of each. */
async function longItem(options: DrillmasterOptions = {}, said: readonly (string | undefined)[] = SAID, callsPerStage = 3) {
  const ports = testPorts()
  await seedWorkflow(ports, DIR, workflow)
  const app = new Drillmaster(ports, options)
  const hook = (name: string, payload: Record<string, unknown>) => app.hook(DIR, name, { session_id: 's1', ...payload })
  const started = await app.callTool(DIR, 'work_item_start', { key: '#1', title: 'the work item under test', description: 'd' })
  const { agent_token: token } = started.structuredContent as { agent_token: string }
  await hook('PostToolUse', { tool_name: 'mcp__plugin_drillmaster_drillmaster__work_item_start', tool_response: started.content })
  for (const [index, stage] of workflow.stages.entries()) {
    if (said[index]) {
      await hook('Stop', { last_assistant_message: `stage ${stage.name} is done` })
      await hook('UserPromptSubmit', { prompt: said[index] })
    }
    for (let call = 0; call < callsPerStage; call++) await hook('PostToolUse', { tool_name: 'Edit', tool_input: { file_path: `src/${stage.name}-${call}.ts` }, tool_response: {} })
    const passed = await app.callTool(DIR, 'work_item_gate', { token, step: `${stage.name} "do the ${stage.name}"`, text: 'done' })
    expect(passed.isError ? passed.content : undefined).toBeUndefined()
  }
  const judge = async () => {
    await app.callTool(DIR, 'work_item_deliver', { token, post_mortem: EMPTY_POST_MORTEM })
    await app.idle()
  }
  const idOf = async (prompt: string) => (await app.events(DIR)).find((event) => event.type === 'work_trace' && event.prompt === prompt)!.id
  const prompts = () => ports.reviewer.requests.filter((request) => request.kind === 'measures').map((request) => request.prompt)
  const judgements = async () => (await app.events(DIR)).filter((event): event is MeasuresJudged => event.type === 'measures_judged')
  return { app, ports, judge, idOf, prompts, judgements }
}
const found = (event: string, step: string | null, why: string) => ({ measured: [{ measure: 'policy friction', occurrences: [{ step, events: [event], why }] }] })

describe('a long work item is judged stage by stage (T3)', () => {
  it('shows every word of Owner, the first ones too, and counts what each stage has', async () => {
    const { ports, judge, idOf, prompts, judgements } = await longItem({}, SAID, 200)
    const ids = await Promise.all(SAID.map(idOf))
    ports.reviewer.enqueue('measures', found(ids[0]!, 'build "do the build"', 'no tests'), found(ids[1]!, null, 'wrong colours'), found(ids[0]!, null, 'an event of another call'))
    await judge()
    expect(prompts()).toHaveLength(3)
    for (const [index, prompt] of prompts().entries()) {
      expect(prompt).toContain(`stage "${workflow.stages[index]!.name}"`)
      expect(SAID.filter((said) => prompt.includes(`Owner: "${said}"`))).toEqual([SAID[index]])
      expect(prompt).toContain(`Agent, just before: "stage ${workflow.stages[index]!.name} is done"`)
      expect(prompt).not.toContain('.ts')
    }
    expect(prompts()[0]).not.toContain('Already counted')
    expect(prompts()[2]).toContain('- "policy friction", step build "do the build", ')
    expect(prompts()[2]).toContain('"wrong colours"')
    const [judged] = await judgements()
    expect(judged!.measured![0]!.occurrences.map((occurrence) => [occurrence.why, occurrence.events])).toEqual([
      ['no tests', [ids[0]]],
      ['wrong colours', [ids[1]]],
      // It named an event that its call did not show.
      ['an event of another call', []],
    ])
    expect(judged).toMatchObject({ tool_chars: 0 })
    expect(judged).not.toHaveProperty('last_events')
  })

  it('has no call for a stage where Owner said nothing, and none at all with zeros when Owner said nothing (T4)', async () => {
    const one = await longItem({}, [undefined, SAID[1], undefined])
    await one.judge()
    expect(one.prompts()).toHaveLength(1)
    const none = await longItem({}, [])
    await none.judge()
    expect(none.prompts()).toHaveLength(0)
    expect(await none.judgements()).toMatchObject([{ measured: [{ measure: 'policy friction', occurrences: [] }], tool_chars: 0 }])
  })

  it('records no number when one call fails, and starts again from the first stage (T4)', async () => {
    const { app, ports, judge, prompts, judgements } = await longItem()
    ports.reviewer.enqueue('measures', { measured: [] }, 'no JSON at all')
    await judge()
    expect(await judgements()).toMatchObject([{ error: expect.stringContaining('unreadable') }])
    expect((await judgements())[0]).not.toHaveProperty('measured')
    expect(prompts()).toHaveLength(2)
    await app.callTool(DIR, 'work_item_start', { key: '#2', title: 'the next', description: 'd' })
    await app.idle()
    expect(prompts()).toHaveLength(5)
    expect(prompts()[2]).toContain('stage "build"')
    expect((await judgements()).at(-1)).toMatchObject({ measured: [{ measure: 'policy friction', occurrences: [] }] })
  })
})

describe('with the tool calls shown to the judge (T7)', () => {
  it('judges every stage where Agent worked, and an occurrence may name a tool call', async () => {
    const { app, ports, judge, prompts, judgements } = await longItem({ measureToolCharacters: 200 }, [])
    const edit = (await app.events(DIR)).find((event) => event.type === 'work_trace' && event.tool === 'Edit')!.id
    ports.reviewer.enqueue('measures', found(edit, null, 'code before a test'))
    await judge()
    expect(prompts()).toHaveLength(3)
    expect(prompts()[0]).toContain('src/build-2.ts')
    expect(prompts()[0]).not.toContain('src/polish-0.ts')
    expect((await judgements())[0]).toMatchObject({ tool_chars: 200, measured: [{ occurrences: [{ events: [edit] }] }] })
    const status = (await app.callTool(DIR, 'query_logs', { view: 'measures' })).structuredContent as { rows: Record<string, unknown>[] }
    expect(status.rows[0]).toMatchObject({ tool_chars: 200 })
    const records = (await app.callTool(DIR, 'query_logs', { kinds: ['measures_judged'] })).structuredContent as { records: Record<string, unknown>[] }
    expect(records.records[0]).toMatchObject({ tool_chars: 200 })
  })
})

describe('a judgement made in the old way (T6)', () => {
  it('is marked by each tool that shows it, and a counted measure is not', async () => {
    const ports = testPorts()
    await seedWorkflow(ports, DIR, workflowZero({ ...OBJECTIVE, measures: ['policy friction', 'gate_rejections_per_item'] } as never, [FRICTION]))
    const app = new Drillmaster(ports)
    const started = await app.callTool(DIR, 'work_item_start', { key: '#1', title: 't', description: 'd' })
    const { agent_token: token } = started.structuredContent as { agent_token: string }
    await app.callTool(DIR, 'work_item_gate', { token, step: '0.1', text: 'done' })
    await app.callTool(DIR, 'work_item_deliver', { token, post_mortem: EMPTY_POST_MORTEM })
    await app.idle()
    // The same log, with the judgement as 0.36.0 wrote it.
    const key = ports.projects.resolve(DIR)!.key
    const events = await ports.store.read(key)
    const oldPorts = testPorts()
    for (const event of events) await oldPorts.store.append(key, event.type === 'measures_judged' ? ({ ...event, drillmaster_version: '0.36.0', tool_chars: undefined } as never) : event)
    const old = new Drillmaster({ ...oldPorts, projects: ports.projects })
    const answer = async (tool: string, args: object) => (await old.callTool(DIR, tool, args as never)).structuredContent as Record<string, any>
    const why = '1 of 1 judged in the old way, from the last 200 events: not comparable'
    const overview = await answer('workflow_get', {})
    expect(overview.measures['policy friction']).toMatchObject({ not_comparable: why })
    expect(overview.measures.gate_rejections_per_item).not.toHaveProperty('not_comparable')
    expect(overview.scoreboard.measures.find((measure: { name: string }) => measure.name === 'policy friction')).toMatchObject({ not_comparable: why })
    expect((await answer('query_logs', { view: 'measures' })).rows[0]).toMatchObject({ judged_from_last_events: true })
    expect((await answer('query_logs', { kinds: ['measures_judged'] })).records[0]).toMatchObject({ judged_from_last_events: true })
    expect(JSON.stringify(await answer('work_item_status', { key: '#1' }))).toContain('"judged_from_last_events":true')
    expect(((await app.callTool(DIR, 'workflow_get', {})).structuredContent as Record<string, any>).measures['policy friction']).not.toHaveProperty('not_comparable')
  })
})
