import { existsSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { useRepositoryTimeout } from '../repositoryTimeout.js'
import { textOf, world } from './logArtifactsWorld.js'

// Where query_logs finds an artifact: on the machine, on its item's branch, or on main.

useRepositoryTimeout()

describe('query_logs reads an artifact (issue #74)', () => {
  it('reads this machine\'s own copy before the first push, the item branch before its merge, and main after it', async () => {
    const w = await world('places')
    await w.allow(true)
    const item = await w.start('#1')
    const a = await w.attach(item.agent_token, 'a.md', 'first')
    expect(textOf(await w.read('#1', a))).toBe('first')
    // A stop publishes the item's branch, and the pushed artifact leaves this machine.
    await w.app.callTool(w.work, 'work_item_stop', { token: item.agent_token, why: 'lunch' })
    await w.app.idle()
    expect(existsSync(path.join(w.projectDir, 'artifacts', item.work_item_id, a))).toBe(false)
    expect(textOf(await w.read('#1', a))).toBe('first')
    const resumed = (await w.app.callTool(w.work, 'work_item_resume', { key: '#1' })).structuredContent as { agent_token: string }
    await w.app.callTool(w.work, 'work_item_gate', { token: resumed.agent_token, step: '1.1', text: 'done', self_check_report: [] })
    await w.app.callTool(w.work, 'work_item_deliver', { token: resumed.agent_token, post_mortem: { keep: [], change: [] } })
    await w.app.idle()
    expect(textOf(await w.read('#1', a))).toBe('first')
  })
})
