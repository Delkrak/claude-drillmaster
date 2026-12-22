import os from 'node:os'
import { defineConfig } from 'vitest/config'
import DurationSequencer from './test/sequencer.js'

/**
 * Most of the suite's time is git and server processes that its tests start. With 31 files at once on a
 * 32-thread machine these held each other up: tests of 34 s ran past their 60 s, and the suite took
 * 149 s. With 16 it takes 148 s (round 36). A smaller machine keeps Vitest's own number.
 */
const MOST_FILES_AT_ONCE = 16

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    maxWorkers: Math.min(MOST_FILES_AT_ONCE, Math.max(1, os.availableParallelism() - 1)),
    testTimeout: 20_000,
    hookTimeout: 20_000,
    setupFiles: ['test/gitEnv.ts', 'test/logCheck.ts'],
    // Windows CI runs the suite on several runners: split by each file's time, longest first (round 32).
    sequence: { sequencer: DurationSequencer },
  },
})
