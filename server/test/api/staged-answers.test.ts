import { describe, expect, it } from 'vitest'
import { folderKey } from '../../src/adapters/projects.js'
import { Drillmaster } from '../../src/app.js'
import { stagedEditKey, stagedEditOf } from '../../src/core/questions.js'
import { applyWorkflowOps, WorkflowOp } from '../../src/core/retro.js'
import type { WorkflowDocument } from '../../src/core/workflow.js'
import { VERSION } from '../../src/version.js'
import TOOL_INPUTS from '../fixtures/toolInputs032.json' with { type: 'json' }
import { LARGE_CHANGES, LARGE_WORKFLOW } from '../fixtures/largeStage.js'
import { ownerAsksToStage, ownerDecides, reviewOf, seedWorkflow, testPorts, testWorkflow, WORKFLOW_3 } from '../helpers.js'

// Round 38 (issue #109): workflow_stage answers in short, and Agent opens what it needs.
const TESTS = 'build "run the tests"'
const PR = 'build "say what the pull request changes"'

type Args = Record<string, unknown>
const step = (change: string, instruction: string, at = TESTS) => ({ action: 'add', change, purpose: `why ${change}`, ops: [{ op: 'change_step', step: at, instruction }] })
const TWICE = step('run the tests twice', 'Run npm test twice. Follow {{rule test green}}.')
const LINT = { action: 'add', change: 'lint before the PR', purpose: 'Owner fixed lint', ops: [{ op: 'add_step', stage: 'build', after: TESTS, step: { name: 'lint', instruction: 'Run the linter.', gate: 'self', report: [] } }] }
const DESCRIBE = step('describe the PR better', 'Say what the PR changes and why. Follow {{rule pr described}}.', PR)
const BROKEN = step('follow the naming rule', 'Say what the PR changes. Follow {{rule pr described}} and {{rule pr naming}}.', PR)
const NAMING = { action: 'add', change: 'add the naming rule', purpose: 'p', ops: [{ op: 'add_rule', policy: 'pr', rule: { name: 'naming', rule: 'the title names the change', verified_by: 'reading it' } }] }
const LOSES_RULE = step('run the tests, unchecked', 'Run npm test.')

let projects = 0
async function project(workflow: WorkflowDocument = WORKFLOW_3) {
  const dir = `/projects/staged-answers-${++projects}`
  const ports = testPorts()
  await seedWorkflow(ports, dir, workflow)
  const app = new Drillmaster(ports)
  const events = async () => (await ports.store.read(folderKey(dir))) as any[]
  const call = async (tool: string, args: Args = {}) => {
    const result = await app.callTool(dir, tool, args)
    return result.isError ? (result.content[0] as { text: string }).text : (result.structuredContent as any)
  }
  const stage = (args: Args) => call('workflow_stage', args)
  /** An edit that Owner asked for just before it. */
  const edit = async (args: Args) => {
    await ownerAsksToStage(app, dir)
    return stage(args)
  }
  /** Agent asks Owner about one edit; then Owner's one line names it and what `args` asks, and Agent calls that. */
  const withWaiting = async (waiting: Args, args: Args) => {
    await app.hook(dir, 'UserPromptSubmit', { session_id: 's1', prompt: 'let me think' })
    ports.reviewer.enqueue('owner_words', { decided: [] })
    expect(await stage(waiting)).toMatch(/^Not staged/)
    await app.hook(dir, 'UserPromptSubmit', { session_id: 's1', prompt: 'do the first thing, and do the second thing' })
    const line = (await events()).findLast((event) => event.type === 'work_trace').id
    const key = (edited: Args) => `staged_edit ${stagedEditKey(stagedEditOf(edited))}`
    const accepted = [{ question: key(waiting), decision: 'accepted', event: line, quote: 'do the first thing' }]
    const isEdit = ['add', 'patch', 'remove'].includes(args.action as string)
    const second = { question: key(args), decision: 'accepted', event: line, quote: 'do the second thing' }
    ports.reviewer.enqueue('owner_words', { decided: isEdit ? [...accepted, second] : accepted })
    if (isEdit) ports.reviewer.enqueue('owner_words', { decided: [second] })
    return stage(args)
  }
  const handIn = async () => {
    ports.reviewer.enqueue('stage_review', reviewOf())
    return stage({ action: 'hand_in' })
  }
  /** A version another machine applied, imported here. */
  const moveTo = async (moved: WorkflowDocument) => {
    const log = await events()
    await ports.store.append(folderKey(dir), { id: `other_${log.length}`, at: new Date(Date.parse(log.at(-1).at) + 500).toISOString(), drillmaster_version: VERSION, type: 'workflow_changed', workflow: moved, reason: 'from another machine' } as any)
  }
  return { app, dir, ports, events, call, stage, edit, withWaiting, handIn, moveTo }
}
const moved = (...ops: unknown[]) => applyWorkflowOps(WORKFLOW_3, ops.map((op) => WorkflowOp.parse(op)))
const size = (answer: unknown) => JSON.stringify(answer).length

describe('an edit answers with what it staged (T1, T2)', () => {
  it('says its own row, and nothing of the other changes, on ten large ones', async () => {
    const at = await project(LARGE_WORKFLOW)
    const sizes: number[] = []
    for (const [index, change] of LARGE_CHANGES.entries()) {
      const added = await at.edit({ action: 'add', ...change })
      expect(added).toEqual({ edited: [{ edit: 'add', n: index + 1, change: change.change, level: 'major' }], changes: index + 1, after_version: '2.0.0', decided_in_chat: [expect.any(String)], note: expect.any(String) })
      sizes.push(size(added))
    }
    const purpose = `Owner said it in full. ${'And more. '.repeat(300)}`
    const patched = await at.edit({ action: 'patch', n: 4, patch: { purpose } })
    expect(patched).toMatchObject({ edited: [{ edit: 'patch', n: 4, change: LARGE_CHANGES[3]!.change, level: 'major' }], changes: 10 })
    const removed = await at.edit({ action: 'remove', n: 10 })
    expect(removed).toMatchObject({ edited: [{ edit: 'remove', n: 10, change: LARGE_CHANGES[9]!.change }], changes: 9 })
    expect(removed.edited[0]).not.toHaveProperty('level')
    expect(removed.note).toMatch(/^A yes stages one change/)
    for (const [answer, own] of [[patched, 3], [removed, 9]] as const) {
      const text = JSON.stringify(answer)
      expect(text).not.toContain('Read the issue')
      expect(text).not.toContain('And more.')
      expect(LARGE_CHANGES.filter((change) => text.includes(change.change)).map((change) => change.change)).toEqual([LARGE_CHANGES[own]!.change])
    }
    for (const length of [...sizes, size(patched), size(removed)]) expect(length).toBeLessThan(1_000)
    expect(sizes.at(-1)! - sizes[0]!).toBeLessThanOrEqual(100)
    for (const list of [await at.stage({ action: 'show' }), await at.handIn()]) {
      expect(list.changes).toHaveLength(9)
      expect(JSON.stringify(list)).not.toContain('"ops"')
      expect(list).not.toHaveProperty('warnings')
    }
  })

  it('names the parts a patch changed, not their texts, while the question to Owner has them whole', async () => {
    const at = await project()
    await at.edit(TWICE)
    const patch = { action: 'patch', n: 1, patch: { change: 'run them twice', purpose: 'flaky ones slip through' } }
    expect(await at.stage(patch)).toMatch(/Ask Owner: "Do you want to change the staged change "run the tests twice": its line to "run them twice", its purpose to "flaky ones slip through"\?"/)
    const patched = await at.edit(patch)
    expect(patched.decided_in_chat).toEqual([expect.stringContaining('Owner agreed to change its line and its purpose in the staged change "run the tests twice"')])
    expect(JSON.stringify(patched)).not.toContain('flaky ones slip through')
    expect(patched.edited).toMatchObject([{ change: 'run them twice' }])
  })
})

describe("a call that also stages Agent's waiting question (T3)", () => {
  it('gives a row for each add, with its own number', async () => {
    const at = await project()
    const both = await at.withWaiting(TWICE, LINT)
    expect(both).toMatchObject({ edited: [{ edit: 'add', n: 1, change: 'run the tests twice' }, { edit: 'add', n: 2, change: 'lint before the PR' }], changes: 2 })
    expect(both.decided_in_chat).toHaveLength(2)
  })

  it('gives the numbers as they stand after a waiting remove moved them', async () => {
    const at = await project()
    await at.edit(TWICE)
    await at.edit(DESCRIBE)
    const both = await at.withWaiting({ action: 'remove', n: 1 }, LINT)
    expect(both).toMatchObject({ edited: [{ edit: 'remove', n: 1, change: 'run the tests twice' }, { edit: 'add', n: 2, change: 'lint before the PR' }], changes: 2 })
    expect(both.note).toMatch(/^Each later change now has one number less\./)
  })

  it('gives a change that was patched and then taken out the number it had, and no level', async () => {
    const at = await project()
    await at.edit(TWICE)
    await at.edit(DESCRIBE)
    const both = await at.withWaiting({ action: 'patch', n: 2, patch: { purpose: 'newer' } }, { action: 'remove', n: 2 })
    expect(both.edited).toEqual([{ edit: 'patch', n: 2, change: 'describe the PR better' }, { edit: 'remove', n: 2, change: 'describe the PR better' }])
  })

  it('says so with a note as the call', async () => {
    const at = await project()
    await at.edit(TWICE)
    const noted = await at.withWaiting(DESCRIBE, { action: 'note', text: 'fewer reruns' })
    expect(noted).toEqual({
      version_note: 'fewer reruns',
      edited: [{ edit: 'add', n: 2, change: 'describe the PR better', level: 'minor' }],
      changes: 2,
      after_version: '3.1.0',
      decided_in_chat: [expect.stringContaining('describe the PR better')],
    })
  })

  it('says that the changes do not apply, when the call took out what the waiting one changes', async () => {
    const at = await project()
    await at.edit(LINT)
    const both = await at.withWaiting(step('lint all', 'Lint all files.', 'build lint'), { action: 'remove', n: 1 })
    expect(both.edited).toEqual([{ edit: 'add', n: 1, change: 'lint all', level: '?' }, { edit: 'remove', n: 1, change: 'lint before the PR' }])
    expect(both.does_not_apply).toMatch(/Change 1 \("lint all"\) doesn't apply: There is no step build lint/)
    expect(both).not.toHaveProperty('after_version')
    expect(both).not.toHaveProperty('warnings')

    // What can still be read and written then (T7, T10).
    const shown = await at.stage({ action: 'show' })
    expect(shown).toMatchObject({ does_not_apply: both.does_not_apply, changes: [{ n: 1, change: 'lint all', level: '?' }] })
    expect(shown).not.toHaveProperty('after_version')
    expect(await at.stage({ action: 'show', n: 1 })).toMatchObject({ level: '?', ops: [{ op: 'change_step', step: 'build lint' }] })
    expect(await at.stage({ action: 'note', text: 'n' })).toEqual({ version_note: 'n', does_not_apply: both.does_not_apply })
    expect(await at.call('workflow_get', { version: 'staged' })).toMatch(/The staged changes do not apply.*There is no step build lint/)
  })
})

describe('taking changes out, and withdrawing a hand-in (T4, T6)', () => {
  it('says that nothing is staged after the last one, and that later ones moved after an earlier one', async () => {
    const at = await project()
    await at.edit(TWICE)
    await at.edit(DESCRIBE)
    expect((await at.edit({ action: 'remove', n: 1 })).note).toBe('Each later change now has one number less.')
    const last = await at.edit({ action: 'remove', n: 1 })
    expect(last).toEqual({ edited: [{ edit: 'remove', n: 1, change: 'describe the PR better' }], staged: null, decided_in_chat: [expect.any(String)] })
  })

  it('says once that a hand-in is withdrawn, at each call that does it, and never when none was out', async () => {
    const at = await project()
    const times = (answer: unknown) => JSON.stringify(answer).split('is withdrawn').length - 1
    expect(times(await at.edit(TWICE))).toBe(0)
    expect(await at.stage({ action: 'note', text: 'a' })).toEqual({ version_note: 'a', after_version: '3.1.0' })
    expect(await at.stage({ action: 'advice', text: 'b' })).toEqual({ redo_advice: 'b', after_version: '3.1.0' })
    await at.handIn()
    expect(times(await at.edit(DESCRIBE))).toBe(1)
    await at.handIn()
    expect(await at.stage({ action: 'note', text: 'c' })).toEqual({ version_note: 'c', after_version: '3.1.0', note: 'Hand-in 2 is withdrawn.' })
    await at.handIn()
    expect(await at.stage({ action: 'advice', text: '' })).toEqual({ after_version: '3.1.0', note: 'The redo advice is removed. Hand-in 3 is withdrawn.' })
    expect(await at.stage({ action: 'note', text: '' })).toEqual({ after_version: '3.1.0', note: 'The note is removed.' })
    await at.handIn()
    await at.moveTo(moved({ op: 'change_step', step: PR, name: 'say what the PR changes' }))
    const rebased = await at.stage({ action: 'rebase', changes: [{ n: 2, ops: [{ op: 'change_step', step: 'build "say what the PR changes"', instruction: DESCRIBE.ops[0]!.instruction }] }] })
    expect(rebased).toMatchObject({ rebased: [2], note: expect.stringMatching(/^The staged change is now on workflow \S+ Hand-in 4 is withdrawn\.$/) })
    expect(rebased).not.toHaveProperty('workflow_moved')
  })

  it('writes nothing on a rebase with nothing to do, and the hand-in stands', async () => {
    const at = await project()
    await at.edit(TWICE)
    await at.handIn()
    const before = (await at.events()).length
    expect(await at.stage({ action: 'rebase' })).toEqual({ rebased: [], after_version: '3.1.0', note: 'The staged change is already on workflow 3.0.0: nothing changed.' })
    expect((await at.events()).length).toBe(before)
    expect((await at.stage({ action: 'show' })).hand_in).toMatchObject({ n: 1 })
  })
})

describe('what stands in the way (T5)', () => {
  it('is in the answer of the edit that breaks something, and gone after the one that mends it', async () => {
    const at = await project()
    expect((await at.edit(BROKEN)).before_hand_in).toContain('{{rule pr naming}}')
    expect(await at.stage({ action: 'show' })).toHaveProperty('before_hand_in')
    expect(await at.edit(NAMING)).not.toHaveProperty('before_hand_in')
  })

  it('says that the workflow moved, with the list of what moved only in show', async () => {
    const at = await project()
    await at.edit(TWICE)
    await at.moveTo(moved({ op: 'change_step', step: PR, name: 'say what the PR changes' }))
    const noted = await at.stage({ action: 'note', text: 'n' })
    expect(noted.workflow_moved).toEqual({ from: '3.0.0', to: expect.any(String), note: expect.stringMatching(/show \{n\}.*rebase.*workflow_stage show lists what moved/) })
    const shown = await at.stage({ action: 'show' })
    expect(shown.workflow_moved).toMatchObject({ from: '3.0.0', edits: expect.anything() })
    expect(JSON.stringify(shown.workflow_moved.edits)).toContain('say what the PR changes')
  })
})

describe('show, and show {n} (T7)', () => {
  it('lists the changes, and gives one with its operations', async () => {
    const at = await project()
    await at.edit(TWICE)
    await at.edit(LINT)
    expect(await at.stage({ action: 'show' })).toEqual({
      hand_in: null,
      changes: [{ n: 1, change: TWICE.change, purpose: TWICE.purpose, level: 'minor' }, { n: 2, change: LINT.change, purpose: LINT.purpose, level: expect.any(String) }],
      staged_on: '3.0.0',
      after_version: expect.any(String),
      level: expect.any(String),
      note: expect.stringMatching(/show \{n\}.*version "staged"/),
    })
    expect(await at.stage({ action: 'show', n: 2 })).toEqual({ n: 2, change: LINT.change, purpose: LINT.purpose, level: expect.any(String), ops: LINT.ops })
    expect(await at.stage({ action: 'show', n: 99 })).toBe('There is no change 99: the staged change has 2.')
  })

  it("records Owner's answer at show {n} too, also when there is no such change", async () => {
    for (const n of [1, 99]) {
      const at = await project()
      await at.edit(TWICE)
      await at.handIn()
      await at.app.hook(at.dir, 'UserPromptSubmit', { session_id: 's1', prompt: 'decide staged_change hand-in 1: accepted' })
      const shown = await at.stage({ action: 'show', n })
      if (n === 1) expect(shown).toMatchObject({ decided_in_chat: [expect.stringContaining('Owner approved workflow 3.1.0')], n: 1, ops: TWICE.ops })
      else expect(shown).toMatch(/^Owner approved workflow 3\.1\.0 .*There is no change 99/)
      expect((await at.app.state(at.dir)).staged!.hand_in!.decided).toBe('approved')
    }
  })

  it('gives the waiting question whole when nothing is staged', async () => {
    const at = await project()
    expect(await at.stage({ action: 'show', n: 1 })).toBe('Nothing is staged yet.')
    await at.stage(TWICE)
    expect(await at.stage({ action: 'show' })).toMatchObject({ staged: null, waiting_question: { ask: expect.stringContaining('run the tests twice'), ops: TWICE.ops } })
  })
})

describe('warnings in the answers', () => {
  it('are in the edit that brought them, and all of them in show and hand_in', async () => {
    const at = await project()
    const lost = await at.edit(LOSES_RULE)
    expect(lost.warnings).toEqual([expect.stringContaining('test green')])
    // The rule is checked elsewhere now, so the hand-in is not held up by an unused rule.
    expect(await at.edit(step('test in the PR', 'Say what the PR changes. Follow {{rule pr described}} and {{rule test green}}.', PR))).not.toHaveProperty('warnings')
    expect((await at.stage({ action: 'show' })).warnings).toEqual(lost.warnings)
    expect((await at.handIn()).warnings).toEqual(lost.warnings)
  })
})

describe('hand_in (T9)', () => {
  it('gives the hand-in first, then what show gives, each thing once', async () => {
    const at = await project()
    await at.edit(TWICE)
    await at.stage({ action: 'note', text: 'fewer reruns' })
    at.ports.reviewer.enqueue('owner_words', { decided: [] })
    await at.stage(DESCRIBE)
    at.ports.reviewer.enqueue('stage_review', { ...reviewOf(), review: 'Say which tests.' })
    const handedIn = await at.stage({ action: 'hand_in' })
    expect(Object.keys(handedIn)[0]).toBe('hand_in')
    expect(handedIn.hand_in).toEqual({ n: 1, version: '3.1.0', review: 'Say which tests.', decided: null })
    expect(handedIn.waiting_question).toMatch(/^You asked Owner to change the Drillmaster workflow: describe the PR better\./)
    expect(handedIn.waiting_for_owner).toEqual([{ header: 'Workflow 3.1.0', question: expect.any(String) }])
    for (const text of ['Say which tests.', 'fewer reruns']) expect(JSON.stringify(handedIn).split(text).length - 1).toBe(1)

    const shown = await at.stage({ action: 'show' })
    expect(shown.waiting_question).toMatchObject({ change: 'describe the PR better', ops: DESCRIBE.ops })
    const { note: _handInNote, waiting_question: _line, ...rest } = handedIn
    const { note: _showNote, waiting_question: _whole, ...same } = shown
    expect(same).toEqual(rest)
  })

  it("says why Owner's words did not decide it", async () => {
    const at = await project()
    await at.edit(TWICE)
    await at.handIn()
    await at.app.hook(at.dir, 'UserPromptSubmit', { session_id: 's1', prompt: 'what does it do?' })
    at.ports.reviewer.enqueue('owner_words', { decided: [], undecided: [{ question: 'staged_change hand-in 1', why: 'Owner asked what it does.' }] })
    const [waiting] = (await at.stage({ action: 'show' })).waiting_for_owner
    expect(Object.keys(waiting)).toEqual(['header', 'question', 'still_waiting_because'])
  })
})

describe('the workflow as the staged changes leave it (T10)', () => {
  it('gives a step, stage, rule and policy after two changes of it, and writes no event', async () => {
    const at = await project()
    await at.edit(TWICE)
    await at.edit(step('and say so', 'Run npm test twice, and say so. Follow {{rule test green}}.'))
    await at.edit(NAMING)
    await at.edit({ action: 'add', change: 'names are short', purpose: 'p', ops: [{ op: 'change_rule', rule: 'pr naming', text: 'names are short' }] })
    const before = (await at.events()).length
    const found = await at.call('workflow_find', { refs: [`step ${TESTS}`, 'stage build', 'rule pr naming', 'policy pr'], version: 'staged' })
    expect(found).toMatchObject({ version: '3.1.0', staged: true, staged_on: '3.0.0', parts: [{ instruction: expect.stringContaining('twice, and say so') }, { kind: 'stage' }, { rule: 'names are short' }, { kind: 'policy' }] })
    expect(JSON.stringify(found.parts[3])).toContain('names are short')
    expect(await at.call('workflow_get', { stage: 'build', version: 'staged' })).toMatchObject({ kind: 'stage', version: '3.1.0', staged: true, staged_on: '3.0.0', steps: [{ instruction: expect.stringContaining('twice, and say so') }, {}] })
    expect((await at.call('workflow_get', { full: true, version: 'staged' })).workflow.version).toBe('3.1.0')
    expect((await at.events()).length).toBe(before)
    // As it is without it: the latest, unmarked.
    const latest = await at.call('workflow_find', { refs: [`step ${TESTS}`] })
    expect(latest).toMatchObject({ version: '3.0.0' })
    expect(latest).not.toHaveProperty('staged')
    // A read by the number it will have says how to read it.
    for (const tool of ['workflow_get', 'workflow_find']) expect(await at.call(tool, { version: '3.1.0', ...(tool === 'workflow_find' ? { text: 'tests' } : {}) })).toBe('There is no workflow version 3.1.0; the latest is 3.0.0. The staged changes make 3.1.0: read it with version "staged".')
  })

  it('gives the objective and measures staged on workflow 0.0.0, with no scoreboard', async () => {
    const at = await project(testWorkflow({ version: '0.0.0', objective: { text: 'ship', measures: ['minutes_per_item'] }, measures: [], labels: [], stages: [], policies: [] }))
    await at.edit({ action: 'add', change: 'a new objective', purpose: 'p', ops: [{ op: 'set_objective', text: 'ship without Owner stepping in' }] })
    await at.edit({ action: 'add', change: 'a build stage', purpose: 'p', ops: [{ op: 'add_stage', name: 'build', purpose: 'it works', steps: [{ name: 'run the tests', instruction: 'Run them.', gate: 'self', report: [] }] }] })
    expect(await at.call('workflow_get', { version: 'staged' })).toMatchObject({ kind: 'overview', staged: true, staged_on: '0.0.0', objective: { text: 'ship without Owner stepping in' }, stages: [{ name: 'build' }], scoreboard: null })
  })

  it('is given though a reference is broken, and refused when nothing is staged', async () => {
    const at = await project()
    for (const tool of ['workflow_get', 'workflow_find']) expect(await at.call(tool, { version: 'staged', ...(tool === 'workflow_find' ? { text: 'tests' } : {}) })).toBe('Nothing is staged, so there is no staged workflow; the latest is 3.0.0.')
    await at.edit(BROKEN)
    expect(JSON.stringify(await at.call('workflow_find', { refs: [`step ${PR}`], version: 'staged' }))).toContain('{{rule pr naming}}')
  })

  it('stands on the version it was staged on when the workflow moved, also when both have one number', async () => {
    const at = await project()
    await at.edit(TWICE)
    const other = applyWorkflowOps(WORKFLOW_3, [WorkflowOp.parse({ op: 'change_step', step: TESTS, instruction: 'Run npm test on Linux. Follow {{rule test green}}.' })])
    expect(other.version).toBe('3.1.0')
    await at.moveTo(other)
    const find = (version: string) => at.call('workflow_find', { refs: [`step ${TESTS}`], version })
    expect(await find('staged')).toMatchObject({ version: '3.1.0', staged: true, staged_on: '3.0.0', workflow_moved: { from: '3.0.0', to: '3.1.0' }, parts: [{ instruction: expect.stringContaining('twice') }] })
    expect(await find('3.1.0')).toMatchObject({ version: '3.1.0', parts: [{ instruction: expect.stringContaining('on Linux') }] })
    // The scoreboard of the version with the same number is not the staged one's.
    expect(await at.call('workflow_get', { version: 'staged' })).toMatchObject({ scoreboard: null })
  })
})

describe('a session with the tool descriptions of 0.32 (T12)', () => {
  it('can make the new calls: n is an integer and version a string there', async () => {
    expect(TOOL_INPUTS.tools.workflow_stage.n.type).toBe('integer')
    for (const tool of ['workflow_get', 'workflow_find'] as const) expect(TOOL_INPUTS.tools[tool].version.type).toBe('string')
  })

  it('has Owner decide on a hand-in as before', async () => {
    const at = await project()
    await at.edit(TWICE)
    await at.handIn()
    expect(await ownerDecides(at.app, at.dir, () => 'Approve')).toMatch(/Owner approved workflow 3\.1\.0/)
  })
})
