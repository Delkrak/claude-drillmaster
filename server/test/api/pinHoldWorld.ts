import { execFileSync } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, expect } from 'vitest'
import { DotDrillmasterResolver } from '../../src/adapters/projects.js'
import { Drillmaster } from '../../src/app.js'
import { VERSION } from '../../src/version.js'
import { OBJECTIVE, pinByHand, reviewOf, tempDir, testPorts } from '../helpers.js'
import { useRepositoryTimeout } from '../repositoryTimeout.js'

// A server whose pin is behind its build (Keeper: pinned 0.4.0, served by a newer plugin) serves
// and records sessions, but takes no work and writes nothing to the Drillmaster repository: older
// builds can't read what it writes, and the pin still invites them.

export let root: Awaited<ReturnType<typeof tempDir>>
export let drillmasterRepository: string
export let work: string
export let folder = 'shop'
export const place = () => ({ url: drillmasterRepository, folder })
export const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
export const filesOnMain = () => git(drillmasterRepository, 'ls-tree', '-r', '--name-only', 'main').split('\n').filter((file) => file.startsWith(`${folder}/`))
export const textOf = (result: { content: { text?: string }[] }) => result.content[0]!.text ?? ''
export const scripted = { enqueue: () => undefined }
export const [MAJOR, MINOR] = VERSION.split('.').map(Number) as [number, number]
export const timeIt = (n: number) => [{ change: `time it ${n}`, ops: [{ op: 'set_objective', measures: n % 2 ? ['minutes_per_item'] : ['gate_rejections_per_item'] }] }]
export const pin = (version: string) => pinByHand(drillmasterRepository, folder, version, root.dir)

export const machine = (writer: string) => {
  const ports = { ...testPorts({ stage_review: [reviewOf(), reviewOf('minutes_per_item'), reviewOf(), reviewOf('minutes_per_item')] }), projects: new DotDrillmasterResolver() }
  const ids = ports.ids
  ports.ids = { next: (prefix) => `${writer}_${ids.next(prefix)}`, secret: () => ids.secret() }
  return new Drillmaster(ports, { repositories: { writer, projectsRoot: path.join(root.dir, `home-${writer}`, 'projects') } })
}

/** A project of its own for each case, set up at this version in the shared Drillmaster repository. */
export async function newProject(name: string) {
  folder = name
  work = path.join(root.dir, name)
  await mkdir(work)
  execFileSync('git', ['init', '--quiet'], { cwd: work })
  const setUp = machine(`w_setup_${name}`)
  const setup = await setUp.callTool(work, 'workflow_setup', { objective: OBJECTIVE.text, measures: OBJECTIVE.measures, drillmaster_repository: drillmasterRepository, folder: name })
  expect(setup.isError).toBeUndefined()
  await setUp.idle()
}

// Here too, not only in the test file: the hooks below are registered when this file is imported,
// before the test file's own call, and a hook keeps the timeout set at that moment.
useRepositoryTimeout()
beforeAll(async () => {
  root = await tempDir('pin-hold')
  drillmasterRepository = path.join(root.dir, 'drillmaster.git')
  execFileSync('git', ['init', '--bare', '--quiet', '--initial-branch=main', drillmasterRepository])
})
afterAll(() => root.remove())
