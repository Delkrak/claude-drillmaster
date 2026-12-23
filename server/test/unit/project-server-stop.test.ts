import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { readFile, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GitRepository } from '../../src/adapters/gitRepository.js'
import { RepositoryPublisher } from '../../src/adapters/repositoryPublisher.js'
import { repositoryOptionsFromEnv } from '../../src/env.js'
import { keepLocalPin } from '../../src/localPin.js'
import { projectServerInfoFile, runningProjectServerOf } from '../../src/projectLocator.js'
import { stopProjectServer, upgradeProject } from '../../src/projectServer.js'
import { markUpgrading } from '../../src/upgradeMark.js'
import { VERSION } from '../../src/version.js'
import { Drillmaster } from '../../src/app.js'
import { fromSources, pinByHand, testPorts } from '../helpers.js'
import { cloneOf, env, exitedBy, git, infoFilesNow, key, locksIn, MAJOR, MINOR, ownFilesOf, pin, place, processRuns, root, standInServer, stoppingStandIn, stopRealServer, until, work } from './projectServerWorld.js'

describe('a stop of the project\'s server waits until its process has exited', () => {
  it('waits for a server that finishes its work after the stop, and removes nothing until it exited', async () => {
    const server = await stoppingStandIn()
    expect(await stopProjectServer(key, env)).toEqual({ stopped: true, exited: true, pid: server.pid })
    expect(await exitedBy(server.exit)).toBe(true)
    // Asked, on every OS, and its own stop ran to the end: not ended by a signal, nor killed past a bound.
    expect(await server.markerLines()).toEqual(['stop requested', 'done'])
    expect(await server.exit).toEqual({ code: 0, signal: null })
    expect(existsSync(projectServerInfoFile(key, env))).toBe(false)
  })

  it('a second stop of a server already stopping waits for it too, sending nothing more', async () => {
    const server = await stoppingStandIn()
    const first = stopProjectServer(key, env, server.pid)
    // The second starts once the server no longer answers, as the session's hook or MCP server may.
    expect(await until(async () => (await runningProjectServerOf(key, env)) === undefined, 5_000)).toBe(true)
    const second = await stopProjectServer(key, env, server.pid)
    expect(await first).toMatchObject({ stopped: true, exited: true })
    expect(second).toMatchObject({ stopped: true, exited: true })
    expect(await server.markerLines()).toEqual(['stop requested', 'done'])
  })

  it('gives up waiting past its bound, without killing, and keeps daemon.json', async () => {
    const server = await stoppingStandIn({ runsOn: true })
    try {
      const outcome = await stopProjectServer(key, env, undefined, { exitWithinMs: 1_000 })
      expect(outcome).toEqual({ stopped: true, exited: false, pid: server.pid })
      expect(processRuns(server.pid)).toBe(true)
      expect(JSON.parse(await readFile(projectServerInfoFile(key, env), 'utf8'))).toMatchObject({ pid: server.pid })
    } finally {
      server.standIn.kill('SIGKILL')
      await server.exit
      // A daemon.json whose pid no process has is removed, as always.
      expect(await stopProjectServer(key, env)).toMatchObject({ stopped: false, exited: true })
      expect(existsSync(projectServerInfoFile(key, env))).toBe(false)
    }
  })
})

describe('a stop is a request to the server, and a signal only for an older build', () => {
  it('stops a server of an older build, which has no stop token, with a signal, as before', async () => {
    const old = await standInServer('0.3.0')
    // It answers every request with its /health: a stop posted to it would not be a stop.
    expect(await stopProjectServer(key, env)).toEqual({ stopped: true, exited: true, pid: old.standIn.pid })
    await old.exited
    expect(existsSync(projectServerInfoFile(key, env))).toBe(false)
  })

  it('takes a refused stop request as no stop: it says why, waits for nothing and keeps daemon.json', async () => {
    const server = await stoppingStandIn()
    try {
      const info = JSON.parse(await readFile(projectServerInfoFile(key, env), 'utf8'))
      await writeFile(projectServerInfoFile(key, env), JSON.stringify({ ...info, stopToken: 'f'.repeat(64) }))
      const outcome = await stopProjectServer(key, env)
      expect(outcome).toMatchObject({ stopped: false, exited: false, pid: server.pid, refused: expect.stringMatching(/403/) })
      expect(processRuns(server.pid)).toBe(true)
      expect(await server.markerLines()).toEqual([])
      expect(existsSync(projectServerInfoFile(key, env))).toBe(true)
    } finally {
      server.standIn.kill('SIGKILL')
      await server.exit
      await stopProjectServer(key, env)
    }
  })
})

/** Runs `task` in the next upgrade once it has read the pin, before it marks the project. */
function afterPinRead(task: () => Promise<void>) {
  const read = RepositoryPublisher.prototype.localEvents
  vi.spyOn(RepositoryPublisher.prototype, 'localEvents').mockImplementationOnce(async function (this: RepositoryPublisher) {
    await task()
    return read.call(this)
  })
}

describe('drillmaster upgrade', () => {
  afterEach(() => void vi.restoreAllMocks())

  it("pins this build's version once the project's server stopped", async () => {
    await pin('0.3.0')
    const old = await standInServer('0.3.0')
    expect(await upgradeProject(work, env)).toMatchObject({ from: '0.3.0', version: VERSION, stopped: true })
    expect(JSON.parse(git(place.url, 'show', 'main:shop/drillmaster.json'))).toMatchObject({ drillmaster_version: VERSION })
    await old.exited
    expect(existsSync(projectServerInfoFile(key, env))).toBe(false)
  })

  it('pushes the pin only once the old server has finished its work and exited', async () => {
    await pin('0.3.0')
    // 5 s of work: far longer than a pin push takes, so a push that didn't wait would land first.
    const server = await stoppingStandIn({ workMs: 5_000, pinOf: place.url })
    expect(await upgradeProject(work, env)).toMatchObject({ from: '0.3.0', version: VERSION, stopped: true })
    expect(await exitedBy(server.exit)).toBe(true)
    expect(await server.markerLines()).toEqual(['stop requested', 'pin 0.3.0', 'done'])
    expect(JSON.parse(git(place.url, 'show', 'main:shop/drillmaster.json'))).toMatchObject({ drillmaster_version: VERSION })
  }, 60_000)

  it('moves no pin while the old server has not exited, nor on a second run while it still runs', async () => {
    await pin('0.3.0')
    const server = await stoppingStandIn({ runsOn: true })
    try {
      for (let run = 1; run <= 2; run++) {
        // The second run finds it silent, as after a first refusal: it waits for it all the same.
        await expect(upgradeProject(work, env, { exitWithinMs: 1_000 })).rejects.toThrow(new RegExp(`server \\(pid ${server.pid}, named in .*daemon\\.json\\) has not exited.*still be finishing its work.*Nothing moved`, 's'))
        expect(JSON.parse(git(place.url, 'show', 'main:shop/drillmaster.json'))).toMatchObject({ drillmaster_version: '0.3.0' })
        expect(JSON.parse(await readFile(projectServerInfoFile(key, env), 'utf8'))).toMatchObject({ pid: server.pid })
        expect(processRuns(server.pid)).toBe(true)
      }
    } finally {
      server.standIn.kill('SIGKILL')
      await server.exit
    }
    expect(await stopProjectServer(key, env)).toMatchObject({ stopped: false, exited: true })
    expect(existsSync(projectServerInfoFile(key, env))).toBe(false)
    await pin(VERSION)
  }, 60_000)

  it('stops a server that took the project over while it waited for the old one too, and then moves the pin', async () => {
    await pin('0.3.0')
    // Its work outlasts the other's start, a node process that takes seconds under load.
    const server = await stoppingStandIn({ workMs: 10_000 })
    // A session's hook starts a server during the wait: here, a stand-in that claims daemon.json once
    // the upgrade has asked the old one to stop (under load, the upgrade's pin check alone takes seconds).
    let other: Awaited<ReturnType<typeof stoppingStandIn>> | undefined
    const takeOver = (async () => {
      if (!(await until(async () => (await server.markerLines()).includes('stop requested'), 50_000))) throw new Error('The upgrade never asked the old server to stop.')
      other = await stoppingStandIn({ workMs: 100 })
    })()
    try {
      const upgraded = upgradeProject(work, env)
      await takeOver
      expect(await upgraded).toMatchObject({ from: '0.3.0', version: VERSION, stopped: true })
      expect(await exitedBy(other!.exit)).toBe(true)
      expect(JSON.parse(git(place.url, 'show', 'main:shop/drillmaster.json'))).toMatchObject({ drillmaster_version: VERSION })
    } finally {
      await takeOver.catch(() => {})
      // An upgrade that failed otherwise may have left it running: the test fails with its own error.
      if (processRuns(server.pid)) server.standIn.kill('SIGKILL')
      await server.exit
      if (other) {
        expect(await stopProjectServer(key, env)).toMatchObject({ exited: true })
        await other.exit
      }
      await pin(VERSION)
    }
  }, 60_000)

  it('finds it done when another upgrade moved the pin meanwhile, and leaves its server alone', async () => {
    await pin('0.3.0')
    const { projectsRoot } = repositoryOptionsFromEnv(env)
    const release = markUpgrading(projectsRoot, key)!
    let hasRead = () => {}
    const pinRead = new Promise<void>((resolve) => (hasRead = resolve))
    afterPinRead(async () => hasRead())
    const second = upgradeProject(work, env)
    await pinRead
    await pin(VERSION)
    const started = await stoppingStandIn({ workMs: 100 })
    release()
    try {
      expect(await second).toMatchObject({ version: VERSION, stopped: false })
      expect(await started.markerLines()).toEqual([])
      expect(processRuns(started.pid)).toBe(true)
    } finally {
      await stopProjectServer(key, env)
      await started.exit
    }
  }, 60_000)

  it('stops no server when another upgrade moved the pin to a newer version just before', async () => {
    await pin('0.3.0')
    const newer = `${MAJOR}.${MINOR + 1}.0`
    let started: Awaited<ReturnType<typeof stoppingStandIn>> | undefined
    afterPinRead(async () => {
      await pin(newer)
      keepLocalPin(repositoryOptionsFromEnv(env).projectsRoot, key, newer)
      started = await stoppingStandIn({ workMs: 100 })
    })
    try {
      await expect(upgradeProject(work, env)).rejects.toThrow(/never moves back/)
      expect(await started!.markerLines()).toEqual([])
      expect(processRuns(started!.pid)).toBe(true)
    } finally {
      await stopProjectServer(key, env)
      await started?.exit
      await pin(VERSION)
      await rm(path.join(repositoryOptionsFromEnv(env).projectsRoot, key, 'pin.json'), { force: true })
    }
  }, 60_000)

  it('stops the old server also when another machine moved the pin to this build', async () => {
    await pin(VERSION)
    const pinFile = path.join(repositoryOptionsFromEnv(env).projectsRoot, key, 'pin.json')
    await rm(pinFile, { force: true })
    keepLocalPin(repositoryOptionsFromEnv(env).projectsRoot, key, '0.3.0')
    const old = await standInServer('0.3.0')
    try {
      expect(await upgradeProject(work, env)).toMatchObject({ from: VERSION, version: VERSION, stopped: true })
    } finally {
      await stopProjectServer(key, env)
      await old.exited
      await rm(pinFile, { force: true })
    }
  }, 60_000)

  it('never moves a pin back', async () => {
    await pin(`${MAJOR}.${MINOR + 1}.0`)
    await expect(upgradeProject(work, env)).rejects.toThrow(/never moves back/)
    expect(JSON.parse(git(place.url, 'show', 'main:shop/drillmaster.json'))).toMatchObject({ drillmaster_version: `${MAJOR}.${MINOR + 1}.0` })
    await pin(VERSION)
  })
})

describe("a real server's stop", () => {
  /** The server's env with `ext::` remotes allowed (GIT_CONFIG_* needs git 2.31). */
  const withExt = (base: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
    const count = Number(base.GIT_CONFIG_COUNT ?? 0)
    return { ...base, GIT_CONFIG_COUNT: String(count + 1), [`GIT_CONFIG_KEY_${count}`]: 'protocol.ext.allow', [`GIT_CONFIG_VALUE_${count}`]: 'always' }
  }
  const sessionStart = (url: string, sessionId: string) =>
    fetch(`${url}/hooks/SessionStart`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project: work, payload: { session_id: sessionId, hook_event_name: 'SessionStart', source: 'startup', cwd: work } }) })

  /**
   * A remote that serves the project's repository through a node script (`ext::`), for whatever
   * service git asks (`%S`). Once the flag file exists, an upload-pack (a fetch) waits `delayMs`
   * first. Each slow one logs "started <ms>" and "served <ms>".
   */
  async function slowRemote(delayMs: number) {
    const name = `slow-${Date.now()}-${Math.random().toString(36).slice(2)}`
    const files = { flag: path.join(root.dir, `${name}.flag`), log: path.join(root.dir, `${name}.log`) }
    const script = path.join(root.dir, `${name}.mjs`)
    await writeFile(
      script,
      `import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync } from 'node:fs'
const service = process.argv[2].replace(/^git-/, '')
const slow = service === 'upload-pack' && existsSync(${JSON.stringify(files.flag)})
if (slow) appendFileSync(${JSON.stringify(files.log)}, 'started ' + Date.now() + '\\n')
if (slow) await new Promise((resolve) => setTimeout(resolve, ${delayMs}))
spawnSync('git', [service, ${JSON.stringify(place.url)}], { stdio: 'inherit' })
if (slow) appendFileSync(${JSON.stringify(files.log)}, 'served ' + Date.now() + '\\n')
`,
    )
    const spaced = (file: string) => file.replace(/\\/g, '/').replace(/%/g, '%%').replace(/ /g, '% ')
    const lines = () => (existsSync(files.log) ? readFileSync(files.log, 'utf8').split('\n').filter(Boolean).map((line) => line.split(' ') as [string, string]) : [])
    return { url: `ext::${spaced(process.execPath)} ${spaced(script)} %S`, ...files, lines, count: (what: string) => lines().filter(([kind]) => kind === what).length }
  }

  /** This build's server, started here so its exit code shows; resolved once its claim is done. */
  async function startRealServer(serverEnv: NodeJS.ProcessEnv) {
    await pin(VERSION)
    const { command, args } = fromSources(VERSION, key)
    const child = spawn(command, args, { stdio: 'ignore', env: serverEnv, windowsHide: true })
    const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })))
    expect(await until(async () => (await runningProjectServerOf(key, env))?.pid === child.pid && !(await ownFilesOf(child.pid!)).some((name) => name.endsWith('.tmp')), 60_000)).toBe(true)
    const info = JSON.parse(await readFile(projectServerInfoFile(key, env), 'utf8')) as { url: string; stopToken: string }
    // The clone the server uses, so a test can point it at a slow remote.
    await new GitRepository(cloneOf(), place.url).ensureClone()
    return { child, pid: child.pid!, url: info.url, token: info.stopToken, exit }
  }
  const postStop = (url: string, body: string, method = 'POST') => fetch(`${url}/stop`, { method, headers: { 'content-type': 'application/json' }, body: method === 'GET' ? undefined : body })

  afterEach(async () => {
    if (existsSync(cloneOf())) git(cloneOf(), 'remote', 'set-url', 'origin', place.url)
    await stopRealServer()
  })

  it('takes a stop request only with the token of its daemon.json, then finishes and exits with code 0', async () => {
    const server = await startRealServer(env)
    expect(server.token).toMatch(/^[0-9a-f]{64}$/)
    if (process.platform !== 'win32') expect((await stat(projectServerInfoFile(key, env))).mode & 0o777).toBe(0o600)
    expect(JSON.stringify(await (await fetch(`${server.url}/health`)).json())).not.toContain(server.token)
    expect((await postStop(server.url, '{}')).status).toBe(403)
    expect((await postStop(server.url, JSON.stringify({ token: '0'.repeat(64) }))).status).toBe(403)
    expect((await postStop(server.url, JSON.stringify({ token: 'abc' }))).status).toBe(403)
    expect((await postStop(server.url, JSON.stringify({ token: server.token, pad: 'x'.repeat(2048) }))).status).toBe(413)
    expect((await postStop(server.url, '', 'GET')).status).toBe(405)
    expect(await runningProjectServerOf(key, env)).toMatchObject({ pid: server.pid })
    expect((await postStop(server.url, JSON.stringify({ token: server.token }))).status).toBe(202)
    expect(await server.exit).toEqual({ code: 0, signal: null })
    expect(await infoFilesNow()).toEqual([])
  }, 90_000)

  it('keeps a stop that comes before its claim is done, and stops as soon as the claim is won', async () => {
    const server = await startRealServer({ ...env, DRILLMASTER_TEST_HOLD_AFTER_CLAIM_MS: '3000' })
    expect((await postStop(server.url, JSON.stringify({ token: server.token }))).status).toBe(202)
    expect(await server.exit).toEqual({ code: 0, signal: null })
    expect(await infoFilesNow()).toEqual([])
  }, 90_000)

  it("lets the git command it runs finish its write before it exits", async () => {
    const server = await startRealServer(withExt(env))
    const slow = await slowRemote(2_000)
    git(cloneOf(), 'remote', 'set-url', 'origin', slow.url)
    await pinByHand(place.url, 'shop', VERSION, root.dir)
    const tip = git(place.url, 'rev-parse', 'main')
    await writeFile(slow.flag, '')
    // Session start imports from the repository: a fetch, held 2 s by the remote.
    void sessionStart(server.url, 't6').catch(() => {})
    expect(await until(() => slow.count('started') > 0, 30_000)).toBe(true)
    expect(await stopProjectServer(key, env)).toMatchObject({ stopped: true, exited: true })
    expect(await server.exit).toEqual({ code: 0, signal: null })
    expect(slow.count('served')).toBe(slow.count('started'))
    expect(git(cloneOf(), 'rev-parse', 'refs/remotes/origin/main')).toBe(tip)
    expect(locksIn(cloneOf())).toEqual([])
    expect(await infoFilesNow()).toEqual([])
  }, 90_000)

  it('starts no sync after a stop began, and lets the one running finish', async () => {
    // The server's own record of its sync ticks and its stop, in the order it ran them: the slow
    // remote's clock can't tell, as under load a fetch a tick began before the stop reaches it late.
    const syncLog = path.join(root.dir, `sync-${Date.now()}.log`)
    const server = await startRealServer({ ...withExt(env), DRILLMASTER_SYNC_INTERVAL_MS: '1000', DRILLMASTER_TEST_SYNC_LOG: syncLog })
    const slow = await slowRemote(1_500)
    git(cloneOf(), 'remote', 'set-url', 'origin', slow.url)
    await sessionStart(server.url, 't15')
    await writeFile(slow.flag, '')
    const record = () => (existsSync(syncLog) ? readFileSync(syncLog, 'utf8').split('\n').filter(Boolean) : [])
    // A sync tick began and a fetch is held by the remote (the session start's own import may be the
    // first to reach it; a tick's fetch then waits behind it or runs beside it).
    expect(await until(() => record().includes('tick') && slow.count('started') > 0, 30_000)).toBe(true)
    expect((await postStop(server.url, JSON.stringify({ token: server.token }))).status).toBe(202)
    expect(await server.exit).toEqual({ code: 0, signal: null })
    expect(record().filter((line) => line === 'stop')).toEqual(['stop'])
    expect(record().slice(record().indexOf('stop'))).toEqual(['stop'])
    expect(slow.count('served')).toBe(slow.count('started'))
    expect(await infoFilesNow()).toEqual([])
  }, 90_000)

  it.skipIf(process.platform === 'win32')('stops gracefully on SIGTERM too, as Ctrl-C or a shutdown sends', async () => {
    const server = await startRealServer(withExt(env))
    const slow = await slowRemote(2_000)
    git(cloneOf(), 'remote', 'set-url', 'origin', slow.url)
    await pinByHand(place.url, 'shop', VERSION, root.dir)
    await writeFile(slow.flag, '')
    void sessionStart(server.url, 't16').catch(() => {})
    expect(await until(() => slow.count('started') > 0, 30_000)).toBe(true)
    server.child.kill('SIGTERM')
    expect(await server.exit).toEqual({ code: 0, signal: null })
    expect(slow.count('served')).toBe(slow.count('started'))
    expect(await infoFilesNow()).toEqual([])
  }, 90_000)
})

describe("a stop's wait for the server's work", () => {
  it('waits also for work that running work schedules, such as a publish of an event it appended', async () => {
    const app = new Drillmaster(testPorts())
    const inBackground = (app as unknown as { runInBackground: (task: () => Promise<void>) => void }).runInBackground.bind(app)
    const done: string[] = []
    inBackground(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50))
      inBackground(async () => {
        await new Promise((resolve) => setTimeout(resolve, 100))
        done.push('scheduled by it')
      })
      done.push('running')
    })
    await app.idle()
    expect(done).toEqual(['running', 'scheduled by it'])
  })
})
