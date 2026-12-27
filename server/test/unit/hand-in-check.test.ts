import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { DrillmasterEvent } from '../../src/core/events.js'
import { checkReview, partsToJudge, readStageReviewAnswer, reviewText } from '../../src/core/handInCheck.js'
import { applyWorkflowOps, buildStageReviewPrompt, changesWhatAgentDoes, InvalidChange, levelOfOp, PROCESS_AND_POLICY, WorkflowOp } from '../../src/core/retro.js'
import { readable } from '../../src/core/refs.js'
import { sentencesOf, sentencesTouched, stillKept } from '../../src/core/sentences.js'
import { applyStagedChanges } from '../../src/core/stage.js'
import { foldState, openErrors, standingRefusal } from '../../src/core/state.js'
import type { WorkflowDocument } from '../../src/core/workflow.js'
import { TOOLS } from '../../src/app.js'
import { WORKFLOW_3 } from '../helpers.js'

// Round 39 (issue #111): what Drillmaster's review of a hand-in finds, and what of it counts.
const TESTS = 'build "run the tests"'
const change = (workflow: WorkflowDocument, ...ops: unknown[]) => applyWorkflowOps(workflow, ops.map((op) => WorkflowOp.parse(op)))
const review = (errors: unknown[], warnings: unknown[] = []) => readStageReviewAnswer({ errors, warnings, review: 'r' })
const error = (at: string, quote: string) => ({ at, quote, why: 'w', fix: 'f' })
const firstStep = (workflow: WorkflowDocument) => workflow.stages[0]!.steps[0]!

describe("reading the review's answer (T1)", () => {
  it('takes a missing list as empty, and refuses a list that is no list, or no review', () => {
    expect(readStageReviewAnswer({ review: 'Fine.' })).toEqual({ errors: [], warnings: [], review: 'Fine.' })
    expect(readStageReviewAnswer('Here: {"errors": [], "warnings": [], "review": "Fine."}')).toEqual({ errors: [], warnings: [], review: 'Fine.' })
    expect(() => readStageReviewAnswer({ errors: 'none', review: 'Fine.' })).toThrow(/errors that are no list/)
    expect(() => readStageReviewAnswer({ warnings: {}, review: 'Fine.' })).toThrow(/warnings that are no list/)
    expect(() => readStageReviewAnswer({ errors: [] })).toThrow(/has no review/)
  })

  it('puts the warnings on top of the review', () => {
    expect(reviewText(['a: b'], 'Fine.')).toBe('Warnings:\n- a: b\n\nFine.')
    expect(reviewText([], 'Fine.')).toBe('Fine.')
  })
})

describe('sentences', () => {
  it('end at a line break or at a mark with a space after it, without list markers', () => {
    expect(sentencesOf('1. Run it. Fix v1.2 now!\n- Ask Owner\n\n* Done?')).toEqual(['Run it.', 'Fix v1.2 now!', 'Ask Owner', 'Done?'])
  })

  it('are found from a quote with other spaces, breaks and capitals, half a sentence, or over two', () => {
    const text = sentencesOf('1. Run the "full" tests.\n2. Fix what is red. Stop.')
    expect(sentencesTouched(text, 'run  the\n"FULL" tests.')).toEqual([0])
    expect(sentencesTouched(text, 'the \\"full\\" tests')).toEqual([0])
    expect(sentencesTouched(text, 'what is')).toEqual([1])
    expect(sentencesTouched(text, 'tests. Fix')).toEqual([0, 1])
    expect(sentencesTouched(text, '2. Fix what is red.')).toEqual([1])
    expect(sentencesTouched(text, 'nothing of it')).toEqual([])
    expect(sentencesTouched(text, ' ')).toEqual([])
  })

  it('prefer the whole sentence to a longer one that holds it', () => {
    expect(sentencesTouched(['Do not stop.', 'Stop.'], 'Stop.')).toEqual([1])
  })

  it('stay kept while they stand there with the same words', () => {
    expect(stillKept('All  tests PASS. More.', ['All tests pass.', 'all tests pass.', 'Gone.'])).toEqual(['All tests pass.'])
  })
})

describe('which errors count (T2)', () => {
  const after = change(WORKFLOW_3, { op: 'change_step', step: TESTS, instruction: '1. Run the tests, following {{rule test green}}.\n2. All tests must pass. Say so.' })

  it('names the step with or without kind and braces, and the whole sentence', () => {
    for (const at of [TESTS, `step ${TESTS}`, `{{step ${TESTS}}}`, 'step build "run the tests"']) {
      const { errors, warnings } = checkReview(WORKFLOW_3, after, review([error(at, 'tests must pass')]))
      expect(warnings, at).toEqual([])
      expect(errors, at).toMatchObject([{ n: 1, kind: 'step', part_guid: firstStep(after).guid, sentences: ['All tests must pass.'], text: 'All tests must pass.' }])
    }
  })

  it('matches a reference as it reads, and stores it as the text does', () => {
    const { errors } = checkReview(WORKFLOW_3, after, review([error(TESTS, 'Run the tests, following {{rule test green}}.')]))
    expect(errors[0]!.text).toBe('Run the tests, following {{rule test green}}.')
    expect(errors[0]!.sentences[0]).not.toContain('test green')
  })

  it('makes one that names or quotes nothing a warning', () => {
    for (const [at, quote] of [['', 'All tests must pass.'], ['build', 'All tests must pass.'], ['build gone', 'All tests must pass.'], [TESTS, ''], [TESTS, 'not there'], ['rule test green', 'All tests must pass.']] as const) {
      const { errors, warnings } = checkReview(WORKFLOW_3, after, review([error(at, quote)]))
      expect(errors, `${at} ${quote}`).toEqual([])
      expect(warnings, `${at} ${quote}`).toEqual([expect.stringMatching(/^Could not place an error.*: w$/)])
    }
  })

  it('makes two on one sentence one error, and numbers the rest', () => {
    const { errors } = checkReview(WORKFLOW_3, after, review([error(TESTS, 'All tests'), error(TESTS, 'must pass.'), error(TESTS, 'Say so.')]))
    expect(errors.map(({ n, text }) => [n, text])).toEqual([[1, 'All tests must pass.'], [2, 'Say so.']])
  })

  it('judges an old sentence in a changed step, also when only the gate changed, and nothing in an unchanged one', () => {
    const old = error(TESTS, 'fix what is red')
    expect(checkReview(WORKFLOW_3, change(WORKFLOW_3, { op: 'change_step', step: TESTS, gate: 'owner' }), review([old])).errors).toHaveLength(1)
    expect(checkReview(WORKFLOW_3, change(WORKFLOW_3, { op: 'change_step', step: 'review "Owner approves"', gate: 'self' }), review([old]))).toEqual({ errors: [], warnings: [] })
  })

  it('judges a changed rule, and not the step that refers to it when the rule got another name', () => {
    const renamed = change(WORKFLOW_3, { op: 'change_rule', rule: 'test green', name: 'pass' })
    expect(partsToJudge(WORKFLOW_3, renamed).map(({ ref }) => ref)).toEqual(['rule test pass'])
    expect(checkReview(WORKFLOW_3, renamed, review([error(TESTS, 'fix what is red')])).errors).toEqual([])
  })

  it('judges nothing for new notes, or for a kept or released sentence', () => {
    const noted = change(WORKFLOW_3, { op: 'change_step', step: TESTS, notes: 'why' }, { op: 'change_rule', rule: 'test green', notes: 'why' })
    expect(partsToJudge(WORKFLOW_3, noted)).toEqual([])
    const kept = structuredClone(WORKFLOW_3)
    firstStep(kept).kept = [sentencesOf(firstStep(kept).instruction)[0]!]
    expect(partsToJudge(WORKFLOW_3, kept)).toEqual([])
    expect(partsToJudge(kept, change(kept, { op: 'release_sentence', at: TESTS, sentence: 'Run npm test and fix what is red.' }))).toEqual([])
  })

  it('leaves out an error on sentences that Owner keeps, one by one, and not one that is kept in part', () => {
    const kept = structuredClone(after)
    firstStep(kept).kept = ['All tests must pass.']
    expect(checkReview(WORKFLOW_3, kept, review([error(TESTS, 'must pass')])).errors).toEqual([])
    expect(checkReview(WORKFLOW_3, kept, review([error(TESTS, 'All tests must pass. Say so.')])).errors).toHaveLength(1)
    firstStep(kept).kept = ['All tests must pass.', 'Say so.']
    expect(checkReview(WORKFLOW_3, kept, review([error(TESTS, 'All tests must pass. Say so.')])).errors).toEqual([])
  })
})

describe('notes and kept sentences (T6b, T6d, T6e)', () => {
  it('take 500 characters, and not 501, and "" removes them', () => {
    const noted = change(WORKFLOW_3, { op: 'change_step', step: TESTS, notes: 'n'.repeat(500) })
    expect(firstStep(noted).notes).toHaveLength(500)
    const tooLong = WorkflowOp.safeParse({ op: 'change_step', step: TESTS, notes: 'n'.repeat(501) })
    expect(JSON.stringify(tooLong.error?.issues)).toContain('these have 501')
    expect(firstStep(change(noted, { op: 'change_step', step: TESTS, notes: '' }))).not.toHaveProperty('notes')
  })

  it('are taken by every operation that writes a step or a rule', () => {
    const made = change(
      WORKFLOW_3,
      { op: 'add_stage', name: 'ship', purpose: 'p', steps: [{ name: 'tag', instruction: 'Tag it.', gate: 'self', report: [], notes: 'a' }] },
      { op: 'add_step', stage: 'ship', step: { name: 'push', instruction: 'Push it.', gate: 'self', report: [], notes: 'b' } },
      { op: 'add_policy', name: 'ship', rules: [{ name: 'signed', rule: 'tags are signed', verified_by: 'git', notes: 'c' }] },
      { op: 'add_rule', policy: 'ship', rule: { name: 'named', rule: 'tags have a version', verified_by: 'git', notes: 'd' } },
      { op: 'change_rule', rule: 'ship named', notes: 'e' },
    )
    expect(made.stages.at(-1)!.steps.map((step) => step.notes)).toEqual(['a', 'b'])
    expect(made.policies.at(-1)!.rules.map((rule) => rule.notes)).toEqual(['c', 'e'])
  })

  it('make a patch by themselves, and nothing Agent does changes', () => {
    const only = [WorkflowOp.parse({ op: 'change_step', step: TESTS, notes: 'n' }), WorkflowOp.parse({ op: 'change_rule', rule: 'test green', notes: '' }), WorkflowOp.parse({ op: 'release_sentence', at: TESTS, sentence: 's' })]
    expect(only.map(levelOfOp)).toEqual(['patch', 'patch', 'patch'])
    expect(changesWhatAgentDoes(only)).toBe(false)
    expect(levelOfOp(WorkflowOp.parse({ op: 'change_step', step: TESTS, notes: 'n', instruction: 'i' }))).toBe('minor')
  })

  it('follow a rename in their references', () => {
    const noted = change(WORKFLOW_3, { op: 'change_step', step: TESTS, notes: 'see {{rule pr described}}' }, { op: 'change_rule', rule: 'pr described', name: 'explained' })
    expect(firstStep(readable(noted)).notes).toBe('see {{rule pr explained}}')
  })

  it('no operation adds a kept sentence', () => {
    for (const op of [
      { op: 'change_step', step: TESTS, kept: ['x'] },
      { op: 'change_rule', rule: 'test green', kept: ['x'] },
      { op: 'add_step', stage: 'build', step: { name: 'n', instruction: 'i', gate: 'self', report: [], kept: ['i'] } },
      { op: 'add_rule', policy: 'pr', rule: { name: 'n', rule: 'r', verified_by: 'v', kept: ['r'] } },
    ]) expect(WorkflowOp.safeParse(op).success, op.op).toBe(false)
  })

  it('a kept sentence goes with its words, and stays through new notes', () => {
    const kept = structuredClone(WORKFLOW_3)
    const [first] = sentencesOf(firstStep(kept).instruction)
    firstStep(kept).kept = [first!]
    expect(firstStep(change(kept, { op: 'change_step', step: TESTS, notes: 'n' }, { op: 'change_step', step: TESTS, notes: '' })).kept).toEqual([first])
    expect(firstStep(change(kept, { op: 'change_step', step: TESTS, instruction: 'Run them.' }))).not.toHaveProperty('kept')
    expect(firstStep(change(kept, { op: 'release_sentence', at: TESTS, sentence: 'run npm test and fix what is red.' }))).not.toHaveProperty('kept')
    expect(() => change(kept, { op: 'release_sentence', at: 'build', sentence: 's' })).toThrow(InvalidChange)
  })

  it('what Owner keeps is added after all staged changes, where it stands', () => {
    const guid = firstStep(WORKFLOW_3).guid
    const keep = [{ part_guid: guid, sentence: 'Say so.' }]
    const reword = (instruction: string, added_by: string) => ({ change: 'c', added_by, ops: [{ op: 'change_step', step: TESTS, instruction }] })
    expect(firstStep(applyStagedChanges(WORKFLOW_3, [reword('Run them. Say so.', 'a')], keep).workflow).kept).toEqual(['Say so.'])
    expect(firstStep(applyStagedChanges(WORKFLOW_3, [reword('Run them.', 'a')], keep).workflow)).not.toHaveProperty('kept')
    expect(firstStep(applyStagedChanges(WORKFLOW_3, [reword('Run them.', 'a'), reword('Say so.', 'b')], keep).workflow).kept).toEqual(['Say so.'])
  })
})

describe('a refusal in the events of more than one machine (T9)', () => {
  const at = (second: number) => new Date(Date.UTC(2026, 10, 20, 9, 0, second)).toISOString()
  const base = [
    { id: 'i', at: at(0), type: 'project_initialized', dir: '/p', workflow: WORKFLOW_3 },
    { id: 's1', at: at(1), type: 'change_staged', base: null, edit: 'add', n: 1, change: 'c', purpose: 'p', ops: [{ op: 'change_step', step: TESTS, instruction: 'A must hold. B must hold.' }], on_version: '3.0.0', quote: 'q' },
  ]
  const guid = firstStep(WORKFLOW_3).guid
  const errors = ['A must hold.', 'B must hold.'].map((text, index) => ({ n: index + 1, part_guid: guid, kind: 'step', at: TESTS, sentences: [text], text, why: 'w', fix: 'f' }))
  const refusal = (id: string, second: number, on = 's1') => ({ id, at: at(second), type: 'stage_hand_in_refused', on, began: 's1', errors, review: id })
  const overrule = (id: string, second: number, n: number, began = 's1') => ({ id, at: at(second), type: 'stage_overruled', refusal: 'r1', error: n, began, part_guid: guid, part: TESTS, text: errors[n - 1]!.text, sentences: errors[n - 1]!.sentences, quote: 'q' })
  const note = { id: 'n1', at: at(3), type: 'stage_noted', base: 's1', note: 'x' }
  const fold = (...events: unknown[]) => foldState([...base, ...events] as DrillmasterEvent[])

  it('an edit made on the same staging event counts, and ends the refusal', () => {
    const state = fold(refusal('r1', 2), note)
    expect(state.staged?.note).toBe('x')
    expect(state.ignoredStaging).toEqual([])
    expect(standingRefusal(state)).toBeUndefined()
    expect(standingRefusal(fold(refusal('r1', 2), note, refusal('late', 4)))).toBeUndefined()
  })

  it('stands when its clock puts it before the event it was made on, and the first of two counts', () => {
    const early = foldState([base[0], refusal('r1', 0), base[1]] as DrillmasterEvent[])
    expect(standingRefusal(early)?.event).toBe('r1')
    expect(standingRefusal(fold(refusal('r1', 2), refusal('r2', 3)))?.event).toBe('r1')
  })

  it('counts an overrule of each machine, and none of another staged change', () => {
    expect(openErrors(fold(refusal('r1', 2), overrule('o1', 3, 1))).map(({ n }) => n)).toEqual([2])
    expect(openErrors(fold(refusal('r1', 2), overrule('o1', 3, 1), overrule('o2', 4, 2)))).toEqual([])
    expect(openErrors(fold(refusal('r1', 2), overrule('o1', 3, 1, 'other'))).map(({ n }) => n)).toEqual([1, 2])
    const dropped = fold(refusal('r1', 2), { id: 'd', at: at(3), type: 'stage_dropped', base: 's1', quote: 'q' }, overrule('o1', 4, 1))
    expect(dropped.staged).toBeNull()
    expect(openErrors(dropped)).toEqual([])
  })
})

describe('what the reviewer and Agent read (T10, T11)', () => {
  const description = (TOOLS.find((tool) => tool.name === 'workflow_stage') as { description: string }).description

  it('the definition stands near the start of the tool, whole', () => {
    expect(description.indexOf('A warning informs Owner.')).toBeGreaterThan(0)
    expect(description.indexOf('A warning informs Owner.')).toBeLessThan(4_096)
    expect(description.length).toBeLessThan(16_384)
  })

  it('the tool, the prompt and the skill have the definition word for word', () => {
    const workflow = change(WORKFLOW_3, { op: 'change_step', step: TESTS, gate: 'owner', notes: 'n' })
    firstStep(workflow).kept = ['Run npm test and fix what is red.']
    const staged = { changes: [], base_version: '3.0.0', retro_ids: [], began_at: '', began: 's1', last_edit: { event: 'e', at: '' }, hand_in: null }
    const events = [{ id: 'i', at: '2026-11-20T09:00:00Z', type: 'project_initialized', dir: '/p', workflow: WORKFLOW_3 }] as DrillmasterEvent[]
    const prompt = buildStageReviewPrompt(foldState(events), events, staged, workflow, [], partsToJudge(WORKFLOW_3, workflow))
    // It names the list: a vaguer line made the real reviewer skip a sentence that nobody kept.
    expect(prompt).toContain('Skip the sentences in `kept`: Owner keeps them.')
    const skill = readFileSync(new URL('../../../skills/stage-workflow-change/SKILL.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
    for (const text of [description, prompt, skill]) expect(text).toContain(PROCESS_AND_POLICY)
    expect(prompt).toContain(`\n- ${JSON.stringify({ at: `step ${TESTS}`, text: 'Run npm test and fix what is red. Follow {{rule test green}}.', kept: ['Run npm test and fix what is red.'] })}\n`)
    expect(prompt).not.toContain('You only inform')
    expect(prompt).not.toMatch(/gates? (?:that|which) refers? to no rule/)
  })
})
