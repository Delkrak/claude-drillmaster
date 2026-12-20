// Temporary (round 32, D7): times git and a few git-heavy test files on one Windows runner, each
// variant in turn, twice. Removed once the results are in docs/plans/round-32.md.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// The real git, which the wrappers in Git\bin and Git\cmd start: ucrt64\bin in newer versions, mingw64\bin in older ones.
const DIRECT = path.resolve(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), '..', '..', 'bin')
const FILES = ['test/api/drillmaster-repository.test.ts', 'test/api/repository-layout-move.test.ts', 'test/api/repository-load.test.ts', 'test/mcp/shim.test.ts']
const gits = execFileSync('where.exe', ['git'], { encoding: 'utf8' }).trim().split(/\r?\n/)
console.log('cores', os.availableParallelism(), '\ntemp', os.tmpdir(), '\nRUNNER_TEMP', process.env.RUNNER_TEMP, '\ngit on PATH:', gits, '\nthe real git:', DIRECT)

const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === 'path')
const directEnv = { [pathKey]: `${DIRECT};${process.env[pathKey]}` }
const median = (values) => values.sort((a, b) => a - b)[values.length >> 1]
const times = { 'first on PATH': [], direct: [] }
for (let i = 0; i < 100; i++) {
  for (const [name, exe] of [['first on PATH', gits[0]], ['direct', `${DIRECT}\\git.exe`]]) {
    const start = performance.now()
    execFileSync(exe, ['rev-parse', 'HEAD'], { windowsHide: true })
    times[name].push(performance.now() - start)
  }
}
for (const [name, values] of Object.entries(times)) console.log(`rev-parse, ${name}: median ${median(values).toFixed(1)} ms`)

const variants = [
  { name: 'default', env: {}, args: [] },
  { name: 'direct git', env: directEnv, args: [] },
  { name: 'temp on RUNNER_TEMP', env: { TEMP: process.env.RUNNER_TEMP, TMP: process.env.RUNNER_TEMP }, args: [] },
  { name: '4 workers', env: {}, args: ['--maxWorkers=4'] },
]
for (let round = 1; round <= 2; round++) {
  for (const { name, env, args } of round === 1 ? variants : [...variants].reverse()) {
    rmSync('measure.json', { force: true })
    const start = performance.now()
    const run = spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', ...FILES, '--reporter=json', '--outputFile=measure.json', ...args], { env: { ...process.env, ...env }, encoding: 'utf8' })
    const wall = (performance.now() - start) / 1000
    const report = existsSync('measure.json') ? JSON.parse(readFileSync('measure.json', 'utf8')) : undefined
    const summed = report?.testResults.reduce((sum, file) => sum + (file.endTime - file.startTime), 0) / 1000
    console.log(`round ${round}, ${name.padEnd(20)} wall ${wall.toFixed(0)} s, summed ${summed?.toFixed(0)} s, failed ${report?.numFailedTests}, exit ${run.status}`)
  }
}
rmSync('measure.json', { force: true })
