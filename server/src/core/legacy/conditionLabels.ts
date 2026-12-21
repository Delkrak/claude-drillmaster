/**
 * Conditions written before labels (0.14 and earlier), converted to label conditions where they are
 * read: a workflow document in `migrateWorkflow`, a staged op in `applyWorkflowOps`.
 */
import { conditionText, type Condition } from '../conditions.js'
import { validName, type LabelLike } from '../labels.js'
import { legacyParseCondition, type Condition as OldCondition } from './oldConditions.js'

/** The label an input's value is, as a literal: `ui` for ui yes, `not ui` for ui no, `bug` for kind bug. */
function literalOf(labels: readonly LabelLike[], input: string, value: string): Condition {
  const yesNo = labels.find((label) => (label.from_input?.name ?? label.name) === input && label.from_input?.option === undefined)
  if (yesNo) return value === 'yes' ? { kind: 'label', name: yesNo.name } : { kind: 'not', operand: { kind: 'label', name: yesNo.name } }
  const option = labels.find((label) => label.from_input?.name === input && label.from_input.option === value)
  // An unknown input or option stays named as it was, so the workflow's check says what is wrong.
  return { kind: 'label', name: option?.name ?? validName(`${input}-${value}`) }
}

const negate = (condition: Condition): Condition => (condition.kind === 'not' ? condition.operand : { kind: 'not', operand: condition })

function convert(old: OldCondition, labels: readonly LabelLike[]): Condition {
  switch (old.kind) {
    case 'compare': {
      const literals = old.values.map((value) => literalOf(labels, old.input, value))
      const any = literals.slice(1).reduce<Condition>((left, right) => ({ kind: 'or', left, right }), literals[0]!)
      return old.op === '!=' ? negate(any) : any
    }
    case 'not':
      return negate(convert(old.operand, labels))
    default:
      return { kind: old.kind, left: convert(old.left, labels), right: convert(old.right, labels) }
  }
}

/** Whether a condition is written as before labels. */
export const legacyIsOldCondition = (text: string) => {
  try {
    legacyParseCondition(text)
    return true
  } catch {
    return false
  }
}

/** A condition written before labels, on those labels: `ui == 'yes' && build != 'yes'` is `ui and not build`. */
export const legacyLabelConditionOf = (text: string, labels: readonly LabelLike[]) => conditionText(convert(legacyParseCondition(text), labels))

