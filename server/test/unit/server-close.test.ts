import http from 'node:http'
import { describe, expect, it } from 'vitest'
import { Drillmaster } from '../../src/app.js'
import { listen } from '../../src/daemon/http.js'
import { testPorts } from '../helpers.js'

describe('a server that stops', () => {
  it('ends beside a client that calls without a pause on one connection', async () => {
    const server = await listen(new Drillmaster(testPorts()), 0)
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 })
    const get = () =>
      new Promise<boolean>((resolve) => {
        http.get(`${server.url}/health`, { agent }, (response) => response.resume().on('end', () => resolve(true))).on('error', () => resolve(false))
      })
    let calls = 0
    const client = (async () => {
      while (await get()) calls++
    })()
    while (calls < 20) await new Promise((resolve) => setTimeout(resolve, 5))
    await server.close()
    await client
    agent.destroy()
    expect(calls).toBeGreaterThanOrEqual(20)
  }, 5_000)
})
