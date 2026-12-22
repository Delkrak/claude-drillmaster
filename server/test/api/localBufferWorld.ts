import { execFileSync } from 'node:child_process'
import { mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, expect } from 'vitest'
import { FileArtifactStore } from '../../src/adapters/artifacts.js'
import { steppingClock, sequentialIds } from '../../src/adapters/clocks.js'
import { DotDrillmasterResolver } from '../../src/adapters/projects.js'
import { JsonlStore } from '../../src/adapters/stores.js'
import { Drillmaster } from '../../src/app.js'
import type { DrillmasterEvent } from '../../src/core/events.js'
import { OBJECTIVE, reviewOf, stageAndApply, tempDir, testPorts } from '../helpers.js'
import { useRepositoryTimeout } from '../repositoryTimeout.js'

// Issue #68: the Drillmaster repository is the only lasting store. The local events.jsonl keeps
// only what this machine hasn't pushed yet, and pushed artifacts leave the machine too.

export let root: Awaited<ReturnType<typeof tempDir>>
export const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
export const textOf = (result: { content: { text?: string }[] }) => result.content[0]!.text ?? ''
export const check = (rule: string) => [{ rule, accepted: true, evidence: 'checked' }]
export const postMortem = { keep: [{ refs: [], text: 'k' }], change: [{ refs: [], text: 'c' }] }
const scripted = { enqueue: () => undefined }

const buildAndShip = [
  {
    change: 'a build stage that runs the tests',
    purpose: 'Owner asked for tests',
    ops: [
      { op: 'add_policy', name: 'test', rules: [{ name: 'green', rule: 'the tests run green', verified_by: 'the test output' }] },
      { op: 'add_stage', name: 'build', purpose: 'it works', steps: [{ name: 'run the tests', instruction: 'Run npm test. Follow {{rule test green}}.', gate: 'self', report: ['result'] }] },
      { op: 'add_stage', name: 'ship', purpose: 'it is out', steps: [{ name: 'tag it', instruction: 'Tag the release.', gate: 'self', report: [] }] },
    ],
  },
]

// Here too, not only in the test file: the hooks below are registered when this file is imported,
// before the test file's own call, and a hook keeps the timeout set at that moment.
useRepositoryTimeout()
beforeAll(async () => {
  root = await tempDir('local-buffer')
})
// Every server the worlds make: the folder goes only once their background work is done, so a publish
// still running never reads a buffer whose folder was deleted under it.
const servers: Drillmaster[] = []
afterAll(async () => {
  await Promise.all(servers.map((one) => one.idle()))
  await root.remove()
})

/** Every event id on every branch of the remote. */
export function remoteIds(remote: string) {
  const ids = new Set<string>()
  for (const ref of git(remote, 'for-each-ref', '--format=%(refname)').split('\n').filter(Boolean)) {
    for (const file of git(remote, 'ls-tree', '-r', '--name-only', ref).split('\n').filter((name) => name.endsWith('.jsonl'))) {
      for (const line of git(remote, 'show', `${ref}:${file}`).split('\n').filter(Boolean)) ids.add(JSON.parse(line).id)
    }
  }
  return ids
}

/** A Drillmaster repository, a work folder, and a home whose servers can be started again, as after a restart. */
export async function world(name: string) {
  const dir = path.join(root.dir, name)
  const remote = path.join(dir, 'drillmaster.git')
  const work = path.join(dir, 'work')
  await mkdir(work, { recursive: true })
  execFileSync('git', ['init', '--bare', '--quiet', '--initial-branch=main', remote])
  execFileSync('git', ['init', '--quiet'], { cwd: work })
  // One clock and one id sequence per machine: a restarted server goes on from where the last one was.
  const clocks = new Map<string, ReturnType<typeof steppingClock>>()
  const idsOf = new Map<string, ReturnType<typeof sequentialIds>>()
  const homeOf = (writer: string) => path.join(dir, `home-${writer}`, 'projects')
  const server = (writer = 'w_a', options: { mayTrim?: () => boolean } = {}) => {
    const projects = homeOf(writer)
    if (!clocks.has(writer)) clocks.set(writer, steppingClock(writer === 'w_a' ? '2026-11-09T10:00:00Z' : '2026-11-10T10:00:00Z'))
    if (!idsOf.has(writer)) idsOf.set(writer, sequentialIds())
    const ids = idsOf.get(writer)!
    const ports = {
      ...testPorts({ stage_review: [reviewOf(), reviewOf(), reviewOf()] }),
      store: new JsonlStore(projects),
      artifacts: new FileArtifactStore(projects),
      projects: new DotDrillmasterResolver(),
      clock: clocks.get(writer)!,
      ids: { next: (prefix: string) => `${writer}_${ids.next(prefix)}`, secret: () => ids.secret() },
    }
    const made = new Drillmaster(ports, { repositories: { writer, projectsRoot: projects }, checkLog: true, ...options })
    servers.push(made)
    return made
  }
  const app = server()
  const setup = await app.callTool(work, 'workflow_setup', { objective: OBJECTIVE.text, measures: OBJECTIVE.measures, drillmaster_repository: remote, folder: 'shop' })
  expect(setup.isError).toBeUndefined()
  await stageAndApply(app, scripted, work, buildAndShip)
  await app.idle()
  const key = app.projectKeyOf(work)!
  const projectDir = (writer = 'w_a') => path.join(homeOf(writer), key)
  const buffer = async (writer = 'w_a'): Promise<DrillmasterEvent[]> =>
    (await readFile(path.join(projectDir(writer), 'events.jsonl'), 'utf8').catch(() => ''))
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
  const start = async (on: Drillmaster, keyOfItem: string, folder = work) => {
    const started = await on.callTool(folder, 'work_item_start', { key: keyOfItem, title: 'the work under test', description: `work on ${keyOfItem}` })
    expect(started.isError, textOf(started)).toBeUndefined()
    return started.structuredContent as { agent_token: string; work_item_id: string }
  }
  return { dir, remote, work, key, app, server, projectDir, buffer, start, homeOf }
}
