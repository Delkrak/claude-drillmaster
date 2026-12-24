// A workflow change's edits in words: a step or rule by its ref, the key pattern as code (issue #39).
// A step's ref says its name already, so its name is null.
import type { WorkflowEdit } from '../types.js'
import { parseRef } from '../ui/refText.js'

function formatEditRef(raw: string): string {
  const parsed = parseRef(raw)
  if (!parsed) return raw
  if (parsed.kind === 'step' && parsed.parts.length >= 2) {
    const [stage, ...rest] = parsed.parts
    return `${stage} › ${rest.join(' ')}`
  }
  if (parsed.kind === 'rule' && parsed.parts.length >= 2) {
    const [policy, ...rest] = parsed.parts
    return `${policy} § ${rest.join(' ')}`
  }
  return parsed.parts.join(' ')
}

export function editWords(edit: WorkflowEdit): { what: string; ref: string; name: string | null; code: boolean } {
  const ref = edit.kind === 'key_pattern' ? edit.ref : formatEditRef(edit.ref)
  const was = edit.was === null ? null : edit.kind === 'key_pattern' ? edit.was : formatEditRef(edit.was)
  return { what: edit.what, ref: was === null ? ref : `${ref} (was ${was})`, name: edit.kind === 'step' ? null : edit.name, code: edit.kind === 'key_pattern' }
}
