import type { Readable } from 'node:stream'

/**
 * Reads a stream as MCP on stdio is written: one message a line, each ended by a line feed. Not
 * node:readline, which also ends a line at U+2028 and U+2029, and JSON leaves those as they are
 * inside a text.
 */
export function readLines(stream: Readable, onLine: (line: string) => void, onEnd: () => void = () => {}) {
  // Decoded by the stream, so a character split over two chunks stays whole.
  stream.setEncoding('utf8')
  let unfinished: string[] = []
  const finish = (rest: string) => {
    const line = [...unfinished, rest].join('').replace(/\r$/, '')
    unfinished = []
    if (line) onLine(line)
  }
  stream.on('data', (chunk: string) => {
    const [first, ...others] = chunk.split('\n')
    if (!others.length) return void unfinished.push(first!)
    finish(first!)
    const last = others.pop()!
    for (const line of others) finish(line)
    if (last) unfinished.push(last)
  })
  stream.on('end', () => {
    finish('')
    onEnd()
  })
}
