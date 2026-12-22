// A workflow change's edits in words: a step or rule by its ref, the key pattern as code (issue #39).
// A step's ref says its name already, so its name is null.
import type { WorkflowEdit } from '../types.js'

export function editWords(edit: WorkflowEdit): { what: string; ref: string; name: string | null; code: boolean } {
  const was = edit.was === null ? null : edit.kind === 'key_pattern' ? edit.was : edit.was.replace(/^step /, '')
  return { what: edit.what, ref: was === null ? edit.ref : `${edit.ref} (was ${was})`, name: edit.kind === 'step' ? null : edit.name, code: edit.kind === 'key_pattern' }
}
