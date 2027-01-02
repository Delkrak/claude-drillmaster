#!/usr/bin/env node
// Prints the project of the session's folder and its running server, for the mod (round 42, 3.2):
// {"key": "...", "url": "..."}, without `url` when no server runs; nothing in a folder that is no project.
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const BUNDLE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'server', 'bundle')
const { projectToServe, runningProjectServer } = await import(pathToFileURL(path.join(BUNDLE, 'projectLocator.js')).href)
const project = projectToServe(process.env.CLAUDE_PROJECT_DIR ?? process.cwd())
if (project) process.stdout.write(JSON.stringify({ key: project.key, url: await runningProjectServer(project.key) }))
