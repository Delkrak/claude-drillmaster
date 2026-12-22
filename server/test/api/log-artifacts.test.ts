import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { useRepositoryTimeout } from '../repositoryTimeout.js'
import { textOf, world } from './logArtifactsWorld.js'

useRepositoryTimeout()

describe('query_logs reads an artifact (issue #74)', () => {
  it('is off by default and when only the working file says so; records still show name, type and size', async () => {
    const w = await world('off')
    const item = await w.start('#1')
    const notes = await w.attach(item.agent_token, 'notes.md', '# notes')
    const refused = await w.read('#1', notes)
    expect(refused.isError).toBe(true)
    expect(textOf(refused)).toMatch(/Reading artifacts is off in this project\. `"read_artifacts": true` in the project's \.drillmaster, committed, turns it on: Owner decides it/)
    // In the working file, not committed: still off.
    const file = path.join(w.work, '.drillmaster')
    await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, 'utf8')), read_artifacts: true }))
    expect(textOf(await w.read('#1', notes))).toMatch(/is off/)
    const records = (await w.app.callTool(w.work, 'query_logs', { kinds: ['report'], items: ['#1'] })).structuredContent as { records: { artifacts: unknown[] }[] }
    expect(records.records[0]!.artifacts).toEqual([{ name: notes, path: 'notes.md', media_type: 'text/markdown', bytes: 7 }])
  })

  it('with it on: text whole, past 40,000 characters; not UTF-8 as a base64 resource; an image whole near 5 MB; SVG as text', async () => {
    const w = await world('on')
    await w.allow(true)
    const item = await w.start('#1')
    const long = `${'line of the log\n'.repeat(4000)}the end`
    const runLog = await w.attach(item.agent_token, 'run.log', long)
    const latin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a])
    const old = await w.attach(item.agent_token, 'old.txt', latin1)
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(4_900_000, 7)])
    const shot = await w.attach(item.agent_token, 'shot.png', png)
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>'
    const chart = await w.attach(item.agent_token, 'chart.svg', svg)

    const text = await w.read('#1', runLog)
    expect(text.isError).toBeUndefined()
    expect(textOf(text)).toBe(long)
    expect(long.length).toBeGreaterThan(40_000)

    const notUtf8 = await w.read(item.work_item_id, old)
    expect(notUtf8.content[1]).toEqual({ type: 'resource', resource: { uri: `drillmaster-artifact://${item.work_item_id}/${old}`, mimeType: 'text/plain', blob: latin1.toString('base64') } })

    const image = await w.read('#1', shot)
    expect(textOf(image)).toBe(`${shot} of #1: image/png, 4900008 bytes.`)
    expect(image.content[1]).toEqual({ type: 'image', data: png.toString('base64'), mimeType: 'image/png' })

    expect(textOf(await w.read('#1', chart))).toBe(svg)
  })

  it('refuses an unknown name listing the artifacts, any other argument beside it, and a key two items share', async () => {
    const w = await world('refusals')
    await w.allow(true)
    const first = await w.start('#1')
    const a = await w.attach(first.agent_token, 'a.md', 'a')
    expect(textOf(await w.read('#1', 'b.md'))).toBe(`Work item ${first.work_item_id} has no artifact b.md. Its artifacts: ${a} (text/markdown, 1 bytes).`)
    const both = await w.app.callTool(w.work, 'query_logs', { artifact: { item: '#1', name: a }, kinds: ['report'] })
    expect(textOf(both)).toMatch(/takes nothing else.*not with kinds/)
    await w.app.callTool(w.work, 'work_item_gate', { token: first.agent_token, step: 'build "write it"', text: 'done', self_check_report: [] })
    const delivered = await w.app.callTool(w.work, 'work_item_deliver', { token: first.agent_token, post_mortem: { keep: [], change: [] } })
    expect(delivered.isError, textOf(delivered)).toBeUndefined()
    await w.start('#1')
    expect(textOf(await w.read('#1', a))).toMatch(/Several work items have key #1/)
    expect(textOf(await w.read(first.work_item_id, a))).toBe('a')
  })
})
