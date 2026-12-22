/** The `claude` this machine's Drillmaster runs, for its reviewer and for the plugin's update: DRILLMASTER_CLAUDE, which may be a script for node, or the one on PATH. */
export function claudeProgram(env: NodeJS.ProcessEnv): { name: string; command: string; prefixArgs: string[] } {
  const name = env.DRILLMASTER_CLAUDE ?? 'claude'
  return /\.m?js$/.test(name) ? { name, command: process.execPath, prefixArgs: [name] } : { name, command: name, prefixArgs: [] }
}
