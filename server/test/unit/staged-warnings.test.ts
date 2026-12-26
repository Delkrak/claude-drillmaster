import { describe, expect, it } from 'vitest'
import type { StagedChange } from '../../src/core/events.js'
import { applyStagedChanges, broughtWarnings, lossesOf, warningsOf } from '../../src/core/stage.js'
import type { WorkflowDocument } from '../../src/core/workflow.js'
import { testWorkflow, WORKFLOW_3 } from '../helpers.js'

/** A step of each kind the warnings look at: a gate that checks two rules, an Owner gate, an `if` and who may skip. */
const BASE: WorkflowDocument = testWorkflow({
  version: '1.0.0',
  objective: WORKFLOW_3.objective,
  stages: [
    {
      n: 1,
      name: 'build',
      purpose: 'the change works',
      steps: [
        { n: 1, name: 'run the tests', instruction: 'Run npm test. Follow {{rule test green}} and {{rule test named}}.', gate: 'drillmaster', report: [] },
        { n: 2, name: 'try it', instruction: 'Try it by hand. Follow {{policy test}}.', gate: 'self', if: 'ui', report: [] },
      ],
    },
    { n: 2, name: 'review', purpose: 'Owner accepts', if: 'ui', steps: [{ n: 1, name: 'Owner approves', instruction: 'Ask Owner.', gate: 'owner', skippable: 'owner', report: [] }] },
  ],
  policies: [
    { name: 'test', rules: [{ name: 'green', rule: 'npm test is green', verified_by: 'its output' }, { name: 'named', rule: 'a test says what it checks', verified_by: 'the diff' }] },
    { name: 'pr', rules: [{ name: 'described', rule: 'the PR says what it changes', verified_by: 'the PR' }] },
  ],
  labels: [{ name: 'ui', description: 'a screen changes' }, { name: 'docs', description: 'only docs change' }],
})

const changes = (...ops: unknown[][]): StagedChange[] => ops.map((op, index) => ({ change: `change ${index + 1}`, purpose: '', ops: op, added_by: `ev_${index}` }))
const after = (...ops: unknown[][]) => applyStagedChanges(BASE, changes(...ops)).workflow
const warnings = (...ops: unknown[][]) => warningsOf(lossesOf(BASE, after(...ops)))
const instruction = (text: string, step = 'build "run the tests"') => ({ op: 'change_step', step, instruction: text })

describe('the warnings of a staged change (round 38, D5)', () => {
  it('names each rule that a gate no longer checks, dropped by the instruction, with its policy or by itself', () => {
    expect(warnings([instruction('Run npm test. Follow {{rule test named}}.')])).toEqual(['step build "run the tests": no longer checks rule test green'])
    expect(warnings([instruction('Try it.', 'build "try it"')])).toEqual(['step build "try it": no longer checks rule test green, rule test named'])
    expect(warnings([{ op: 'remove_rule', rule: 'test named' }, instruction('Run npm test. Follow {{rule test green}}.')])).toEqual([
      'step build "run the tests": no longer checks rule test named',
      'step build "try it": no longer checks rule test named',
    ])
  })

  it('says the old and the new value of a gate, an if and who may skip a step', () => {
    expect(warnings([{ op: 'change_step', step: 'review "Owner approves"', gate: 'self', skippable: 'no' }])).toEqual(['step review "Owner approves": gate owner -> self', 'step review "Owner approves": skippable owner -> none'])
    expect(warnings([{ op: 'change_step', step: 'build "run the tests"', if: 'not docs', skippable: 'self' }])).toEqual(['step build "run the tests": if none -> not docs', 'step build "run the tests": skippable none -> self'])
    expect(warnings([{ op: 'change_step', step: 'build "try it"', if: '' }])).toEqual(['step build "try it": if ui -> none'])
    expect(warnings([{ op: 'change_stage', stage: 'review', if: 'ui and not docs' }])).toEqual(['stage review: if ui -> ui and not docs'])
  })

  it('names a step that is taken out, with the gate it had, also with its whole stage', () => {
    expect(warnings([{ op: 'remove_step', step: 'build "try it"' }])).toEqual(['step build "try it": taken out, its gate was self'])
    expect(warnings([{ op: 'remove_stage', stage: 'review' }])).toEqual(['step review "Owner approves": taken out, its gate was owner'])
  })

  it('has none for what takes no check or decision away', () => {
    expect(warnings([instruction('Run npm test twice. Follow {{rule test green}}, {{rule test named}} and {{rule pr described}}.')])).toEqual([])
    expect(warnings([{ op: 'add_step', stage: 'build', step: { name: 'lint', instruction: 'Lint.', gate: 'self', if: 'ui', report: [] } }])).toEqual([])
    expect(warnings([{ op: 'change_label', label: 'ui', name: 'screens' }])).toEqual([])
    expect(warnings([{ op: 'change_step', step: 'build "run the tests"', name: 'test it' }, { op: 'change_rule', rule: 'test green', name: 'all green' }])).toEqual([])
    expect(warnings([{ op: 'change_step', step: 'build "try it"', gate: 'owner' }], [{ op: 'change_step', step: 'build "try it"', gate: 'self' }])).toEqual([])
  })

  it('has only what an edit brought: not an old loss of a step with a new name, nor the rest of one it half mended', () => {
    const both = [instruction('Run npm test.')]
    const rename = [{ op: 'change_step', step: 'build "run the tests"', name: 'test it' }]
    const lossOf = (...ops: unknown[][]) => lossesOf(BASE, after(...ops))
    expect(broughtWarnings(lossOf(both), lossOf(both, rename))).toEqual([])
    expect(warnings(both, rename)).toEqual(['step build "test it": no longer checks rule test green, rule test named'])
    expect(broughtWarnings(lossOf(both), lossOf([instruction('Run npm test. Follow {{rule test green}}.')]))).toEqual([])
    // One more lost rule: only that one is new.
    expect(broughtWarnings(lossOf([instruction('Run npm test. Follow {{rule test green}}.')]), lossOf(both))).toEqual(['step build "run the tests": no longer checks rule test green'])
    // Another value of a field that differed already is new.
    expect(broughtWarnings(lossOf([{ op: 'change_step', step: 'review "Owner approves"', gate: 'drillmaster' }]), lossOf([{ op: 'change_step', step: 'review "Owner approves"', gate: 'self' }]))).toEqual(['step review "Owner approves": gate owner -> self'])
  })
})
