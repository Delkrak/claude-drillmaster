import { describe, expect, it } from 'vitest'
import { refusalOfOldCall } from '../../src/app.js'
import type { StagedChange } from '../../src/core/events.js'
import { readable, resolveRef, rulesOfStep, showText, storeText, withNames } from '../../src/core/refs.js'
import { applyWorkflowOps, gateChanges, brokenReferences, InvalidChange, levelOfChange, type WorkflowOp, whyNotReady } from '../../src/core/retro.js'
import { applyStagedChanges, checkEdit, checkRebase } from '../../src/core/stage.js'
import type { WorkflowDocument } from '../../src/core/workflow.js'
import { testWorkflow, WORKFLOW_3 } from '../helpers.js'

const TESTS = 'build "run the tests"'
const PR = 'build "say what the pull request changes"'
const change = (added_by: string, ops: unknown[]): StagedChange => ({ change: added_by, purpose: '', ops, added_by })
const step = (workflow: WorkflowDocument, ref: string) => {
  const { guid } = resolveRef(workflow, ref, { impliedKind: 'step' })
  return workflow.stages.flatMap((stage) => stage.steps).find((candidate) => candidate.guid === guid)!
}
const rules = (workflow: WorkflowDocument, ref: string) => rulesOfStep(workflow, step(workflow, ref)).map((rule) => rule.ref)
const ruleOp = (policy: string, name: string): WorkflowOp => ({ op: 'add_rule', policy, rule: { name, rule: `the ${name} rule`, verified_by: 'reading' } })

describe('names (round 35, T1)', () => {
  const NAMES = ['a b', 'say "it"', 'back\\slash', '{one} {{two}}', 'ends }}', '\\"', "it's", 'step', 'æøå 1.2']

  it.each(NAMES)('writes and reads back %s, in a text and as an argument', (name) => {
    const workflow = testWorkflow({
      version: '1.0.0',
      objective: WORKFLOW_3.objective,
      stages: [{ n: 1, name, purpose: 'p', steps: [{ n: 1, name, instruction: 'Do it.', gate: 'self', report: [] }] }],
      policies: [{ name, rules: [{ name, rule: 'r', verified_by: 'v' }] }],
    })
    const [stage] = workflow.stages
    const refs = [
      { guid: stage!.guid, kind: 'stage' },
      { guid: stage!.steps[0]!.guid, kind: 'step' },
      { guid: workflow.policies[0]!.guid, kind: 'policy' },
      { guid: workflow.policies[0]!.rules[0]!.guid, kind: 'rule' },
    ]
    for (const { guid, kind } of refs) {
      const stored = `See {{${guid}}}, not \\{{ this }}.`
      const shown = showText(workflow, stored)
      expect(shown).not.toContain(guid)
      expect(storeText(workflow, shown)).toBe(stored)
      const typed = shown.slice('See {{'.length, shown.indexOf('}}, not'))
      expect(resolveRef(workflow, typed).guid).toBe(guid)
      if (kind === 'step') expect(resolveRef(workflow, typed.replace(/^step /, ''), { impliedKind: 'step' }).guid).toBe(guid)
    }
  })

  it('matches the exact name first, then without regard to capitals', () => {
    expect(resolveRef(WORKFLOW_3, 'rule PR Described').ref).toBe('rule pr described')
    expect(() => applyWorkflowOps(WORKFLOW_3, [{ op: 'change_step', step: PR, name: 'Run The Tests' }])).toThrow(InvalidChange)
  })
})

describe('following a rename and a move (round 35, T2)', () => {
  const linked = applyWorkflowOps(WORKFLOW_3, [{ op: 'change_step', step: PR, instruction: `Follow {{rule pr described}} after {{step ${TESTS}}} of {{stage build}}, with {{policy test}}.` }])
  const named = applyWorkflowOps(linked, [
    { op: 'change_step', step: TESTS, name: 'test it' },
    { op: 'change_stage', stage: 'build', name: 'make' },
    { op: 'change_policy', policy: 'test', name: 'checks' },
    { op: 'change_rule', rule: 'pr described', name: 'explained' },
  ])
  // The step moves to the other stage too.
  const [make, review] = named.stages
  const [moved, ...stay] = make!.steps
  const renumber = (steps: typeof stay) => steps.map((each, index) => ({ ...each, n: index + 1 }))
  const renamed: WorkflowDocument = { ...named, stages: [{ ...make!, steps: renumber(stay) }, { ...review!, steps: renumber([moved!, ...review!.steps]) }] }

  it('shows the new names in each text, and an older version its own', () => {
    const text = (workflow: WorkflowDocument) => readable(workflow).stages[0]!.steps.at(-1)!.instruction
    expect(text(renamed)).toBe('Follow {{rule pr explained}} after {{step review "test it"}} of {{stage make}}, with {{policy checks}}.')
    expect(text(linked)).toBe(`Follow {{rule pr described}} after {{step ${TESTS}}} of {{stage build}}, with {{policy test}}.`)
  })

  it('shows an old event with the new names', () => {
    const rule = linked.policies.find((policy) => policy.name === 'pr')!.rules[0]!.guid
    const event = { stage: 1, step: 1, step_guid: step(linked, TESTS).guid, rule }
    expect(withNames([renamed, linked], event)).toEqual({ stage: 'review', step: 'review "test it"', rule: 'pr explained' })
    expect(withNames([linked], event)).toEqual({ stage: 'build', step: TESTS, rule: 'pr described' })
  })

  it('is no change to a step that refers to what was renamed', () => {
    const after = applyWorkflowOps(linked, [{ op: 'change_policy', policy: 'test', name: 'checks' }])
    expect(levelOfChange(linked, after, [{ op: 'change_policy', policy: 'test', name: 'checks' }])).not.toBe('major')
    expect(applyStagedChanges(linked, [change('a', [{ op: 'change_policy', policy: 'test', name: 'checks' }])]).effects[0]!.steps).toEqual([])
  })
})

describe('attaching rules (round 35, T3)', () => {
  it('attaches one rule, or each rule of a policy, once and in the order of the text', () => {
    const more = applyWorkflowOps(WORKFLOW_3, [ruleOp('test', 'red first'), { op: 'change_step', step: PR, instruction: 'Follow {{rule test "red first"}}, {{rule pr described}} and {{policy test}}.' }])
    expect(rules(more, PR)).toEqual(['test "red first"', 'pr described', 'test green'])
    // The order of the policies and rules comes from the steps (D8).
    expect(readable(more).policies.map((policy) => [policy.name, policy.rules.map((rule) => rule.name)])).toEqual([['test', ['green', 'red first']], ['pr', ['described']]])
  })

  it('a rule added to a policy is major when a step uses the policy, and says at which step', () => {
    const base = applyWorkflowOps(WORKFLOW_3, [{ op: 'change_step', step: PR, instruction: 'Follow {{policy pr}}.' }])
    const result = applyStagedChanges(base, [change('naming', [ruleOp('pr', 'naming')])])
    expect(result.level).toBe('major')
    expect(gateChanges(base, result.workflow).map((gate) => gate.line).join('\n')).toContain(`step ${PR}: now also checks rule pr naming`)
    expect(rules(result.workflow, PR)).toEqual(['pr described', 'pr naming'])
  })

  it('counts a step as changed by its own rules only (D10)', () => {
    const base = applyWorkflowOps(WORKFLOW_3, [ruleOp('pr', 'naming'), { op: 'change_step', step: TESTS, instruction: 'Follow {{rule test green}} and {{rule pr naming}}.' }])
    const { effects } = applyStagedChanges(base, [change('a', [{ op: 'change_rule', rule: 'pr naming', text: 'names are short' }])])
    expect(effects[0]!.steps).toEqual([step(base, TESTS).guid])
  })

  it('refuses rules in an operation, with what to write instead', () => {
    expect(refusalOfOldCall('workflow_stage', { action: 'add', change: 'c', purpose: 'p', ops: [{ op: 'change_step', step: PR, rules: ['pr described'] }] })).toMatch(/\{\{rule/)
  })
})

describe('staging (round 35, T4)', () => {
  it('stages a reference to a part that is not there yet, and mends it with a later change', () => {
    const early = change('early', [{ op: 'change_step', step: PR, instruction: 'Follow {{rule pr described}} and {{rule pr naming}}.' }])
    const broken = applyStagedChanges(WORKFLOW_3, [early]).workflow
    expect(brokenReferences(broken)).toEqual([`the instruction of step ${PR} has "{{rule pr naming}}", which names nothing in the workflow`])
    expect(whyNotReady(broken)).toMatch(/not ready/)
    const mended = applyStagedChanges(WORKFLOW_3, [early, change('rule', [ruleOp('pr', 'naming')])]).workflow
    expect(whyNotReady(mended)).toBeUndefined()
    expect(rules(mended, PR)).toEqual(['pr described', 'pr naming'])
  })

  it('names a reference to a removed part, and a rule no step uses', () => {
    const linked = applyWorkflowOps(WORKFLOW_3, [{ op: 'change_step', step: PR, instruction: `Follow {{rule pr described}} after {{step ${TESTS}}}.` }])
    const why = whyNotReady(applyWorkflowOps(linked, [{ op: 'remove_step', step: TESTS }]), [linked])!
    expect(why).toContain(`the instruction of step ${PR} refers to step ${TESTS}, which is removed.`)
    expect(why).toContain('rule test green is used by no step.')
  })

  it('says how to write braces that are no reference', () => {
    const braces = applyWorkflowOps(WORKFLOW_3, [{ op: 'change_step', step: PR, instruction: 'Follow {{rule pr described}}. Use ${{ github.ref }}.' }])
    expect(whyNotReady(braces)).toContain('\\{{')
    const escaped = applyWorkflowOps(WORKFLOW_3, [{ op: 'change_step', step: PR, instruction: 'Follow {{rule pr described}}. Use $\\{{ github.ref }}.' }])
    expect(whyNotReady(escaped)).toBeUndefined()
  })
})

describe('edits and rebases (round 35, T5)', () => {
  const addLint = { op: 'add_step', stage: 'build', after: '0', step: { name: 'lint', instruction: 'Lint.', gate: 'self', report: [] } }
  const useLint = change('use', [{ op: 'change_step', step: PR, instruction: 'Follow {{rule pr described}} after {{step build lint}}.' }])

  it('an edit that puts a new step before others changes no other operation', () => {
    const before = [change('lint', [addLint]), useLint]
    const format = { ...addLint, step: { ...addLint.step, name: 'format' } }
    const amended = [change('lint', [format, addLint]), useLint]
    const guidOf = (changes: StagedChange[]) => step(applyStagedChanges(WORKFLOW_3, changes).workflow, 'build lint').guid
    expect(guidOf(amended)).toBe(guidOf(before))
    expect(() => checkEdit(WORKFLOW_3, before, amended, 1)).not.toThrow()
  })

  it('a reference to a part that a change adds works again when that change is taken out and added again', () => {
    const without = applyStagedChanges(WORKFLOW_3, [useLint]).workflow
    expect(brokenReferences(without)).toHaveLength(1)
    const again = applyStagedChanges(WORKFLOW_3, [useLint, change('lint again', [addLint])]).workflow
    expect(brokenReferences(again)).toEqual([])
    expect(showText(again, step(again, PR).instruction)).toContain('{{step build lint}}')
  })

  it('refuses a rebase that would hit another part, or drop a rule the other version added', () => {
    const swapped = applyWorkflowOps(WORKFLOW_3, [
      { op: 'change_step', step: TESTS, name: 'old tests' },
      { op: 'add_step', stage: 'build', step: { name: 'run the tests', instruction: 'Run others.', gate: 'self', report: [] } } as WorkflowOp,
    ])
    const report = [change('report', [{ op: 'change_step', step: TESTS, report: ['totals'] }])]
    expect(() => checkRebase(WORKFLOW_3, report, { ...swapped, version: '4.0.0' }, report)).toThrow(/Not rebased/)

    const stricter = applyWorkflowOps(WORKFLOW_3, [ruleOp('pr', 'naming'), { op: 'change_step', step: PR, instruction: 'Write it. Follow {{policy pr}}.' }])
    const rewrite = [change('rewrite', [{ op: 'change_step', step: PR, instruction: 'Write it well. Follow {{rule pr described}}.' }])]
    expect(() => checkRebase(WORKFLOW_3, rewrite, { ...stricter, version: '4.0.0' }, rewrite)).toThrow(/Not rebased/)
  })
})
