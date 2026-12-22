import { describe, expect, it } from 'vitest'
import { guidFromSeed, InvalidReference, parseRef, refOfGuid, resolveRef } from '../../src/core/refs.js'
import { applyWorkflowOps } from '../../src/core/retro.js'
import { WORKFLOW_3 } from '../helpers.js'

describe('references', () => {
  it('reads <kind> <name>, and leaves the kind out where the field fixes it', () => {
    expect(parseRef('step build "say what the pull request changes"')).toEqual({ kind: 'step', name: 'build "say what the pull request changes"', names: ['build', 'say what the pull request changes'] })
    expect(parseRef('rule pr described')).toEqual({ kind: 'rule', name: 'pr described', names: ['pr', 'described'] })
    expect(parseRef('build "say what the pull request changes"', 'step')).toMatchObject({ kind: 'step', names: ['build', 'say what the pull request changes'] })
    expect(parseRef('step build "say what the pull request changes"', 'step')).toMatchObject({ kind: 'step', names: ['build', 'say what the pull request changes'] })
    expect(parseRef('pr described', 'rule')).toMatchObject({ kind: 'rule', names: ['pr', 'described'] })
    expect(() => parseRef('build "say what the pull request changes"')).toThrow(InvalidReference)
    expect(() => parseRef('experiment 1')).toThrow(/Write step <stage> <step>, stage <stage>, rule <policy> <rule>, policy <policy>, label <label>, capture <capture>, tool <tool>/)
  })

  it('resolves every kind to its GUID, and back; a tool named as before 0.15 to the tool now', () => {
    const tools = { toolNames: ['work_item_gate'] }
    const resolved = ['step build "say what the pull request changes"', 'stage review', 'rule pr described', 'policy test', 'tool work_gate'].map((text) => resolveRef(WORKFLOW_3, text, tools))
    expect(resolved.map((ref) => [ref.ref, ref.title])).toEqual([
      ['step build "say what the pull request changes"', 'say what the pull request changes'],
      ['stage review', 'review'],
      ['rule pr described', 'the PR says what it changes'],
      ['policy test', 'test'],
      ['tool work_item_gate', 'work_item_gate'],
    ])
    expect(resolved[0]!.guid).toBe(WORKFLOW_3.stages[0]!.steps[1]!.guid)
    expect(resolved.at(-1)!.guid).toBeNull()
    for (const ref of resolved.slice(0, -1)) expect(refOfGuid(WORKFLOW_3, ref.guid!)?.ref).toBe(ref.ref)
  })

  it('refuses what is not there, saying which version it looked in', () => {
    expect(() => resolveRef(WORKFLOW_3, 'step build gone')).toThrow(/no step "?build gone"? in workflow 3\.0\.0/)
    // An old number says so, and names what it stood at.
    expect(() => resolveRef(WORKFLOW_3, 'step 1.2')).toThrow('"1.2" is a number: steps go by name now. Write build "say what the pull request changes".')
    expect(() => resolveRef(WORKFLOW_3, 'step one')).toThrow(/<stage> <step>/)
    expect(() => resolveRef(WORKFLOW_3, 'rule pr 9.9')).toThrow(/no rule pr 9\.9 in workflow 3\.0\.0\. The rules of policy pr are pr described\./)
    expect(() => resolveRef(WORKFLOW_3, 'tool rm_rf', { toolNames: ['work_item_gate'] })).toThrow(/the tools are work_item_gate/)
  })

  it('follows a step across versions: the same GUID under a new name', () => {
    const next = applyWorkflowOps(WORKFLOW_3, [{ op: 'change_step', step: 'build "run the tests"', name: 'test it' }])
    const before = resolveRef(WORKFLOW_3, 'step build "run the tests"')
    expect(refOfGuid(next, before.guid!)?.ref).toBe('step build "test it"')
    expect(refOfGuid(next, guidFromSeed('nothing'))).toBeUndefined()
  })
})
