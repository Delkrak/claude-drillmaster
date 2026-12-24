// Shared #label tag and condition-tag primitives used across Overview, Process, Work Items,
// Work Item pages, and modals so every label surface stays visually consistent.

import * as stylex from '@stylexjs/stylex'
import { colors, font } from '../styles/tokens.stylex'
import { hashCondition, hashLabel } from '../views/labelWords'
import { HighlightText } from './HighlightText'

export type ConditionToken = { kind: 'pill'; label: string; negated?: boolean } | { kind: 'join'; label: string }

const styles = stylex.create({
  groupBubble: {
    display: 'inline-flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '4px',
    backgroundColor: colors.accentSoft,
    borderRadius: '4px',
    paddingInline: '6px',
    paddingBlock: '1px',
  },
  tipTarget: {
    cursor: 'help',
    outline: { default: 'none', ':focus-visible': `2px solid ${colors.accent}` },
    outlineOffset: '2px',
  },
  tag: {
    display: 'inline-flex',
    alignItems: 'baseline',
    gap: '4px',
    fontFamily: font.sans,
    fontSize: '12px',
    fontWeight: font.weightBold,
    color: colors.accent,
    lineHeight: 1.4,
    whiteSpace: 'nowrap',
    outline: { default: 'none', ':focus-visible': `2px solid ${colors.accent}` },
    outlineOffset: '2px',
  },
  tagMd: {
    fontSize: '12.5px',
  },
  tagStandalone: {
    backgroundColor: colors.accentSoft,
    borderRadius: '4px',
    paddingInline: '6px',
    paddingBlock: '1px',
  },
  tagNegated: {
    color: colors.dim,
    fontWeight: font.weightMedium,
    fontStyle: 'italic',
  },
  tagMuted: {
    color: colors.dim,
    fontWeight: font.weightMedium,
    backgroundColor: 'transparent',
    paddingInline: '2px',
  },
  tagMissing: {
    color: colors.dim,
    fontWeight: font.weightMedium,
    opacity: 0.65,
    backgroundColor: 'transparent',
    paddingInline: '2px',
  },
  value: {
    color: colors.dim,
    fontWeight: font.weightMedium,
  },
  join: {
    fontFamily: font.sans,
    fontSize: '11.5px',
    fontWeight: font.weightMedium,
    color: colors.dim,
    lineHeight: 1.4,
  },
})

/** A single `#label` tag (used in Work Items list, Work Item header chips, and standalone label facts). */
export function LabelTag({
  label,
  value,
  negated = false,
  muted = false,
  missing = false,
  tip,
  highlight,
  testId,
  dataValue,
  dataFact,
  size = 'sm',
}: {
  label: string
  value?: string
  negated?: boolean
  muted?: boolean
  missing?: boolean
  tip?: string
  highlight?: string
  testId?: string
  dataValue?: string
  dataFact?: string
  size?: 'sm' | 'md'
}) {
  return (
    <span
      data-testid={testId}
      data-value={dataValue}
      data-fact={dataFact}
      data-tip={tip}
      aria-label={tip}
      tabIndex={tip ? 0 : undefined}
      {...stylex.props(
        styles.tag,
        styles.tagStandalone,
        size === 'md' && styles.tagMd,
        Boolean(tip) && styles.tipTarget,
        negated && styles.tagNegated,
        muted && styles.tagMuted,
        missing && styles.tagMissing,
      )}
    >
      <HighlightText text={label} query={highlight} />
      {value !== undefined && <span {...stylex.props(styles.value)}>{value}</span>}
    </span>
  )
}

/**
 * Single source of truth for formatting any step condition (`alternative`, `if`, or `when`)
 * into compact `#label` pill tokens (`#bug`, `≠ #bug`, `#feature or #user_visible`).
 * Never prefixes `"if "` — the tag bubble and branch rail already imply the condition.
 */
export function conditionTokensOf(
  source: {
    alternative?: { input: string; value: string } | null
    if?: string | null
    when?: string | null
    labels?: readonly { name: string }[]
  },
  isBranch = false,
): ConditionToken[] {
  const known = source.labels
  if (isBranch && source.alternative) {
    const val = source.alternative.value.trim()
    const neg = /^not\s+([A-Za-z0-9_-]+)$/.exec(val)
    if (neg) return [{ kind: 'pill', label: `≠ ${hashLabel(neg[1]!)}`, negated: true }]
    return [{ kind: 'pill', label: hashCondition(val, known) }]
  }
  const raw = source.if?.trim() || source.when?.trim()
  if (!raw) return []

  const formatAtom = (atom: string): ConditionToken[] => {
    const clean = atom.trim().replace(/^\(+|\)+$/g, '').trim()
    const cmp = /^([A-Za-z0-9_]+)\s*(==|!=)\s*['"]([^'"]+)['"]$/.exec(clean)
    if (cmp) {
      const [, input, op, value] = cmp
      if (value === 'yes' || value === 'true') {
        const negated = op === '!='
        return [{ kind: 'pill', label: negated ? `≠ ${hashLabel(input!)}` : hashLabel(input!), negated }]
      }
      if (value === 'no' || value === 'false') {
        const negated = op === '=='
        return [{ kind: 'pill', label: negated ? `≠ ${hashLabel(input!)}` : hashLabel(input!), negated }]
      }
      const negated = op === '!='
      return [{ kind: 'pill', label: negated ? `≠ ${hashLabel(value!)}` : hashLabel(value!), negated }]
    }
    const inMatch = /^([A-Za-z0-9_]+)\s+(not\s+)?in\s*\[([^\]]+)\]$/.exec(clean)
    if (inMatch) {
      const negated = Boolean(inMatch[2])
      const vals = inMatch[3]!
        .split(',')
        .map((v) => v.trim().replace(/^['"]|['"]$/g, ''))
        .filter(Boolean)
      return vals.flatMap((v, idx): ConditionToken[] =>
        idx === 0
          ? [{ kind: 'pill', label: negated ? `≠ ${hashLabel(v)}` : hashLabel(v), negated }]
          : [{ kind: 'join', label: 'or' }, { kind: 'pill', label: negated ? `≠ ${hashLabel(v)}` : hashLabel(v), negated }],
      )
    }
    const notMatch = /^not\s+([A-Za-z0-9_-]+)$/.exec(clean)
    if (notMatch) {
      return [{ kind: 'pill', label: `≠ ${hashLabel(notMatch[1]!)}`, negated: true }]
    }
    return [{ kind: 'pill', label: hashCondition(clean, known) }]
  }

  const orParts = raw.split(/\s*(?:\|\||\bor\b)\s*/)
  const tokens: ConditionToken[] = []
  orParts.forEach((orPart, orIdx) => {
    if (orIdx > 0) tokens.push({ kind: 'join', label: 'or' })
    const andParts = orPart.split(/\s*(?:&&|\band\b)\s*/)
    andParts.forEach((andPart, andIdx) => {
      if (andIdx > 0) tokens.push({ kind: 'join', label: '&' })
      tokens.push(...formatAtom(andPart))
    })
  })
  return tokens
}

/** A condition group of one or more `#label` tags prefixed with muted `if` and joined by `or` / `&` inside one soft-tinted bubble. */
export function ConditionTags({
  tokens,
  tip,
  highlight,
  testId,
  size = 'sm',
}: {
  tokens: readonly ConditionToken[]
  tip?: string
  highlight?: string
  testId?: string
  size?: 'sm' | 'md'
}) {
  if (tokens.length === 0) return null
  return (
    <span
      data-testid={testId}
      data-tip={tip}
      aria-label={tip}
      tabIndex={tip ? 0 : undefined}
      {...stylex.props(styles.groupBubble, Boolean(tip) && styles.tipTarget)}
    >
      <span {...stylex.props(styles.join)}>if</span>
      {tokens.map((token, idx) =>
        token.kind === 'join' ? (
          <span key={idx} {...stylex.props(styles.join)}>
            {token.label}
          </span>
        ) : (
          <span key={idx} {...stylex.props(styles.tag, size === 'md' && styles.tagMd, token.negated && styles.tagNegated)}>
            <HighlightText text={token.label} query={highlight} />
          </span>
        ),
      )}
    </span>
  )
}
