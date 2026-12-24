import { describe, expect, it } from 'vitest'
import { VERSION } from '../../src/version.js'
import { world } from '../api/localBufferWorld.js'
import { LATER } from '../builds.js'
import { machine, pinOf, session, UPGRADE } from './upgradeWorld.js'

// Each way the plugin can not be had leaves the project as it was (round 36, D6 and D7).

describe('/drillmaster:upgrade that can not get the plugin', { timeout: 150_000 }, () => {
  it.each([
    ['the marketplace is out of reach', { FAKE_CLAUDE_FAILS: 'marketplace update' }, /could not look for a newer version: "claude plugin marketplace update test-market" failed: no network.*claude plugin update drillmaster@test-market --scope user/s],
    ['Claude Code says it is the latest, and it is not', { FAKE_CLAUDE_FAILS: 'lies' }, new RegExp(`The marketplace has Drillmaster ${LATER.replaceAll('.', '\\.')}, but Claude Code did not put it on this machine`)],
    ['there is no claude', { DRILLMASTER_CLAUDE: 'no-such-claude' }, /the program "no-such-claude" was not found.*claude plugin marketplace update/s],
  ])('moves nothing, says why, and can be tried again when %s', async (name, env, why) => {
    const w = await world(`fails-${name.replaceAll(' ', '-')}`)
    const on = machine(w, 'w_a', { env: env as Record<string, string> })
    const a = await session(on, 's-a')
    await a.types(UPGRADE)
    for (let attempt = 0; attempt < 2; attempt++) {
      const failed = await a.upgrade()
      expect(failed).toMatchObject({ isError: true })
      expect(failed.text).toMatch(/^Nothing moved: this project is pinned to Drillmaster/)
      expect(failed.text).toMatch(why)
    }
    expect(pinOf(w.remote)).toBe(VERSION)
    const started = await a.call('work_item_start', { key: '#1', title: 't', description: 'd' })
    expect(started.isError, started.text).toBe(false)
  })
})
