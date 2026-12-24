#!/usr/bin/env node
// Seeded local dev mode for the Drillmaster viewer.
//
//   node scripts/viewer-dev.mjs              Serve the bundled viewer against the rich reviewed-run fixture.
//   node scripts/viewer-dev.mjs --hmr        Also run Vite dev server with HMR proxied to the seeded API.
//   node scripts/viewer-dev.mjs --three-way  Add a 3rd `task` branch (bug / feature / task) in stage 2 refine.
//   node scripts/viewer-dev.mjs --staged     Stage sample workflow edits (new, changed, moved, removed) + hand-in.
//   node scripts/viewer-dev.mjs --waiting    Seed queued (waiting) + in-progress work items across stages.
//
// Everything lives in a throwaway temp DRILLMASTER_HOME and is removed on Ctrl+C.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const SERVER_DIR = path.resolve(import.meta.dirname, '..')
const FIXTURE = path.join(SERVER_DIR, 'test', 'viewer', 'fixtures', 'reviewed-run.json')
const BUNDLE_CLI = path.join(SERVER_DIR, 'bundle', 'cli.js')
const DIST_CLI = path.join(SERVER_DIR, 'dist', 'cli.js')
const MOCK_MOMENT = '2026-11-20T19:10:16.785Z'

const hmr = process.argv.includes('--hmr')
const threeWay = process.argv.includes('--three-way')
const staged = process.argv.includes('--staged')
const waiting = process.argv.includes('--waiting')

function folderKey(projectDir) {
  let normalizedDir = path.resolve(projectDir)
  if (process.platform === 'win32') normalizedDir = normalizedDir.toLowerCase()
  const readable = path.basename(normalizedDir).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40) || 'project'
  const shortHash = createHash('sha256').update(normalizedDir).digest('hex').slice(0, 12)
  return `${readable}-${shortHash}`
}

const hasBundle = existsSync(BUNDLE_CLI)
const hasDist = existsSync(DIST_CLI)
const cli =
  hasDist && hasBundle
    ? statSync(DIST_CLI).mtimeMs >= statSync(BUNDLE_CLI).mtimeMs
      ? DIST_CLI
      : BUNDLE_CLI
    : hasDist
      ? DIST_CLI
      : hasBundle
        ? BUNDLE_CLI
        : null
if (!cli) {
  console.error('No built Drillmaster server found. Run `npm run bundle` (or `npm run build`) inside server/ first.')
  process.exit(1)
}

const events = JSON.parse(readFileSync(FIXTURE, 'utf8'))
if (threeWay) {
  for (const event of events) {
    if (event.type !== 'workflow_changed' || !event.workflow) continue
    const kindInput = event.workflow.inputs?.find((input) => input.name === 'kind')
    if (kindInput && !kindInput.options.some((opt) => opt.value === 'task')) {
      kindInput.options.push({ value: 'task', description: 'maintenance or chore' })
    }
    const refine = event.workflow.stages?.find((stage) => stage.name === 'refine')
    if (refine && !refine.steps.some((step) => step.if === "kind == 'task'")) {
      refine.steps.push({
        guid: '9f4b8c1e-3a72-4c9e-a1b0-7d6e5f4a3b2c',
        n: refine.steps.length + 1,
        name: 'outline the task',
        instruction: 'List the exact files and commands the maintenance task will touch, and confirm no user-facing behaviour changes.',
        gate: 'drillmaster',
        rules: [],
        report: ['checklist of files and expected outcome'],
        if: "kind == 'task'",
      })
    }
  }
}

if (waiting) {
  const latestWorkflow = [...events].reverse().find((event) => event.type === 'workflow_changed')?.workflow
  const baseVersion = latestWorkflow?.version ?? '3.0.0'
  const guidAt = (stageN, stepN) => latestWorkflow?.stages?.find((s) => s.n === stageN)?.steps?.find((s) => s.n === stepN)?.guid
  let seq = 1
  const nowBase = Date.now()
  const mk = (fields) => ({ id: `demo_wait_${seq}`, at: new Date(nowBase + seq++ * 1000).toISOString(), ...fields })
  const addQueuedOrActive = (issueNum, kind, stageN, stepN, activeInStage) => {
    const id = `wi_demo_${issueNum}`
    events.push(
      mk({
        type: 'work_item_started',
        work_item_id: id,
        issue: `#${issueNum}`,
        description: `Demo item #${issueNum} (${kind})`,
        workflow_version: baseVersion,
        drillmaster_version: '0.26.0',
        token_hash: id,
        stage: 1,
        step: 1,
      }),
      mk({ type: 'input_set', work_item_id: id, stage: null, step: null, name: 'kind', value: kind, by: 'agent' }),
    )
    if (stageN > 1) {
      const prevStage = stageN - 1
      events.push(mk({ type: 'gate_verdict', work_item_id: id, stage: prevStage, step: 1, step_guid: guidAt(prevStage, 1), accepted: true, by: 'agent', why: 'ok', rule: null, next: { stage: stageN, step: 1 }, done: false }))
    }
    if (activeInStage) {
      if (stepN > 1) {
        events.push(mk({ type: 'gate_verdict', work_item_id: id, stage: stageN, step: 1, step_guid: guidAt(stageN, 1), accepted: true, by: 'agent', why: 'ok', rule: null, next: { stage: stageN, step: stepN }, done: false }))
      } else {
        events.push(mk({ type: 'work_reported', work_item_id: id, stage: stageN, step: 1, step_guid: guidAt(stageN, 1), kind: 'assumption', text: 'Work started in this stage.' }))
      }
    }
  }
  let n = 9
  // Stage 2 (refine): 4 waiting + 2 in progress
  for (let i = 0; i < 4; i++) addQueuedOrActive(n++, i % 2 === 0 ? 'bug' : 'feature', 2, 1, false)
  addQueuedOrActive(n++, 'bug', 2, 1, true)
  addQueuedOrActive(n++, 'feature', 2, 2, true)
  // Stage 3 (build): 6 waiting + 3 in progress
  for (let i = 0; i < 6; i++) addQueuedOrActive(n++, i % 2 === 0 ? 'bug' : 'feature', 3, 1, false)
  addQueuedOrActive(n++, 'bug', 3, 1, true)
  addQueuedOrActive(n++, 'feature', 3, 2, true)
  addQueuedOrActive(n++, 'feature', 3, 3, true)
  // Stage 5 (hand over): 2 waiting + 0 in progress (hollow hub)
  addQueuedOrActive(n++, 'feature', 5, 1, false)
  addQueuedOrActive(n++, 'bug', 5, 1, false)

  // Stage 4 (test): active item with a redo queue (1 step redone, 1 step active in redo)
  {
    const id = `wi_demo_${n}`
    const issue = `#${n++}`
    const reviewGuid = guidAt(4, 4)
    const reproGuid = guidAt(3, 1)
    const codeGuid = guidAt(3, 2)
    events.push(
      mk({
        type: 'work_item_started',
        work_item_id: id,
        issue,
        key: issue,
        title: 'fix CSV quoting on commas',
        description: 'Demo item with an active redo queue: Drillmaster asked to redo the failing test and code steps after review.',
        workflow_version: baseVersion,
        drillmaster_version: '0.31.0',
        token_hash: id,
        stage: 1,
        step: 1,
      }),
      mk({ type: 'input_set', work_item_id: id, stage: null, step: null, name: 'kind', value: 'bug', by: 'agent' }),
      mk({ type: 'gate_verdict', work_item_id: id, stage: 1, step: 1, step_guid: guidAt(1, 1), accepted: true, by: 'agent', why: 'ok', rule: null, next: { stage: 2, step: 1 }, done: false }),
      mk({ type: 'gate_verdict', work_item_id: id, stage: 2, step: 1, step_guid: guidAt(2, 1), accepted: true, by: 'agent', why: 'ok', rule: null, next: { stage: 3, step: 1 }, done: false }),
      mk({ type: 'gate_verdict', work_item_id: id, stage: 3, step: 1, step_guid: reproGuid, accepted: true, by: 'agent', why: 'ok', rule: null, next: { stage: 3, step: 2 }, done: false }),
      mk({ type: 'gate_verdict', work_item_id: id, stage: 3, step: 2, step_guid: codeGuid, accepted: true, by: 'agent', why: 'ok', rule: null, next: { stage: 4, step: 4 }, done: false }),
      mk({
        type: 'gate_verdict',
        work_item_id: id,
        stage: 4,
        step: 4,
        step_guid: reviewGuid,
        accepted: false,
        by: 'drillmaster',
        why: 'The regression test does not cover embedded quotes inside a quoted CSV field.',
        rule: 'f362105b-3df4-5909-8287-93c63b3a36a4',
        next: { stage: 4, step: 4 },
        done: false,
        redo_steps: [
          { stage: 3, step: 1, step_guid: reproGuid, name: 'reproduce the bug with a failing test' },
          { stage: 3, step: 2, step_guid: codeGuid, name: 'write the code and its tests' },
        ],
      }),
      mk({
        type: 'gate_submitted',
        work_item_id: id,
        stage: 3,
        step: 1,
        step_guid: reproGuid,
        gate: 'self',
        summary: 'Added failing test for embedded double quotes in CSV fields.',
        redo: true,
        for_step: reviewGuid,
      }),
      mk({
        type: 'gate_verdict',
        work_item_id: id,
        stage: 3,
        step: 1,
        step_guid: reproGuid,
        accepted: true,
        by: 'agent',
        why: 'Failing test added and verified.',
        rule: null,
        next: { stage: 4, step: 4 },
        done: false,
        redo: true,
        for_step: reviewGuid,
      }),
    )
  }

  // Seed realistic 0.26.0 token usage + reviewer calls for every demo active/waiting item (#9-#25).
  const demoStarts = events.filter((event) => event.type === 'work_item_started' && event.work_item_id.startsWith('wi_demo_'))
  demoStarts.forEach((started, idx) => {
    const wid = started.work_item_id
    const tAt = new Date(nowBase + seq++ * 1000).toISOString()
    const scale = 0.35 + ((idx * 7) % 10) * 0.14
    const opusReplies = Math.max(1, Math.round(5 * scale))
    const sonnetReplies = idx % 2 === 0 ? Math.max(1, Math.round(2 * scale)) : 0
    const usage = [
      {
        model: 'claude-opus-5-5',
        speed: 'standard',
        replies: opusReplies,
        input: Math.round(1200 * scale),
        output: Math.round(5400 * scale),
        cache_read: Math.round(160_000 * scale),
        cache_write_5m: Math.round(14_000 * scale),
        cache_write_1h: 0,
        web_search_requests: 0,
      },
      ...(sonnetReplies > 0
        ? [
            {
              model: 'claude-sonnet-5-5',
              speed: 'standard',
              replies: sonnetReplies,
              input: Math.round(420 * scale),
              output: Math.round(1800 * scale),
              cache_read: Math.round(44_000 * scale),
              cache_write_5m: Math.round(5_200 * scale),
              cache_write_1h: 0,
              web_search_requests: 0,
            },
          ]
        : []),
    ]
    const visitedGuids = [...new Set(events.filter((e) => e.work_item_id === wid && typeof e.step_guid === 'string' && e.step_guid).map((e) => e.step_guid))]
    const partStepGuid = visitedGuids[visitedGuids.length - 1] ?? null
    events.push(
      mk({
        type: 'tokens_used',
        session_id: `demo_sess_${wid}`,
        transcript: 'session',
        read: { from: 0, offset: 3000 + idx * 400, inode: 10 + idx, size: 3000 + idx * 400 },
        work_item_id: wid,
        parts: [{ work_item_id: wid, closed: false, step_guid: partStepGuid, first_at: started.at, last_at: tAt, usage }],
      }),
    )
    if (idx % 2 === 0) {
      events.push(
        mk({
          type: 'reviewer_used',
          kind: 'gate',
          work_item_ids: [wid],
          step_guid: partStepGuid,
          usage: [
            {
              model: 'claude-sonnet-5-5',
              speed: 'standard',
              replies: 1 + (idx % 3),
              input: Math.round(2400 * scale),
              output: Math.round(620 * scale),
              cache_read: Math.round(12_000 * scale),
              cache_write_5m: Math.round(1_800 * scale),
              cache_write_1h: 0,
              web_search_requests: 0,
            },
          ],
          unknown_attempts: 0,
          failed: false,
        }),
      )
    }
  })
}

// Seed realistic 0.27.0 token usage + reviewer calls for every delivered fixture item (#1-#8)
// so Work Item detail, Measures, and Work Items list all show realistic per-step pricing in dev preview.
const fixtureStarts = events.filter((event) => event.type === 'work_item_started' && !event.work_item_id.startsWith('wi_demo_'))
fixtureStarts.forEach((started, idx) => {
  started.drillmaster_version = '0.27.0'
  const wid = started.work_item_id
  const delivered = events.find((event) => event.type === 'work_item_delivered' && event.work_item_id === wid)
  const closeAt = delivered?.at ?? started.at
  const afterAt = new Date(Date.parse(closeAt) + 95_000).toISOString()
  const scale = 0.65 + ((idx * 5 + 2) % 9) * 0.12
  const visitedGuids = [...new Set(events.filter((e) => e.work_item_id === wid && typeof e.step_guid === 'string' && e.step_guid).map((e) => e.step_guid))]
  const stepParts =
    visitedGuids.length > 0
      ? visitedGuids.map((stepGuid, sIdx) => {
          const share = (1 + ((sIdx + idx) % 3) * 0.45) / visitedGuids.length
          return {
            work_item_id: wid,
            closed: false,
            step_guid: stepGuid,
            first_at: started.at,
            last_at: closeAt,
            usage: [
              {
                model: 'claude-opus-5-5',
                speed: 'standard',
                replies: Math.max(1, Math.round(9 * scale * share)),
                input: Math.round(1900 * scale * share),
                output: Math.round(9600 * scale * share),
                cache_read: Math.round(265_000 * scale * share),
                cache_write_5m: Math.round(24_000 * scale * share),
                cache_write_1h: 0,
                web_search_requests: 0,
              },
              ...(sIdx % 2 === 0
                ? [
                    {
                      model: 'claude-haiku-5-5',
                      speed: 'standard',
                      replies: Math.max(1, Math.round(3 * scale * share)),
                      input: Math.round(780 * scale * share),
                      output: Math.round(1320 * scale * share),
                      cache_read: Math.round(31_000 * scale * share),
                      cache_write_5m: Math.round(3_600 * scale * share),
                      cache_write_1h: 0,
                      web_search_requests: 0,
                    },
                  ]
                : []),
            ],
          }
        })
      : [
          {
            work_item_id: wid,
            closed: false,
            step_guid: null,
            first_at: started.at,
            last_at: closeAt,
            usage: [
              {
                model: 'claude-opus-5-5',
                speed: 'standard',
                replies: Math.max(4, Math.round(9 * scale)),
                input: Math.round(1900 * scale),
                output: Math.round(9600 * scale),
                cache_read: Math.round(265_000 * scale),
                cache_write_5m: Math.round(24_000 * scale),
                cache_write_1h: 0,
                web_search_requests: 0,
              },
            ],
          },
        ]
  const parts = [
    ...stepParts,
    ...(idx === fixtureStarts.length - 1
      ? [
          {
            work_item_id: wid,
            closed: true,
            step_guid: null,
            first_at: afterAt,
            last_at: afterAt,
            usage: [
              { model: 'claude-opus-5-5', speed: 'standard', replies: 1, input: 110, output: 920, cache_read: 42_500, cache_write_5m: 1_800, cache_write_1h: 0, web_search_requests: 0 },
            ],
          },
        ]
      : []),
  ]
  const gateStepGuid = visitedGuids[visitedGuids.length - 1] ?? null
  events.push(
    {
      id: `demo_tokens_${idx + 1}_agent`,
      at: closeAt,
      type: 'tokens_used',
      session_id: `demo_sess_${idx + 1}`,
      transcript: 'session',
      read: { from: 0, offset: 6000 + idx * 700, inode: 100 + idx, size: 6000 + idx * 700 },
      work_item_id: wid,
      parts,
    },
    {
      id: `demo_tokens_${idx + 1}_rev_gate`,
      at: closeAt,
      type: 'reviewer_used',
      kind: 'gate',
      work_item_ids: [wid],
      step_guid: gateStepGuid,
      usage: [
        {
          model: 'claude-sonnet-5-5',
          speed: 'standard',
          replies: 2 + (idx % 2),
          input: Math.round(3900 * scale),
          output: Math.round(1050 * scale),
          cache_read: Math.round(22_000 * scale),
          cache_write_5m: Math.round(2_800 * scale),
          cache_write_1h: 0,
          web_search_requests: 0,
        },
      ],
      unknown_attempts: 0,
      failed: false,
    },
    {
      id: `demo_tokens_${idx + 1}_rev_measures`,
      at: afterAt,
      type: 'reviewer_used',
      kind: 'measures',
      work_item_ids: [wid],
      step_guid: null,
      usage: [
        {
          model: 'claude-haiku-5-5',
          speed: 'standard',
          replies: 1,
          input: Math.round(2400 * scale),
          output: Math.round(390 * scale),
          cache_read: Math.round(7_600 * scale),
          cache_write_5m: 0,
          cache_write_1h: 0,
          web_search_requests: 0,
        },
      ],
      unknown_attempts: 0,
      failed: false,
    },
  )
})

// Upgrade the seeded workflow to a proper 0.31.0 workflow (v3.1.0) with descriptive rule titles,
// inline {{<guid>}} references (rules, steps, stages), and clean labels (no migration stage).
{
  const latestWorkflow = [...events].reverse().find((event) => event.type === 'workflow_changed')?.workflow
  if (latestWorkflow) {
    const drillmaster_version = JSON.parse(readFileSync(path.join(SERVER_DIR, 'package.json'), 'utf8')).version
    const RULE_TITLES = {
      '0f78956d-a101-5c68-8f68-605497dfdeb3': 'green suite',
      'a767e12c-9253-5390-9d3f-f474bd3efd82': 'failing test first',
      '3e8d1ea8-9412-590e-9157-450d0d71d5d0': 'clear spec',
      'f362105b-3df4-5909-8287-93c63b3a36a4': 'clean diff',
      '0d45b65b-5262-49d7-9a12-5c0e6353afd4': 'changelog entry',
      '91ba130f-e903-43f8-899f-8dade9f2800b': 'delivery summary',
    }
    const ruleGuidByOldRef = new Map()
    const policies = latestWorkflow.policies.map((p) => ({
      guid: p.guid,
      name: p.name,
      rules: p.rules.map((r) => {
        ruleGuidByOldRef.set(`${p.name} ${r.id}`, r.guid)
        const verified_by =
          r.guid === 'a767e12c-9253-5390-9d3f-f474bd3efd82'
            ? 'the failing lines and totals of the npm test run before the fix, quoted in the {{ad562b64-78a4-5410-bfb4-448b67c51526}} report and matching the failures and tests captures of that run'
            : r.verified_by
        return {
          guid: r.guid,
          name: RULE_TITLES[r.guid] ?? r.id,
          rule: r.rule,
          verified_by,
        }
      }),
    }))
    const condMap = (expr) => {
      if (!expr) return undefined
      if (expr === "kind == 'bug'") return 'bug'
      if (expr === "kind == 'feature'") return 'feature'
      if (expr === "kind == 'feature' || user_visible == 'yes'") return 'feature or user_visible'
      return expr
    }
    const stages = latestWorkflow.stages.map((st) => ({
      guid: st.guid,
      n: st.n,
      name: st.name,
      purpose: st.purpose,
      ...(st.if ? { if: condMap(st.if) } : {}),
      steps: st.steps.map((s) => {
        const refs = (s.rules ?? []).map((oldRef) => ruleGuidByOldRef.get(oldRef)).filter(Boolean).map((g) => `{{${g}}}`)
        let instruction = s.instruction
        if (s.guid === '80c5684f-1205-4b52-b3ec-66d06ec185f9') {
          instruction = `${instruction}\n\nConfirm every check from {{8ec9b06d-73da-562d-89ff-bd7fd9e9820c}} passed, following ${refs.join(', ')}.`
        } else if (refs.length > 0) {
          instruction = `${instruction}\n\nFollow ${refs.join(' and ')}.`
        }
        const { rules: _dropRules, if: oldIf, ...rest } = s
        const nextIf = condMap(oldIf)
        return { ...rest, instruction, ...(nextIf ? { if: nextIf } : {}) }
      }),
    }))
    const labels = [
      { guid: '716ee8c8-da50-5060-b601-a0315bcbff31', name: 'bug', description: 'existing behaviour is wrong' },
      { guid: '716ee8c8-da50-5060-b601-a0315bcbff32', name: 'feature', description: 'new behaviour' },
      { guid: '64c06a43-8d67-5a6f-a5cc-019fd5673522', name: 'user_visible', description: 'someone reading the report sees the change' },
    ]
    const atUpgrade = new Date(Date.now() - 60_000).toISOString()
    events.push({
      id: 'demo_wf_031',
      at: atUpgrade,
      drillmaster_version,
      type: 'workflow_changed',
      from_version: latestWorkflow.version,
      to_version: '3.1.0',
      reason: 'Name all rules and embed policy references inline',
      workflow: {
        version: '3.1.0',
        objective: latestWorkflow.objective,
        stages,
        policies,
        labels,
        tool_captures: latestWorkflow.tool_captures,
        measures: latestWorkflow.measures,
      },
    })
  }
}

if (staged) {
  const latestWorkflow = [...events].reverse().find((event) => event.type === 'workflow_changed')?.workflow
  const baseVersion = latestWorkflow?.version ?? '3.1.0'
  const at = new Date().toISOString()
  // The staged edits are in the form of this version; the recorded run stays as it was written, and is converted.
  const drillmaster_version = JSON.parse(readFileSync(path.join(SERVER_DIR, 'package.json'), 'utf8')).version
  events.push(
    {
      id: 'demo_stage_1',
      at,
      drillmaster_version,
      type: 'change_staged',
      base: null,
      edit: 'add',
      on_version: baseVersion,
      change: 'run lint and typecheck before tests',
      purpose: 'Catch syntax and type errors in `src/` before running the full test suite.',
      ops: [
        {
          op: 'add_policy',
          name: 'quality',
          rules: [
            {
              name: 'no-any',
              rule: 'Never silence type errors with `any` or `@ts-ignore`; fix the underlying type.',
              verified_by: 'reading the diff and `npm run typecheck` output',
            },
          ],
        },
        {
          op: 'add_step',
          stage: 'build',
          after: '0',
          step: {
            name: 'lint and typecheck',
            instruction: 'Run `npm run typecheck` and fix every warning before editing tests, following {{rule quality no-any}}.\n\n- Report any type error you found.\n- Do not suppress errors with `any`.',
            gate: 'self',
            report: ['typecheck output'],
          },
        },
      ],
    },
    {
      id: 'demo_stage_2',
      at,
      drillmaster_version,
      type: 'change_staged',
      base: 'demo_stage_1',
      edit: 'add',
      on_version: baseVersion,
      change: 'check edge inputs when reproducing bugs',
      purpose: 'Non-number inputs like `null` or `"2.5"` slipped past step build "reproduce the bug with a failing test".',
      ops: [
        {
          op: 'change_step',
          step: 'build "reproduce the bug with a failing test"',
          instruction:
            'Write a failing test that reproduces the bug **and** probes at least one edge input (`null`, `0`, or negative values). Follow {{rule test "failing test first"}}.\n\n1. Run `npm test` and confirm it fails for the reported cause.\n2. Keep the failing output in your gate report.',
        },
      ],
    },
    {
      id: 'demo_stage_3',
      at,
      drillmaster_version,
      type: 'change_staged',
      base: 'demo_stage_2',
      edit: 'add',
      on_version: baseVersion,
      change: 'drop redundant manual docs step',
      purpose: 'Documentation checks are now covered during review.',
      ops: [{ op: 'remove_step', step: 'build "document it for users"' }],
    },
    {
      id: 'demo_stage_4',
      at,
      drillmaster_version,
      type: 'change_staged',
      base: 'demo_stage_3',
      edit: 'add',
      on_version: baseVersion,
      change: 'verify edge-case coverage during review and track rework',
      purpose: 'Review should explicitly check edge-case tests, and we should measure rework separately.',
      ops: [
        {
          op: 'change_rule',
          rule: 'review "clean diff"',
          text: 'The change does what the issue asks, covers at least one edge input in its tests, and changes nothing unrelated.',
          verified_by: 'reading the diff and test assertions against the issue',
        },
        {
          op: 'change_measure',
          measure: 'policy friction',
          definition: 'The agent had to redo work because a written policy rule was missed or ambiguous.',
        },
        {
          op: 'add_measure',
          measure: {
            name: 'rework',
            short: 'RW',
            color: 'sky',
            definition: 'A completed step had to be reopened after review or testing uncovered a missed edge case.',
            show: true,
          },
        },
      ],
    },
    {
      id: 'demo_hand_in_1',
      at,
      drillmaster_version,
      type: 'stage_handed_in',
      base: 'demo_stage_4',
      hand_in: 1,
      review:
        'Checked all four staged edits against workflow `3.0.0`.\n\n- **Low risk**: `lint and typecheck` runs fast and catches broken imports before test runs.\n- **Stronger bug reproduction**: probing edge inputs directly addresses the `#8` `formatMoney` finding.\n- **Watch out**: removing `document it for users` shifts README checks onto `test "have the change reviewed"`.\n- **Measures**: clarifying `policy friction` and adding `rework` makes post-review bouncebacks visible.',
    },
  )
}
const initEvent = events.find((event) => event.type === 'project_initialized')
if (!initEvent?.dir) {
  console.error(`Fixture ${FIXTURE} has no project_initialized event.`)
  process.exit(1)
}

const key = folderKey(initEvent.dir)
const home = mkdtempSync(path.join(os.tmpdir(), 'dm-viewer-dev-'))
const projectDir = path.join(home, 'projects', key)
mkdirSync(projectDir, { recursive: true })
writeFileSync(path.join(projectDir, 'events.jsonl'), events.map((event) => JSON.stringify(event)).join('\n') + '\n')

const children = []
let cleaned = false
function cleanup(code = 0) {
  if (cleaned) return
  cleaned = true
  for (const child of children) {
    if (!child.killed) child.kill()
  }
  try {
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch {
    // Best-effort cleanup of temp home on Windows.
  }
  process.exitCode = code
}

process.on('SIGINT', () => cleanup(0))
process.on('SIGTERM', () => cleanup(0))

const daemon = spawn(process.execPath, [cli, 'daemon', '--key', key], {
  cwd: SERVER_DIR,
  env: { ...process.env, DRILLMASTER_HOME: home, DRILLMASTER_REVIEWER: 'none' },
  stdio: ['ignore', 'pipe', 'pipe'],
})
children.push(daemon)

daemon.on('exit', (code) => {
  if (!cleaned) cleanup(code ?? 0)
})

let announced = false
let buffer = ''
function onDaemonOutput(chunk) {
  buffer += chunk
  const match = buffer.match(/at (http:\/\/127\.0\.0\.1:\d+)/)
  if (!match || announced) return
  announced = true
  const apiUrl = match[1]

  if (hmr) {
    const viteBin = path.join(SERVER_DIR, 'node_modules', 'vite', 'bin', 'vite.js')
    const vite = spawn(process.execPath, [viteBin, '--config', 'viewer/vite.config.ts'], {
      cwd: SERVER_DIR,
      env: { ...process.env, DRILLMASTER_URL: apiUrl },
      stdio: 'inherit',
    })
    children.push(vite)
    vite.on('exit', (code) => cleanup(code ?? 0))
    console.log(`\nSeeded Drillmaster API: ${apiUrl}`)
    console.log(`Seeded project key:     ${key}`)
    console.log(`Mid-run moment (?at):   ?at=${MOCK_MOMENT}  (#5 in flight, 4 delivered)`)
    console.log(`Starting Vite HMR dev server...\n`)
  } else {
    console.log(`\nSeeded Drillmaster viewer running (4 stages, branching, 8 work items, measures, changes, complaints):\n`)
    console.log(`  Live (all 8 delivered): ${apiUrl}/#/p/${key}/workflow`)
    console.log(`  Mid-run (#5 in flight): ${apiUrl}/#/p/${key}/workflow?at=${MOCK_MOMENT}`)
    console.log(`  Process (branching):    ${apiUrl}/#/p/${key}/process`)
    console.log(`  Work items:             ${apiUrl}/#/p/${key}/items`)
    console.log(`  Changes:                ${apiUrl}/#/p/${key}/changes`)
    console.log(`  Complaints:             ${apiUrl}/#/p/${key}/complaints`)
    console.log(`\nPress Ctrl+C to stop and remove the temporary demo home.\n`)
  }
}

daemon.stdout.setEncoding('utf8')
daemon.stderr.setEncoding('utf8')
daemon.stdout.on('data', onDaemonOutput)
daemon.stderr.on('data', (chunk) => {
  onDaemonOutput(chunk)
  if (!/serves project .* at http:\/\/127\.0\.0\.1:\d+/.test(chunk)) process.stderr.write(chunk)
})
