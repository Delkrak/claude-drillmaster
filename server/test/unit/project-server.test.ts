import { execFileSync, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { GitRepository } from '../../src/adapters/gitRepository.js'
import { RepositoryPublisher } from '../../src/adapters/repositoryPublisher.js'
import { projectServerInfoFile, runningProjectServerOf } from '../../src/projectLocator.js'
import { CannotServeProject, findOrStartProjectServer, nodeArgsFrom, ownBuildServes, pinnedVersion, pinStanding, serverCommandFor, stopProjectServer, upgradeProject, type StartCommand } from '../../src/projectServer.js'
import { VERSION } from '../../src/version.js'
import { fromSources } from '../helpers.js'
import { cloneOf, env, git, infoDir, infoFilesNow, key, MAJOR, MINOR, PATCH, pin, place, processRuns, removeLeftoversOf, root, SERVER_DIR, standInServer, stopRealServer, until, work } from './projectServerWorld.js'

/** How late the losing start of a race starts its server (issue: a late loser announced itself after the winner stopped). */
const LATE_START_MS = 2_500

describe("which pins this plugin's build serves", () => {
  it('serves its own version and every earlier one of its major, itself', () => {
    expect(ownBuildServes(VERSION)).toBe(true)
    expect(ownBuildServes(`${MAJOR}.${MINOR}.0`)).toBe(true)
    expect(ownBuildServes('0.4.0')).toBe(MAJOR === 0)
    expect(serverCommandFor('0.4.0', 'shop-1')).toMatchObject({ command: process.execPath, args: expect.arrayContaining(['daemon', '--key', 'shop-1']) })
    expect(pinStanding(VERSION)).toBe('current')
    expect(pinStanding('0.4.0')).toBe('behind')
  })

  it("refuses a newer pin, another major, or one it can't run, saying what to do, with no npx", () => {
    expect(() => serverCommandFor(`${MAJOR}.${MINOR}.${PATCH + 1}`, 'shop-1')).toThrow(/newer than this plugin's .*Owner types \/drillmaster:upgrade in this session/)
    expect(() => serverCommandFor(`${MAJOR + 1}.0.0`, 'shop-1')).toThrow(/newer than this plugin's/)
    if (MAJOR > 0) expect(() => serverCommandFor(`${MAJOR - 1}.9.0`, 'shop-1')).toThrow(/another major version .*node ".*cli\.[jt]s" upgrade/)
    expect(() => serverCommandFor('latest', 'shop-1')).toThrow(/"latest" is not a version/)
    expect(() => serverCommandFor('0.2.0', 'shop-1')).toThrow(/Drillmaster 0.2.0 is pinned, but it can't run as the server of one project; 0.3.0 is the first that can/)
  })
})

describe("the server of a project, at the project's pinned version", () => {
  // A test that fails mid-way leaves no server behind for the next one to find.
  afterEach(stopRealServer)

  it("replaces a running server of an earlier version with this build's, when the pin is behind", async () => {
    await pin('0.3.0')
    const old = await standInServer('0.3.0')
    const url = await findOrStartProjectServer({ key, place }, env, fromSources)
    await old.exited
    expect(url).not.toBe(old.url)
    expect(await runningProjectServerOf(key, env)).toMatchObject({ url, version: VERSION })
    await stopRealServer()
  }, 60_000)

  it("gives the session's hook and MCP server, starting at once, one new server, neither stopping the other's", async () => {
    await pin('0.3.0')
    const old = await standInServer('0.3.0')
    // Both settle before anything is asserted, so a failing one leaves no start running on.
    const [first, second] = (await Promise.allSettled([findOrStartProjectServer({ key, place }, env, fromSources), findOrStartProjectServer({ key, place }, env, fromSources)])).map((outcome) => {
      if (outcome.status === 'rejected') throw outcome.reason
      return outcome.value
    })
    await old.exited
    expect(first).toBe(second)
    expect(await runningProjectServerOf(key, env)).toMatchObject({ url: first, version: VERSION })
    await stopRealServer()
  }, 60_000)

  it('leaves no late server behind: a start whose server lost the race stops it, so it never announces itself after the winner stopped', async () => {
    await pin(VERSION)
    // This build's server, started 2.5s late: it is still starting when the other start's server has answered.
    const lateStart: StartCommand = (version, projectKeyOfServer) => {
      const { args } = serverCommandFor(version, projectKeyOfServer)
      const daemonArgs = JSON.stringify(args.slice(args.indexOf('daemon')))
      const cli = pathToFileURL(path.join(SERVER_DIR, 'src', 'cli.ts')).href
      return { command: process.execPath, args: ['--import', 'tsx', '-e', `setTimeout(() => { process.argv = [process.argv[0], 'cli', ...${daemonArgs}]; import(${JSON.stringify(cli)}) }, ${LATE_START_MS})`] }
    }
    const [first, second] = (await Promise.allSettled([findOrStartProjectServer({ key, place }, env, fromSources), findOrStartProjectServer({ key, place }, env, lateStart)])).map((outcome) => {
      if (outcome.status === 'rejected') throw outcome.reason
      return outcome.value
    })
    expect(first).toBe(second)
    await stopRealServer()
    // Long enough for the late server to start and announce itself, had it been left running.
    const deadline = Date.now() + LATE_START_MS + 7_500
    while (Date.now() < deadline) {
      expect(await runningProjectServerOf(key, env)).toBeUndefined()
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }, 60_000)

  it('removes what its own server, ended mid-claim when another answered, left beside daemon.json', async () => {
    await pin(VERSION)
    // The server that answers: announced only once this start's own server has begun its claim.
    const other = await standInServer(VERSION)
    const otherInfo = await readFile(projectServerInfoFile(key, env), 'utf8')
    await rm(projectServerInfoFile(key, env))
    let ownPid: number | undefined
    // This start's own server: writes its claim's .tmp, as a claim does first, then the other is announced.
    const midClaim: StartCommand = () => ({
      command: process.execPath,
      args: ['-e', `const fs = require('fs'); fs.writeFileSync(${JSON.stringify(projectServerInfoFile(key, env))} + '.' + process.pid + '.tmp', '{}'); fs.writeFileSync(${JSON.stringify(projectServerInfoFile(key, env))}, ${JSON.stringify(otherInfo)}); setInterval(() => {}, 1000)`],
    })
    try {
      expect(await findOrStartProjectServer({ key, place }, env, midClaim)).toBe(other.url)
      ownPid = (await infoFilesNow()).map((name) => Number(/^daemon\.json\.(\d+)\.tmp$/.exec(name)?.[1])).find(Boolean)
      expect(await infoFilesNow()).toEqual(['daemon.json'])
    } finally {
      other.standIn.kill()
      await other.exited
      await rm(projectServerInfoFile(key, env), { force: true })
      if (ownPid) await removeLeftoversOf(ownPid)
    }
  }, 60_000)

  it("starts this build's server over the daemon.json of a server that died, and takes the file over", async () => {
    await pin(VERSION)
    await writeFile(projectServerInfoFile(key, env), JSON.stringify({ port: 1, pid: 999_999, url: 'http://127.0.0.1:1', version: '0.4.0' }))
    const url = await findOrStartProjectServer({ key, place }, env, fromSources)
    expect(JSON.parse(await readFile(projectServerInfoFile(key, env), 'utf8'))).toMatchObject({ url, version: VERSION })
    await stopRealServer()
  }, 60_000)

  it('fails within seconds when the started server exits, instead of waiting out the start', async () => {
    const started = Date.now()
    await expect(findOrStartProjectServer({ key, place }, env, () => ({ command: process.execPath, args: ['-e', 'process.exit(3)'] }))).rejects.toThrow(/could not start .*code 3/)
    expect(Date.now() - started).toBeLessThan(8_000)
  })

  it('refuses a newer pin at once and leaves a running server of it alone', async () => {
    const newer = `${MAJOR}.${MINOR + 1}.0`
    await pin(newer)
    const running = await standInServer(newer)
    try {
      await expect(findOrStartProjectServer({ key, place }, env, fromSources)).rejects.toBeInstanceOf(CannotServeProject)
      expect(running.standIn.exitCode).toBeNull()
    } finally {
      running.standIn.kill()
    }
  })

  it("stops no process that does not answer as the project's server", async () => {
    const unrelated = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    await writeFile(projectServerInfoFile(key, env), JSON.stringify({ port: 1, pid: unrelated.pid, url: 'http://127.0.0.1:1' }))
    // Neither signalled nor waited for: it does not answer, and the stop was not told it is stopping.
    const started = Date.now()
    expect(await stopProjectServer(key, env)).toMatchObject({ stopped: false })
    expect(Date.now() - started).toBeLessThan(5_000)
    expect(unrelated.exitCode).toBeNull()
    unrelated.kill()
  })

  it('stops the same server twice at once without failing, as the session\'s hook and MCP server may', async () => {
    const old = await standInServer('0.3.0')
    const outcomes = await Promise.all([stopProjectServer(key, env, old.standIn.pid), stopProjectServer(key, env, old.standIn.pid)])
    expect(outcomes.map((outcome) => outcome.exited)).toEqual([true, true])
    expect(outcomes.some((outcome) => outcome.stopped)).toBe(true)
    await old.exited
  })

  it('stops only the server it was asked to, not one that replaced it since', async () => {
    const replaced = await standInServer(VERSION)
    try {
      expect(await stopProjectServer(key, env, (replaced.standIn.pid ?? 0) + 1)).toMatchObject({ stopped: false })
      expect(replaced.standIn.exitCode).toBeNull()
    } finally {
      replaced.standIn.kill()
    }
  })
})

describe("the claim of a project's daemon.json, by real servers", () => {
  const filesBeside = async () => (await readdir(infoDir())).filter((name) => name.startsWith('daemon.json'))
  // A start that fails kills its own server, maybe mid-claim: what it left must not fail the next test.
  afterEach(async () => {
    const pids = new Set((existsSync(infoDir()) ? await readdir(infoDir()) : []).map((name) => Number(/^daemon\.json\.(\d+)\./.exec(name)?.[1])).filter(Boolean))
    for (const pid of pids) await removeLeftoversOf(pid)
  })
  const deadInfo = (pid: number) => JSON.stringify({ port: 1, pid, url: 'http://127.0.0.1:1', version: VERSION })
  const writeInfo = async (content: string) => {
    await mkdir(path.dirname(projectServerInfoFile(key, env)), { recursive: true })
    await writeFile(projectServerInfoFile(key, env), content)
  }

  it('four servers started at once over a dead daemon.json end with one announced, the others exited', async () => {
    await pin(VERSION)
    await writeInfo(deadInfo(999_999))
    const servers = [1, 2, 3, 4].map(() => {
      const { command, args } = fromSources(VERSION, key)
      const child = spawn(command, args, { stdio: 'ignore', env, windowsHide: true })
      const server = { child, exited: false, killed: false, exit: new Promise((resolve) => child.on('exit', resolve)) }
      void server.exit.then(() => (server.exited = true))
      return server
    })
    try {
      // Four servers started from sources each load tsx and compile the server: under load that takes
      // most of 20 s, so the wait is sized well past it. The winner answers once it has linked
      // daemon.json, a moment before its claim ends by removing its own .tmp: wait for that too.
      const claimDone = async () => JSON.stringify(await filesBeside()) === JSON.stringify(['daemon.json'])
      expect(await until(async () => (await runningProjectServerOf(key, env)) !== undefined && servers.filter((server) => server.exited).length === 3 && (await claimDone()), 60_000)).toBe(true)
      const running = await runningProjectServerOf(key, env)
      expect(servers.filter((server) => !server.exited).map((server) => server.child.pid)).toEqual([running!.pid])
      expect(await filesBeside()).toEqual(['daemon.json'])
    } finally {
      await stopRealServer().catch(() => {})
      // A server killed here may be mid-claim, when the wait above failed.
      for (const server of servers) {
        if (server.exited) continue
        server.killed = true
        server.child.kill()
      }
      await Promise.all(servers.map((server) => server.exit))
      for (const server of servers) if (server.killed) await removeLeftoversOf(server.child.pid!)
    }
  }, 120_000)

  it('takes over an empty daemon.json a server left, after waiting for it to be written', async () => {
    await pin(VERSION)
    await writeInfo('')
    const url = await findOrStartProjectServer({ key, place }, env, fromSources)
    expect(JSON.parse(await readFile(projectServerInfoFile(key, env), 'utf8'))).toMatchObject({ url, version: VERSION })
    await stopRealServer()
    expect(await filesBeside()).toEqual([])
  }, 60_000)

  it("takes over a daemon.json whose pid is now another program's, within the start's 15 s", async () => {
    await pin(VERSION)
    const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e9)'], { stdio: 'ignore', windowsHide: true })
    try {
      await writeInfo(deadInfo(other.pid!))
      const url = await findOrStartProjectServer({ key, place }, env, fromSources)
      expect(JSON.parse(await readFile(projectServerInfoFile(key, env), 'utf8'))).toMatchObject({ url })
      expect(processRuns(other.pid!)).toBe(true)
    } finally {
      other.kill()
      await stopRealServer()
    }
  }, 60_000)

  it('stops a server once its daemon.json names another, leaving that file as it is', async () => {
    await pin(VERSION)
    await findOrStartProjectServer({ key, place }, env, fromSources)
    const { pid } = (await runningProjectServerOf(key, env))!
    // Another server's claim, written in full, then moved in. Written outside the folder the server
    // watches: a write there makes the server read daemon.json, and Windows refuses (EPERM) to rename
    // over a file another process has open.
    const another = path.join(root.dir, 'another-daemon.json')
    await writeFile(another, deadInfo(999_998))
    await (await import('node:fs/promises')).rename(another, projectServerInfoFile(key, env))
    // The watch sees it at once; Windows CI may be slow to tell.
    expect(await until(() => !processRuns(pid), 5_000)).toBe(true)
    expect(JSON.parse(await readFile(projectServerInfoFile(key, env), 'utf8'))).toMatchObject({ pid: 999_998 })
    await stopRealServer()
    expect(await filesBeside()).toEqual([])
  }, 60_000)
})

describe('the pin read at a session start, which takes no lock', () => {
  const mainLock = () => path.join(cloneOf(), 'refs', 'remotes', 'origin', 'main.lock')
  const holdLock = async () => {
    await mkdir(path.dirname(mainLock()), { recursive: true })
    await writeFile(mainLock(), '')
  }
  afterEach(async () => {
    await rm(mainLock(), { force: true })
    await pin(VERSION)
  })

  it("reads the remote's pin with a lock a killed git left in the clone", async () => {
    await new GitRepository(cloneOf(), place.url).ensureClone()
    await holdLock()
    await pin('0.3.0')
    expect(await pinnedVersion(key, place, env)).toBe('0.3.0')
    expect(await pinnedVersion(key, place, env, { strict: true })).toBe('0.3.0')
  })

  it("reads main's pin when another fetch overwrote FETCH_HEAD in between, and falls back when it names no main", async () => {
    await pin('0.3.0')
    const writer = new GitRepository(path.join(root.dir, `branch-writer-${Date.now()}`), place.url)
    await writer.ensureClone()
    await writer.writeFiles('drillmaster/aaa', { 'shop/drillmaster.json': JSON.stringify({ drillmaster_version: '0.1.0' }) }, 'another branch')
    await writer.tryPush('drillmaster/aaa')
    // The server's own fetch of every branch, between the read's fetch and its read of FETCH_HEAD.
    const globFetch = () => void execFileSync('git', ['fetch', '--quiet', 'origin', '+refs/heads/*:refs/remotes/origin/*'], { cwd: cloneOf() })
    const reading = new RepositoryPublisher(cloneOf(), place, 'w_test', { afterLocklessFetch: globFetch })
    expect(await reading.readPinWithoutLock()).toBe('0.3.0')
    // A torn FETCH_HEAD: the pin as last fetched (refs/remotes/origin/main, 0.3.0 since the glob fetch).
    const torn = new RepositoryPublisher(cloneOf(), place, 'w_test', { afterLocklessFetch: () => writeFile(path.join(cloneOf(), 'FETCH_HEAD'), 'not a line') })
    await pin(VERSION)
    expect(await torn.readPinWithoutLock()).toBe('0.3.0')
    // Strict, it never goes by the old view: twice no main, and it throws.
    await expect(torn.readPinWithoutLock({ strict: true })).rejects.toThrow(/named no commit of main, twice/)
    execFileSync('git', ['push', '--quiet', place.url, '--delete', 'drillmaster/aaa'], { cwd: cloneOf() })
  })

  it('drillmaster upgrade names a lock file in the clone, without telling to update the plugin, and moves nothing', async () => {
    await new GitRepository(cloneOf(), place.url).ensureClone()
    await pin('0.3.0')
    await holdLock()
    const refusal = String(await upgradeProject(work, env).catch((error: unknown) => error))
    expect(refusal).toMatch(/main\.lock is a lock file\..*delete it.*Nothing moved\./s)
    expect(refusal).not.toMatch(/update it as the Drillmaster README says/)
    expect(JSON.parse(git(place.url, 'show', 'main:shop/drillmaster.json'))).toMatchObject({ drillmaster_version: '0.3.0' })
    await rm(mainLock())
    expect(await upgradeProject(work, env)).toMatchObject({ from: '0.3.0', version: VERSION })
  })
})

describe("the server's start in a neutral folder", () => {
  it("resolves Node's loader and file flags against the folder it was started from", () => {
    // The server's folder, as the tests run from it: bare specifiers resolve from there.
    const from = SERVER_DIR
    const args = nodeArgsFrom(['--import', 'tsx', '--import=./x.mjs', '--loader', './y.mjs', '-r', './z.cjs', '-r', 'tsx', '--env-file', '.env', '--no-warnings', '/abs/cli.js', 'daemon'], from)
    expect(args[0]).toBe('--import')
    // A bare specifier, as Node resolves it from this module's place, which the folder it ran in shares.
    expect(args[1]).toMatch(/^file:\/\/.*tsx/)
    expect(args[2]).toBe(`--import=${pathToFileURL(path.join(from, 'x.mjs')).href}`)
    expect(args.slice(3, 5)).toEqual(['--loader', pathToFileURL(path.join(from, 'y.mjs')).href])
    // --require and --env-file take paths, not URLs.
    expect(args.slice(5, 7)).toEqual(['-r', path.join(from, 'z.cjs')])
    expect(args[7]).toBe('-r')
    expect(path.isAbsolute(args[8]!)).toBe(true)
    expect(args.slice(9)).toEqual(['--env-file', path.join(from, '.env'), '--no-warnings', '/abs/cli.js', 'daemon'])
  })
})
