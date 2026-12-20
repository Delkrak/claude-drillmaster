import { readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { durations, longestFirst, secondsOf, shardsOf } from '../sequencer.js'

// Windows CI runs the suite in shards (round 32): a file that no shard ran would go unnoticed.

const SERVER_DIR = path.resolve(import.meta.dirname, '../..')
const FILES = (readdirSync(path.join(SERVER_DIR, 'test'), { recursive: true }) as string[])
  .filter((file) => file.endsWith('.test.ts'))
  .map((file) => `test/${file.replaceAll('\\', '/')}`)
  .sort()
const COUNTS = [1, 2, 3, 4]
const secondsIn = (shard: string[]) => shard.reduce((sum, file) => sum + secondsOf(file), 0)

describe('the test files, split over shards by their time', () => {
  it('puts every test file in exactly one shard', () => {
    expect(FILES.length).toBeGreaterThan(100)
    for (const count of COUNTS) expect(shardsOf(FILES, count).flat().sort()).toEqual(FILES)
  })

  it('gives the same shards whatever order the files come in, as each runner works them out alone', () => {
    const reversed = [...FILES].reverse()
    const shuffled = FILES.map((file, i) => ({ file, at: (i * 37) % FILES.length })).sort((a, b) => a.at - b.at).map(({ file }) => file)
    for (const count of COUNTS) for (const files of [reversed, shuffled]) expect(shardsOf(files, count)).toEqual(shardsOf(FILES, count))
  })

  it('keeps the shards within the longest file of each other', () => {
    for (const count of COUNTS) {
      const totals = shardsOf(FILES, count).map(secondsIn)
      expect(Math.max(...totals) - Math.min(...totals)).toBeLessThanOrEqual(secondsOf(longestFirst(FILES)[0]!))
    }
  })

  it('runs a file it has no time for, as one of a second', () => {
    const table = { 'a.test.ts': 2 }
    expect(secondsOf('new.test.ts', table)).toBe(1)
    expect(shardsOf(['new.test.ts', 'a.test.ts', 'b.test.ts'], 2, table)).toEqual([['a.test.ts'], ['b.test.ts', 'new.test.ts']])
  })

  it('has times only for files that exist', () => {
    expect(Object.keys(durations).filter((file) => !FILES.includes(file))).toEqual([])
  })
})
