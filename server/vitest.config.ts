import { defineConfig } from 'vitest/config'
import DurationSequencer from './test/sequencer.js'

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    testTimeout: 20_000,
    hookTimeout: 20_000,
    setupFiles: ['test/gitEnv.ts', 'test/logCheck.ts'],
    // Windows CI runs the suite on several runners: split by each file's time, longest first (round 32).
    sequence: { sequencer: DurationSequencer },
  },
})
