// A stand-in for `claude plugin ...` (DRILLMASTER_CLAUDE): it installs from the folder FAKE_MARKET
// names, as Claude Code does, into the cache beside the running plugin. FAKE_INSTALLS is the list of
// installs to give, FAKE_FOLDERS a file for the folder each command ran in. FAKE_CLAUDE_FAILS names a
// step that fails; "lies" is Claude Code's wrong "already at the latest version" (issue #7).
import { cpSync, existsSync, readdirSync, readFileSync, appendFileSync } from 'node:fs'
import path from 'node:path'

const args = process.argv.slice(2).join(' ')
const market = process.env.FAKE_MARKET
const fails = process.env.FAKE_CLAUDE_FAILS
if (market) appendFileSync(path.join(market, 'calls.log'), `${args}\n`)
if (process.env.FAKE_FOLDERS) appendFileSync(process.env.FAKE_FOLDERS, `${process.cwd()}\n`)
if (fails && args.includes(fails)) {
  console.error('no network')
  process.exit(1)
}
if (args.startsWith('-p ')) {
  // The reviewer: it accepts each gate, after FAKE_REVIEW_MS.
  setTimeout(() => console.log(JSON.stringify({ result: JSON.stringify({ accepted: true, rule: null, why: 'Fine.' }) })), Number(process.env.FAKE_REVIEW_MS ?? 0))
} else if (args === 'plugin list --json') {
  const cache = market && path.join(market, 'cache')
  if (process.env.FAKE_INSTALLS) console.log(process.env.FAKE_INSTALLS)
  else console.log(JSON.stringify(market ? readdirSync(cache).slice(0, 1).map((version) => ({ id: 'drillmaster@test-market', scope: 'user', version, installPath: path.join(cache, version) })) : []))
} else if (args === 'plugin marketplace list --json') {
  console.log(JSON.stringify([{ name: 'test-market', installLocation: path.join(market, 'marketplace') }]))
} else if (args.startsWith('plugin update')) {
  const { version } = JSON.parse(readFileSync(path.join(market, 'marketplace', '.claude-plugin', 'marketplace.json'), 'utf8')).plugins[0]
  if (fails !== 'lies' && !existsSync(path.join(market, 'cache', version))) cpSync(path.join(market, 'releases', version), path.join(market, 'cache', version), { recursive: true })
  console.log('drillmaster is already at the latest version')
}
