// References in the texts of a workflow (round 35, D21): `{{step build "write tests"}}` is a link to that step,
// and hovering a `{{rule ...}}` or `{{policy ...}}` reference previews its full text inline.
import { createContext, useContext } from 'react'
import { href } from '../router'
import type { WorkflowPage, WorkflowPagePolicy, WorkflowPagePolicyRule } from '../types'
import { firstSentencePlain } from './markdownParse'
import { parseRef, refAt } from './refText'

export interface RefPreview {
  kind: 'stage' | 'step' | 'rule' | 'policy'
  eyebrow: string
  title: string
  sectionNumber?: string
  policyNumber?: number
  stageNumber?: number
  stepNumber?: string
  body?: string
  verifiedBy?: string
  rules?: { sectionNumber: string; name: string; rule: string; verifiedBy?: string }[]
}

export interface RefResolver {
  href: (ref: string) => string | undefined
  preview: (ref: string) => RefPreview | undefined
}

const EMPTY_RESOLVER: RefResolver = {
  href: () => undefined,
  preview: () => undefined,
}

export const RefLinks = createContext<RefResolver>(EMPTY_RESOLVER)
export const useRefLinks = () => useContext(RefLinks)

/** The links and hover previews of a workflow page: stages/steps on Process, policies/rules on Policies. */
export function refHrefOf(projectId: string, at: string | null, page: WorkflowPage | null): RefResolver {
  if (!page) return EMPTY_RESOLVER
  const links = new Map(Object.entries(page.links ?? {}))

  const policiesByGuid = new Map<string, { n: number; policy: WorkflowPagePolicy }>()
  const rulesByGuid = new Map<string, { policy: string; policyN?: number; sectionNumber?: string; rule: WorkflowPagePolicyRule }>()
  const indexPolicies = (policies: readonly WorkflowPagePolicy[] | undefined) => {
    ;(policies ?? []).forEach((p, pIdx) => {
      const policyN = pIdx + 1
      policiesByGuid.set(p.guid, { n: policyN, policy: p })
      p.rules.forEach((r, rIdx) => {
        rulesByGuid.set(r.guid, { policy: p.name, policyN, sectionNumber: `${policyN}.${rIdx + 1}`, rule: r })
      })
    })
  }
  // Index current first, then after so staged edits take precedence when present.
  indexPolicies(page.policies)
  indexPolicies(page.after?.policies)

  const stagesByGuid = new Map<string, { n: number; name: string; purpose: string }>()
  const stepsByGuid = new Map<string, { stageN: number; stepN: number; stageName: string; name: string; instruction: string }>()
  for (const st of page.stages) {
    stagesByGuid.set(st.guid, { n: st.n, name: st.name, purpose: st.purpose })
    for (const s of st.steps) {
      stepsByGuid.set(s.guid, { stageN: st.n, stepN: s.n, stageName: st.name, name: s.name, instruction: s.process.instruction })
      for (const r of s.process.rules) {
        if (r.guid && !rulesByGuid.has(r.guid)) {
          rulesByGuid.set(r.guid, {
            policy: r.policy,
            rule: { guid: r.guid, name: r.name, ref: r.ref, rule: r.rule, verified_by: r.verified_by, steps: [] },
          })
        }
      }
    }
  }
  for (const st of page.after?.stages ?? []) {
    stagesByGuid.set(st.guid, { n: st.n, name: st.name, purpose: st.purpose })
    for (const s of st.steps) {
      stepsByGuid.set(s.guid, { stageN: st.n, stepN: s.n, stageName: st.name, name: s.name, instruction: s.process.instruction })
      for (const r of s.process.rules) {
        if (r.guid && !rulesByGuid.has(r.guid)) {
          rulesByGuid.set(r.guid, {
            policy: r.policy,
            rule: { guid: r.guid, name: r.name, ref: r.ref, rule: r.rule, verified_by: r.verified_by, steps: [] },
          })
        }
      }
    }
  }

  const formatPreviewText = (text: string): string => {
    let out = ''
    let i = 0
    while (i < text.length) {
      if (text.startsWith('\\{{', i)) {
        out += '{{'
        i += 3
        continue
      }
      const found = refAt(text, i)
      if (!found) {
        out += text[i]!
        i++
        continue
      }
      const parsed = parseRef(found.ref)
      const link = links.get(found.ref)
      if (parsed?.kind === 'rule' && parsed.parts.length >= 2) {
        const hit = link ? rulesByGuid.get(link.guid) : undefined
        const [policy, ...rest] = parsed.parts
        out += hit?.sectionNumber ? `§${hit.sectionNumber} ${rest.join(' ')}` : `${policy} § ${rest.join(' ')}`
      } else if (parsed?.kind === 'step' && parsed.parts.length >= 2) {
        const st = link ? stepsByGuid.get(link.guid) : undefined
        const [stage, ...rest] = parsed.parts
        out += st ? `step ${st.stageN}.${st.stepN} ${rest.join(' ')}` : `step ${stage} › ${rest.join(' ')}`
      } else if (parsed?.kind === 'stage') {
        const st = link ? stagesByGuid.get(link.guid) : undefined
        out += st ? `stage ${st.n} ${parsed.parts.join(' ')}` : `stage ${parsed.parts.join(' ')}`
      } else if (parsed?.kind === 'policy') {
        const pol = link ? policiesByGuid.get(link.guid) : undefined
        out += pol ? `policy ${pol.n} ${parsed.parts.join(' ')}` : `policy ${parsed.parts.join(' ')}`
      } else {
        out += found.ref
      }
      i += found.length
    }
    return out
  }

  return {
    href: (ref) => {
      const link = links.get(ref)
      if (!link) return undefined
      return link.kind === 'stage' || link.kind === 'step' ? href.process(projectId, at, link.guid) : href.policies(projectId, at, link.guid)
    },
    preview: (ref) => {
      const link = links.get(ref)
      if (!link) return undefined
      if (link.kind === 'rule') {
        const hit = rulesByGuid.get(link.guid)
        if (!hit) return undefined
        return {
          kind: 'rule',
          eyebrow: hit.policyN !== undefined ? `Policy ${String(hit.policyN).padStart(2, '0')} · ${hit.policy}` : `Policy · ${hit.policy}`,
          title: hit.rule.name,
          sectionNumber: hit.sectionNumber,
          body: formatPreviewText(hit.rule.rule),
          verifiedBy: hit.rule.verified_by ? formatPreviewText(hit.rule.verified_by) : undefined,
        }
      }
      if (link.kind === 'policy') {
        const hit = policiesByGuid.get(link.guid)
        if (!hit) return undefined
        const { n, policy } = hit
        return {
          kind: 'policy',
          eyebrow: `Policy ${String(n).padStart(2, '0')}`,
          title: policy.name,
          policyNumber: n,
          rules: policy.rules.map((r, idx) => ({
            sectionNumber: `${n}.${idx + 1}`,
            name: r.name,
            rule: formatPreviewText(r.rule),
            verifiedBy: r.verified_by ? formatPreviewText(r.verified_by) : undefined,
          })),
        }
      }
      if (link.kind === 'step') {
        const step = stepsByGuid.get(link.guid)
        if (!step) return undefined
        const stepNumber = `${step.stageN}.${step.stepN}`
        return {
          kind: 'step',
          eyebrow: `Step ${stepNumber} · ${step.stageName}`,
          title: step.name,
          stepNumber,
          body: formatPreviewText(firstSentencePlain(step.instruction)),
        }
      }
      if (link.kind === 'stage') {
        const stage = stagesByGuid.get(link.guid)
        if (!stage) return undefined
        return {
          kind: 'stage',
          eyebrow: `Stage ${String(stage.n).padStart(2, '0')}`,
          title: stage.name,
          stageNumber: stage.n,
          body: stage.purpose ? formatPreviewText(stage.purpose) : undefined,
        }
      }
      return undefined
    },
  }
}
