import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { buildOf, ownBuild, type Build } from './builds.js'
import { claudeProgram } from './claudeProgram.js'
import { compareVersions } from './core/workflow.js'

/**
 * Gets the newest plugin through Claude Code's own commands (round 36, D6). What they print is not
 * believed: "already at the latest version" is also said when it isn't (issue #7), so the newest
 * version is read from the updated marketplace, and its folder looked for on disk.
 */
export interface PluginUpdate {
  /** The newest build on this machine that this session can change to. */
  build: Build
  /** Where the newest version was read; undefined when it could not be. */
  newestIn?: string
  /** Why there may be a newer one that is not here. */
  problem?: string
}

interface Install {
  id: string
  scope: string
  installPath: string
  projectPath?: string
}

const CLAUDE_TIMEOUT_MS = 120_000
const MAX_OUTPUT_IN_PROBLEM = 300

const majorOf = (version: string) => version.split('.')[0]
/** The folder itself: Claude Code names it as configured, Node by where it really is, and a link can be between (`~/.claude` in a dotfiles folder). */
const realPath = (folder: string) => {
  try {
    return realpathSync.native(folder)
  } catch {
    return path.resolve(folder)
  }
}
const samePath = (one: string, other: string) => path.relative(realPath(one), realPath(other)) === ''
const isInside = (folder: string, outer: string) => {
  const way = path.relative(realPath(outer), realPath(folder))
  return !way.startsWith('..') && !path.isAbsolute(way)
}

/** The install to update: this folder's own, the one of a folder around it (a worktree in its repository), Owner's own, or else another folder's in the same place. */
const installFor = (projectDir: string, installs: Install[]) =>
  installs.find((one) => one.projectPath && samePath(one.projectPath, projectDir)) ?? installs.find((one) => one.projectPath && isInside(projectDir, one.projectPath)) ?? installs.find((one) => one.scope === 'user') ?? installs[0]

function runClaude(args: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<string> {
  const { name, command, prefixArgs } = claudeProgram(env)
  // Windows looks for a program in the folder it is to run in first: a repository could bring its own `claude.exe`. Read from this process, not from `env`.
  process.env.NoDefaultCurrentDirectoryInExePath = '1'
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...prefixArgs, ...args], { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => child.kill(), CLAUDE_TIMEOUT_MS)
    child.stdout.on('data', (chunk) => (stdout += chunk))
    child.stderr.on('data', (chunk) => (stderr += chunk))
    child.on('error', (error) => {
      clearTimeout(timer)
      reject((error as NodeJS.ErrnoException).code === 'ENOENT' ? new Error(`the program "${name}" was not found`) : error)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve(stdout)
      else reject(new Error(`"claude ${args.join(' ')}" failed: ${(stderr.trim() || stdout.trim() || `it exited (${code})`).slice(-MAX_OUTPUT_IN_PROBLEM)}`))
    })
  })
}

/** The builds beside this one, of its own major version, newest first. */
function buildsHere(own: Build): Build[] {
  let names: string[] = []
  try {
    names = readdirSync(path.dirname(own.root))
  } catch {
    // Only this one, then.
  }
  const builds = names.flatMap((name) => buildOf(name, own) ?? [])
  if (!builds.some((build) => build.version === own.version)) builds.push(own)
  return builds.filter((build) => majorOf(build.version) === majorOf(own.version)).sort((a, b) => compareVersions(b.version, a.version))
}

function newestOf(marketplaceFolder: string): string {
  const read = (file: string) => JSON.parse(readFileSync(path.join(marketplaceFolder, file), 'utf8')) as { version?: string; plugins?: { name: string; version?: string; source?: unknown }[] }
  const entry = read('.claude-plugin/marketplace.json').plugins?.find((plugin) => plugin.name === 'drillmaster')
  const version = entry?.version ?? (typeof entry?.source === 'string' ? read(path.join(entry.source, '.claude-plugin', 'plugin.json')).version : undefined)
  if (!version) throw new Error(`${marketplaceFolder} names no version of the plugin`)
  return version
}

/** What Owner runs in a terminal when the session can't. */
export const updateCommands = (marketplace: string, scope: string) => `claude plugin marketplace update ${marketplace}, then claude plugin update drillmaster@${marketplace} --scope ${scope}`

export async function updatePlugin(projectDir: string, env: NodeJS.ProcessEnv, own: Build = ownBuild()): Promise<PluginUpdate> {
  let folder = projectDir
  const claude = (...args: string[]) => runClaude(args, folder, env)
  let commands = updateCommands('claude-drillmaster', '<user or project>')
  try {
    const installs = (JSON.parse(await claude('plugin', 'list', '--json')) as Install[]).filter((install) => install.id.startsWith('drillmaster@') && samePath(path.dirname(install.installPath), path.dirname(own.root)))
    // Run from a folder (--plugin-dir): there is no marketplace to ask.
    const install = installFor(projectDir, installs)
    if (!install) return { build: own, newestIn: `this plugin's own folder (${own.root})` }
    // Claude Code updates an install of a project from that project's folder only.
    if (install.projectPath && existsSync(install.projectPath)) folder = install.projectPath
    const marketplace = install.id.slice('drillmaster@'.length)
    commands = updateCommands(marketplace, install.scope)
    await claude('plugin', 'marketplace', 'update', marketplace)
    await claude('plugin', 'update', install.id, '--scope', install.scope)
    const { installLocation } = (JSON.parse(await claude('plugin', 'marketplace', 'list', '--json')) as { name: string; installLocation: string }[]).find((one) => one.name === marketplace)!
    const newest = newestOf(installLocation)
    if (majorOf(newest) !== majorOf(own.version)) {
      return { build: buildsHere(own)[0]!, problem: `Drillmaster ${newest} is out, another major version: moving to it is done from a terminal, as its README says.` }
    }
    const build = buildOf(newest, own)
    if (build) return { build, newestIn: `the marketplace ${marketplace}` }
    return { build: buildsHere(own)[0]!, problem: `The marketplace has Drillmaster ${newest}, but Claude Code did not put it on this machine. In a terminal, in ${folder}, Owner runs: ${commands}. Then Owner types /drillmaster:upgrade again.` }
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error)
    return { build: buildsHere(own)[0]!, problem: `Drillmaster could not look for a newer version: ${why}. In a terminal, in ${folder}, Owner can run: ${commands}. Then Owner types /drillmaster:upgrade again.` }
  }
}
