import type { WorkflowDocument } from '../../src/core/workflow.js'

/** WORKFLOW_3 of the test helpers as Drillmaster 0.30 and earlier wrote it: rules by number, and listed per step (round 35). */
export const WORKFLOW_030 = {
  version: '3.0.0',
  objective: { text: 'Ship features without Owner stepping in.', measures: ['owner_friction_per_item'] },
  stages: [
    {
      n: 1,
      name: 'build',
      purpose: 'the change works and is described',
      steps: [
        { n: 1, name: 'run the tests', instruction: 'Run npm test and fix what is red.', gate: 'self', rules: ['test 1.1'], report: ['test result'] },
        { n: 2, name: 'say what the pull request changes', instruction: 'Write the PR description.', gate: 'self', rules: ['pr 1.1'], report: ['what the PR changes'] },
      ],
    },
    {
      n: 2,
      name: 'review',
      purpose: 'Owner accepts the change',
      steps: [{ n: 1, name: 'Owner approves', instruction: 'Ask Owner to review the PR.', gate: 'owner', rules: ['pr 1.1'], report: ['PR link'] }],
    },
  ],
  policies: [
    { name: 'test', rules: [{ id: '1.1', rule: 'the tests run green before a PR', verified_by: 'the test output' }] },
    { name: 'pr', rules: [{ id: '1.1', rule: 'the PR says what it changes', verified_by: 'reading the PR description' }] },
  ],
  inputs: [],
  experiments: [],
} as unknown as WorkflowDocument
