import { describe, expect, it } from 'vitest'
import { applyWorkflowOps } from '../../src/core/retro.js'
import { describeWorkflowChange, stepUnchanged } from '../../src/core/updates.js'
import { WORKFLOW_3, testWorkflow } from '../helpers.js'

const guidOf = (stage: number, step: number) => WORKFLOW_3.stages[stage - 1]!.steps[step - 1]!.guid

describe('what an update compares', () => {
  it('reads no step setting update: two old versions that differ only in it have the same step (round 33, D20)', () => {
    const withUpdate = (update: string, version: string) => {
      const workflow = structuredClone(WORKFLOW_3) as unknown as { version: string; stages: { steps: Record<string, unknown>[] }[] }
      workflow.version = version
      workflow.stages[0]!.steps[0]!.update = update
      return testWorkflow(workflow)
    }
    const minor = withUpdate('minor', '3.0.0')
    expect(minor.stages[0]!.steps[0]).not.toHaveProperty('update')
    expect(stepUnchanged(minor, withUpdate('none', '3.1.0'), guidOf(1, 1))).toBe(true)
  })

  it('counts a change to the step, its stage or the policy of its rules as a change, and nothing else', () => {
    const renamedStage = applyWorkflowOps(WORKFLOW_3, [{ op: 'change_stage', stage: 'build', name: 'make' }])
    // A name is only a name: nothing about the step changed (round 35, D7).
    expect(stepUnchanged(WORKFLOW_3, renamedStage, guidOf(1, 1))).toBe(true)
    expect(stepUnchanged(WORKFLOW_3, applyWorkflowOps(WORKFLOW_3, [{ op: 'change_stage', stage: 'build', purpose: 'it is made' }]), guidOf(1, 1))).toBe(false)
    const reworded = applyWorkflowOps(WORKFLOW_3, [{ op: 'change_rule', rule: 'pr described', text: 'the PR says what and why' }])
    expect(stepUnchanged(WORKFLOW_3, reworded, guidOf(1, 1))).toBe(true)
    expect(stepUnchanged(WORKFLOW_3, reworded, guidOf(1, 2))).toBe(false)
    const moved = applyWorkflowOps(WORKFLOW_3, [{ op: 'add_step', stage: 'build', after: '0', step: { name: 'read', instruction: 'Read it.', gate: 'self', report: [] } }])
    expect(stepUnchanged(WORKFLOW_3, moved, guidOf(1, 1))).toBe(true)
  })

  it('compares the labels an if names by GUID: a rename leaves the step unchanged, naming another label does not', () => {
    const withLarge = applyWorkflowOps(WORKFLOW_3, [
      { op: 'add_label', label: { name: 'large', description: 'It touches several files.' } },
      { op: 'add_label', label: { name: 'small', description: 'It touches one file.' } },
      { op: 'change_step', step: 'build "run the tests"', if: 'large' },
    ])
    const renamed = applyWorkflowOps(withLarge, [{ op: 'change_label', label: 'large', name: 'big' }])
    expect(renamed.stages[0]!.steps[0]!.if).toBe('big')
    expect(stepUnchanged(withLarge, renamed, guidOf(1, 1))).toBe(true)
    expect(stepUnchanged(withLarge, applyWorkflowOps(withLarge, [{ op: 'change_step', step: 'build "run the tests"', if: 'small' }]), guidOf(1, 1))).toBe(false)
  })

  it('compares the labels an input became by GUID, though two versions name an option differently', () => {
    const kind = { guid: 'guid-kind', name: 'kind', options: [{ value: 'bug', description: 'wrong' }, { value: 'feature', description: 'new' }], instruction: 'Bug or feature?' }
    const stages = [{ ...WORKFLOW_3.stages[0]!, steps: [{ ...WORKFLOW_3.stages[0]!.steps[0]!, if: "kind == 'bug'" }] }]
    const before = testWorkflow({ ...WORKFLOW_3, labels: undefined, stages, inputs: [kind] })
    // Another input with an option bug: each is named after its input.
    const severity = { guid: 'guid-severity', name: 'severity', options: [{ value: 'bug', description: 'a defect' }, { value: 'nit', description: 'a detail' }], instruction: 'How bad?' }
    const after = testWorkflow({ ...WORKFLOW_3, version: '3.1.0', labels: undefined, stages, inputs: [kind, severity] })
    expect([before.stages[0]!.steps[0]!.if, after.stages[0]!.steps[0]!.if]).toEqual(['bug', 'kind-bug'])
    expect(stepUnchanged(before, after, guidOf(1, 1))).toBe(true)
  })

  it('describes what changed in the steps, by GUID', () => {
    const next = applyWorkflowOps(WORKFLOW_3, [
      { op: 'add_step', stage: 'build', after: '0', step: { name: 'read', instruction: 'Read it.', gate: 'self', report: [] } },
      { op: 'change_step', step: 'build "say what the pull request changes"', name: 'describe the PR' },
      { op: 'remove_step', step: 'review "Owner approves"' },
    ])
    expect(describeWorkflowChange(WORKFLOW_3, next)).toEqual([
      '- new: step build read (self gate)',
      '- changed: step build "describe the PR" (was step build "say what the pull request changes")',
      '- removed: step review "Owner approves"',
    ])
  })
})
