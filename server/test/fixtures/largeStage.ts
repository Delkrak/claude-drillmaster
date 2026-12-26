import { testWorkflow } from '../helpers.js'

/**
 * A staged change of the size that made the answers too long (issue #109): ten changes, each with
 * operations of about 1,500 characters. None takes a rule from a gate, so no edit has a warning.
 */
const NAMES = ['refine', 'plan', 'build', 'test', 'lint', 'describe', 'review', 'merge', 'release', 'tell']

const TEXT = 'Read the issue and the code it touches before you begin, and write down what you found, where, and what it means for the change. '

export const LARGE_WORKFLOW = testWorkflow({
  version: '1.0.0',
  objective: { text: 'ship without Owner stepping in', measures: ['minutes_per_item'] },
  measures: [],
  labels: [],
  stages: [
    {
      n: 1,
      name: 'work',
      purpose: 'the change works',
      steps: NAMES.map((name, index) => ({ n: index + 1, name, instruction: `${TEXT.repeat(6)}Follow {{rule care ${name}}}.`, gate: 'self' as const, report: ['what you did'] })),
    },
  ],
  policies: [{ name: 'care', rules: NAMES.map((name) => ({ name, rule: `the ${name} step is done with care`, verified_by: 'reading the report' })) }],
})

export const LARGE_CHANGES = NAMES.map((name) => ({
  change: `say in step ${name} what to write down, and check it`,
  purpose: `Owner asked twice what step ${name} had found, as the report did not say it. ${TEXT.repeat(2)}`,
  ops: [
    { op: 'add_rule', policy: 'care', rule: { name: `${name} is written down`, rule: `the report of step ${name} says what was found and where`, verified_by: 'reading the report' } },
    { op: 'change_step', step: `work ${name}`, instruction: `${TEXT.repeat(9)}Follow {{rule care ${name}}} and {{rule care "${name} is written down"}}.` },
  ],
}))
