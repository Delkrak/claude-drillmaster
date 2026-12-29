import { execFileSync, spawn } from 'node:child_process'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { GitRepository } from '../../src/adapters/gitRepository.js'
import { tempDir } from '../helpers.js'

// In a file of its own for its time: half a minute on Windows CI (round 32).

const SERVER_DIR = path.resolve(import.meta.dirname, '../..')
let root: Awaited<ReturnType<typeof tempDir>>
let remote: string

beforeAll(async () => {
  root = await tempDir('git-starter')
  remote = path.join(root.dir, 'store.git')
  execFileSync('git', ['init', '--bare', '--quiet', '--initial-branch=main', remote])
})
afterAll(() => root.remove())

describe('the git runner', () => {
  it.skipIf(process.platform !== 'win32')('leaves no git behind by a process killed while it starts one', async () => {
    // On Windows, libuv starts a detached child suspended and resumes it a moment later: a parent
    // killed in between left it suspended for good, holding its folder (round 30). Attached, a git
    // ends with its parent. The git processes are found by their parent, so ones a child never got
    // to report count too, and by their start time, so a reused pid of another program does not.
    const since = new Date()
    const killed: number[] = []
    const store = path.join(root.dir, 'clone')
    const module = pathToFileURL(path.join(SERVER_DIR, 'src', 'adapters', 'gitRepository.ts')).href
    const clone = new GitRepository(store, remote)
    await clone.ensureClone()
    expect(clone.hasClone()).toBe(true)
    await clone.writeFiles('main', { 'p/project/a.jsonl': '{"id":"e1"}\n' }, 'setup')
    for (let run = 0; run < 20; run++) {
      const starter = spawn(process.execPath, ['--import', 'tsx', '-e', `import(${JSON.stringify(module)}).then(({ GitRepository }) => { const store = new GitRepository(${JSON.stringify(store)}, 'unused'); console.log('ready'); setInterval(() => void store.tip('HEAD').catch(() => {}), 1) })`], { cwd: SERVER_DIR, stdio: ['ignore', 'pipe', 'ignore'] })
      const exit = new Promise((resolve) => starter.on('exit', resolve))
      await new Promise((resolve) => starter.stdout!.once('data', resolve))
      await new Promise((resolve) => setTimeout(resolve, 200 + Math.random() * 800))
      killed.push(starter.pid!)
      starter.kill()
      await exit
    }
    const leftBehind = () =>
      execFileSync('powershell.exe', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "Name='git.exe'" | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.CreationDate.ToUniversalTime().ToString('o'))" }`], { encoding: 'utf8' })
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => line.split(' ') as [string, string, string])
        .filter(([, parent, created]) => killed.includes(Number(parent)) && new Date(created) >= since)
    // A git that was only slow to end, on a busy machine, is gone soon; one left suspended stays for good.
    await new Promise((resolve) => setTimeout(resolve, 3_000))
    for (let wait = 0; wait < 10 && leftBehind().length; wait++) await new Promise((resolve) => setTimeout(resolve, 2_000))
    expect(leftBehind()).toEqual([])
  }, 120_000)
})
