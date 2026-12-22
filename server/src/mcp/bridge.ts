import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { ToolDefinition } from '../app.js'
import type { Build } from '../builds.js'

/**
 * A session's connection as a bridge (round 36, D1 and D3). Claude Code starts one MCP process for a
 * session and never another, so that process passes everything on to the MCP program of the build the
 * project is pinned to, its child. When the pin moves, the next call goes to the new build's child.
 *
 * An old bridge must carry every later build, so all it asks of a child is MCP on stdio, one message
 * a line, and `NOT_SENT` in a result's `_meta` for a call that reached no server.
 */
export const NOT_SENT = 'drillmaster/not_sent'

type Id = string | number
export interface Message {
  jsonrpc: '2.0'
  id?: Id
  method?: string
  params?: Record<string, unknown>
  result?: Record<string, unknown>
  error?: { code: number; message: string }
}

export interface ChildProcess {
  send(message: Message): void
  /** Lets the child end: its input closes. */
  end(): void
}

export interface BridgePorts {
  /** Starts a build's MCP program; its messages and its end come to the callbacks. */
  start(build: Build, onMessage: (message: Message) => void, onExit: () => void): ChildProcess
  /** The build this session works on now. `first`: at the session's start, which may ask the repository. */
  build(first: boolean): Promise<Build>
  /** Resolves once no upgrade of the project runs. */
  upgradeEnded(): Promise<unknown>
  toClient(message: Message): void
  /** The tools the bridge answers itself, whatever the child: an old one names its own version. */
  ownTools: { definition: ToolDefinition; call(message: Message): Promise<CallToolResult> }[]
}

interface Waiting {
  clientId: Id | undefined
  settle(answer: Message): void
}

class Child {
  readonly waiting = new Map<Id, Waiting>()
  process!: ChildProcess
  retired = false
  ended = false
  constructor(readonly build: Build) {}

  endWhenAnswered() {
    if (this.retired && this.waiting.size === 0) this.process.end()
  }
}

const errorResult = (text: string): CallToolResult => ({ content: [{ type: 'text', text }], isError: true })
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

const changedNotice = (from: string, to: string) =>
  `This session's Drillmaster changed from ${from} to ${to} without a restart, and your work goes on as it was. The tool descriptions you have may be those of ${from}: if a call is refused for its form, make it as the refusal says. Tell Owner in one line: "Drillmaster is now ${to} in this session. /reload-plugins also loads its new commands; work does not need it."`

export class Bridge {
  private child: Child | undefined
  private initialize: Message | undefined
  private nextId = 0
  /** Changes of the child, one at a time. */
  private turn: Promise<unknown> = Promise.resolve()
  /** The version the session worked on before, until its Agent is told of the change. */
  private changedFrom: string | undefined
  /** Requests Claude Code cancelled: it expects no answer to them. */
  private readonly cancelled = new Set<Id>()

  constructor(private readonly ports: BridgePorts) {}

  /** Takes one message of Claude Code. */
  async take(message: Message): Promise<void> {
    if (message.method === undefined) return
    if (message.id === undefined) return this.notify(message)
    const answer = await this.answerOf(message).catch((error: unknown): Message => ({ jsonrpc: '2.0', error: { code: -32603, message: messageOf(error) } }))
    if (!this.cancelled.delete(message.id)) this.ports.toClient({ ...answer, id: message.id })
  }

  /** The session ended: so does each child, once it has answered. */
  close() {
    if (!this.child) return
    this.child.retired = true
    this.child.endWhenAnswered()
  }

  private async answerOf(message: Message): Promise<Message> {
    if (message.method === 'initialize') return this.firstStart(message)
    if (message.method === 'tools/call') return { jsonrpc: '2.0', result: (await this.call(message)) as Record<string, unknown> }
    const answer = await this.ask(await this.currentChild(false), message)
    return message.method === 'tools/list' ? this.withOwnTools(answer) : answer
  }

  private async firstStart(message: Message): Promise<Message> {
    this.initialize = message
    this.child = this.start(await this.ports.build(true))
    const answer = await this.ask(this.child, message)
    const capabilities = answer.result?.capabilities as Record<string, unknown> | undefined
    // The tools change with the build, so Claude Code is told to listen for it.
    return answer.result ? { ...answer, result: { ...answer.result, capabilities: { ...capabilities, tools: { listChanged: true } } } } : answer
  }

  private async call(message: Message): Promise<CallToolResult> {
    const own = this.ports.ownTools.find((tool) => tool.definition.name === message.params?.name)
    try {
      if (own) return await this.callOwn(own, message)
      const first = await this.callOnce(message)
      // It reached no server, as one was just replaced: the call goes once more, to the build of now.
      const result = isNotSent(first) ? await this.callOnce(message) : first
      return this.toldOfChange(withoutMark(result))
    } catch (error) {
      return errorResult(`Drillmaster could not answer in this session: ${messageOf(error)}`)
    }
  }

  /** After an upgrade this session changes at once, so the answer tells that too. */
  private async callOwn(own: BridgePorts['ownTools'][number], message: Message): Promise<CallToolResult> {
    const result = await own.call(message)
    if (result.isError) return result
    await this.currentChild(true)
    return this.toldOfChange(result)
  }

  private async callOnce(message: Message): Promise<CallToolResult> {
    await this.ports.upgradeEnded()
    const answer = await this.ask(await this.currentChild(true), message, message.id)
    if (answer.error) return errorResult(answer.error.message)
    return answer.result as CallToolResult
  }

  private toldOfChange(result: CallToolResult): CallToolResult {
    const from = this.changedFrom
    const to = this.child?.build.version
    if (!from || !to) return result
    this.changedFrom = undefined
    return { ...result, content: [...result.content, { type: 'text', text: changedNotice(from, to) }] }
  }

  private withOwnTools(answer: Message): Message {
    if (!answer.result) return answer
    const own = this.ports.ownTools.map((tool) => tool.definition)
    const names = new Set(own.map((tool) => tool.name))
    const tools = (answer.result.tools as ToolDefinition[]).filter((tool) => !names.has(tool.name))
    return { ...answer, result: { ...answer.result, tools: [...tools, ...own] } }
  }

  /** The child for the next message; `follow`: of the build the project is on now. */
  private currentChild(follow: boolean): Promise<Child> {
    const turn = this.turn.then(async () => {
      const child = this.child
      if (child && !child.ended && !follow) return child
      const build = await this.ports.build(false)
      if (child && !child.ended && child.build.root === build.root) return child
      return this.change(child, build)
    })
    this.turn = turn.catch(() => {})
    return turn
  }

  private async change(from: Child | undefined, build: Build): Promise<Child> {
    if (!this.initialize) throw new Error('Claude Code has not opened the connection yet.')
    const next = this.start(build)
    const answer = await this.ask(next, this.initialize)
    if (answer.error) throw new Error(`Drillmaster ${build.version} did not start in this session: ${answer.error.message}`)
    next.process.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    this.child = next
    if (from) {
      from.retired = true
      if (!from.ended) from.endWhenAnswered()
      if (from.build.version !== build.version) {
        this.changedFrom ??= from.build.version
        this.ports.toClient({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })
      }
    }
    return next
  }

  private start(build: Build): Child {
    const child = new Child(build)
    child.process = this.ports.start(
      build,
      (message) => this.fromChild(child, message),
      () => {
        child.ended = true
        const lost = [...child.waiting.values()]
        child.waiting.clear()
        for (const one of lost) one.settle({ jsonrpc: '2.0', error: { code: -32000, message: `Drillmaster ${build.version} ended in this session before it answered. The call may have been stored: look with work_item_status before you make it again.` } })
      },
    )
    return child
  }

  private fromChild(child: Child, message: Message) {
    if (message.method !== undefined) {
      // A child asks Claude Code nothing; what it tells is passed on while it is the session's.
      if (message.id === undefined && child === this.child) this.ports.toClient(message)
      return
    }
    const waiting = message.id === undefined ? undefined : child.waiting.get(message.id)
    if (!waiting) return
    child.waiting.delete(message.id!)
    waiting.settle(message)
    child.endWhenAnswered()
  }

  private ask(child: Child, message: Message, clientId = message.id): Promise<Message> {
    if (child.ended) return Promise.resolve({ jsonrpc: '2.0', error: { code: -32000, message: `Drillmaster ${child.build.version} ended in this session.` } })
    // Ids of its own: a message sent again, or to another child, never meets one still open.
    const id = `bridge-${++this.nextId}`
    return new Promise((resolve) => {
      child.waiting.set(id, { clientId, settle: resolve })
      child.process.send({ ...message, id })
    })
  }

  private notify(message: Message) {
    const child = this.child
    if (!child || child.ended) return
    if (message.method !== 'notifications/cancelled') return child.process.send(message)
    const waiting = [...child.waiting].find(([, one]) => one.clientId === message.params?.requestId)
    if (!waiting) return
    child.process.send({ ...message, params: { ...message.params, requestId: waiting[0] } })
    // An MCP server answers no cancelled request, so nothing waits for this one any more.
    child.waiting.delete(waiting[0])
    this.cancelled.add(waiting[1].clientId!)
    waiting[1].settle({ jsonrpc: '2.0', error: { code: -32800, message: 'cancelled' } })
  }
}

const isNotSent = (result: CallToolResult) => result._meta?.[NOT_SENT] === true

function withoutMark(result: CallToolResult): CallToolResult {
  if (!isNotSent(result)) return result
  const { _meta, ...rest } = result
  const { [NOT_SENT]: _mark, ...others } = _meta!
  return Object.keys(others).length ? { ...rest, _meta: others } : (rest as CallToolResult)
}
