/**
 * What 0.30 and earlier wrote, in the form of 0.31.0 (round 35, D16 to D20): stages, steps and rules
 * went by numbers, a step had a list of rules, and `{{` in a text was plain text.
 */
import type { DrillmasterEvent, ReportedLabel } from '../events.js'
import { refOfGuid, stepName } from '../refs.js'
import { isStagingEvent } from '../state.js'
import { MIGRATION_STAGE_GUID, MIGRATION_STEP_GUID, type WorkflowDocument } from '../workflow.js'
import type { Conversion } from './index.js'

/** What of a workflow document of 0.30 is read here. */
interface OldRule {
  guid: string
  id: string
  rule: string
  verified_by: string
}
interface OldPolicy {
  guid: string
  name: string
  rules: OldRule[]
}
interface OldStep {
  guid: string
  n: number
  name: string
  instruction: string
  rules?: string[]
  if?: string
}
interface OldStage {
  guid: string
  n: number
  name: string
  purpose: string
  if?: string
  steps: OldStep[]
}
interface OldWorkflow {
  stages: OldStage[]
  policies: OldPolicy[]
  labels: { guid: string; name: string }[]
}

export const before031: Conversion = {
  release: '0.31.0',
  workflow: namedWorkflow,
  event(event, versions) {
    // A staged change was typed with numbers, and Owner's yes was to that text (D20).
    if (isStagingEvent(event)) return undefined
    const before = versions.before(event.workflow_version) as unknown as OldWorkflow | undefined
    const after = versions.after(event.workflow_version)
    const ruleGuids = (named: string) => named.split(', ').map((name) => ruleOf(before, name)?.guid ?? name).join(', ')
    const stepNamed = (number: string) => {
      const [stage, step] = number.split('.').map(Number)
      return after?.stages.some((candidate) => candidate.n === stage && candidate.steps.some((each) => each.n === step)) ? stepName(after, stage!, step!) : number
    }
    const labelNamed = <Label extends Pick<ReportedLabel, 'guid' | 'name'>>(label: Label): Label => ({ ...label, name: after?.labels.find((candidate) => candidate.guid === label.guid)?.name ?? label.name })
    switch (event.type) {
      case 'gate_verdict':
        return { ...event, ...(event.rule ? { rule: ruleGuids(event.rule) } : {}), ...(event.missing_redo ? { missing_redo: event.missing_redo.map(stepNamed) } : {}) }
      case 'gate_submitted':
        return { ...event, self_check: event.self_check.map((check) => ({ ...check, rule: ruleGuids(check.rule) })) }
      case 'redo_queued':
        return event.not_queued ? { ...event, not_queued: event.not_queued.map((entry) => ({ ...entry, step: stepNamed(entry.step) })) } : event
      case 'labels_reported':
      case 'labels_checked':
        return { ...event, labels: event.labels.map(labelNamed) } as DrillmasterEvent
      case 'labels_needed': {
        const needer = after && refOfGuid(after, event.needed_by.guid)
        return { ...event, labels: event.labels.map(labelNamed), needed_by: { ...event.needed_by, name: needer?.title ?? event.needed_by.name } }
      }
      default:
        return event
    }
  },
}

/** The rule an old reference names: `pr 1.1`. */
const ruleOf = (workflow: OldWorkflow | undefined, named: string) => {
  const name = named.trim().replace(/^rule\s+/, '')
  return workflow?.policies.flatMap((policy) => policy.rules.map((rule) => ({ guid: rule.guid, name: `${policy.name} ${rule.id}` }))).find((rule) => rule.name === name)
}

/** An old text as it stays text: its `{{` is no reference. */
const plainText = (text: string) => text.replaceAll('{{', '\\{{')

/** A name on one line, without spaces at its ends. */
const oneLine = (name: string) => name.replace(/\s*[\n\r\u2028\u2029]+\s*/g, ' ').trim() || 'unnamed'

/** The names of a list, each once: the second of two equal ones gets " (2)". */
function distinctNames(names: readonly string[]): string[] {
  const wanted = names.map(oneLine)
  const given = new Set<string>()
  return wanted.map((name) => {
    let free = name
    for (let count = 2; given.has(free) || (free !== name && wanted.includes(free)); count++) free = `${name} (${count})`
    given.add(free)
    return free
  })
}

const LABEL_NEVER = /(?<![\w-])never(?![\w-])/g

/** The name a label called `never` gets, now that it is a word of conditions (D18). */
function freeNameForNever(labels: OldWorkflow['labels']) {
  let free = 'never_'
  for (let count = 2; labels.some((label) => label.name === free); count++) free = `never_${count}`
  return free
}

function namedWorkflow(document: unknown, _previous: WorkflowDocument | undefined, report: (problem: string) => void): WorkflowDocument {
  const old = structuredClone(document) as OldWorkflow
  const neverName = old.labels.some((label) => label.name === 'never') ? freeNameForNever(old.labels) : undefined
  const condition = (text: string | undefined) => (text === undefined ? {} : { if: neverName ? text.replace(LABEL_NEVER, neverName) : text })
  const listed = new Set<string>()
  const instructionOf = (step: OldStep) => {
    const rules = (step.rules ?? []).flatMap((named) => {
      const rule = ruleOf(old, named)
      if (!rule) {
        report(`step "${step.name}" lists rule ${named}, which no policy has, so it is left out`)
        return []
      }
      listed.add(rule.guid)
      return [`{{${rule.guid}}}`]
    })
    const text = plainText(step.instruction)
    return rules.length ? `${text}${text ? '\n\n' : ''}Policies to follow: ${rules.join(', ')}` : text
  }
  const stageNames = distinctNames(old.stages.map((stage) => stage.name))
  const stages = old.stages.map((stage, index) => {
    const stepNames = distinctNames(stage.steps.map((step) => step.name))
    return {
      ...stage,
      name: stageNames[index]!,
      purpose: plainText(stage.purpose),
      ...condition(stage.if),
      steps: stage.steps.map((step, stepIndex) => {
        const { rules: _rules, ...rest } = step
        return { ...rest, name: stepNames[stepIndex]!, instruction: instructionOf(step), ...condition(step.if) }
      }),
    }
  })
  const policyNames = distinctNames(old.policies.map((policy) => policy.name))
  const policies = old.policies.map((policy, index) => {
    const ruleNames = distinctNames(policy.rules.map((rule) => rule.id))
    return {
      ...policy,
      name: policyNames[index]!,
      rules: policy.rules.map(({ id: _id, ...rule }, ruleIndex) => ({ ...rule, name: ruleNames[ruleIndex]!, rule: plainText(rule.rule), verified_by: plainText(rule.verified_by) })),
    }
  })
  const needsMigration = stages.length > 0 && old.policies.some((policy) => policy.rules.length > 0)
  return {
    ...(document as WorkflowDocument),
    labels: old.labels.map((label) => (label.name === 'never' ? { ...label, name: neverName! } : label)),
    stages: needsMigration ? [...stages, migrationStage(old, listed, stageNames)] : stages,
    policies,
  } as unknown as WorkflowDocument
}

/** The stage that lists the old numbers, for Agent to put references in their place (D17). No work item does it. */
function migrationStage(old: OldWorkflow, listed: ReadonlySet<string>, stageNames: readonly string[]) {
  const names = distinctNames([...stageNames, 'migration (please delete)'])
  const rules = old.policies.flatMap((policy) => policy.rules.map((rule) => `- ${plainText(oneLine(`${policy.name} ${rule.id}`))}: {{${rule.guid}}}${listed.has(rule.guid) ? '' : ' (used by no other step)'}`))
  const steps = old.stages.flatMap((stage) => stage.steps.map((step) => `- ${stage.n}.${step.n}: {{${step.guid}}}`))
  return {
    guid: MIGRATION_STAGE_GUID,
    n: old.stages.length + 1,
    name: names.at(-1)!,
    purpose: 'A list from the upgrade to Drillmaster 0.31.0. No work item does this stage. Delete it when the list is used.',
    if: 'never',
    steps: [
      {
        guid: MIGRATION_STEP_GUID,
        n: 1,
        name: 'replace old references',
        instruction: [
          'Do nothing in this step. It lists the old numbers, so that you can replace them in the other texts',
          'with references. Move each rule that no other step uses to where it belongs, or remove it. Then',
          'delete this stage.',
          '',
          'policies:',
          ...rules,
          ...(steps.length ? ['', 'steps:', ...steps] : []),
        ].join('\n'),
        gate: 'self' as const,
        report: [],
      },
    ],
  }
}
