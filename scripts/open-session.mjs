#!/usr/bin/env node
// Has the system open a session in Claude's desktop app, for the mod's Open button (round 42, 4.4).
import { spawn } from 'node:child_process'
import os from 'node:os'

const session = process.argv[2] ?? ''
// It becomes part of a command: nothing but an id of the app's own form goes in.
if (!/^local_[0-9a-f-]{8,64}$/.test(session)) process.exit(1)
const url = `claude://claude.ai/epitaxy/${session}`
const [opener, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]]
spawn(opener, args, { cwd: os.tmpdir(), stdio: 'ignore', windowsHide: true }).on('error', () => process.exit(1)).on('exit', (code) => process.exit(code ?? 1))
