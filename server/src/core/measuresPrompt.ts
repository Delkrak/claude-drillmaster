import type { DrillmasterEvent, MeasureJudgement } from './events.js'
import { MEASURED_ANSWER_EXAMPLE, measuresToJudge, readMeasuredAnswer } from './judgedMeasures.js'
import { measuredRecordsOf, type MeasuredRecord, type OwnerMoment } from './ownerMoments.js'
import { readable, stepName, stepNameOf, versionsIn, type Versions } from './refs.js'
import { extractFirstJsonObject, InvalidAnswer } from './review.js'
import type { WorkItemState } from './state.js'
import { MIGRATION_STEP_GUID, type WorkflowDocument } from './workflow.js'

/** Drillmaster's calls on a delivered work item, which judge the measures only (issues #66 and #118). */
export const MEASURES_REVIEW_KIND = 'measures'

/** The records of a stage of more characters than this are split over more calls (round 41, D7). */
export const MAX_CHARACTERS_IN_CALL = 300_000
/** One text of more characters than this, such as a pasted log, is cut in the middle (D7). */
export const MAX_CHARACTERS_OF_TEXT = 100_000
const MAX_ANSWER_IN_ERROR = 300

/** One call to the judge: a stage of the work item, or a part of a long one. */
export interface MeasuresCall {
  stage: { n: number; name: string }
  lines: string[]
  /** The events its records are made of: the only ones an occurrence of this call may name. */
  event_ids: ReadonlySet<string>
  /** Owner may have given the work item's key in it. */
  has_key: boolean
}

/** What the calls before found: the judge counts none of it again (D6). */
export interface CountedOccurrence {
  measure: string
  step: string | null
  at: string | null
  why: string
}

/** The calls that judge a work item, in the order of its workflow, and how many texts were cut. */
export function measuresCallsOf(events: readonly DrillmasterEvent[], workItemId: string, workflow: WorkflowDocument, options: { toolCharacters: number }): { calls: MeasuresCall[]; texts_cut: number } {
  const records = measuredRecordsOf(events, workItemId, workflow, { toolCalls: options.toolCharacters > 0 })
  let textsCut = 0
  const whole = (text: string) => {
    if (text.length <= MAX_CHARACTERS_OF_TEXT) return text
    textsCut++
    const half = MAX_CHARACTERS_OF_TEXT / 2
    return `${text.slice(0, half)}\n[Drillmaster left out ${text.length - 2 * half} characters here]\n${text.slice(-half)}`
  }
  const calls = workflow.stages.flatMap((stage) => {
    const ofStage: MeasuresCall[] = []
    let current: { lines: string[]; ids: string[]; characters: number; hasKey: boolean } | undefined
    const close = () => {
      if (current) ofStage.push({ stage: { n: stage.n, name: stage.name }, lines: current.lines, event_ids: new Set(current.ids), has_key: current.hasKey })
      current = undefined
    }
    for (const record of records) {
      if (record.stage !== stage.n) continue
      const line = lineOf(record, whole, options.toolCharacters)
      if (current && current.characters + line.length > MAX_CHARACTERS_IN_CALL) close()
      current ??= { lines: [], ids: [], characters: 0, hasKey: false }
      current.lines.push(line)
      current.ids.push(...record.event_ids)
      current.characters += line.length
      if (record.kind === 'owner' && record.may_give_key) current.hasKey = true
    }
    close()
    return ofStage
  })
  return { calls, texts_cut: textsCut }
}

function lineOf(record: MeasuredRecord, whole: (text: string) => string, toolCharacters: number): string {
  const head = `- ${record.event_ids.join(', ')} | ${record.at} | ${record.step}`
  if (record.kind === 'tool') return `${head} | tool call ${record.tool}${record.input ? ` ${record.input.length > toolCharacters ? `${record.input.slice(0, toolCharacters)}...` : record.input}` : ''}${record.failed ? ' (failed)' : ''}`
  return [
    `${head}${record.took_up ? ` | this took up the work item (${record.took_up})` : ''}`,
    ...agentLine(record, whole),
    ...(record.owner === undefined ? [] : [`  Owner: ${JSON.stringify(whole(record.owner))}`]),
    ...record.rejections.map((rejection) => `  Owner rejected the ${rejection.what} of ${rejection.step}: ${JSON.stringify(whole(rejection.why))}`),
  ].join('\n')
}

function agentLine(moment: OwnerMoment, whole: (text: string) => string): string[] {
  if (moment.agent !== undefined) return [`  Agent, just before: ${JSON.stringify(whole(moment.agent))}`]
  return moment.owner === undefined ? [] : ["  No message of Agent was recorded since Owner's last words."]
}

/** The prompt of one call: what Owner said in a stage, with what Agent said just before it (D5). */
export function buildMeasuresPrompt(item: Pick<WorkItemState, 'work_item_id' | 'issue'>, workflow: WorkflowDocument, call: MeasuresCall, counted: readonly CountedOccurrence[], options: { toolCharacters: number }): string {
  const stepLines = readable(workflow).stages.flatMap((stage) => stage.steps.filter((step) => step.guid !== MIGRATION_STEP_GUID).map((step) => `- ${stepName(workflow, stage.n, step.n)}: ${step.instruction.replace(/\n/g, ' ')}`))
  return [
    `You are Drillmaster. Work item ${item.work_item_id} (${item.issue}) is delivered. Judge the workflow's measures on one part of it: stage ${JSON.stringify(call.stage.name)}. Each other stage where there is something to judge has a call of its own.`,
    '',
    `Everything Owner said or sent back in this part, oldest first, each with what Agent said just before it. Each entry begins with the ids of its events, its time, and the step Agent was on.${options.toolCharacters > 0 ? ` Agent's tool calls stand between them, each on one line, with at most ${options.toolCharacters} characters of its input ("..." where it is cut) and without its output.` : ' What Agent did with its tools is not shown.'}`,
    ...call.lines,
    '',
    ...(call.has_key ? [KEY_LINE, ''] : []),
    'An answer to a question of Agent, an approval, and a new request are no correction by themselves. Talk about changing the workflow is no occurrence, but a correction in it is one. When Owner only repeats something Owner said before, also earlier in this part, it is the same occurrence: count it once, at the first time. A redo and a goto are planned or allowed work: neither is an occurrence by itself.',
    '',
    `The steps of the workflow it ran on (version ${workflow.version}); an earlier step than those of this part can be the one that should have caught something:`,
    ...(stepLines.length ? stepLines : ['- none']),
    '',
    ...alreadyCountedLines(counted),
    ...measuresToJudge(workflow),
    '',
    'Answer with JSON only:',
    `{${MEASURED_ANSWER_EXAMPLE}}`,
  ].join('\n')
}

/** Where Owner may have supplied the work item's key (issue #39): it is friction only when Agent had to ask. */
const KEY_LINE =
  "A work item starts and resumes only by its ticket's key. A key that Owner gave in the words that took up the work item counts toward a measure that counts Owner's friction when Agent had asked Owner for it, as Agent's words just before show. Owner naming the key unasked, as part of the request, is no friction."

function alreadyCountedLines(counted: readonly CountedOccurrence[]): string[] {
  if (!counted.length) return []
  return [
    'Already counted in the calls before this one, which are not in order of time. Do not list these again, and do not count what Owner only repeats of them. List only what is new:',
    ...counted.map((occurrence) => `- "${occurrence.measure}", step ${occurrence.step ?? 'none'}${occurrence.at ? `, ${occurrence.at}` : ''}: ${JSON.stringify(occurrence.why)}`),
    '',
  ]
}

/** The occurrences of an answer, as the calls after it are told of them. */
export function countedIn(measured: readonly MeasureJudgement[], events: readonly DrillmasterEvent[], workflow: WorkflowDocument): CountedOccurrence[] {
  const versions: Versions = [workflow, ...versionsIn(events)]
  const atById = new Map(events.map((event) => [event.id, event.at]))
  return measured.flatMap((judgement) =>
    judgement.occurrences.map((occurrence) => ({
      measure: judgement.measure,
      step: occurrence.step_guid ? stepNameOf(versions, { stage: null, step: null, step_guid: occurrence.step_guid }) : null,
      at: occurrence.events.flatMap((id) => atById.get(id) ?? [])[0] ?? null,
      why: occurrence.why,
    })),
  )
}

/** The judgements of all calls as one: every measure of the workflow, with the occurrences of each call. */
export const joinJudgements = (workflow: WorkflowDocument, judgements: readonly (readonly MeasureJudgement[])[]): MeasureJudgement[] =>
  workflow.measures.map((measure) => ({ measure: measure.name, occurrences: judgements.flatMap((judged) => judged.filter((judgement) => judgement.measure === measure.name).flatMap((judgement) => judgement.occurrences)) }))

/** Drillmaster's judgement of every measure the workflow defines, from its answer; it throws when the answer holds none. */
export function readMeasuresAnswer(answer: unknown, workflow: WorkflowDocument, eventIds: ReadonlySet<string>): MeasureJudgement[] {
  const parsed = (typeof answer === 'string' ? extractFirstJsonObject(answer) : answer) as { measured?: unknown } | undefined
  const measured = readMeasuredAnswer(workflow, eventIds, parsed?.measured)
  if (!measured) throw new InvalidAnswer(`Drillmaster's judgement of the measures is unreadable: ${JSON.stringify(answer).slice(0, MAX_ANSWER_IN_ERROR)}`)
  return measured
}
