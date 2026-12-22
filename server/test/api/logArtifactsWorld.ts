import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, expect } from 'vitest'
import { FileArtifactStore } from '../../src/adapters/artifacts.js'
import { sequentialIds, steppingClock } from '../../src/adapters/clocks.js'
import { DotDrillmasterResolver } from '../../src/adapters/projects.js'
import { JsonlStore } from '../../src/adapters/stores.js'
import { Drillmaster, type ToolResult } from '../../src/app.js'
import { OBJECTIVE, reviewOf, stageAndApply, tempDir, testPorts } from '../helpers.js'
import { useRepositoryTimeout } from '../repositoryTimeout.js'

// Issue #74 (round 31 D19, Owner's Q4): Agent reads one artifact's content with query_logs, when the
// project's committed .drillmaster turns it on; whole, as it was uploaded.

let root: Awaited<ReturnType<typeof tempDir>>
// Here too, not only in the test file: the hooks below are registered when this file is imported,
// before the test file's own call, and a hook keeps the timeout set at that moment.
useRepositoryTimeout()
beforeAll(async () => {
  root = await tempDir('log-artifacts')
})
// Every server the worlds make: the folder goes only once their background work is done, so a publish
// still running never reads a buffer whose folder was deleted under it.
const servers: Drillmaster[] = []
afterAll(async () => {
  await Promise.all(servers.map((one) => one.idle()))
  await root.remove()
})

export const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim()
export const textOf = (result: ToolResult) => result.content[0]!.text ?? ''
const steps = [
  {
    change: 'one step',
    purpose: 'p',
    ops: [{ op: 'add_stage', name: 'build', purpose: 'it works', steps: [{ name: 'write it', instruction: 'Write it.', gate: 'self', rules: [], report: [] }] }],
  },
]

export async function world(name: string) {
  const dir = path.join(root.dir, name)
  const remote = path.join(dir, 'drillmaster.git')
  const work = path.join(dir, 'work')
  await mkdir(work, { recursive: true })
  execFileSync('git', ['init', '--bare', '--quiet', '--initial-branch=main', remote])
  execFileSync('git', ['init', '--quiet'], { cwd: work })
  const projects = path.join(dir, 'home', 'projects')
  const ids = sequentialIds()
  const app = new Drillmaster(
    {
      ...testPorts({ stage_review: [reviewOf(), reviewOf()] }),
      store: new JsonlStore(projects),
      artifacts: new FileArtifactStore(projects),
      projects: new DotDrillmasterResolver(),
      clock: steppingClock('2026-11-09T10:00:00Z'),
      ids: { next: (prefix: string) => `w_a_${ids.next(prefix)}`, secret: () => ids.secret() },
    },
    { repositories: { writer: 'w_a', projectsRoot: projects }, checkLog: true },
  )
  servers.push(app)
  const setup = await app.callTool(work, 'workflow_setup', { objective: OBJECTIVE.text, measures: OBJECTIVE.measures, drillmaster_repository: remote, folder: 'shop' })
  expect(setup.isError).toBeUndefined()
  await stageAndApply(app, { enqueue: () => undefined }, work, steps)
  await app.idle()
  const allow = async (value: unknown) => {
    const file = path.join(work, '.drillmaster')
    const current = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
    await writeFile(file, JSON.stringify({ ...current, read_artifacts: value }, null, 2) + '\n')
    git(work, 'add', '.drillmaster')
    git(work, 'commit', '--quiet', '-m', `read_artifacts ${String(value)}`)
  }
  const start = async (key: string) => {
    const started = await app.callTool(work, 'work_item_start', { key, title: 'the work under test', description: `work on ${key}` })
    expect(started.isError, textOf(started)).toBeUndefined()
    return started.structuredContent as { agent_token: string; work_item_id: string }
  }
  const attach = async (token: string, file: string, bytes: Buffer | string) => {
    await writeFile(path.join(work, file), bytes)
    const result = await app.callTool(work, 'work_item_report', { token, kind: 'assumption', text: `see ${file}`, artifacts: [file] })
    expect(result.isError, textOf(result)).toBeUndefined()
    // The name it is kept under, as records show it.
    const reports = (await app.callTool(work, 'query_logs', { kinds: ['report'], text: `see ${file}` })).structuredContent as { records: { artifacts: { name: string }[] }[] }
    return reports.records.at(-1)!.artifacts[0]!.name
  }
  const read = (item: string, artifactName: string) => app.callTool(work, 'query_logs', { artifact: { item, name: artifactName } })
  const projectDir = path.join(projects, app.projectKeyOf(work)!)
  return { work, app, allow, start, attach, read, projectDir }
}
