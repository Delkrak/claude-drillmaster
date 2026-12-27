// Delivered work items to see how the measures of a long one are judged (round 41, issue #118).
//
//   npx tsx scripts/sandboxLongItem.ts <sandbox dir>
//
// Adds to a seeded sandbox (sandbox.mjs create --seed), whose server is stopped: #901, a long work item
// that waits for its judgement, and #902, the same one as 0.36.0 judged it. In each, Owner corrects
// Agent once at plan, build and deliver, answers a question, and repeats the second correction later.
// More than 200 events follow the second correction. All of it is made up.
import { readdirSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { JsonlStore } from '../src/adapters/stores.js'
import type { DrillmasterEvent } from '../src/core/events.js'
import { foldState } from '../src/core/state.js'
import type { WorkflowDocument } from '../src/core/workflow.js'

const TOOL_CALLS_PER_STAGE = 200
const TOOL_PREFIX = 'mcp__plugin_drillmaster_drillmaster__'

/** What is said at each stage, in the order of the workflow: Agent's message, then Owner's words. */
const FIRST_CORRECTION = { agent: 'The plan is ready: I add the export button to the settings page.', owner: 'No, that is wrong. The issue says the button goes on the invoice page, not in the settings. Read the issue before you plan.' }
const SECOND_CORRECTION = { owner: 'Stop. You are writing the code without any test. Write the failing test first, as we always do.' }
const REPEATED = { agent: 'The export works and the code is done.', owner: 'And as I said before: the test comes first.' }
const THIRD_CORRECTION = { agent: 'The pull request is open.', owner: 'The description of the pull request is empty. You must say what it changes.' }

/** The events of one long work item, delivered at the end; its times start at `from`, a second apart. */
export function longItemEvents(workflow: WorkflowDocument, options: { number: number; from: number; writtenBy: string }): DrillmasterEvent[] {
  const id = `wi_long${options.number}`
  const session = `long-${options.number}`
  const events: DrillmasterEvent[] = []
  const add = (fields: Record<string, unknown>) =>
    events.push({ id: `ev_long${options.number}_${events.length}`, at: new Date(options.from + events.length * 1000).toISOString(), workflow_version: workflow.version, drillmaster_version: options.writtenBy, ...fields } as DrillmasterEvent)
  const stages = workflow.stages.filter((stage) => stage.steps.length)
  const placeOf = (index: number) => {
    const stage = stages[Math.min(index, stages.length - 1)]!
    return { stage: stage.n, step: stage.steps[0]!.n, step_guid: stage.steps[0]!.guid }
  }
  const outside = { work_item_id: null, stage: null, step: null }
  const trace = (hook: string, place: object, fields: object) => add({ type: 'work_trace', session_id: session, work_item_id: id, ...place, hook, ...fields })
  const say = (place: object, words: { agent?: string; owner: string }) => {
    if (words.agent) trace('Stop', place, { agent_message: words.agent })
    trace('UserPromptSubmit', place, { prompt: words.owner })
  }
  const work = (place: object, count: number, folder: string) => {
    for (let call = 0; call < count; call++) trace('PostToolUse', place, { tool: 'Edit', tool_use_id: `${id}-${events.length}`, input: JSON.stringify({ file_path: `src/${folder}/part-${call}.ts`, new_string: `export const part${call} = ${call}` }) })
  }

  add({ type: 'session_registered', session_id: session, source: 'startup' })
  trace('UserPromptSubmit', outside, { prompt: `Do #${options.number}: export an invoice as CSV` })
  add({ type: 'work_item_started', work_item_id: id, issue: `#${options.number}: export an invoice as CSV`, key: `#${options.number}`, title: 'export an invoice as CSV', description: 'A button on the invoice page exports the invoice as CSV.', token_hash: id, ...placeOf(0) })
  add({ type: 'session_bound', session_id: session, work_item_id: id })
  trace('PostToolUse', placeOf(0), { tool: `${TOOL_PREFIX}work_item_start`, input: '{}' })

  const [plan, build, deliver] = [placeOf(0), placeOf(1), placeOf(2)]
  work(plan, 20, 'plan')
  say(plan, FIRST_CORRECTION)
  work(plan, TOOL_CALLS_PER_STAGE - 20, 'plan')
  trace('PostToolUse', plan, { tool: 'AskUserQuestion', tool_use_id: `${id}-ask`, input: '{}', asked: [{ question: 'Which separator does the CSV use?', options: ['comma', 'semicolon'] }], answers: [{ question: 'Which separator does the CSV use?', answer: 'semicolon' }] })
  // Owner interrupts Agent: no message of Agent is recorded before it.
  work(build, 10, 'build')
  say(build, SECOND_CORRECTION)
  work(build, TOOL_CALLS_PER_STAGE - 10, 'build')
  say(build, REPEATED)
  work(deliver, 20, 'deliver')
  say(deliver, THIRD_CORRECTION)
  work(deliver, TOOL_CALLS_PER_STAGE - 20, 'deliver')
  add({ type: 'work_item_delivered', work_item_id: id, pr: 'local' })
  return events
}

async function main(dir: string) {
  const projects = path.join(dir, 'home', 'projects')
  const store = new JsonlStore(projects)
  const [key] = readdirSync(projects)
  if (!key) throw new Error(`${dir} has no Drillmaster project.`)
  const workflow = foldState(await store.read(key)).workflow!
  if (workflow.stages.length < 3) throw new Error('The sandbox has no seeded workflow: make it with --seed.')
  const now = Date.now()
  const { VERSION } = await import('../src/version.js')
  const judgedBefore = longItemEvents(workflow, { number: 902, from: now - 7_200_000, writtenBy: '0.36.0' })
  // What 0.36.0 finds in the last 200 events: the last correction only.
  const third = judgedBefore.find((event) => event.type === 'work_trace' && event.prompt === THIRD_CORRECTION.owner)!
  const lastStep = workflow.stages.filter((stage) => stage.steps.length)[2]!.steps[0]!
  const measured = workflow.measures.map((measure, index) => ({ measure: measure.name, occurrences: index === 0 ? [{ step_guid: lastStep.guid, events: [third.id], why: 'The description of the pull request was empty.' }] : [] }))
  const judgement = { id: 'ev_long902_judged', at: new Date(now - 3_600_000).toISOString(), workflow_version: workflow.version, drillmaster_version: '0.36.0', type: 'measures_judged', work_item_id: 'wi_long902', measured } as DrillmasterEvent
  for (const event of [...judgedBefore, judgement, ...longItemEvents(workflow, { number: 901, from: now - 1_800_000, writtenBy: VERSION })]) await store.append(key, event)
  console.log(`Added #901, which waits for its judgement, and #902, judged by 0.36.0. Its measures: ${workflow.measures.map((measure) => measure.name).join(', ') || 'none'}.`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(path.resolve(process.argv[2] ?? ''))
