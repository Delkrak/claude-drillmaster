import { describe, expect, it } from 'vitest'
import { folderKey } from '../../src/adapters/projects.js'
import { Drillmaster } from '../../src/app.js'
import { eventFolder, isPublishMoment } from '../../src/core/repositoryLayout.js'
import { ownerAsksToStage, ownerDecides, reviewOf, seedWorkflow, testPorts, WORKFLOW_3 } from '../helpers.js'

// Round 39 (issue #111): an error in a hand-in refuses it, and Owner fixes or overrules it.
type Args = Record<string, unknown>
const TESTS = 'build "run the tests"'
const AT = `step ${TESTS}`
const A = 'All tests must pass.'
const B = 'The log must be short.'
const RULE = 'First ask Owner, then merge.'
const MIXED = { action: 'add', change: 'run the tests well', purpose: 'p', ops: [{ op: 'change_step', step: TESTS, instruction: `Run the tests, following {{rule test green}}. ${A} ${B}` }] }
const ORDER = { action: 'add', change: 'an order as a rule', purpose: 'p', ops: [{ op: 'add_rule', policy: 'pr', rule: { name: 'order', rule: RULE, verified_by: 'reading it' } }, { op: 'change_step', step: 'build "say what the pull request changes"', instruction: 'Write the PR description. Follow {{rule pr described}} and {{rule pr order}}.' }] }
const reword = (instruction: string) => ({ action: 'patch', n: 1, patch: { ops: [{ op: 'change_step', step: TESTS, instruction }] } })
const error = (at: string, quote: string) => ({ at, quote, why: `why ${quote}`, fix: `fix ${quote}` })
const ERROR_A = error(TESTS, A)
const ERROR_B = error(TESTS, B)
const reviewWith = (errors: unknown[], warnings: unknown[] = []) => ({ errors, warnings, review: 'The review.' })

let projects = 0
async function project() {
  const dir = `/projects/refused-${++projects}`
  const ports = testPorts()
  await seedWorkflow(ports, dir, WORKFLOW_3)
  let app = new Drillmaster(ports)
  const events = async () => (await ports.store.read(folderKey(dir))) as any[]
  const call = async (tool: string, args: Args = {}) => {
    const result = await app.callTool(dir, tool, args)
    return result.isError ? (result.content[0] as { text: string }).text : (result.structuredContent as any)
  }
  const stage = (args: Args) => call('workflow_stage', args)
  const says = (...lines: string[]) => app.hook(dir, 'UserPromptSubmit', { session_id: 's1', prompt: lines.join('\n') })
  const edit = async (args: Args) => {
    await ownerAsksToStage(app, dir)
    return stage(args)
  }
  const handIn = async (answer?: unknown) => {
    if (answer) ports.reviewer.enqueue('stage_review', answer)
    return stage({ action: 'hand_in' })
  }
  const refusal = async () => (await events()).findLast((event) => event.type === 'stage_hand_in_refused')
  const overruleLine = async (n: number, decision = 'accepted') => `decide staged_overrule ${(await refusal()).id} ${n}: ${decision}`
  const reviews = () => ports.reviewer.requests.filter((request) => request.kind === 'stage_review')
  const approveAndApply = async () => {
    await ownerDecides(app, dir, (question) => (question.startsWith('Hand-in ') ? 'Approve' : undefined))
    return stage({ action: 'apply' })
  }
  const firstStep = async () => (await call('workflow_get', { full: true })).workflow.stages[0].steps[0]
  const count = async (type: string) => (await events()).filter((event) => event.type === type).length
  return { dir, ports, events, call, stage, says, edit, handIn, refusal, overruleLine, reviews, approveAndApply, firstStep, count, app: () => app, restart: () => void (app = new Drillmaster(ports)) }
}

describe('an error refuses the hand-in (T3, T4)', () => {
  it('gives every error at once, uses no number, and leaves nothing to approve', async () => {
    const at = await project()
    await at.edit(MIXED)
    await at.edit(ORDER)
    const refused = await at.handIn(reviewWith([ERROR_A, error('rule pr order', RULE)], [{ at: TESTS, why: 'long' }]))
    expect(refused).toContain('Not handed in: Drillmaster found 2 errors.')
    expect(refused).toContain(`1. Policy in process, in ${AT}: "${A}"`)
    expect(refused).toContain(`2. Process in policy, in rule pr order: "${RULE}"`)
    for (const part of [`Why: why ${A}`, `Fix: fix ${RULE}`, 'Warnings:', 'long', 'The review.', 'overrule']) expect(refused).toContain(part)
    expect(await at.count('stage_handed_in')).toBe(0)
    await at.says('Approve workflow 3.1.0')
    expect(await at.stage({ action: 'apply' })).toMatch(/found 2 errors/)
    const shown = await at.stage({ action: 'show' })
    expect(shown.hand_in).toBeNull()
    expect(shown.refused.errors).toMatchObject([{ n: 1, error: 'policy in process', at: AT, sentence: A }, { n: 2, error: 'process in policy', sentence: RULE }])
  })

  it('warnings alone go through, on top of the review, and no question is about them', async () => {
    const at = await project()
    await at.edit(MIXED)
    expect(await at.handIn(reviewWith([], [{ at: TESTS, why: 'long' }]))).toMatchObject({ hand_in: { n: 1 } })
    expect((await at.events()).at(-1)).toMatchObject({ type: 'stage_handed_in', review: `Warnings:\n- ${TESTS}: long\n\nThe review.` })
    expect(await at.approveAndApply()).toMatchObject({ workflow_version: '3.1.0' })
  })
})

describe('hand_in again with nothing changed (T5)', () => {
  it.each([false, true])('refuses for what stands, and goes through when Owner overruled all, with one review (restart: %s)', async (restart) => {
    const at = await project()
    await at.edit(MIXED)
    const first = await at.handIn(reviewWith([ERROR_A, ERROR_B]))
    if (restart) at.restart()
    expect(await at.handIn()).toContain(first.split('\n\n')[0].split('\n')[0])
    expect(await at.count('stage_hand_in_refused')).toBe(1)
    await at.says(await at.overruleLine(1))
    const second = await at.handIn()
    expect(second).toContain(`Owner keeps "${A}"`)
    expect(second).toContain('found an error')
    expect(second).toContain(B)
    if (restart) at.restart()
    await at.says(await at.overruleLine(2))
    const through = await at.handIn()
    expect(through).toMatchObject({ hand_in: { n: 1 }, owner_keeps: [{ at: AT, sentence: A }, { at: AT, sentence: B }] })
    expect(through).not.toHaveProperty('refused')
    expect(at.reviews()).toHaveLength(1)
    const applied = await at.approveAndApply()
    expect(applied).toMatchObject({ owner_keeps: [{ sentence: A }, { sentence: B }] })
    expect((await at.firstStep()).kept).toEqual([A, B])
    expect((await at.events()).findLast((event) => event.type === 'workflow_changed').staged.kept).toHaveLength(2)
  })
})

describe('an overrule (T6)', () => {
  it('counts when the next call is the patch of another error, and until the sentence changes', async () => {
    const at = await project()
    await at.edit(MIXED)
    await at.handIn(reviewWith([ERROR_A, ERROR_B]))
    await at.says(await at.overruleLine(1), 'change the workflow so')
    const patched = await at.stage(reword(`Run the tests, following {{rule test green}}. ${A}`))
    expect(patched.decided_in_chat).toEqual([expect.stringContaining(`Owner keeps "${A}"`), expect.any(String)])
    // Raised again, with a part of it: Owner keeps it.
    expect(await at.handIn(reviewWith([error(TESTS, 'tests must pass')]))).toMatchObject({ hand_in: { n: 1 } })
    expect(at.reviews().at(-1)!.prompt).toContain('"kept"')
    await at.edit(reword('Run the tests, following {{rule test green}}. All tests must pass twice.'))
    expect(await at.handIn(reviewWith([error(TESTS, 'tests must pass twice')]))).toContain('found an error')
    // Put back, and kept again.
    await at.edit(reword(`Run the tests, following {{rule test green}}. ${A}`))
    expect(await at.handIn(reviewWith([ERROR_A]))).toMatchObject({ hand_in: { n: 2 }, owner_keeps: [{ sentence: A }] })
  })

  it('leaves the waiting question of Agent and the staged changes as they were', async () => {
    const at = await project()
    await at.edit(MIXED)
    await at.handIn(reviewWith([ERROR_A]))
    expect(await at.stage(ORDER)).toMatch(/^Not staged/)
    await at.says(await at.overruleLine(1))
    const shown = await at.stage({ action: 'show' })
    expect(shown.changes).toHaveLength(1)
    expect((await at.app().state(at.dir)).stageAsk).not.toBeNull()
  })

  it('a no decides nothing, and says so', async () => {
    const at = await project()
    await at.edit(MIXED)
    await at.handIn(reviewWith([ERROR_A]))
    await at.says(await at.overruleLine(1, 'rejected'))
    expect(await at.handIn()).toMatch(/Owner did not overrule error 1[\s\S]*found an error/)
    expect(await at.count('stage_overruled')).toBe(0)
  })

  it('takes no words from before the refusal (T7)', async () => {
    const at = await project()
    await at.edit(MIXED)
    await at.says(`keep the sentence, whatever comes: ${A}`)
    await at.handIn(reviewWith([ERROR_A]))
    expect(await at.handIn()).toContain('found an error')
    const question = at.ports.reviewer.requests.filter((request) => request.kind === 'owner_words' && request.prompt.includes('staged_overrule'))
    for (const { prompt } of question) expect(prompt.split('## Question staged_overrule')[1] ?? '').not.toContain('whatever comes')
  })

  it('stops every call but show when the reading fails (T7)', async () => {
    const at = await project()
    await at.edit(MIXED)
    await at.handIn(reviewWith([ERROR_A]))
    await at.says('keep that one')
    const review = at.ports.reviewer.review
    at.ports.reviewer.review = async (request) => {
      if (request.kind === 'owner_words') throw new Error('the reader is down')
      return review(request)
    }
    for (const args of [{ action: 'hand_in' }, { action: 'note', text: 'x' }, reword('Run them.')]) expect(await at.stage(args), String(args.action)).toMatch(/could not read whether Owner overruled/)
    expect(await at.stage({ action: 'show' })).toMatchObject({ owner_words_unread: expect.stringContaining('could not read'), refused: { errors: [{ sentence: A }] } })
    at.ports.reviewer.review = review
    expect(await at.stage({ action: 'show' })).toHaveProperty('refused')
  })
})

describe('after the apply (T6b, T6c)', () => {
  it('a kept sentence refuses no later change, until Owner has it released', async () => {
    const at = await project()
    await at.edit(MIXED)
    await at.handIn(reviewWith([ERROR_A]))
    await at.says(await at.overruleLine(1))
    await at.handIn()
    await at.approveAndApply()
    const gate = { action: 'add', change: 'another gate', purpose: 'p', ops: [{ op: 'change_step', step: TESTS, gate: 'owner', notes: `Owner keeps: "${B}"` }] }
    await at.edit(gate)
    // Notes that say so overrule nothing.
    expect(await at.handIn(reviewWith([ERROR_A, ERROR_B]))).toMatch(/found an error[\s\S]*The log must be short/)
    await at.edit({ action: 'add', change: 'judge it again', purpose: 'p', ops: [{ op: 'release_sentence', at: TESTS, sentence: A }] })
    expect(await at.handIn(reviewWith([ERROR_A, ERROR_B]))).toContain('found 2 errors')
    // Overruled again after the release: kept.
    await at.says(await at.overruleLine(1), await at.overruleLine(2))
    expect(await at.handIn()).toHaveProperty('hand_in')
    await at.approveAndApply()
    expect((await at.firstStep()).kept).toEqual([A, B])
  })

  it('a release names a sentence that the applied workflow keeps, and stops no later edit', async () => {
    const at = await project()
    const release = { action: 'add', change: 'release', purpose: 'p', ops: [{ op: 'release_sentence', at: TESTS, sentence: A }] }
    await ownerAsksToStage(at.app(), at.dir)
    expect(await at.stage(release)).toMatch(/keeps no such sentence/)
    await at.edit(MIXED)
    await at.handIn(reviewWith([ERROR_A]))
    await at.says(await at.overruleLine(1))
    await at.handIn()
    await at.approveAndApply()
    expect(await at.edit(release)).toHaveProperty('edited')
    expect(await at.edit({ action: 'add', change: 'shorter', purpose: 'p', ops: [{ op: 'change_step', step: TESTS, instruction: 'Run them, following {{rule test green}}.' }] })).toHaveProperty('edited')
    expect(await at.handIn(reviewOf())).toHaveProperty('hand_in')
  })

  it('a rebase onto a version that renamed the rule keeps the sentence (T6e)', async () => {
    const at = await project()
    const text = 'Follow {{rule test green}}, which must hold.'
    await at.edit({ ...MIXED, ops: [{ op: 'change_step', step: TESTS, instruction: text }] })
    await at.handIn(reviewWith([error(TESTS, text)]))
    await at.says(await at.overruleLine(1))
    await at.stage({ action: 'show' })
    const patched = await at.edit({ action: 'add', change: 'rename the rule', purpose: 'p', ops: [{ op: 'change_rule', rule: 'test green', name: 'pass' }] })
    expect(patched).toHaveProperty('edited')
    expect((await at.stage({ action: 'show' })).owner_keeps).toEqual([{ at: AT, sentence: 'Follow {{rule test pass}}, which must hold.' }])
    expect(await at.edit({ action: 'remove', n: 2 })).toHaveProperty('edited')
    expect(await at.edit({ action: 'patch', n: 1, patch: { ops: [{ op: 'change_step', step: TESTS, name: 'test it', instruction: text }] } })).toHaveProperty('edited')
  })
})

describe('what the review of the build found', () => {
  it('a name with a full stop in a reference moves no error to another sentence', async () => {
    const at = await project()
    await at.edit({ action: 'add', change: 'number the stage', purpose: 'p', ops: [{ op: 'change_stage', stage: 'review', name: '2. review' }] })
    await at.edit({ ...MIXED, ops: [{ op: 'change_step', step: TESTS, instruction: `Run the tests, following {{rule test green}}, before {{stage "2. review"}}. ${A} Say so.` }] })
    expect(await at.handIn(reviewWith([ERROR_A]))).toContain(`"${A}"`)
    expect((await at.refusal()).errors).toMatchObject([{ text: A, sentences: [A] }])
    await at.says(await at.overruleLine(1))
    expect(await at.handIn()).toMatchObject({ owner_keeps: [{ at: AT, sentence: A }] })
  })

  it('a rebase adds and drops no release', async () => {
    const at = await project()
    await at.edit(MIXED)
    await at.handIn(reviewWith([ERROR_A]))
    await at.says(await at.overruleLine(1))
    await at.handIn()
    await at.approveAndApply()
    const gate = { op: 'change_step', step: TESTS, gate: 'owner' }
    const release = { op: 'release_sentence', at: TESTS, sentence: A }
    await at.edit({ action: 'add', change: 'another gate', purpose: 'p', ops: [gate] })
    expect(await at.stage({ action: 'rebase', changes: [{ n: 1, ops: [gate, release] }] })).toMatch(/would do something else/)
    await at.edit({ action: 'patch', n: 1, patch: { ops: [gate, release] } })
    expect(await at.stage({ action: 'rebase', changes: [{ n: 1, ops: [gate] }] })).toMatch(/would do something else/)
    expect(await at.stage({ action: 'rebase', changes: [{ n: 1, ops: [gate, { ...release, at: AT }] }] })).toBeTypeOf('object')
  })

  it('show stages no waiting edit while the overrule is unread, so no words are lost', async () => {
    const at = await project()
    await at.edit(MIXED)
    await at.handIn(reviewWith([ERROR_A]))
    expect(await at.stage(ORDER)).toMatch(/^Not staged/)
    await at.says(await at.overruleLine(1), 'change the workflow so')
    const review = at.ports.reviewer.review
    let calls = 0
    at.ports.reviewer.review = async (request) => {
      if (request.kind === 'owner_words' && ++calls === 1) throw new Error('the reader is down')
      return review(request)
    }
    expect(await at.stage({ action: 'show' })).toMatchObject({ owner_words_unread: expect.any(String), refused: { errors: [{ sentence: A }] } })
    const shown = await at.stage({ action: 'show' })
    expect(await at.count('stage_overruled')).toBe(1)
    expect(shown.changes).toHaveLength(2)
  })
})

describe('what ends a refusal (T8, T12)', () => {
  it('the note, advice and an edit end it and keep the overrule; a drop throws both away', async () => {
    for (const end of [{ action: 'note', text: 'watch it' }, { action: 'advice', text: 'redo the tests' }, MIXED]) {
      const at = await project()
      await at.edit(MIXED)
      await at.handIn(reviewWith([ERROR_A, ERROR_B]))
      await at.says(await at.overruleLine(1))
      const ended = await at.edit({ ...end, ...(end === MIXED ? { change: 'once more' } : {}) })
      expect(ended, JSON.stringify(ended)).toBeTypeOf('object')
      const shown = await at.stage({ action: 'show' })
      expect(shown).not.toHaveProperty('refused')
      expect(shown.owner_keeps).toEqual([{ at: AT, sentence: A }])
    }
    const at = await project()
    await at.edit(MIXED)
    await at.handIn(reviewWith([ERROR_A, ERROR_B]))
    await at.says(await at.overruleLine(1))
    await at.stage({ action: 'show' })
    const drop = (await at.app().state(at.dir)).staged!.last_edit.event
    await at.says(`decide staged_drop ${drop}: accepted`)
    await at.stage({ action: 'drop' })
    expect((await at.app().state(at.dir)).staged).toBeNull()
    await at.edit(MIXED)
    expect(await at.stage({ action: 'show' })).not.toHaveProperty('owner_keeps')
  })

  it('a new session hears that it was refused, and no work item asks about it', async () => {
    const at = await project()
    await at.edit(MIXED)
    await at.handIn(reviewWith([ERROR_A]))
    const started = JSON.stringify(await at.app().hook(at.dir, 'SessionStart', { session_id: 'new', source: 'startup' }))
    expect(started).toContain('Drillmaster refused its hand-in for 1 error')
    expect(JSON.stringify(await at.call('work_item_status', {}))).not.toContain('overrule')
  })

  it('two hand-ins at the same time store one refusal (T9)', async () => {
    const at = await project()
    await at.edit(MIXED)
    at.ports.reviewer.enqueue('stage_review', reviewWith([ERROR_A]), reviewWith([ERROR_A, ERROR_B]))
    const both = await Promise.all([at.stage({ action: 'hand_in' }), at.stage({ action: 'hand_in' })])
    for (const answer of both) expect(answer).toContain('Not handed in')
    expect(await at.count('stage_hand_in_refused')).toBe(1)
  })
})

describe('notes in what Agent and the gates read (T6d)', () => {
  it('stand in the workflow, and not in the step Agent does, nor in its gate', async () => {
    const at = await project()
    await at.edit({ action: 'add', change: 'say why', purpose: 'p', ops: [{ op: 'change_step', step: TESTS, gate: 'drillmaster', notes: 'A SECRET NOTE on {{rule pr described}}' }, { op: 'change_rule', rule: 'test green', notes: 'A SECRET NOTE' }] })
    await at.handIn(reviewOf())
    await at.approveAndApply()
    expect(await at.firstStep()).toMatchObject({ notes: 'A SECRET NOTE on {{rule pr described}}' })
    const stageView = await at.call('workflow_get', { stage: 'build' })
    expect(stageView.steps[0]).toMatchObject({ notes: expect.stringContaining('SECRET'), rules: [{ ref: expect.stringContaining('test green'), notes: 'A SECRET NOTE' }] })
    expect(JSON.stringify(await at.call('workflow_find', { text: 'secret' }))).toContain('SECRET')
    const started = await at.call('work_item_start', { key: '#1', title: 't', description: 'd' })
    expect(JSON.stringify(started)).toContain('run the tests')
    expect(JSON.stringify(started)).not.toContain('SECRET')
    for (const request of at.ports.reviewer.requests.filter(({ kind }) => kind !== 'stage_review' && kind !== 'owner_words')) expect(request.prompt).not.toContain('SECRET')
  })
})

describe('what the log keeps of it (D9, D12)', () => {
  it('gives both as records with names, stores them with the judgements, and publishes them at once', async () => {
    const at = await project()
    await at.edit(MIXED)
    await at.handIn(reviewWith([ERROR_A]))
    await at.says(await at.overruleLine(1))
    await at.stage({ action: 'show' })
    const { records } = await at.call('query_logs', { kinds: ['stage_hand_in_refused', 'stage_overruled'] })
    expect(records.map((record: any) => record.kind).sort()).toEqual(['stage_hand_in_refused', 'stage_overruled'])
    const refused = records.find((record: any) => record.kind === 'stage_hand_in_refused')
    expect(JSON.stringify(refused)).toContain(A)
    expect(JSON.stringify(refused)).toContain(JSON.stringify(TESTS).slice(1, -1))
    const own = (await at.events()).filter((event) => ['stage_hand_in_refused', 'stage_overruled'].includes(event.type))
    expect(own.map(eventFolder)).toEqual(['drillmaster', 'drillmaster'])
    expect(own.every((event) => isPublishMoment(event))).toBe(true)
  })
})

describe('a hand-in from before this version (T13)', () => {
  it('can be approved and applied', async () => {
    const at = await project()
    await at.edit(MIXED)
    await at.handIn(reviewOf())
    expect((await at.events()).at(-1)).toMatchObject({ type: 'stage_handed_in', review: 'Nothing to add.' })
    at.restart()
    expect(await at.approveAndApply()).toMatchObject({ workflow_version: '3.1.0' })
  })
})
