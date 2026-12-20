import { readFileSync } from 'node:fs'
import path from 'node:path'
import { BaseSequencer, type TestSpecification } from 'vitest/node'

// Vitest splits files over shards by a hash of their path, and starts the largest by bytes first.
// Most of this suite's time is in some twenty files, so that leaves one shard with three times the
// work of another (round 32). This one goes by the time each file takes on Windows CI.

/** A file that isn't in durations.json: all others are over 3 s. */
const UNKNOWN_SECONDS = 1

/** Seconds per file on Windows CI, by path from server/. A stale time makes the shards less even, never drops a file. */
export const durations = JSON.parse(readFileSync(path.join(import.meta.dirname, 'durations.json'), 'utf8')) as Record<string, number>

export const secondsOf = (file: string, table = durations) => table[file] ?? UNKNOWN_SECONDS

/** Longest first; by path when the times are equal, so every runner gets the same order. */
export const longestFirst = (files: string[], table = durations) =>
  [...files].sort((a, b) => secondsOf(b, table) - secondsOf(a, table) || (a < b ? -1 : a > b ? 1 : 0))

/** The files of each shard: longest first, each to the shard with the least time so far. */
export function shardsOf(files: string[], count: number, table = durations): string[][] {
  const shards = Array.from({ length: count }, () => ({ seconds: 0, files: [] as string[] }))
  for (const file of longestFirst(files, table)) {
    const least = shards.reduce((best, shard) => (shard.seconds < best.seconds ? shard : best))
    least.seconds += secondsOf(file, table)
    least.files.push(file)
  }
  return shards.map((shard) => shard.files)
}

export default class DurationSequencer extends BaseSequencer {
  private fileOf(spec: TestSpecification) {
    return path.relative(this.ctx.config.root, spec.moduleId).replaceAll('\\', '/')
  }

  override async shard(specs: TestSpecification[]) {
    const { index, count } = this.ctx.config.shard!
    const mine = new Set(shardsOf(specs.map((spec) => this.fileOf(spec)), count)[index - 1])
    return specs.filter((spec) => mine.has(this.fileOf(spec)))
  }

  override async sort(specs: TestSpecification[]) {
    const order = new Map(longestFirst(specs.map((spec) => this.fileOf(spec))).map((file, at) => [file, at]))
    return [...specs].sort((a, b) => order.get(this.fileOf(a))! - order.get(this.fileOf(b))!)
  }
}
