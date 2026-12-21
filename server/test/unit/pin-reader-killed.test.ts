import { spawn } from 'node:child_process'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { GitRepository } from '../../src/adapters/gitRepository.js'
import { VERSION } from '../../src/version.js'
import { pinByHand } from '../helpers.js'
import { cloneOf, env, key, locksIn, place, root, SERVER_DIR } from './projectServerWorld.js'

// In a file of its own for its time: a minute or more on Windows CI (round 32).

describe('the pin read at a session start, which takes no lock', () => {
  it.skipIf(process.platform !== 'win32')('leaves no lock in the clone when the process reading the pin is killed outright, 50 times', async () => {
    const module = pathToFileURL(path.join(SERVER_DIR, 'src', 'projectServer.ts')).href
    // Made first: a reader killed while it clones would not test the read.
    const clone = new GitRepository(cloneOf(), place.url)
    await clone.ensureClone()
    expect(clone.hasClone()).toBe(true)
    for (let run = 0; run < 50; run++) {
      await pinByHand(place.url, 'shop', VERSION, root.dir)
      const reader = spawn(process.execPath, ['--import', 'tsx', '-e', `import(${JSON.stringify(module)}).then(async ({ pinnedVersion }) => { console.log('ready'); for (;;) await pinnedVersion(${JSON.stringify(key)}, ${JSON.stringify(place)}, process.env) })`], { cwd: SERVER_DIR, stdio: ['ignore', 'pipe', 'ignore'], env })
      const exit = new Promise((resolve) => reader.on('exit', resolve))
      await new Promise((resolve) => reader.stdout!.once('data', resolve))
      await new Promise((resolve) => setTimeout(resolve, Math.random() * 400))
      reader.kill()
      await exit
    }
    expect(locksIn(cloneOf())).toEqual([])
  }, 300_000)
})
