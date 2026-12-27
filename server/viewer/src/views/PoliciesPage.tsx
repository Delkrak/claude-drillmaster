// The policies page: inspired by ProcessPage — a clean Policies index + per-policy archival cards
// whose rules read cleanly like a document by default, with warm inset foldouts for verification,
// enforcing steps, copy link, and rule history.

import * as stylex from '@stylexjs/stylex'
import { RefLinks, refHrefOf } from '../ui/refs'
import { useEffect, useMemo, useState } from 'react'
import { api, usePolled } from '../api'
import { href } from '../router'
import { colors, font, shape, space } from '../styles/tokens.stylex'
import type { WorkflowPage, WorkflowPagePolicy, WorkflowPagePolicyRule } from '../types'
import { ActionBar, type ActionBarJumpItem } from '../ui/ActionBar'
import { HighlightText } from '../ui/HighlightText'
import { Loading } from '../ui/Loading'
import { Markdown } from '../ui/Markdown'
import { Shell } from '../ui/Shell'
import { TextDiff } from '../ui/TextDiff'
import { sameForWriters, WriterNotes, writersMatch } from '../ui/WriterNotes'
import { ProjectNav, stagedIndicatorOf } from './ProjectNav'
import { StagedBand } from './workflow/StagedBand'
import { StepHistoryModal } from './workflow/StepHistoryModal'
import { ToolCapturesCard } from './workflow/ToolCapturesCard'

const TOP_BAR = '@media (max-width: 960px)'

const anchored = `calc(${shape.headerHeight} + 16px)`
const hairline = { borderTopWidth: shape.borderWidth, borderTopStyle: 'solid', borderTopColor: colors.rule } as const

const styles = stylex.create({
  page: {
    maxWidth: shape.pipelineWidth,
    marginInline: 'auto',
    paddingInline: space.xxl,
    paddingBlock: space.xl,
    display: 'grid',
    rowGap: space.xl,
    alignContent: 'start',
    fontFamily: font.sans,
    color: colors.line,
  },
  version: {
    color: colors.dim,
    fontFamily: font.sans,
    fontSize: font.sizeSm,
    margin: 0,
  },
  policiesStack: {
    display: 'grid',
    rowGap: '36px',
    alignContent: 'start',
  },
  policyCard: {
    scrollMarginTop: anchored,
    backgroundColor: colors.surface,
    borderWidth: shape.borderWidth,
    borderStyle: 'solid',
    borderColor: colors.rule,
    borderRadius: shape.radiusLg,
    boxShadow: shape.shadow,
  },
  policyCardSelected: {
    borderColor: colors.accent,
    boxShadow: `0 0 0 1px ${colors.accent}, ${shape.shadow}`,
  },
  policyTop: {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr) auto',
    columnGap: space.sm,
    alignItems: 'center',
    paddingBlock: space.lg,
    paddingInline: space.xl,
    backgroundColor: colors.surfaceBand,
    borderBottomWidth: shape.borderWidth,
    borderBottomStyle: 'solid',
    borderBottomColor: colors.rule,
    borderTopLeftRadius: shape.radiusLg,
    borderTopRightRadius: shape.radiusLg,
  },
  policyNum: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontFamily: font.mono,
    fontSize: '13px',
    fontWeight: font.weightHeavy,
    lineHeight: 1,
    height: '24px',
    minWidth: '30px',
    color: colors.dim,
    backgroundColor: colors.surface,
    borderWidth: shape.borderWidth,
    borderStyle: 'solid',
    borderColor: colors.panelRule,
    borderRadius: '4px',
    paddingInline: '6px',
    fontVariantNumeric: 'tabular-nums',
    flexShrink: 0,
  },
  policyName: {
    margin: 0,
    fontSize: '22px',
    fontWeight: font.weightHeavy,
    lineHeight: 1.2,
    color: colors.line,
  },
  toggleAll: {
    fontFamily: font.sans,
    fontSize: font.sizeXs,
    fontWeight: font.weightBold,
    color: { default: colors.dim, ':hover': colors.line },
    backgroundColor: colors.surface,
    borderWidth: shape.borderWidth,
    borderStyle: 'solid',
    borderColor: { default: colors.panelRule, ':hover': colors.dim },
    borderRadius: '15px',
    paddingBlock: space.xs,
    paddingInline: space.md,
    whiteSpace: 'nowrap',
    cursor: 'pointer',
    outline: { default: 'none', ':focus-visible': `2px solid ${colors.accent}` },
    outlineOffset: '2px',
  },
  rulesList: {
    margin: 0,
    padding: 0,
    listStyle: 'none',
  },
  ruleItem: {
    scrollMarginTop: anchored,
  },
  ruleDivider: {
    ...hairline,
  },
  ruleHeader: {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr) auto',
    columnGap: space.sm,
    alignItems: 'start',
    paddingBlock: space.lg,
    paddingInline: space.xl,
    backgroundColor: { default: 'transparent', ':hover': colors.ground },
    cursor: 'pointer',
  },
  ruleItemLastHeader: {
    borderBottomLeftRadius: shape.radiusLg,
    borderBottomRightRadius: shape.radiusLg,
  },
  ruleTitle: {
    margin: 0,
    marginBottom: '4px',
    color: colors.line,
    fontSize: '15px',
    fontWeight: font.weightHeavy,
    lineHeight: 1.35,
  },
  ruleBody: {
    minWidth: 0,
  },
  ruleNumericRow: {
    display: 'grid',
    gridTemplateColumns: 'auto minmax(0, 1fr)',
    columnGap: space.md,
    alignItems: 'baseline',
    minWidth: 0,
    maxWidth: '65ch',
  },
  ruleNumPill: {
    fontFamily: font.mono,
    fontSize: font.sizeXs,
    fontWeight: font.weightHeavy,
    fontVariantNumeric: 'tabular-nums',
    color: colors.dim,
    backgroundColor: colors.surfaceBand,
    borderWidth: shape.borderWidth,
    borderStyle: 'solid',
    borderColor: colors.rule,
    borderRadius: '4px',
    paddingInline: '6px',
    paddingBlock: '1px',
    whiteSpace: 'nowrap',
  },
  ruleNumericBody: {
    minWidth: 0,
  },
  ruleProse: {
    minWidth: 0,
    maxWidth: '65ch',
  },
  chevronBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '24px',
    height: '24px',
    padding: 0,
    borderWidth: 0,
    borderRadius: '4px',
    backgroundColor: 'transparent',
    color: { default: colors.dim, ':hover': colors.line },
    cursor: 'pointer',
    outline: { default: 'none', ':focus-visible': `2px solid ${colors.accent}` },
    outlineOffset: '2px',
  },
  specBox: {
    marginTop: 0,
    marginBottom: space.lg,
    marginInline: space.xl,
    paddingBlock: space.lg,
    paddingInline: space.lg,
    backgroundColor: colors.ground,
    borderWidth: shape.borderWidth,
    borderStyle: 'solid',
    borderColor: colors.rule,
    borderRadius: shape.radiusSm,
    display: 'grid',
    rowGap: space.lg,
  },
  block: {
    display: 'grid',
    rowGap: space.sm,
  },
  blockDivider: {
    ...hairline,
    paddingTop: space.lg,
  },
  blockHeader: {
    display: 'flex',
    alignItems: 'center',
    gap: space.md,
  },
  blockLabel: {
    margin: 0,
    color: colors.dim,
    fontSize: '11.5px',
    fontWeight: font.weightHeavy,
    letterSpacing: '0.08em',
    textTransform: 'uppercase',
  },
  blockActions: {
    marginLeft: 'auto',
    display: 'inline-flex',
    alignItems: 'center',
    gap: space.xs,
  },
  pillAction: {
    fontFamily: font.sans,
    fontSize: font.sizeXs,
    fontWeight: font.weightBold,
    color: { default: colors.dim, ':hover': colors.line },
    backgroundColor: 'transparent',
    borderWidth: shape.borderWidth,
    borderStyle: 'solid',
    borderColor: { default: colors.rule, ':hover': colors.dim },
    borderRadius: '14px',
    paddingBlock: '2px',
    paddingInline: space.sm,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    outline: { default: 'none', ':focus-visible': `2px solid ${colors.accent}` },
    outlineOffset: '2px',
  },
  stepsWrap: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: space.xs,
  },
  stepLink: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    paddingBlock: '3px',
    paddingInline: '8px',
    borderRadius: shape.radiusSm,
    borderWidth: shape.borderWidth,
    borderStyle: 'solid',
    borderColor: { default: colors.rule, ':hover': colors.panelRule },
    backgroundColor: { default: colors.surface, ':hover': colors.surfaceBand },
    color: colors.line,
    textDecoration: 'none',
    fontSize: font.sizeXs,
    fontWeight: font.weightBold,
    outline: { default: 'none', ':focus-visible': `2px solid ${colors.accent}` },
    outlineOffset: '2px',
  },
  stepRef: {
    fontFamily: font.sans,
    fontSize: font.sizeXs,
    fontWeight: font.weightBold,
    color: colors.dim,
  },
  stepSep: {
    color: colors.panelRule,
  },
  muted: {
    margin: 0,
    color: colors.dim,
    fontSize: font.sizeSm,
    fontWeight: font.weightMedium,
  },
  stagedDock: {
    position: 'sticky',
    top: { default: 0, [TOP_BAR]: shape.headerHeight },
    zIndex: 8,
    backgroundColor: colors.ground,
    paddingTop: space.sm,
    paddingBottom: space.xs,
    paddingInline: '4px',
    marginTop: `-${space.sm}`,
    marginBottom: `-${space.xs}`,
    marginInline: '-4px',
  },
  policyHeadRow: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: space.sm,
  },
  policyTopNew: {
    backgroundColor: colors.diffAddedTint,
  },
  policyTopChanged: {
    backgroundColor: colors.diffChangedTint,
  },
  policyTopRemoved: {
    backgroundColor: colors.diffRemovedTint,
  },
  ruleNew: {
    backgroundColor: colors.diffAddedTint,
  },
  ruleChanged: {
    backgroundColor: colors.diffChangedTint,
  },
  ruleRemoved: {
    backgroundColor: colors.diffRemovedTint,
  },
  ruleRemovedText: {
    textDecoration: 'line-through',
    color: colors.dim,
  },
  mark: {
    display: 'inline-flex',
    alignItems: 'center',
    fontSize: '11px',
    fontWeight: font.weightHeavy,
    letterSpacing: '0.07em',
    textTransform: 'uppercase',
    borderRadius: '4px',
    paddingInline: '6px',
    paddingBlock: '1px',
    whiteSpace: 'nowrap',
  },
  markNew: {
    backgroundColor: colors.diffAdded,
    color: colors.surface,
  },
  markRemoved: {
    backgroundColor: colors.diffRemovedBg,
    color: colors.diffRemovedInk,
    borderWidth: shape.borderWidth,
    borderStyle: 'solid',
    borderColor: colors.diffRemovedBorder,
  },
  ruleHeadLine: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: space.sm,
    marginBottom: '4px',
  },
})

interface ShownPolicyRule {
  rule: WorkflowPagePolicyRule
  mark: 'new' | 'changed' | 'removed' | null
  was: WorkflowPagePolicyRule | null
}

interface ShownPolicy {
  guid: string
  name: string
  wasName: string | null
  mark: 'new' | 'changed' | 'removed' | null
  rules: ShownPolicyRule[]
}

function diffPolicies(base: readonly WorkflowPagePolicy[], after: readonly WorkflowPagePolicy[] | null): ShownPolicy[] {
  if (!after) {
    return base.map((p) => ({
      guid: p.guid,
      name: p.name,
      wasName: null,
      mark: null,
      rules: p.rules.map((rule) => ({ rule, mark: null, was: null })),
    }))
  }
  const baseByGuid = new Map(base.map((p) => [p.guid, p]))
  const baseRulesByGuid = new Map<string, WorkflowPagePolicyRule>()
  for (const p of base) {
    for (const r of p.rules) baseRulesByGuid.set(r.guid, r)
  }
  const afterGuids = new Set(after.map((p) => p.guid))
  const afterRuleGuids = new Set(after.flatMap((p) => p.rules.map((r) => r.guid)))

  const result: ShownPolicy[] = after.map((p) => {
    const oldPolicy = baseByGuid.get(p.guid) ?? null
    const rules: ShownPolicyRule[] = p.rules.map((rule) => {
      const oldRule = baseRulesByGuid.get(rule.guid) ?? null
      if (!oldRule) return { rule, mark: 'new', was: null }
      const changed = oldRule.name !== rule.name || oldRule.rule !== rule.rule || oldRule.verified_by !== rule.verified_by || !sameForWriters(oldRule, rule)
      return { rule, mark: changed ? 'changed' : null, was: changed ? oldRule : null }
    })
    if (oldPolicy) {
      for (const oldRule of oldPolicy.rules) {
        if (!afterRuleGuids.has(oldRule.guid)) {
          rules.push({ rule: oldRule, mark: 'removed', was: null })
        }
      }
    }
    const nameChanged = Boolean(oldPolicy && oldPolicy.name !== p.name)
    const anyRuleChange = rules.some((r) => r.mark !== null)
    return {
      guid: p.guid,
      name: p.name,
      wasName: nameChanged && oldPolicy ? oldPolicy.name : null,
      mark: !oldPolicy ? 'new' : nameChanged || anyRuleChange ? 'changed' : null,
      rules,
    }
  })

  for (const oldPolicy of base) {
    if (!afterGuids.has(oldPolicy.guid)) {
      result.push({
        guid: oldPolicy.guid,
        name: oldPolicy.name,
        wasName: null,
        mark: 'removed',
        rules: oldPolicy.rules.map((rule) => ({ rule, mark: 'removed', was: null })),
      })
    }
  }
  return result
}

const policyAnchorId = (name: string) => `policy-${name}`
const ruleAnchorId = (guid: string) => `rule-${guid}`
const isNumericRuleName = (name: string) => /^\d+(\.\d+)*$/.test(name.trim())
const scrollTo = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })

function Chevron({ open }: { open: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {open ? <path d="M3.5 5.25 L7 8.75 L10.5 5.25" /> : <path d="M5.25 3.5 L8.75 7 L5.25 10.5" />}
    </svg>
  )
}

function PoliciesContent({
  projectId,
  at,
  selected,
  page,
}: {
  projectId: string
  at: string | null
  /** What the address names: a policy's name or GUID, or a rule's GUID. */
  selected: string | null
  page: WorkflowPage
}) {
  const [view, setView] = useState<'now' | 'after'>('after')
  const [changesOnly, setChangesOnly] = useState(false)
  const [query, setQuery] = useState('')
  const [openRules, setOpenRules] = useState<Set<string>>(() => new Set())
  const [searchClosedRules, setSearchClosedRules] = useState<Set<string>>(() => new Set())
  const [copiedRef, setCopiedRef] = useState<string | null>(null)
  const [historyTarget, setHistoryTarget] = useState<{ guid: string; label: string; eyebrow: string } | null>(null)
  const [stagedDockEl, setStagedDockEl] = useState<HTMLDivElement | null>(null)
  const [stagedDockHeight, setStagedDockHeight] = useState(0)
  const [actionBarEl, setActionBarEl] = useState<HTMLDivElement | null>(null)
  const [actionBarHeight, setActionBarHeight] = useState(0)
  const [mobileHeader, setMobileHeader] = useState(() => (typeof window !== 'undefined' ? window.innerWidth <= 960 : false))

  const hasStaged = Boolean(page.staged)
  const showingAfter = Boolean(page.staged && page.after && view === 'after')
  const showingChangesOnly = showingAfter && changesOnly

  const allPolicies = useMemo(
    () => diffPolicies(page.policies, showingAfter && page.after ? (page.after.policies ?? null) : null),
    [page.policies, page.after, showingAfter],
  )
  const selectedPolicy = allPolicies.find((p) => p.name === selected || p.guid === selected || p.rules.some((r) => r.rule.guid === selected))
  const selectedRule = selectedPolicy?.rules.find((r) => r.rule.guid === selected)?.rule
  const needle = query.trim().toLowerCase()

  useEffect(() => {
    setSearchClosedRules(new Set())
  }, [needle])

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 960px)')
    const sync = () => setMobileHeader(mq.matches)
    sync()
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [])

  useEffect(() => {
    if (!stagedDockEl) {
      setStagedDockHeight(0)
      return
    }
    const update = () => setStagedDockHeight(Math.round(stagedDockEl.getBoundingClientRect().height))
    update()
    const ro = new ResizeObserver(update)
    ro.observe(stagedDockEl)
    return () => ro.disconnect()
  }, [stagedDockEl])

  useEffect(() => {
    if (!actionBarEl) {
      setActionBarHeight(0)
      return
    }
    const update = () => setActionBarHeight(Math.round(actionBarEl.getBoundingClientRect().height))
    update()
    const ro = new ResizeObserver(update)
    ro.observe(actionBarEl)
    return () => ro.disconnect()
  }, [actionBarEl])

  const headerOffset = mobileHeader ? 52 : 0
  const scrollToBelowBar = (id: string) => {
    const el = document.getElementById(id)
    if (!el) return
    const y = el.getBoundingClientRect().top + window.scrollY - (headerOffset + stagedDockHeight + actionBarHeight + 16)
    window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' })
  }

  const visiblePolicies = useMemo(() => {
    let list = allPolicies
    if (showingChangesOnly) {
      list = list
        .map((p) => {
          if (p.mark === 'new' || p.mark === 'removed' || p.wasName) return p
          const changedRules = p.rules.filter((r) => r.mark !== null)
          return changedRules.length > 0 ? { ...p, rules: changedRules } : null
        })
        .filter((p): p is ShownPolicy => p !== null)
    }
    if (!needle) return list
    return list
      .map((p) => {
        if (p.name.toLowerCase().includes(needle) || (p.wasName && p.wasName.toLowerCase().includes(needle))) return p
        const matchedRules = p.rules.filter(
          ({ rule: r, was }) =>
            r.ref.toLowerCase().includes(needle) ||
            r.name.toLowerCase().includes(needle) ||
            r.rule.toLowerCase().includes(needle) ||
            r.verified_by.toLowerCase().includes(needle) ||
            writersMatch(r, needle) ||
            r.steps.some((s) => s.ref.toLowerCase().includes(needle)) ||
            Boolean(was && (was.name.toLowerCase().includes(needle) || was.rule.toLowerCase().includes(needle) || was.verified_by.toLowerCase().includes(needle))),
        )
        return matchedRules.length > 0 ? { ...p, rules: matchedRules } : null
      })
      .filter((p): p is ShownPolicy => p !== null)
  }, [allPolicies, showingChangesOnly, needle])

  const autoOpenedRuleRefs = useMemo(() => {
    const set = new Set<string>()
    for (const p of visiblePolicies) {
      for (const { rule: r, was } of p.rules) {
        const verifiedChanged = Boolean(was && (was.verified_by !== r.verified_by || !sameForWriters(was, r)))
        const searchInDetail = Boolean(
          needle &&
            !searchClosedRules.has(r.ref) &&
            (r.verified_by.toLowerCase().includes(needle) ||
              writersMatch(r, needle) ||
              r.steps.some((s) => s.ref.toLowerCase().includes(needle)) ||
              Boolean(was && was.verified_by.toLowerCase().includes(needle))),
        )
        if (verifiedChanged || searchInDetail) {
          set.add(r.ref)
        }
      }
    }
    return set
  }, [visiblePolicies, needle, searchClosedRules])

  const effectiveOpenRules = new Set<string>([...openRules, ...autoOpenedRuleRefs])
  const allVisibleRuleRefs = visiblePolicies.flatMap((p) => p.rules.map((r) => r.rule.ref))
  const allRulesOpen = allVisibleRuleRefs.length > 0 && allVisibleRuleRefs.every((ref) => effectiveOpenRules.has(ref))
  const matchCount = allVisibleRuleRefs.length

  const toggleRule = (ref: string) => {
    if (needle && autoOpenedRuleRefs.has(ref)) {
      setSearchClosedRules((prev) => new Set(prev).add(ref))
      setOpenRules((prev) => {
        if (!prev.has(ref)) return prev
        const next = new Set(prev)
        next.delete(ref)
        return next
      })
      return
    }
    setOpenRules((prev) => {
      const next = new Set(prev)
      if (next.has(ref)) next.delete(ref)
      else next.add(ref)
      return next
    })
    if (needle && searchClosedRules.has(ref)) {
      setSearchClosedRules((prev) => {
        const next = new Set(prev)
        next.delete(ref)
        return next
      })
    }
  }

  const togglePolicyRules = (refs: string[], open: boolean) => {
    setOpenRules((prev) => {
      const next = new Set(prev)
      for (const ref of refs) {
        if (open) next.add(ref)
        else next.delete(ref)
      }
      return next
    })
    if (needle) {
      setSearchClosedRules((prev) => {
        const next = new Set(prev)
        for (const ref of refs) {
          if (open) next.delete(ref)
          else next.add(ref)
        }
        return next
      })
    }
  }

  const copyPolicyLink = (policyName: string, ref: string) => {
    const url = `${window.location.origin}${window.location.pathname}${href.policies(projectId, at, policyName)}`
    void navigator.clipboard?.writeText(url)
    setCopiedRef(ref)
    window.setTimeout(() => setCopiedRef((prev) => (prev === ref ? null : prev)), 1600)
  }

  useEffect(() => {
    if (!selectedPolicy) return
    if (selectedRule) setOpenRules((prev) => new Set(prev).add(selectedRule.ref))
    scrollToBelowBar(selectedRule ? ruleAnchorId(selectedRule.guid) : policyAnchorId(selectedPolicy.name))
  }, [selectedPolicy?.guid, selectedRule?.guid])

  const toolCaptures = showingAfter && page.after ? page.after.tool_captures : page.tool_captures
  const visibleCaptures = useMemo(() => {
    if (!needle) return toolCaptures
    return toolCaptures.filter(
      (cap) => cap.name.toLowerCase().includes(needle) || cap.command.toLowerCase().includes(needle) || cap.keep.toLowerCase().includes(needle),
    )
  }, [toolCaptures, needle])

  const jumpItems: ActionBarJumpItem[] = [
    ...(() => {
      let livePolicyNum = 0
      return allPolicies.map((p) => {
        const policyNum = p.mark === 'removed' ? undefined : ++livePolicyNum
        const changeCount = p.rules.filter((r) => r.mark !== null).length + (p.wasName ? 1 : 0)
        return {
          id: policyAnchorId(p.name),
          number: policyNum,
          label: p.name,
          meta: `${p.rules.length} ${p.rules.length === 1 ? 'rule' : 'rules'}`,
          badge: p.mark === 'new' ? 'new' : p.mark === 'removed' ? 'removed' : changeCount > 0 ? `${changeCount} ${changeCount === 1 ? 'change' : 'changes'}` : undefined,
          badgeTone: p.mark === 'new' ? ('new' as const) : changeCount > 0 || p.mark === 'removed' ? ('changed' as const) : undefined,
        }
      })
    })(),
    ...(visibleCaptures.length > 0 ? [{ id: 'policies-tool-captures', label: 'Tool captures', meta: `${visibleCaptures.length}` }] : []),
  ]

  return (
    <div {...stylex.props(styles.page)} data-testid="policies-page">
      {page.staged && (
        <div ref={setStagedDockEl} {...stylex.props(styles.stagedDock)}>
          <StagedBand
            band={page.staged}
            showing={view}
            show={setView}
            changesOnly={changesOnly}
            onToggleChangesOnly={() => {
              setView('after')
              setChangesOnly((was) => !was)
            }}
          />
        </div>
      )}
      {allPolicies.length > 0 && (
        <ActionBar
          topPx={headerOffset + stagedDockHeight}
          standalone={!hasStaged}
          dockRef={setActionBarEl}
          ariaLabel="policies controls"
          testId="policies-controls"
          goTo={{
            label: 'Go to',
            items: jumpItems,
            onSelect: (id) => {
              if (needle && !document.getElementById(id)) setQuery('')
              window.requestAnimationFrame(() => scrollToBelowBar(id))
            },
          }}
          toggleAll={
            allVisibleRuleRefs.length > 0
              ? {
                  label: allRulesOpen ? 'close all rules' : 'open all rules',
                  onClick: () => togglePolicyRules(allVisibleRuleRefs, !allRulesOpen),
                  testId: 'toggle-all-rules',
                }
              : undefined
          }
          filter={{
            value: query,
            onChange: setQuery,
            placeholder: 'filter policies or rules… (Ctrl+F)',
            ariaLabel: 'Filter policies or rules',
            status: `${matchCount} ${matchCount === 1 ? 'rule' : 'rules'}`,
            testId: 'policies-filter',
          }}
        />
      )}

      {allPolicies.length === 0 && visibleCaptures.length === 0 && <p {...stylex.props(styles.version)}>The workflow has no policies yet.</p>}
      {showingChangesOnly && visiblePolicies.length === 0 && !needle && <p {...stylex.props(styles.version)}>No policy or rule changes in this staged update.</p>}
      {needle && visiblePolicies.length === 0 && visibleCaptures.length === 0 && <p {...stylex.props(styles.version)}>No policies, rules, or captures match “{query.trim()}”.</p>}

      <div {...stylex.props(styles.policiesStack)}>
        {(() => {
          const livePolicyNumberByGuid = new Map<string, number>()
          let livePolicyCounter = 0
          for (const pol of allPolicies) {
            if (pol.mark !== 'removed') livePolicyNumberByGuid.set(pol.guid || pol.name, ++livePolicyCounter)
          }
          return visiblePolicies.map((p) => {
          const policyNum = livePolicyNumberByGuid.get(p.guid || p.name) ?? null
          return (
            <section
              key={p.guid || p.name}
              id={policyAnchorId(p.name)}
              data-testid="policy-card"
              aria-label={`policy ${p.name}`}
              {...stylex.props(styles.policyCard, selectedPolicy?.guid === p.guid && styles.policyCardSelected)}
            >
              <header
                {...stylex.props(
                  styles.policyTop,
                  p.mark === 'new' && styles.policyTopNew,
                  p.mark === 'changed' && styles.policyTopChanged,
                  p.mark === 'removed' && styles.policyTopRemoved,
                )}
              >
                <div {...stylex.props(styles.policyHeadRow)}>
                  {policyNum !== null && (
                    <span aria-hidden {...stylex.props(styles.policyNum)}>
                      {String(policyNum).padStart(2, '0')}
                    </span>
                  )}
                  <h3 {...stylex.props(styles.policyName, p.mark === 'removed' && styles.ruleRemovedText)}>
                    {p.wasName ? (
                      <TextDiff before={p.wasName} after={p.name} forceInline highlight={needle} />
                    ) : (
                      <HighlightText text={p.name} query={needle} />
                    )}
                  </h3>
                  {p.mark === 'new' && <span {...stylex.props(styles.mark, styles.markNew)}>new</span>}
                  {p.mark === 'removed' && <span {...stylex.props(styles.mark, styles.markRemoved)}>removed</span>}
                </div>
              </header>

              <ol aria-label={`${p.name} rules`} {...stylex.props(styles.rulesList)}>
                {(() => {
                  let liveSection = 0
                  return p.rules.map((entry, idx) => {
                  const r = entry.rule
                  const sectionNum = entry.mark === 'removed' ? null : ++liveSection
                  const sectionLabel = sectionNum !== null ? (policyNum !== null ? `§${policyNum}.${sectionNum}` : `§${sectionNum}`) : null
                  const oldName = entry.was && entry.was.name !== r.name ? entry.was.name : null
                  const oldRule = entry.was && entry.was.rule !== r.rule ? entry.was.rule : null
                  const oldVerified = entry.was && entry.was.verified_by !== r.verified_by ? entry.was.verified_by : null
                  const isOpen = effectiveOpenRules.has(r.ref)
                  const isLast = idx === p.rules.length - 1
                  return (
                    <li
                      key={`${entry.mark ?? 'live'}-${r.guid || r.ref}`}
                      id={ruleAnchorId(r.guid)}
                      data-testid="policy-rule"
                      {...stylex.props(
                        styles.ruleItem,
                        idx > 0 && styles.ruleDivider,
                        entry.mark === 'new' && styles.ruleNew,
                        entry.mark === 'changed' && styles.ruleChanged,
                        entry.mark === 'removed' && styles.ruleRemoved,
                      )}
                    >
                      <div
                        onClick={(event) => {
                          if ((event.target as HTMLElement).closest('a, button')) return
                          if (window.getSelection()?.toString()) return
                          toggleRule(r.ref)
                        }}
                        {...stylex.props(styles.ruleHeader, isLast && !isOpen && styles.ruleItemLastHeader)}
                      >
                        <div {...stylex.props(styles.ruleProse)}>
                          <div {...stylex.props(styles.ruleHeadLine)}>
                            {sectionLabel !== null && (
                              <span {...stylex.props(styles.ruleNumPill)} data-testid="policy-rule-number">
                                {sectionLabel}
                              </span>
                            )}
                            <p {...stylex.props(styles.ruleTitle, entry.mark === 'removed' && styles.ruleRemovedText)} data-testid="policy-rule-name">
                              {oldName ? (
                                <TextDiff before={oldName} after={r.name} forceInline compact testId="policy-rule-name-diff" highlight={needle} />
                              ) : (
                                <HighlightText text={r.name} query={needle} />
                              )}
                            </p>
                            {entry.mark === 'new' && <span {...stylex.props(styles.mark, styles.markNew)}>new</span>}
                            {entry.mark === 'removed' && <span {...stylex.props(styles.mark, styles.markRemoved)}>removed</span>}
                          </div>
                          <div {...stylex.props(styles.ruleBody, entry.mark === 'removed' && styles.ruleRemovedText)}>
                            {oldRule ? (
                              <TextDiff before={oldRule} after={r.rule} fullWidth testId="policy-rule-diff" highlight={needle} />
                            ) : (
                              <Markdown text={r.rule} fullWidth highlight={needle} />
                            )}
                          </div>
                        </div>
                        <button
                          type="button"
                          aria-expanded={isOpen}
                          aria-label={`${isOpen ? 'close' : 'open'} details for ${r.ref}`}
                          onClick={() => toggleRule(r.ref)}
                          {...stylex.props(styles.chevronBtn)}
                        >
                          <Chevron open={isOpen} />
                        </button>
                      </div>

                      {isOpen && (
                        <div data-testid="policy-rule-detail" {...stylex.props(styles.specBox)}>
                          <div {...stylex.props(styles.block)}>
                            <div {...stylex.props(styles.blockHeader)}>
                              <p {...stylex.props(styles.blockLabel)}>Verified by</p>
                              <div {...stylex.props(styles.blockActions)}>
                                {r.guid && (
                                  <button
                                    type="button"
                                    aria-label={`history of ${r.ref}`}
                                    onClick={() => setHistoryTarget({ guid: r.guid, label: `${r.ref}`, eyebrow: 'Rule History' })}
                                    {...stylex.props(styles.pillAction)}
                                  >
                                    history ›
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => copyPolicyLink(p.name, r.ref)}
                                  {...stylex.props(styles.pillAction)}
                                >
                                  {copiedRef === r.ref ? 'copied' : 'copy link'}
                                </button>
                              </div>
                            </div>
                            {oldVerified ? (
                              <div data-testid="rule-checked-by">
                                <TextDiff before={oldVerified} after={r.verified_by} fullWidth testId="policy-rule-verified-diff" highlight={needle} />
                              </div>
                            ) : r.verified_by ? (
                              <div data-testid="rule-checked-by">
                                <Markdown text={r.verified_by} fullWidth highlight={needle} />
                              </div>
                            ) : (
                              <p {...stylex.props(styles.muted)}>No verification method specified.</p>
                            )}
                          </div>

                          <WriterNotes part={r} before={entry.was} divided highlight={needle} />

                          <div {...stylex.props(styles.block, styles.blockDivider)}>
                            <p {...stylex.props(styles.blockLabel)}>Checked at</p>
                            {r.steps.length > 0 ? (
                              <div {...stylex.props(styles.stepsWrap)}>
                                {r.steps.map((s) => (
                                  <a key={s.ref} href={href.process(projectId, at, s.step_guid)} {...stylex.props(styles.stepLink)}>
                                    <span {...stylex.props(styles.stepRef)}>
                                      <HighlightText text={s.stage_name} query={needle} />
                                    </span>
                                    <span aria-hidden {...stylex.props(styles.stepSep)}>
                                      ·
                                    </span>
                                    <span>
                                      <HighlightText text={s.step_name} query={needle} />
                                    </span>
                                  </a>
                                ))}
                              </div>
                            ) : (
                              <p {...stylex.props(styles.muted)}>Not attached to any step.</p>
                            )}
                          </div>
                        </div>
                      )}
                    </li>
                  )
                })
                })()}
              </ol>
            </section>
          )
        })
        })()}
        <ToolCapturesCard id="policies-tool-captures" captures={visibleCaptures} highlight={needle} />
      </div>

      {historyTarget && (
        <StepHistoryModal
          projectId={projectId}
          guid={historyTarget.guid}
          label={historyTarget.label}
          eyebrow={historyTarget.eyebrow}
          onClose={() => setHistoryTarget(null)}
        />
      )}
    </div>
  )
}

/** The policies page: every policy in the workflow, matching ProcessPage's archival card structure. */
export function PoliciesPage({ projectId, at, policy }: { projectId: string; at: string | null; policy: string | null }) {
  const loaded = usePolled(() => api.workflowPage(projectId, at), `policies:${projectId}@${at ?? 'now'}`, at ? null : undefined, projectId)
  const page = loaded.status === 'ready' ? loaded.data : null
  const version = page?.workflow_version
  const staged = page ? stagedIndicatorOf(page) : null
  return (
    <RefLinks.Provider value={refHrefOf(projectId, at, loaded.status === 'ready' ? loaded.data : null)}>
    <Shell
      title="Policies"
      version={version}
      aside={<ProjectNav projectId={projectId} at={at} version={version} nowHref={href.policies(projectId)} currentPage="policies" staged={staged} />}
    >
      <Loading loaded={loaded}>
        {(ready) => <PoliciesContent projectId={projectId} at={at} selected={policy} page={ready} />}
      </Loading>
    </Shell>
    </RefLinks.Provider>
  )
}
