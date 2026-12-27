import { z } from 'zod'
import { workflowEdits } from './changesPage.js'
import type { StagedChange } from './events.js'
import { guidFromSeed, rulesOfStep, showText, stageRef, stepRef, storeText } from './refs.js'
import { findVersion, type ProjectState } from './state.js'
import { comparable, stillKept } from './sentences.js'
import { applyWorkflowOps, gateChanges, InvalidChange, judgedParts, requireJudgedPart, setKept, levelOfChange, whyNotReady, WorkflowOp, type MakeGuid } from './retro.js'
import { canonicalJson, stepUnchanged, withLabelsByGuid } from './updates.js'
import { bumpVersion, type VersionLevel, type WorkflowDocument } from './workflow.js'

/**
 * What one staged change did to the workflow: the GUIDs of what it added, changed or removed, its
 * level, and which rules a step's gate checks more or no longer, by GUID (round 35, D9).
 */
export interface ChangeEffect {
  touched: string[]
  steps: string[]
  rules: string[]
  level: VersionLevel
}

const parseOps = (ops: unknown[]) => z.array(WorkflowOp).min(1).parse(ops)

/**
 * New parts of a change take GUIDs from the event that added it, their kind and their name (round 35,
 * D11), so every reading agrees, and another new part before them changes none.
 */
const guidsOf = (change: Pick<StagedChange, 'added_by'>): MakeGuid => {
  const made = new Map<string, number>()
  return (kind, name) => {
    const part = `${kind} ${name}`
    const times = (made.get(part) ?? 0) + 1
    made.set(part, times)
    return guidFromSeed(`${change.added_by}#${part}${times > 1 ? `#${times}` : ''}`)
  }
}

const stepsOf = (workflow: WorkflowDocument) => workflow.stages.flatMap((stage) => stage.steps.map((step) => step.guid))

/**
 * Everything with a GUID in the workflow, as it reads: what a change touched is what reads differently
 * after it. Not what Owner keeps, which goes by itself with its sentence (round 39, D12).
 */
function partsOf(workflow: WorkflowDocument) {
  const parts = new Map<string, string>()
  for (const stage of workflow.stages) {
    const { steps, n: _n, ...rest } = stage
    parts.set(stage.guid, canonicalJson(rest))
    for (const step of steps) {
      const { n: _stepN, kept: _kept, ...stepRest } = step
      parts.set(step.guid, canonicalJson(stepRest))
    }
  }
  for (const policy of workflow.policies) {
    parts.set(policy.guid, canonicalJson({ policy: policy.name }))
    for (const { kept: _kept, ...rule } of policy.rules) parts.set(rule.guid, canonicalJson({ policy: policy.guid, ...rule }))
  }
  for (const label of workflow.labels) parts.set(label.guid, canonicalJson(label))
  for (const capture of workflow.tool_captures) parts.set(capture.guid, canonicalJson(capture))
  // The project's own key format has no GUID: there is one, or none (issue #39).
  if (workflow.key_pattern !== undefined) parts.set(KEY_PATTERN_PART, canonicalJson(workflow.key_pattern))
  return parts
}

/** The key pattern among the parts a change touched, which are otherwise GUIDs. */
const KEY_PATTERN_PART = 'key_pattern'

/** The rules each step's gate checks, by GUID. */
const rulesByStep = (workflow: WorkflowDocument) => new Map(workflow.stages.flatMap((stage) => stage.steps.map((step) => [step.guid, rulesOfStep(workflow, step).map((rule) => rule.guid)] as const)))

export function effectOf(before: WorkflowDocument, after: WorkflowDocument, ops: readonly WorkflowOp[]): ChangeEffect {
  const partsBefore = partsOf(before)
  const partsAfter = partsOf(after)
  const touched = [...new Set([...partsBefore.keys(), ...partsAfter.keys()])].filter((guid) => partsBefore.get(guid) !== partsAfter.get(guid)).sort()
  const steps = [...new Set([...stepsOf(before), ...stepsOf(after)])].filter((guid) => !stepUnchanged(before, after, guid)).sort()
  const [rulesBefore, rulesAfter] = [rulesByStep(before), rulesByStep(after)]
  const rules = [...rulesAfter].flatMap(([step, guids]) => {
    const was = rulesBefore.get(step) ?? []
    return [...guids.filter((guid) => !was.includes(guid)).map((guid) => `${step} +${guid}`), ...was.filter((guid) => !guids.includes(guid)).map((guid) => `${step} -${guid}`)]
  })
  return { touched, steps, rules: rules.sort(), level: levelOfChange(before, after, ops) }
}

export interface StagedResult {
  /** The workflow after every change, versioned as the base version bumped by the changes' level. */
  workflow: WorkflowDocument
  level: VersionLevel
  effects: ChangeEffect[]
}

/** A sentence of a step or a rule that Owner keeps, whatever Drillmaster's review says of it (round 39, D12). */
export interface KeptSentence {
  part_guid: string
  sentence: string
}

/** What Owner keeps in the staged change: the overrules made on it since it began. */
export const keptInStaged = (state: ProjectState): KeptSentence[] =>
  state.stageOverrules.filter((overrule) => overrule.began === state.staged?.began).flatMap(({ part_guid, sentences }) => sentences.map((sentence) => ({ part_guid, sentence })))

/** The workflow with what Owner keeps in it: each sentence that still stands in its step or rule. */
function withKept(workflow: WorkflowDocument, kept: readonly KeptSentence[]): WorkflowDocument {
  if (!kept.length) return workflow
  const after = structuredClone(workflow)
  for (const { part, text } of judgedParts(after)) {
    const here = kept.filter((one) => one.part_guid === part.guid).map((one) => one.sentence)
    if (here.length) setKept(part, stillKept(text, [...(part.kept ?? []), ...here]))
  }
  return after
}

/** What Owner keeps in the staged change and still stands there, by its step or rule, as readers see it. */
export function ownerKeeps(state: ProjectState, after: WorkflowDocument): { at: string; sentence: string }[] {
  const kept = keptInStaged(state)
  return judgedParts(after).flatMap(({ part, ref, text }) => stillKept(text, kept.filter((one) => one.part_guid === part.guid).map((one) => one.sentence)).map((sentence) => ({ at: ref, sentence: showText(after, sentence) })))
}

/** The same for the staged change as it is now; none when it does not apply. */
export function ownerKeepsNow(state: ProjectState): { at: string; sentence: string }[] {
  if (!state.staged || !state.workflow || !keptInStaged(state).length) return []
  try {
    return ownerKeeps(state, applyStagedChanges(findVersion(state, state.staged.base_version) ?? state.workflow, state.staged.changes).workflow)
  } catch {
    return []
  }
}

type Release = { op: Extract<WorkflowOp, { op: 'release_sentence' }>; guid: string | null; sentence: string }

/** The sentences that a change releases, each with its step or rule: by GUID, so that a rename changes none (round 39, D12). */
function releasesOf(before: WorkflowDocument, after: WorkflowDocument, ops: readonly WorkflowOp[]): Release[] {
  return ops.flatMap((op): Release[] => {
    if (op.op !== 'release_sentence') return []
    for (const workflow of [before, after]) {
      try {
        return [{ op, guid: requireJudgedPart(workflow, op.at).part.guid, sentence: comparable(storeText(workflow, op.sentence)) }]
      } catch (error) {
        if (!(error instanceof InvalidChange)) throw error
      }
    }
    return [{ op, guid: null, sentence: comparable(op.sentence) }]
  })
}

/**
 * Refuses a release of a sentence that the applied workflow does not keep (round 39, D12): an overrule
 * of the staged change itself is no part of it yet, and Owner has that sentence fixed instead.
 */
export function checkReleases(base: WorkflowDocument, changes: readonly Pick<StagedChange, 'change' | 'ops' | 'added_by'>[], n: number) {
  const ops = parseOps(changes[n - 1]!.ops)
  if (!ops.some((op) => op.op === 'release_sentence')) return
  const [before, after] = [changes.slice(0, n - 1), changes.slice(0, n)].map((applied) => applyStagedChanges(base, applied).workflow)
  for (const { op, guid, sentence } of releasesOf(before!, after!, ops)) {
    const kept = judgedParts(base).find(({ part }) => part.guid === guid)?.part.kept ?? []
    if (!kept.some((one) => comparable(one) === sentence)) {
      throw new InvalidChange(`Workflow ${base.version} keeps no such sentence at ${op.at}, so there is none to release: "${op.sentence}".`)
    }
  }
}

/**
 * The staged changes applied in order to the workflow they were staged on, each with what it did, and
 * then what Owner keeps in them. Throws InvalidChange naming the change that doesn't apply.
 */
export function applyStagedChanges(base: WorkflowDocument, changes: readonly Pick<StagedChange, 'change' | 'ops' | 'added_by'>[], kept: readonly KeptSentence[] = []): StagedResult {
  let workflow = base
  const effects: ChangeEffect[] = []
  const allOps: WorkflowOp[] = []
  for (const [index, change] of changes.entries()) {
    let ops: WorkflowOp[]
    try {
      ops = parseOps(change.ops)
      const after = { ...applyWorkflowOps(workflow, ops, guidsOf(change)), version: base.version }
      effects.push(effectOf(workflow, after, ops))
      workflow = after
    } catch (error) {
      const why = error instanceof z.ZodError ? z.prettifyError(error) : (error as Error).message
      throw new InvalidChange(`Change ${index + 1} ("${change.change}") doesn't apply: ${why}`)
    }
    allOps.push(...ops)
  }
  const level = levelOfChange(base, workflow, allOps)
  return { workflow: { ...withKept(workflow, kept), version: allOps.length ? bumpVersion(base.version, level) : base.version }, level, effects }
}

/**
 * A check or a decision that the staged changes take away or alter (round 38, D5). `key` says what is
 * lost by GUID, so a new name makes no new loss; `rule` is the rule a gate no longer checks.
 */
export type Loss = { key: string; ref: string } & ({ rule: string } | { what: string })

/** The fields of a stage or step that decide whether it is done, and who judges it. */
const DECIDING_FIELDS = ['gate', 'if', 'skippable'] as const

/** What the workflow `after` no longer checks or decides as `before` does. */
export function lossesOf(before: WorkflowDocument, after: WorkflowDocument): Loss[] {
  const partsIn = (workflow: WorkflowDocument) =>
    workflow.stages.flatMap((stage) => [
      { guid: stage.guid, ref: stageRef(stage), isStep: false, fields: { if: stage.if } as Partial<Record<(typeof DECIDING_FIELDS)[number], string>>, byGuid: withLabelsByGuid(workflow, { if: stage.if }) },
      ...stage.steps.map((step) => ({
        guid: step.guid,
        ref: stepRef(workflow, { stage: stage.n, step: step.n }),
        isStep: true,
        fields: { gate: step.gate, if: step.if, skippable: step.skippable },
        byGuid: withLabelsByGuid(workflow, { gate: step.gate, if: step.if, skippable: step.skippable }),
      })),
    ])
  const earlier = partsIn(before)
  const later = new Map(partsIn(after).map((part) => [part.guid, part]))
  const lostRules = gateChanges(before, after).flatMap((gate) => gate.lost.map((rule) => ({ key: `${gate.step_guid} rule ${rule.guid}`, ref: gate.ref, rule: `rule ${rule.ref}` })))
  const others = earlier.flatMap((was) => {
    const is = later.get(was.guid)
    if (!is) return was.isStep ? [{ key: `${was.guid} taken out`, ref: was.ref, what: `taken out, its gate was ${was.fields.gate}` }] : []
    const [old, now] = [was.byGuid as typeof was.fields, is.byGuid as typeof is.fields]
    return DECIDING_FIELDS.filter((field) => old[field] !== now[field]).map((field) => ({ key: `${was.guid} ${field} ${now[field] ?? ''}`, ref: is.ref, what: `${field} ${was.fields[field] ?? 'none'} -> ${is.fields[field] ?? 'none'}` }))
  })
  return [...lostRules, ...others]
}

/** The losses as Agent and Owner read them: one line for each, and the rules of one gate together. */
export function warningsOf(losses: readonly Loss[]): string[] {
  const rulesOf = new Map<string, string[]>()
  for (const loss of losses) if ('rule' in loss) rulesOf.set(loss.ref, [...(rulesOf.get(loss.ref) ?? []), loss.rule])
  return [...[...rulesOf].map(([ref, rules]) => `${ref}: no longer checks ${rules.join(', ')}`), ...losses.flatMap((loss) => ('what' in loss ? [`${loss.ref}: ${loss.what}`] : []))]
}

/** The warnings that a call brought: those of the losses that were not there before it. */
export const broughtWarnings = (was: readonly Loss[], is: readonly Loss[]) => warningsOf(is.filter((loss) => !was.some((earlier) => earlier.key === loss.key)))

/**
 * Checks an edit of the staged change: every change must still apply, and every change after the
 * edited one must touch the same stages, steps and rules as before it. A reference is a name,
 * so an edit that renames or removes a part can make a later change hit another one: that is refused,
 * naming the changes whose references to fix. `checkFrom` is the first change in `after` that must be
 * unchanged in effect: after an amended one, or where a removed one was.
 */
export function checkEdit(base: WorkflowDocument, before: readonly StagedChange[], after: readonly StagedChange[], checkFrom: number): StagedResult {
  const result = applyStagedChanges(base, after)
  if (!before.length) return result
  const earlier = applyStagedChanges(base, before)
  const effectByAdd = new Map(before.map((change, index) => [change.added_by, earlier.effects[index]!]))
  const drifted = after
    .map((change, index) => ({ change, index, effect: result.effects[index]! }))
    .filter(({ index }) => index >= checkFrom)
    .filter(({ change, effect }) => {
      const was = effectByAdd.get(change.added_by)
      return was && (was.touched.join() !== effect.touched.join() || was.rules.join() !== effect.rules.join())
    })
  if (drifted.length) {
    throw new InvalidChange(
      `This edit makes ${drifted.map(({ index, change }) => `change ${index + 1} ("${change.change}")`).join(', ')} touch other stages, steps or rules than before: this edit changes what their names point at, or which rules their steps check. Patch them first, or make this edit last.`,
    )
  }
  return result
}

/**
 * What Agent's waiting question would do to the workflow, in words: the edit applied to a copy of
 * the staged change, and the workflow after it compared with the workflow after the staged change.
 */
export function stagedAskEffect(state: ProjectState): string[] | { error: string } {
  const ask = state.stageAsk
  if (!ask || !state.workflow) return []
  const base = findVersion(state, state.staged?.base_version ?? ask.on_version) ?? state.workflow
  const changes = state.staged?.changes ?? []
  const edit = ask.staging
  const asked =
    edit.action === 'add'
      ? [...changes, { change: edit.change ?? '', purpose: edit.purpose ?? '', ops: edit.ops ?? [], added_by: ask.event }]
      : edit.action === 'remove'
        ? changes.filter((_change, index) => index !== (edit.n ?? 0) - 1)
        : changes.map((change, index) => (index === (edit.n ?? 0) - 1 ? { ...change, ...(edit.ops ? { ops: edit.ops } : {}) } : change))
  try {
    const kept = keptInStaged(state)
    const before = changes.length ? applyStagedChanges(base, changes, kept).workflow : base
    const after = applyStagedChanges(base, asked, kept).workflow
    const gates = gateChanges(before, after).map((change) => change.line)
    const edits = workflowEdits(before, after).map((edited) => `${edited.what} ${edited.ref}${edited.kind !== 'step' && edited.name ? ` "${edited.name}"` : ''}${edited.was ? ` (was ${edited.was})` : ''}`)
    return edits.length || gates.length ? [...edits, ...gates] : ['changes no stage, step or rule (only the objective, labels or captures, or the words about it)']
  } catch (error) {
    return { error: (error as Error).message }
  }
}

type Part = Record<string, unknown>

/** Everything in the workflow a change can touch, by GUID or name; a stage or step also says where it is. */
function placedParts(workflow: WorkflowDocument) {
  const parts = new Map<string, Part>()
  const rules = rulesByStep(workflow)
  workflow.stages.forEach((stage, stageIndex) => {
    const { steps, n: _n, ...rest } = stage
    parts.set(stage.guid, { ...rest, after: workflow.stages[stageIndex - 1]?.guid ?? null })
    steps.forEach((step, stepIndex) => {
      const { n: _stepN, kept: _kept, ...stepRest } = step
      parts.set(step.guid, { ...stepRest, rules: rules.get(step.guid)!, in: stage.guid, after: steps[stepIndex - 1]?.guid ?? null })
    })
  })
  for (const policy of workflow.policies) {
    parts.set(policy.guid, { name: policy.name })
    for (const { kept: _kept, ...rule } of policy.rules) parts.set(rule.guid, { policy: policy.guid, ...rule })
  }
  for (const label of workflow.labels) parts.set(label.guid, { ...label })
  for (const capture of workflow.tool_captures) parts.set(capture.guid, { ...capture })
  parts.set('objective', { objective: workflow.objective })
  if (workflow.key_pattern !== undefined) parts.set(KEY_PATTERN_PART, { key_pattern: workflow.key_pattern })
  for (const measure of workflow.measures ?? []) parts.set(`measure ${typeof measure === 'string' ? measure : (measure as { name: string }).name}`, typeof measure === 'string' ? { measure } : { ...(measure as object) })
  // Experiments are left out (issue #66): since 0.24 every change empties them, which is not what the change did.
  return parts
}

/** Where a part already there sits moves when another is added or removed next to it: that is not what the change did to it. */
const PLACE_KEYS = new Set(['in', 'after'])

/**
 * What a change did: what it added (whole, with where), what it took out, and for what it changed,
 * each field it set and each list item it added or took out. Not the values after it, so a change
 * still does the same where another version changed other fields or items of the same thing.
 */
export function whatChangeDid(before: WorkflowDocument, after: WorkflowDocument) {
  const partsBefore = placedParts(before)
  const partsAfter = placedParts(after)
  const did: Record<string, unknown> = {}
  for (const key of new Set([...partsBefore.keys(), ...partsAfter.keys()])) {
    const was = partsBefore.get(key)
    const is = partsAfter.get(key)
    if (!was) did[key] = { added: is }
    else if (!is) did[key] = { removed: true }
    else {
      const fields: Record<string, unknown> = {}
      for (const field of new Set([...Object.keys(was), ...Object.keys(is)])) {
        if (PLACE_KEYS.has(field) || canonicalJson(was[field] ?? null) === canonicalJson(is[field] ?? null)) continue
        const [from, to] = [was[field], is[field]]
        if (Array.isArray(from) && Array.isArray(to)) {
          const fromItems = new Set(from.map((item) => canonicalJson(item)))
          const toItems = new Set(to.map((item) => canonicalJson(item)))
          fields[field] = { added: [...toItems].filter((item) => !fromItems.has(item)).sort(), removed: [...fromItems].filter((item) => !toItems.has(item)).sort() }
        } else fields[field] = { set: to ?? null }
      }
      if (Object.keys(fields).length) did[key] = { changed: fields }
    }
  }
  return did
}

/**
 * Checks a rebase: every change must do on the new workflow exactly what it did on the one it was
 * staged on (whatChangeDid), at the same level. A rebase only moves references; one that would
 * change what a change does is refused, naming it. Returns the staged result on the new workflow.
 */
export function checkRebase(oldBase: WorkflowDocument, oldChanges: readonly StagedChange[], newBase: WorkflowDocument, newChanges: readonly StagedChange[]): StagedResult {
  const result = applyStagedChanges(newBase, newChanges)
  const didEach = (base: WorkflowDocument, changes: readonly StagedChange[]) => {
    let workflow = base
    return changes.map((change) => {
      const ops = parseOps(change.ops)
      const next = { ...applyWorkflowOps(workflow, ops, guidsOf(change)), version: base.version }
      const releases = releasesOf(workflow, next, ops).map(({ guid, sentence }) => [guid, sentence])
      const did = { did: canonicalJson([whatChangeDid(workflow, next), releases]), level: levelOfChange(workflow, next, ops) }
      workflow = next
      return did
    })
  }
  const was = didEach(oldBase, oldChanges)
  const is = didEach(newBase, newChanges)
  const differ = newChanges.map((change, index) => ({ change, index })).filter(({ index }) => was[index]!.did !== is[index]!.did || was[index]!.level !== is[index]!.level)
  if (differ.length) {
    throw new InvalidChange(
      `Not rebased: on workflow ${newBase.version}, ${differ.map(({ index, change }) => `change ${index + 1} ("${change.change}")`).join(', ')} would do something else than it did on ${oldBase.version}. A rebase only moves references. Take ${differ.length === 1 ? 'that change' : 'those changes'} out and add ${differ.length === 1 ? 'it' : 'them'} again on the new workflow, each with Owner's yes (workflow_stage remove, rebase, then add).`,
    )
  }
  return result
}

/** Why the workflow the staged changes make can't be handed in or applied (round 35, D13); undefined when it can. */
export const whyStagedNotReady = (state: ProjectState, after: WorkflowDocument) => whyNotReady(after, [...state.versions].reverse())

/**
 * The workflow version the current hand-in makes, which Owner approves by naming (issue #64): stored
 * at hand-in since 0.23, computed for older hand-ins, and undefined when the changes no longer apply.
 * It means something only while the staged change is on the current workflow version.
 */
export function handInVersion(state: ProjectState): string | undefined {
  const staged = state.staged
  if (!staged?.hand_in) return undefined
  if (staged.hand_in.version) return staged.hand_in.version
  const base = findVersion(state, staged.base_version) ?? state.workflow
  if (!base) return undefined
  try {
    return applyStagedChanges(base, staged.changes, keptInStaged(state)).workflow.version
  } catch {
    return undefined
  }
}

/** How Owner is asked about the current hand-in: by the workflow version it makes, with its number. */
export function handInName(state: ProjectState): string {
  const n = state.staged?.hand_in?.n
  const version = handInVersion(state)
  return version ? `workflow ${version} (hand-in ${n})` : `hand-in ${n}`
}

/** Whether words name this workflow version exactly: 1.1.0, not 11.1.0, 0.1.1.0, 1.1.01 or 1.1.0.1 (issue #64). */
export function namesVersion(words: string, version: string) {
  return new RegExp(`(?<![\\d.])${version.replace(/\./g, '\\.')}(?!\\.?\\d)`).test(words)
}
