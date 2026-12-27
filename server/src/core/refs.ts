import { createHash, randomUUID } from 'node:crypto'
import type { DrillmasterEvent } from './events.js'
import { currentToolName } from './toolNames.js'
import type { PolicyRule, WorkflowDocument, WorkPolicy, WorkStage, WorkStep } from './workflow.js'

/**
 * One reference framework for every component of a workflow: `<kind> <name>`, such as
 * `step build "write tests"`, `stage build`, `rule pr naming`, `policy pr`, `label bug`,
 * `capture tests` or `tool work_item_gate`. Where a field fixes the kind (work_item_gate's `step`),
 * the kind may be left out. Behind each reference is a GUID that stays with the component across
 * workflow versions: a text stores `{{<guid>}}` and shows the name (round 35).
 */
export const REF_KINDS = ['step', 'stage', 'rule', 'policy', 'label', 'capture', 'tool'] as const
export type RefKind = (typeof REF_KINDS)[number]

export class InvalidReference extends Error {}

/** The step of a workflow without stages (`BUILT_IN_STEP`) has no name of its own to go by: it is always this. */
export const BUILT_IN_STEP_NAME = '0.1'

export interface ParsedRef {
  kind: RefKind
  /** As it is written after the kind: `build "write tests"`. */
  name: string
  /** The names in it: ['build', 'write tests']. */
  names: string[]
}

export interface ResolvedRef {
  kind: RefKind
  name: string
  /** The reference as Drillmaster writes it, e.g. `step build "write tests"`. */
  ref: string
  /** Null for a tool, which has no versions. */
  guid: string | null
  /** What the component is about: a step's or stage's name, a rule's text. */
  title: string
}

const isRefKind = (word: string): word is RefKind => (REF_KINDS as readonly string[]).includes(word)

/** Work item labels were inputs (issue #39), and inputs were called metrics before that. */
const OLD_KIND_NAMES: Record<string, RefKind> = { metric: 'label', input: 'label' }

/** The kinds a name is made of two names for: the stage and its step, the policy and its rule. */
const NAMES_IN: Partial<Record<RefKind, number>> = { step: 2, rule: 2 }

/** A name as a reference writes it: in quotes when it isn't one plain word, or reads as a kind. */
const quotedName = (name: string) => (/^[^\s"\\{}]+$/.test(name) && !isRefKind(name) && !(name in OLD_KIND_NAMES) ? name : `"${name.replace(/["\\]/g, '\\$&')}"`)

/** Names as a reference writes them: `build "write tests"`. `namesIn` reads them back. */
export const writeNames = (...names: readonly string[]) => names.map(quotedName).join(' ')

const QUOTED = /^"((?:[^"\\]|\\.)*)"/s

/** `count` names from a reference. The last one takes the rest, so it needs no quotes. */
function namesIn(text: string, count: number): string[] | undefined {
  const names: string[] = []
  let rest = text.trim()
  while (names.length < count) {
    const last = names.length === count - 1
    const quoted = QUOTED.exec(rest)
    const written = quoted ? quoted[0] : last ? rest : (/^\S+/.exec(rest)?.[0] ?? '')
    if (!written) return undefined
    const after = rest.slice(written.length)
    if (after && (last || !/^\s/.test(after))) return undefined
    names.push(quoted ? quoted[1]!.replace(/\\(.)/gs, '$1') : written)
    rest = after.trim()
  }
  return names
}

const FORMS: Record<RefKind, string> = {
  step: 'step <stage> <step>',
  stage: 'stage <stage>',
  rule: 'rule <policy> <rule>',
  policy: 'policy <policy>',
  label: 'label <label>',
  capture: 'capture <capture>',
  tool: 'tool <tool>',
}

const NAMES_WITH_SPACES = 'a name with spaces goes in quotes, e.g. step build "write tests"'

export function parseRef(text: string, impliedKind?: RefKind): ParsedRef {
  // Braces around it, as a text has them, change nothing.
  const trimmed = text.trim().replace(/^\{\{([^]*)\}\}$/, '$1').trim()
  const [, written = '', rest = ''] = /^(\S+)(?:\s+([^]*))?$/.exec(trimmed) ?? []
  const first = OLD_KIND_NAMES[written] ?? written
  const kind = impliedKind ?? (isRefKind(first) && rest ? first : undefined)
  if (!kind) throw new InvalidReference(`"${text}" is not a reference. Write ${REF_KINDS.map((each) => FORMS[each]).join(', ')}; ${NAMES_WITH_SPACES}.`)
  const name = first === kind && rest ? rest : trimmed
  if (kind === 'step' && name === BUILT_IN_STEP_NAME) return { kind, name, names: [name] }
  const names = namesIn(name, NAMES_IN[kind] ?? 1)
  // A number from before round 35 is told apart, so the refusal can give its name.
  if (!names) {
    if (kind === 'step' && OLD_STEP_NUMBER.test(name)) return { kind, name, names: [name] }
    throw new InvalidReference(`"${text}" is not a ${kind}: write it as ${FORMS[kind]}; ${NAMES_WITH_SPACES}.`)
  }
  return { kind, name: writeNames(...names), names }
}

const OLD_STEP_NUMBER = /^\d+\.\d+$/

/** The one with this name: exactly, else without regard to capitals. */
export function byName<Named extends { name: string }>(list: readonly Named[], name: string): Named | undefined {
  return list.find((candidate) => candidate.name === name) ?? list.find((candidate) => candidate.name.toLowerCase() === name.toLowerCase())
}

export interface Position {
  stage: number
  step: number
}

const isBuiltIn = (stage: Pick<WorkStage, 'n'>) => stage.n === 0

/** How a step is named, without its kind: `build "write tests"`, or 0.1 for the built-in step. */
const nameOfStep = (stage: Pick<WorkStage, 'n' | 'name'>, step: Pick<WorkStep, 'name'>) => (isBuiltIn(stage) ? BUILT_IN_STEP_NAME : writeNames(stage.name, step.name))

/** What a text says for a step its workflow version doesn't have. */
export const STEP_NOT_THERE = '(a step that is gone)'

/** The step at these numbers as texts and answers name it: `build "write tests"`. */
export function stepName(workflow: Pick<WorkflowDocument, 'stages'>, stageNumber: number | null, stepNumber: number | null): string {
  if (stageNumber === 0) return BUILT_IN_STEP_NAME
  const stage = workflow.stages.find((candidate) => candidate.n === stageNumber)
  const step = stage?.steps.find((candidate) => candidate.n === stepNumber)
  return stage && step ? nameOfStep(stage, step) : STEP_NOT_THERE
}

export const stepRef = (workflow: Pick<WorkflowDocument, 'stages'>, at: { stage: number | null; step: number | null }) => `step ${stepName(workflow, at.stage, at.step)}`
export const stageRef = (stage: Pick<WorkStage, 'name'>) => `stage ${writeNames(stage.name)}`
/** A rule without its kind, as a self check and a verdict name it: `pr naming`. */
export const ruleName = (policy: Pick<WorkPolicy, 'name'>, rule: Pick<PolicyRule, 'name'>) => writeNames(policy.name, rule.name)

export interface ResolveOptions {
  impliedKind?: RefKind
  toolNames?: readonly string[]
}

export function resolveRef(workflow: WorkflowDocument, text: string, options: ResolveOptions = {}): ResolvedRef {
  const { kind, name, names } = parseRef(text, options.impliedKind)
  const missing = (what: string, has = '') => new InvalidReference(`There is no ${what} in workflow ${workflow.version}.${has}`)
  const stagesOf = () => (workflow.stages.every(isBuiltIn) ? ` It has no stages: its one step is the built-in step ${BUILT_IN_STEP_NAME}.` : listed('The stages', workflow.stages.map((candidate) => writeNames(candidate.name))))
  const listed = (of: string, list: readonly string[]) => ` ${of} ${list.length ? `are ${list.join(', ')}` : 'are none'}.`
  switch (kind) {
    case 'step': {
      if (name === BUILT_IN_STEP_NAME && workflow.stages.every(isBuiltIn)) {
        const step = workflow.stages[0]?.steps[0]
        return { kind, name, ref: `step ${name}`, guid: step?.guid ?? '', title: step?.name ?? '' }
      }
      const [stageName, stepNamed] = names
      if (stepNamed === undefined) {
        const [stage, step] = name.split('.').map(Number) as [number, number]
        const found = workflow.stages.find((candidate) => candidate.n === stage)?.steps.some((candidate) => candidate.n === step)
        throw new InvalidReference(`"${name}" is a number: steps go by name now.${found ? ` Write ${stepName(workflow, stage, step)}.` : ` Write ${FORMS.step}.`}`)
      }
      const stage = byName(workflow.stages, stageName!)
      const step = stage && byName(stage.steps, stepNamed)
      if (!stage) throw missing(`step ${name}`, stagesOf())
      if (!step) throw missing(`step ${name}`, listed(`The steps of stage ${writeNames(stage.name)}`, stage.steps.map((candidate) => nameOfStep(stage, candidate))))
      return { kind, name: nameOfStep(stage, step), ref: `step ${nameOfStep(stage, step)}`, guid: step.guid, title: step.name }
    }
    case 'stage': {
      const stage = byName(workflow.stages, names[0]!)
      if (stage) return { kind, name: writeNames(stage.name), ref: stageRef(stage), guid: stage.guid, title: stage.name }
      const numbered = /^\d+$/.test(names[0]!) ? workflow.stages.find((candidate) => candidate.n === Number(names[0])) : undefined
      if (numbered) throw new InvalidReference(`"${names[0]}" is a number: stages go by name now. Write ${writeNames(numbered.name)}.`)
      throw missing(`stage ${name}`, stagesOf())
    }
    case 'rule': {
      const policy = byName(workflow.policies, names[0]!)
      const rule = policy && byName(policy.rules, names[1]!)
      if (!policy) throw missing(`rule ${name}`, listed('The policies', workflow.policies.map((candidate) => writeNames(candidate.name))))
      if (!rule) throw missing(`rule ${name}`, listed(`The rules of policy ${writeNames(policy.name)}`, policy.rules.map((candidate) => ruleName(policy, candidate))))
      return { kind, name: ruleName(policy, rule), ref: `rule ${ruleName(policy, rule)}`, guid: rule.guid, title: showText(workflow, rule.rule) }
    }
    case 'policy': {
      const policy = byName(workflow.policies, names[0]!)
      if (!policy) throw missing(`policy ${name}`, listed('The policies', workflow.policies.map((candidate) => writeNames(candidate.name))))
      return { kind, name: writeNames(policy.name), ref: `policy ${writeNames(policy.name)}`, guid: policy.guid, title: policy.name }
    }
    case 'label': {
      const label = workflow.labels.find((candidate) => candidate.name === names[0])
      if (label) return { kind, name: label.name, ref: `label ${label.name}`, guid: label.guid, title: label.description }
      // An input with options, named as it was before labels, is the labels its options became.
      const fromInput = workflow.labels.filter((candidate) => candidate.from_input?.name === names[0] && candidate.from_input?.option !== undefined)
      if (!fromInput.length) throw missing(`label "${names[0]}"`)
      return { kind, name: names[0]!, ref: `input ${names[0]}`, guid: fromInput[0]!.from_input!.guid, title: `one of the labels ${fromInput.map((option) => option.name).join(', ')}` }
    }
    case 'capture': {
      const capture = workflow.tool_captures.find((candidate) => candidate.name === names[0])
      if (!capture) throw missing(`tool capture "${names[0]}"`)
      return { kind, name: capture.name, ref: `capture ${capture.name}`, guid: capture.guid, title: capture.keep }
    }
    case 'tool': {
      // A tool named as it was before 0.15 is the tool it is now (issue #39).
      const tool = currentToolName(names[0]!)
      if (!options.toolNames?.includes(tool)) throw new InvalidReference(`There is no Drillmaster tool "${names[0]}"${options.toolNames ? `; the tools are ${options.toolNames.join(', ')}` : ''}.`)
      return { kind, name: tool, ref: `tool ${tool}`, guid: null, title: tool }
    }
  }
}

/** What a GUID is called in this workflow version, or undefined when the version has no such component. */
export function refOfGuid(workflow: WorkflowDocument, guid: string): ResolvedRef | undefined {
  for (const stage of workflow.stages) {
    if (stage.guid === guid) return { kind: 'stage', name: writeNames(stage.name), ref: stageRef(stage), guid, title: stage.name }
    for (const step of stage.steps) {
      if (step.guid === guid) return { kind: 'step', name: nameOfStep(stage, step), ref: `step ${nameOfStep(stage, step)}`, guid, title: step.name }
    }
  }
  for (const policy of workflow.policies) {
    if (policy.guid === guid) return { kind: 'policy', name: writeNames(policy.name), ref: `policy ${writeNames(policy.name)}`, guid, title: policy.name }
    for (const rule of policy.rules) {
      if (rule.guid === guid) return { kind: 'rule', name: ruleName(policy, rule), ref: `rule ${ruleName(policy, rule)}`, guid, title: showText(workflow, rule.rule) }
    }
  }
  const label = workflow.labels.find((candidate) => candidate.guid === guid)
  if (label) return { kind: 'label', name: label.name, ref: `label ${label.name}`, guid, title: label.description }
  const options = workflow.labels.filter((candidate) => candidate.from_input?.guid === guid)
  if (options.length) return { kind: 'label', name: options[0]!.from_input!.name, ref: `input ${options[0]!.from_input!.name}`, guid, title: `one of the labels ${options.map((option) => option.name).join(', ')}` }
  const capture = workflow.tool_captures.find((candidate) => candidate.guid === guid)
  return capture ? { kind: 'capture', name: capture.name, ref: `capture ${capture.name}`, guid, title: capture.keep } : undefined
}

export const stepGuidAt = (workflow: WorkflowDocument, stage: number, step: number) =>
  workflow.stages.find((candidate) => candidate.n === stage)?.steps.find((candidate) => candidate.n === step)?.guid

/** Where the step with this GUID is, by its numbers, which only the code uses. */
export function positionOfStep(workflow: Pick<WorkflowDocument, 'stages'>, guid: string): Position | undefined {
  for (const stage of workflow.stages) for (const step of stage.steps) if (step.guid === guid) return { stage: stage.n, step: step.n }
  return undefined
}

/** Where the step a reference names is. */
export const positionOfRef = (workflow: WorkflowDocument, text: string): Position => positionOfStep(workflow, resolveRef(workflow, text, { impliedKind: 'step' }).guid!) ?? { stage: 0, step: 1 }

/**
 * The GUID of the step a traced gate call names, read in the version it was made on: by its name, or by
 * its number in a call from before round 35. Undefined when it names no step.
 */
export function stepGuidOfCall(workflow: WorkflowDocument, named: string): string | undefined {
  const number = /^(?:step\s+)?(\d+)\.(\d+)$/.exec(named.trim())
  if (number) return stepGuidAt(workflow, Number(number[1]), Number(number[2]))
  try {
    return resolveRef(workflow, named, { impliedKind: 'step' }).guid || undefined
  } catch (error) {
    if (error instanceof InvalidReference) return undefined
    throw error
  }
}

/** The kinds a text can refer to (round 35, D1). */
const TEXT_KINDS: readonly RefKind[] = ['stage', 'step', 'rule', 'policy']
const GUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

export const isGuid = (text: string) => GUID.test(text)

/** The key of a question with each GUID in it as the name of its part. */
export const namesInKey = (versions: Versions, key: string) =>
  key.replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, (guid) => refInVersions(versions, guid)?.name ?? guid)

/** `{{...}}` in a text: what stands between the braces, and where it is. */
export interface TextRef {
  inner: string
  start: number
  end: number
}

/** Every `{{...}}` of a text, but not `\{{`, which is plain text. Braces in a quoted name don't end it. */
export function refsInText(text: string): TextRef[] {
  const refs: TextRef[] = []
  let at = text.indexOf('{{')
  while (at >= 0) {
    let next = at + 2
    if (text[at - 1] !== '\\') {
      const inner = /^(?:[^"}]|"(?:[^"\\]|\\.)*"|\}(?!\}))*\}\}/s.exec(text.slice(at + 2)) ?? /^[^]*?\}\}/.exec(text.slice(at + 2))
      next = at + 2 + (inner ? inner[0].length : 0)
      refs.push({ inner: inner ? inner[0].slice(0, -2).trim() : '', start: at, end: next })
    }
    at = text.indexOf('{{', next)
  }
  return refs
}

/** What a reference in a text names; undefined when it names nothing in this version. */
export function resolveTextRef(workflow: WorkflowDocument, inner: string): ResolvedRef | undefined {
  const byGuid = /\s/.test(inner) ? undefined : refOfGuid(workflow, inner)
  if (byGuid) return TEXT_KINDS.includes(byGuid.kind) ? byGuid : undefined
  try {
    const resolved = resolveRef(workflow, inner)
    return TEXT_KINDS.includes(resolved.kind) ? resolved : undefined
  } catch (error) {
    if (error instanceof InvalidReference) return undefined
    throw error
  }
}

const replaceRefs = (text: string, replace: (ref: TextRef) => string) => {
  let written = ''
  let from = 0
  for (const ref of refsInText(text)) {
    written += text.slice(from, ref.start) + replace(ref)
    from = ref.end
  }
  return written + text.slice(from)
}

/** A text as a workflow version stores it: each reference as its GUID. One that names nothing stays as it is. */
export const storeText = (workflow: WorkflowDocument, text: string) =>
  replaceRefs(text, (ref) => {
    const resolved = resolveTextRef(workflow, ref.inner)
    return resolved ? `{{${resolved.guid}}}` : text.slice(ref.start, ref.end)
  })

/** What a text shows for a part that was removed. */
export const REMOVED = '(removed)'

/** A stored text as everyone reads it: each reference with the names of this version. Written back unchanged, it stores the same. */
export const showText = (workflow: WorkflowDocument, text: string) =>
  replaceRefs(text, (ref) => {
    const resolved = resolveTextRef(workflow, ref.inner)
    return resolved ? `{{${resolved.ref}}}` : isGuid(ref.inner) ? REMOVED : text.slice(ref.start, ref.end)
  })

/** A rule a step's instruction refers to: how it is named, its texts as readers see them, and its policy. */
export interface StepRule {
  guid: string
  /** `pr naming`: as a self check and a verdict name it. */
  ref: string
  policy: string
  name: string
  rule: string
  verified_by: string
}

/**
 * The rules a step's gate checks (round 35, D6): those its instruction refers to, one by one or by
 * their policy, in the order of the text, each once.
 */
export function rulesOfStep(workflow: WorkflowDocument, step: Pick<WorkStep, 'instruction'>): StepRule[] {
  const found = new Map<string, StepRule>()
  for (const { inner } of refsInText(step.instruction)) {
    const guid = resolveTextRef(workflow, inner)?.guid
    if (!guid) continue
    for (const policy of workflow.policies) {
      for (const rule of policy.rules) {
        if ((policy.guid !== guid && rule.guid !== guid) || found.has(rule.guid)) continue
        found.set(rule.guid, { guid: rule.guid, ref: ruleName(policy, rule), policy: policy.name, name: rule.name, rule: showText(workflow, rule.rule), verified_by: showText(workflow, rule.verified_by) })
      }
    }
  }
  return [...found.values()]
}

/** The names of a step's rules, as a text lists them. */
export const ruleNamesOfStep = (workflow: WorkflowDocument, step: Pick<WorkStep, 'instruction'>) => rulesOfStep(workflow, step).map((rule) => rule.ref)

/**
 * The policies and their rules in the order the steps first use them (round 35, D8), then those no
 * step uses. `used`: the GUIDs of the rules a step uses.
 */
export function policiesInOrder(workflow: WorkflowDocument): { policies: WorkPolicy[]; used: ReadonlySet<string> } {
  const used = new Set(workflow.stages.flatMap((stage) => stage.steps.flatMap((step) => rulesOfStep(workflow, step).map((rule) => rule.guid))))
  const order = [...used]
  const placeOf = (guid: string) => (used.has(guid) ? order.indexOf(guid) : order.length)
  const firstOf = (policy: WorkPolicy) => Math.min(order.length, ...policy.rules.map((rule) => placeOf(rule.guid)))
  const policies = workflow.policies.map((policy) => ({ ...policy, rules: [...policy.rules].sort((a, b) => placeOf(a.guid) - placeOf(b.guid)) })).sort((a, b) => firstOf(a) - firstOf(b))
  return { policies, used }
}

const shown = new WeakMap<WorkflowDocument, WorkflowDocument>()

/** A workflow version as everyone reads it: its texts with names, and its policies in the order the steps use them. */
export function readable(workflow: WorkflowDocument): WorkflowDocument {
  const known = shown.get(workflow)
  if (known) return known
  const show = (text: string) => showText(workflow, text)
  const forWriters = (part: { notes?: string; kept?: string[] }) => ({ ...(part.notes ? { notes: show(part.notes) } : {}), ...(part.kept ? { kept: part.kept.map(show) } : {}) })
  const read: WorkflowDocument = {
    ...workflow,
    stages: workflow.stages.map((stage) => ({ ...stage, purpose: show(stage.purpose), steps: stage.steps.map((step) => ({ ...step, instruction: show(step.instruction), ...forWriters(step) })) })),
    policies: policiesInOrder(workflow).policies.map((policy) => ({ ...policy, rules: policy.rules.map((rule) => ({ ...rule, rule: show(rule.rule), verified_by: show(rule.verified_by), ...forWriters(rule) })) })),
  }
  shown.set(workflow, read)
  shown.set(read, read)
  return read
}

/** Versions of a workflow, the one whose names count first. */
export type Versions = readonly WorkflowDocument[]

/** What a GUID is called, in the first of the versions that has it. */
export function refInVersions(versions: Versions, guid: string): ResolvedRef | undefined {
  for (const workflow of versions) {
    const found = refOfGuid(workflow, guid)
    if (found) return found
  }
  return undefined
}

/** The rules a stored verdict or self check names, by GUID and joined by commas: as names. One that is in no version stays as it is. */
export const ruleNamesOf = (versions: Versions, stored: string) =>
  stored
    .split(', ')
    .map((rule) => refInVersions(versions, rule)?.name ?? rule)
    .join(', ')

/** The step an event is at, by its GUID, else by its numbers: as a name. */
export function stepNameOf(versions: Versions, at: { stage: number | null; step: number | null; step_guid?: string | null }): string {
  const byGuid = at.step_guid ? refInVersions(versions, at.step_guid) : undefined
  return byGuid?.name ?? stepName(versions[0] ?? { stages: [] }, at.stage, at.step)
}

/**
 * A stored value or an answer as a reader gets it (round 35, D5): `stage` and `step` hold names where
 * they were numbers, `rule` a name, and no GUID of the workflow is left in it.
 */
export function withNames<Value>(versions: Versions, value: Value): Value {
  const named = (part: unknown): unknown => {
    // A field such as `for_step`, or a list such as `kept`, holds a GUID by itself.
    if (typeof part === 'string') return isGuid(part) ? (refInVersions(versions, part)?.name ?? part) : part
    if (Array.isArray(part)) return part.map(named)
    if (!part || typeof part !== 'object') return part
    const from = part as Record<string, unknown>
    const ref = typeof from.guid === 'string' ? refInVersions(versions, from.guid) : undefined
    const fields = Object.entries(from).flatMap(([key, field]): [string, unknown][] => {
      if (/(^|_)guids?$/.test(key)) return []
      if (key === 'stage' && typeof field === 'number') return [[key, stageNameOf(versions, from as { stage: number; step_guid?: string })]]
      if (key === 'step' && typeof field === 'number') return [[key, stepNameOf(versions, { stage: from.stage as number, step: field, step_guid: from.step_guid as string | undefined })]]
      if (key === 'rule' && typeof field === 'string') return [[key, ruleNamesOf(versions, field)]]
      if (ref && (key === 'ref' || key === 'name' || key === 'title') && typeof field === 'string') return [[key, ref[key]]]
      return [[key, named(field)]]
    })
    return Object.fromEntries(fields)
  }
  return named(value) as Value
}

function stageNameOf(versions: Versions, at: { stage: number; step_guid?: string }) {
  for (const workflow of versions) {
    const stage = workflow.stages.find((candidate) => (at.step_guid ? candidate.steps.some((step) => step.guid === at.step_guid) : candidate.n === at.stage))
    if (stage) return stage.name
  }
  return versions[0]?.stages.find((stage) => stage.n === at.stage)?.name ?? null
}

/** The workflow versions a log has, newest first. */
export const versionsIn = (events: readonly DrillmasterEvent[]): WorkflowDocument[] => events.flatMap((event) => ((event.type === 'project_initialized' || event.type === 'workflow_changed') && event.workflow ? [event.workflow] : [])).reverse()

export const newGuid = (): string => randomUUID()

/** The same seed always gives the same GUID, so a document from before GUIDs reads the same every time. */
export function guidFromSeed(seed: string): string {
  const hex = createHash('sha256').update(seed).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${((parseInt(hex.slice(16, 17), 16) & 0x3) | 0x8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}
