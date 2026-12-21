import { execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, expect } from 'vitest'
import { projectKey } from '../../src/adapters/projects.js'
import { RepositoryPublisher } from '../../src/adapters/repositoryPublisher.js'
import { workflowZero } from '../../src/core/workflow.js'
import { projectServerInfoFile, runningProjectServerOf } from '../../src/projectLocator.js'
import { stopProjectServer } from '../../src/projectServer.js'
import { VERSION } from '../../src/version.js'
import { OBJECTIVE, pinByHand, tempDir } from '../helpers.js'

export const SERVER_DIR = path.resolve(import.meta.dirname, '../..')
export let root: Awaited<ReturnType<typeof tempDir>>
export let env: NodeJS.ProcessEnv
export let work: string
export let place: { url: string; folder: string }
export let key: string
export const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
export const [MAJOR, MINOR, PATCH] = VERSION.split('.').map(Number) as [number, number, number]


/** A stand-in for a project's server of another version: it answers /health as that project's server. */
export async function standInServer(version: string) {
  const standIn = spawn(process.execPath, ['-e', `require('http').createServer((q, s) => s.end(JSON.stringify({ name: 'drillmaster', version: '${version}', pid: process.pid, project: '${key}' }))).listen(0, '127.0.0.1', function () { console.log(this.address().port) })`], { stdio: ['ignore', 'pipe', 'ignore'] })
  const port = await new Promise<string>((resolve) => standIn.stdout!.once('data', (data) => resolve(String(data).trim())))
  await mkdir(path.dirname(projectServerInfoFile(key, env)), { recursive: true })
  await writeFile(projectServerInfoFile(key, env), JSON.stringify({ port: Number(port), pid: standIn.pid, url: `http://127.0.0.1:${port}`, version }))
  const exited = new Promise((resolve) => standIn.on('exit', resolve))
  return { standIn, url: `http://127.0.0.1:${port}`, exited }
}


/**
 * A stand-in server that stops as a real one does on a stop request (`POST /stop` with the token its
 * daemon.json holds), or on SIGTERM: it stops answering, finishes its work for `workMs`, then exits
 * with code 0; with `runsOn`, it stops answering and runs on. Each stop adds a line to its marker
 * file ("stop requested", or "SIGTERM"); with `pinOf`, the pin on main of that repository is added
 * just before it exits.
 */
export async function stoppingStandIn({ workMs = 1_500, runsOn = false, pinOf }: { workMs?: number; runsOn?: boolean; pinOf?: string } = {}) {
  const stopToken = randomBytes(32).toString('hex')
  const marker = path.join(root.dir, `stand-in-${Date.now()}-${Math.random().toString(36).slice(2)}.log`)
  const script = `
    const fs = require('fs')
    let terms = 0
    const stop = (how) => {
      fs.appendFileSync(process.env.MARKER, how + '\\n')
      if (++terms > 1) return
      server.close()
      server.closeAllConnections()
      if (process.env.RUNS_ON) return
      setTimeout(() => {
        if (process.env.PIN_OF) fs.appendFileSync(process.env.MARKER, 'pin ' + JSON.parse(require('child_process').execFileSync('git', ['show', 'main:shop/drillmaster.json'], { cwd: process.env.PIN_OF, encoding: 'utf8' })).drillmaster_version + '\\n')
        fs.appendFileSync(process.env.MARKER, 'done\\n')
        process.exit(0)
      }, Number(process.env.WORK_MS))
    }
    // Set before the port is printed: a stop may come as soon as the test reads it.
    process.on('SIGTERM', () => stop('SIGTERM'))
    setInterval(() => {}, 1000)
    const server = require('http').createServer((q, s) => {
      if (q.method === 'POST' && q.url === '/stop') {
        let body = ''
        q.on('data', (chunk) => (body += chunk))
        q.on('end', () => {
          let token
          try { token = JSON.parse(body).token } catch {}
          if (token !== process.env.STOP_TOKEN) { s.writeHead(403); return s.end('{}') }
          s.writeHead(202)
          s.end('{}', () => stop('stop requested'))
        })
        return
      }
      s.end(JSON.stringify({ name: 'drillmaster', version: process.env.VERSION, pid: process.pid, project: process.env.KEY }))
    }).listen(0, '127.0.0.1', function () { console.log(this.address().port) })
  `
  const standIn = spawn(process.execPath, ['-e', script], {
    stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, MARKER: marker, WORK_MS: String(workMs), RUNS_ON: runsOn ? '1' : '', PIN_OF: pinOf ?? '', VERSION, KEY: key, STOP_TOKEN: stopToken },
  })
  const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => standIn.on('exit', (code, signal) => resolve({ code, signal })))
  const port = await new Promise<string>((resolve) => standIn.stdout!.once('data', (data) => resolve(String(data).trim())))
  await mkdir(path.dirname(projectServerInfoFile(key, env)), { recursive: true })
  await writeFile(projectServerInfoFile(key, env), JSON.stringify({ port: Number(port), pid: standIn.pid, url: `http://127.0.0.1:${port}`, version: VERSION, stopToken }))
  const markerLines = async () => (existsSync(marker) ? (await readFile(marker, 'utf8')).split('\n').filter(Boolean) : [])
  return { standIn, pid: standIn.pid!, url: `http://127.0.0.1:${port}`, exit, markerLines }
}

export const processRuns = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * Whether the child the test started has exited, by its own handle, within a moment: after the stop
 * saw its pid gone, Windows may give that pid to a new process (a git the pin push starts) at once.
 */
export const exitedBy = (exit: Promise<unknown>) => Promise.race([exit.then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 2_000))])

/** Waits until no process has this pid, for at most `ms`; whether it is gone. */
async function processGone(pid: number, ms = 15_000) {
  const deadline = Date.now() + ms
  while (processRuns(pid) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50))
  return !processRuns(pid)
}

export const until = async (done: () => boolean | Promise<boolean>, ms: number) => {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await done()) return true
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return done()
}

export const infoDir = () => path.dirname(projectServerInfoFile(key, env))
/** Every file beside the project's daemon.json, daemon.json included; none while its folder doesn't exist yet. */
export const infoFilesNow = async () => (existsSync(infoDir()) ? await readdir(infoDir()) : []).filter((name) => name.startsWith('daemon.json'))
/** The files a claim of this pid keeps beside daemon.json: daemon.json.<pid>.tmp, .stale, .probe, .probe-link. */
export const ownFilesOf = async (pid: number) => (await infoFilesNow()).filter((name) => name.startsWith(`daemon.json.${pid}.`))

/**
 * Removes what a server killed outright here left beside daemon.json, once its process is gone: a
 * start that failed, or one killed mid-claim when a wait failed. A kill ends a server at once on
 * Windows (and anywhere before its claim won), so its claim never removes its own .tmp; the claims of
 * later servers remove such files only once they are a minute old. Never used after a graceful stop.
 */
export async function removeLeftoversOf(pid: number) {
  expect(await processGone(pid)).toBe(true)
  for (const name of await ownFilesOf(pid)) await rm(path.join(infoDir(), name), { force: true })
}

/**
 * Stops the project's server, if one of this build answers, and fails when the stop leaves anything
 * beside daemon.json. A server answers once it has linked daemon.json, a moment before its claim
 * removes its .tmp, and on Linux SIGTERM ends it at once until its stop handler is set, right after
 * the claim: so the stop waits for the claim to end, and is then graceful. The stop returns once the
 * process has exited, and a graceful stop removes all it wrote: on every OS the server is asked to
 * stop and removes daemon.json itself.
 */
export async function stopRealServer() {
  const running = await runningProjectServerOf(key, env)
  const ofThisBuild = running?.version === VERSION
  if (ofThisBuild) expect(await until(async () => !(await ownFilesOf(running.pid)).some((name) => name.endsWith('.tmp')), 5_000)).toBe(true)
  const outcome = await stopProjectServer(key, env)
  if (!ofThisBuild) return
  expect(outcome).toMatchObject({ exited: true })
  expect(processRuns(running.pid)).toBe(false)
  expect(await infoFilesNow()).toEqual([])
}

export const pin = (version: string) => pinByHand(place.url, 'shop', version, root.dir)

/** The clone the project's server keeps. */
export const cloneOf = () => path.join(env.DRILLMASTER_HOME!, 'projects', key, 'repository.git')
export const locksIn = (clone: string) => (readdirSync(clone, { recursive: true }) as string[]).filter((name) => name.endsWith('.lock'))

beforeAll(async () => {
  root = await tempDir('project-server')
  env = { ...process.env, DRILLMASTER_HOME: path.join(root.dir, 'home'), DRILLMASTER_REVIEWER: 'none' }
  place = { url: path.join(root.dir, 'drillmaster.git'), folder: 'shop' }
  key = projectKey(place)
  execFileSync('git', ['init', '--bare', '--quiet', '--initial-branch=main', place.url])
  work = path.join(root.dir, 'work')
  await mkdir(work)
  await writeFile(path.join(work, '.drillmaster'), JSON.stringify({ drillmaster_repository: place.url, folder: place.folder }))
  await RepositoryPublisher.forProject(path.join(root.dir, 'setup-clones'), key, place, 'w_setup').setUp(workflowZero(OBJECTIVE as never), VERSION)
})
afterAll(async () => {
  await stopRealServer()
  await root.remove()
})
