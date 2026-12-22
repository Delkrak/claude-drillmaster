import { describe, expect, it } from 'vitest'
import type { DrillmasterEvent } from '../../src/core/events.js'
import { averageMeasure, measureBaseline, measureDeliveredItems, TOKEN_MEASURES, TOKENS_LEFT_OUT } from '../../src/core/measures.js'
import { applyWorkflowOps, InvalidChange, levelOfOp, readStageReviewAnswer, WORKFLOW_OP_REFERENCE, WorkflowOp } from '../../src/core/retro.js'
import { applyStagedChanges } from '../../src/core/stage.js'
import type { WorkflowDocument } from '../../src/core/workflow.js'
import { workflowZero, WorkflowDocument as WorkflowSchema } from '../../src/core/workflow.js'
import { EXPERIMENT_1, OBJECTIVE, WORKFLOW_3, testWorkflow } from '../helpers.js'

const w0 = workflowZero(OBJECTIVE as never)
const sequentialGuids = () => {
  let made = 0
  return () => `guid-${++made}`
}
const testStep = { name: 'run the tests', instruction: 'Run npm test. Follow {{rule test green}}.', gate: 'self' as const, report: ['test result'] }
const testRule = { name: 'green', rule: 'the tests run green before a PR', verified_by: 'the test output' }

/** A staged change applied as apply does: its changes in order, as one version, with no experiment (issue #66). */
function applyPlan(current: WorkflowDocument, plan: { changes: { change: string; ops: unknown[] }[] }) {
  const changes = plan.changes.map((change, index) => ({ ...change, added_by: `add_${index}` }))
  return applyStagedChanges(current, changes)
}

describe('workflow operations', () => {
  it('grows workflow_0 into a first work stage with its work policy', () => {
    const next = applyWorkflowOps(
      w0,
      [
        { op: 'add_policy', name: 'test', rules: [testRule] },
        { op: 'add_stage', name: 'build', purpose: 'the change works', steps: [testStep] },
      ],
      sequentialGuids(),
    )
    expect(next.version).toBe('1.0.0')
    expect(next.policies).toEqual([{ guid: 'guid-2', name: 'test', rules: [{ guid: 'guid-1', ...testRule }] }])
    // The names in its text are stored as the GUID they name.
    expect(next.stages[0]!.steps[0]!.instruction).toBe('Run npm test. Follow {{guid-1}}.')
    expect(next.stages).toEqual([{ guid: 'guid-4', n: 1, name: 'build', purpose: 'the change works', steps: [{ guid: 'guid-3', n: 1, ...testStep, instruction: 'Run npm test. Follow {{guid-1}}.' }] }])
  })

  it('renumbers after inserting and removing', () => {
    const next = applyWorkflowOps(WORKFLOW_3, [
      { op: 'add_step', stage: 'build', after: '0', step: { name: 'read the issue', instruction: 'Read it.', gate: 'self', report: [] } },
      { op: 'remove_step', step: 'build "say what the pull request changes"' },
      { op: 'add_stage', name: 'refine', purpose: 'Owner and Agent agree', after: '0', steps: [{ name: 'write criteria', instruction: 'Write them.', gate: 'owner', report: [] }] },
    ])
    expect(next.stages.map((s) => [s.n, s.name, s.steps.map((x) => `${x.n}:${x.name}`)])).toEqual([
      [1, 'refine', ['1:write criteria']],
      [2, 'build', ['1:read the issue', '2:run the tests']],
      [3, 'review', ['1:Owner approves']],
    ])
  })

  it('changes steps, rules and the objective', () => {
    const next = applyWorkflowOps(WORKFLOW_3, [
      { op: 'change_step', step: 'build "say what the pull request changes"', gate: 'drillmaster' },
      { op: 'change_rule', rule: 'pr described', verified_by: 'reading the PR' },
      { op: 'set_objective', measures: ['gate_rejections_per_item'] },
    ])
    expect(next.stages[0]!.steps[1]!.gate).toBe('drillmaster')
    expect(next.policies[1]!.rules[0]!.verified_by).toBe('reading the PR')
    expect(next.objective).toEqual({ text: OBJECTIVE.text, measures: ['gate_rejections_per_item'] })
  })

  it('refuses changes that leave the workflow invalid', () => {
    expect(() => applyWorkflowOps(w0, [{ op: 'remove_stage', stage: 'build' }])).toThrow(InvalidChange)
    expect(() => applyWorkflowOps(WORKFLOW_3, [{ op: 'add_step', stage: 'build', after: 'review "Owner approves"', step: testStep }])).toThrow(/not in stage "?build/)
  })

  it('keeps the GUIDs of what it changes; a label renamed is renamed in every if, and refuses removal while an if names it', () => {
    const withLarge = applyWorkflowOps(WORKFLOW_3, [{ op: 'add_label', label: { name: 'large', description: 'It touches several files.' } }], sequentialGuids())
    expect(withLarge.labels).toEqual([{ guid: 'guid-1', name: 'large', description: 'It touches several files.' }])
    const next = applyWorkflowOps(withLarge, [
      { op: 'add_step', stage: 'build', after: '0', step: { name: 'read the issue', instruction: 'Read it.', gate: 'self', report: [], if: 'large' } },
      { op: 'change_step', step: 'step build "say what the pull request changes"', name: 'describe the pull request' },
      { op: 'change_label', label: 'large', name: 'big' },
    ])
    expect(next.stages[0]!.steps[2]).toMatchObject({ name: 'describe the pull request', guid: WORKFLOW_3.stages[0]!.steps[1]!.guid })
    expect([next.labels[0], next.stages[0]!.steps[0]!.if]).toEqual([{ guid: 'guid-1', name: 'big', description: 'It touches several files.' }, 'big'])
    expect(() => applyWorkflowOps(next, [{ op: 'remove_label', label: 'big' }])).toThrow(/Label "big" is named in the if of step build "read the issue"\. Change those first\./)
    expect(applyWorkflowOps(next, [{ op: 'change_step', step: 'build "read the issue"', if: '' }, { op: 'remove_label', label: 'big' }]).labels).toEqual([])
  })

  it('takes no operation in a form that is gone (round 34, D4)', () => {
    for (const op of [{ op: 'add_input', input: {} }, { op: 'change_step', stage: 1, step: 2, gate: 'drillmaster' }, { op: 'remove_metric', name: 'size' }, { op: 'change_rule', ref: 'pr described', rule: 'reworded' }]) expect(WorkflowOp.safeParse(op).success, op.op).toBe(false)
  })

  it('reads an old name of a measure in the objective as its name now', () => {
    expect(WorkflowOp.parse({ op: 'set_objective', measures: ['owner_corrections_per_item'] })).toEqual({ op: 'set_objective', measures: ['owner_friction_per_item'] })
  })

  it('fills in where a label came from, in a document stored before labels kept that', () => {
    const size = { name: 'size', options: [{ value: 's', description: 'Small.' }, { value: 'l', description: 'large' }], instruction: 'How big is it?' }
    const withSize = testWorkflow({ ...WORKFLOW_3, labels: undefined, inputs: [size] })
    expect(withSize.labels.map((label) => [label.name, label.description, label.from_input?.option])).toEqual([
      ['s', 'Small. How big is it? One of: s, l.', 's'],
      ['l', 'large. How big is it? One of: s, l.', 'l'],
    ])
    // As Drillmaster stored them then: "<option description>. <instruction> One of: ...".
    const told = ['Small.. How big is it? One of: s, l.', 'large. How big is it? One of: s, l.']
    const stored = { ...withSize, version: '3.1.0', labels: withSize.labels.map(({ from_input, ...label }, index) => ({ ...label, description: told[index]!, from_input: { guid: from_input!.guid, name: from_input!.name, option: from_input!.option } })) }
    expect(WorkflowSchema.safeParse(stored).success).toBe(true)
    // After the version that kept it, from that version; with none, from its description.
    const origins = withSize.labels.map((label) => label.from_input)
    expect(testWorkflow(stored, withSize).labels.map((label) => label.from_input)).toEqual(origins)
    expect(testWorkflow(stored).labels.map((label) => label.from_input)).toEqual(origins)
  })
})

describe('applying a plan', () => {
  it('applies every change as one version, and opens no experiment (issue #66)', () => {
    const plan = {
      changes: [
        { change: 'add a test policy', ops: [{ op: 'add_policy', name: 'test', rules: [testRule] }] },
        { change: 'add a test step', ops: [{ op: 'add_stage', name: 'build', purpose: 'the change works', steps: [testStep] }] },
      ],
    }
    const next = applyPlan(w0, plan)
    expect(next.level).toBe('major')
    expect(next.workflow).toMatchObject({ version: '1.0.0', policies: [{ name: 'test' }], stages: [{ name: 'build' }], experiments: [] })
  })

  it('ends the experiments an old workflow still runs, and reads end_experiment as nothing to do', () => {
    const running = { ...WORKFLOW_3, experiments: [{ ...EXPERIMENT_1, id: 4 }] }
    expect(applyWorkflowOps(running, [{ op: 'change_stage', stage: 'build', purpose: 'it works' }]).experiments).toEqual([])
    const ended = applyPlan(running, { changes: [{ change: 'keep experiment 4', ops: [{ op: 'end_experiment', id: 4, outcome: 'kept' }] }] })
    expect(ended).toMatchObject({ level: 'patch', workflow: { version: '3.0.1', experiments: [] } })
    expect(applyWorkflowOps(WORKFLOW_3, [{ op: 'end_experiment', id: 9, outcome: 'kept' }]).experiments).toEqual([])
  })

  it('lets a measure an old experiment measured be removed, the experiment gone with it', () => {
    const policyFriction = { name: 'policy friction', short: 'PF', color: 'orange' as const, definition: 'Owner caught what a rule should have caught.', show: true }
    const measuring = { ...WORKFLOW_3, objective: { ...WORKFLOW_3.objective, measures: ['gate_rejections_per_item'] }, measures: [policyFriction], experiments: [{ ...EXPERIMENT_1, measure: 'policy friction' }] }
    expect(applyWorkflowOps(measuring, [{ op: 'remove_measure', measure: 'policy friction' }])).toMatchObject({ measures: [], experiments: [] })
  })
})

describe("reading Drillmaster's review of a staged change", () => {
  it('reads the review alone: no experiment any more (issue #66)', () => {
    expect(readStageReviewAnswer({ review: 'Fine.', experiment: { measure: 'gate_rejections_per_item', purpose: 'p' } })).toEqual({ review: 'Fine.' })
    expect(readStageReviewAnswer('Looks good: {"review": "Fine."}')).toEqual({ review: 'Fine.' })
  })

  it('sets the version level from what changes', () => {
    expect(levelOfOp({ op: 'add_step', stage: 'build', step: { ...testStep } })).toBe('major')
    expect(levelOfOp({ op: 'change_step', step: 'build "run the tests"', instruction: 'Run it twice.' })).toBe('minor')
    expect(levelOfOp({ op: 'change_rule', rule: 'pr described', text: 'reworded' })).toBe('minor')
    expect(levelOfOp({ op: 'end_experiment', id: 1, outcome: 'kept' })).toBe('patch')
    expect(applyWorkflowOps(WORKFLOW_3, [{ op: 'change_stage', stage: 'build', purpose: 'it works' }]).version).toBe('3.1.0')
  })
})

describe('measures', () => {
  const at = (m: number) => `2026-11-09T10:${String(m).padStart(2, '0')}:00.000Z`
  const events: DrillmasterEvent[] = [
    { id: 'a', at: at(0), type: 'work_item_started', work_item_id: 'wi_1', issue: '#1', workflow_version: '0.0.0', token_hash: 'h', stage: null, step: null },
    { id: 'b', at: at(1), type: 'work_trace', session_id: 's', work_item_id: 'wi_1', stage: null, step: null, hook: 'UserPromptSubmit', prompt: 'you forgot the tests' },
    { id: 'c', at: at(2), type: 'work_trace', session_id: 's', work_item_id: 'wi_1', stage: null, step: null, hook: 'PostToolUse', tool: 'Bash' },
    { id: 'e', at: at(3), type: 'gate_verdict', work_item_id: 'wi_1', stage: 1, step: 1, accepted: true, by: 'owner', via: 'question', why: 'Owner approved.', rule: null, next: { stage: null, step: null }, done: true },
    { id: 'f', at: at(10), type: 'work_item_delivered', work_item_id: 'wi_1', pr: '#2' },
    // Owner's prompts, after delivery too: the friction Drillmaster counted from them before 0.4 is gone.
    { id: 'g', at: at(11), type: 'work_trace', session_id: 's', work_item_id: 'wi_1', stage: null, step: null, hook: 'UserPromptSubmit', prompt: 'you forgot CHANGES.md' },
    { id: 'g2', at: at(11), type: 'work_trace', session_id: 's', work_item_id: 'wi_1', stage: null, step: null, hook: 'PostToolUse', tool: 'Edit' },
    { id: 'g3', at: at(11), type: 'work_trace', session_id: 's', work_item_id: 'wi_1', stage: null, step: null, hook: 'PostToolUse', tool: 'Bash' },
    { id: 'g4', at: at(12), type: 'work_trace', session_id: 's', work_item_id: 'wi_1', stage: null, step: null, hook: 'UserPromptSubmit', prompt: 'now do issue #2' },
    { id: 'g5', at: at(12), type: 'work_trace', session_id: 's', work_item_id: 'wi_1', stage: null, step: null, hook: 'PostToolUse', tool: 'mcp__plugin_drillmaster_drillmaster__work_report' },
    { id: 'h', at: at(12), type: 'work_item_started', work_item_id: 'wi_2', issue: '#2', workflow_version: '0.0.0', token_hash: 'h2', stage: null, step: null },
  ]

  it("counts Drillmaster's own measures per delivered work item, and no old friction from Owner's prompts (issue #66)", () => {
    expect(measureDeliveredItems(events)).toEqual([
      {
        work_item_id: 'wi_1',
        issue: '#1',
        workflow_version: '0.0.0',
        delivered_at: at(10),
        labels: {},
        passed_step_guids: [],
        rejections_by_rule: {},
        rejections_by_step: {},
        values: { gate_rejections_per_item: 0, review_rounds_per_item: 0, minutes_per_item: 10, tool_calls_per_item: 1 },
        // Events of no Drillmaster version: no tokens were recorded (issue #69).
        left_out: Object.fromEntries(TOKEN_MEASURES.map((measure) => [measure, TOKENS_LEFT_OUT.before])),
      },
    ])
  })

  it('averages, with a baseline of 0 before any work item is delivered', () => {
    expect(averageMeasure([], 'minutes_per_item')).toBeNull()
    expect(measureBaseline([], 'minutes_per_item')).toBe(0)
    expect(averageMeasure(measureDeliveredItems(events), 'minutes_per_item')).toBe(10)
  })
})

describe('the measures a retrospective defines', () => {
  const policyFriction = { name: 'policy friction', short: 'PF', color: 'orange' as const, definition: 'Owner caught what a rule should have caught.', show: true }

  it('adds, changes and removes a measure, as a patch', () => {
    const added = applyWorkflowOps(w0, [{ op: 'add_measure', measure: policyFriction }])
    expect(added).toMatchObject({ version: '0.0.1', measures: [policyFriction] })
    expect(levelOfOp({ op: 'add_measure', measure: policyFriction })).toBe('patch')
    const changed = applyWorkflowOps(added, [{ op: 'change_measure', measure: 'policy friction', show: false }])
    expect(changed.measures).toEqual([{ ...policyFriction, show: false }])
    expect(applyWorkflowOps(changed, [{ op: 'remove_measure', measure: 'policy friction' }]).measures).toEqual([])
  })

  it('refuses a measure defined twice, one it does not define, and removing one the objective uses', () => {
    const added = applyWorkflowOps(w0, [{ op: 'add_measure', measure: policyFriction }])
    expect(() => applyWorkflowOps(added, [{ op: 'add_measure', measure: policyFriction }])).toThrow(/already exists/)
    expect(() => applyWorkflowOps(added, [{ op: 'change_measure', measure: 'happiness', show: false }])).toThrow(/defines no measure "happiness"/)
    const inObjective = applyWorkflowOps(added, [{ op: 'set_objective', measures: ['policy friction'] }])
    expect(() => applyWorkflowOps(inObjective, [{ op: 'remove_measure', measure: 'policy friction' }])).toThrow(/neither counted by Drillmaster nor defined/)
  })
})

describe("a project's own key pattern (issue #39)", () => {
  it('sets it, changes it and removes it with "", as a patch', () => {
    const set = applyWorkflowOps(WORKFLOW_3, [{ op: 'set_key_pattern', pattern: 'KEE-\\d+' }])
    expect(set).toMatchObject({ version: '3.0.1', key_pattern: 'KEE-\\d+' })
    expect(levelOfOp({ op: 'set_key_pattern', pattern: 'KEE-\\d+' })).toBe('patch')
    const plan = { changes: [{ change: 'keys are Linear keys', ops: [{ op: 'set_key_pattern', pattern: 'KEE-\\d+' }] }] }
    expect(applyPlan(WORKFLOW_3, plan)).toMatchObject({ level: 'patch', workflow: { key_pattern: 'KEE-\\d+' } })
    expect(applyWorkflowOps(set, [{ op: 'set_key_pattern', pattern: '(KEE|OPS)-\\d+' }]).key_pattern).toBe('(KEE|OPS)-\\d+')
    expect(applyWorkflowOps(set, [{ op: 'set_key_pattern', pattern: '' }])).not.toHaveProperty('key_pattern')
  })

  it('refuses a pattern that is not a regular expression', () => {
    expect(() => applyWorkflowOps(WORKFLOW_3, [{ op: 'set_key_pattern', pattern: 'KEE-(\\d+' }])).toThrow(InvalidChange)
    expect(() => applyWorkflowOps(WORKFLOW_3, [{ op: 'set_key_pattern', pattern: 'KEE-(\\d+' }])).toThrow(/the key pattern KEE-\(\\d\+ is not a regular expression/)
  })

  it('is in the operations Agent is told about', () => {
    expect(WORKFLOW_OP_REFERENCE).toContain('{"op":"set_key_pattern","pattern":"KEE-\\\\d+"}')
  })

  it('stores the pattern without the spaces around it, so it still matches keys', () => {
    expect(applyWorkflowOps(WORKFLOW_3, [{ op: 'set_key_pattern', pattern: ' KEE-\\d+ ' }]).key_pattern).toBe('KEE-\\d+')
  })
})
