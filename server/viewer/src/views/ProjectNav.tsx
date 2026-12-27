import { sameForWriters } from '../ui/WriterNotes'
import { api, usePolled } from '../api'
import { href } from '../router'
import type { WorkflowPage } from '../types'
import { FindBox, HeaderLink, MomentLabel, NavGroup, OwnerRailCard } from '../ui/Shell'
import { findWorkItem, soughtOf } from './keys'

/** The menu: every page of a project, the one shown marked. */
const PAGES = [
  ['workflow', 'overview'],
  ['process', 'process'],
  ['policies', 'policies'],
  ['workItems', 'work items'],
  ['changes', 'changes'],
  ['complaints', 'complaints'],
  ['settings', 'settings'],
] as const

export type StagedIndicator = 'draft' | 'waiting' | null

export interface StagedIndicators {
  process: StagedIndicator
  policies: StagedIndicator
}

function policiesChangedIn(page: WorkflowPage): boolean {
  const after = page.after?.policies
  if (!after) return false
  if (after.length !== page.policies.length) return true
  const baseById = new Map(page.policies.map((p) => [p.guid || p.name, p]))
  for (const p of after) {
    const old = baseById.get(p.guid || p.name)
    if (!old || old.name !== p.name || old.rules.length !== p.rules.length) return true
    const oldRules = new Map(old.rules.map((r) => [r.guid || r.name, r]))
    for (const r of p.rules) {
      const oldR = oldRules.get(r.guid || r.name)
      if (!oldR || oldR.name !== r.name || oldR.rule !== r.rule || oldR.verified_by !== r.verified_by || !sameForWriters(oldR, r)) return true
    }
  }
  return false
}

export const stagedIndicatorOf = (page: WorkflowPage | null | undefined): StagedIndicators | null => {
  const staged = page?.staged
  if (!staged) return null
  const state: StagedIndicator = staged.hand_in !== null && staged.hand_in.decided === null ? 'waiting' : 'draft'
  return {
    process: state,
    policies: policiesChangedIn(page) ? state : null,
  }
}

export function ProjectNav({
  projectId,
  at,
  version,
  nowHref,
  currentPage,
  staged,
}: {
  projectId: string
  at: string | null
  version?: string
  nowHref: string
  currentPage: 'workflow' | 'process' | 'policies' | 'workItems' | 'workItem' | 'changes' | 'complaints' | 'settings'
  staged?: StagedIndicators | null
}) {
  const polled = usePolled(
    () => (staged === undefined ? api.workflowPage(projectId, at) : Promise.resolve(null)),
    `nav:${projectId}@${at ?? 'now'}:${staged === undefined ? 'poll' : 'given'}`,
    staged === undefined && !at ? undefined : null,
    staged === undefined ? projectId : null,
  )
  const indicators: StagedIndicators | null =
    staged !== undefined ? staged : polled.status === 'ready' && polled.data ? stagedIndicatorOf(polled.data) : null

  const hrefOfWorkItem = async (typed: string) => {
    const foundItem = findWorkItem((await api.workItems(projectId, at)).items, typed)
    return foundItem ? href.workItem(projectId, foundItem.work_item_id, at) : null
  }
  return (
    <>
      <FindBox hrefOfWorkItem={hrefOfWorkItem} soughtOf={soughtOf} />
      {at && <MomentLabel at={at} version={version} nowHref={nowHref} />}
      <NavGroup heading="Operation">
        {PAGES.map(([page, label]) => {
          const state: StagedIndicator =
            page === 'process' ? (indicators?.process ?? null) : page === 'policies' ? (indicators?.policies ?? null) : null
          const dot = state === 'waiting' ? 'sand' : state === 'draft' ? 'bone' : null
          const tip =
            state && page === 'process'
              ? state === 'waiting'
                ? 'Staged workflow hand-in waits for Owner'
                : 'Workflow change staged'
              : state && page === 'policies'
                ? state === 'waiting'
                  ? 'Staged policy hand-in waits for Owner'
                  : 'Policy change staged'
                : undefined
          return (
            <HeaderLink key={page} to={href[page](projectId, at)} current={currentPage === page} dot={dot} tip={tip}>
              {label}
            </HeaderLink>
          )
        })}
      </NavGroup>
      {indicators?.process === 'waiting' && currentPage !== 'process' && currentPage !== 'policies' && (
        <OwnerRailCard to={href.process(projectId, at)} title="Waiting on Owner" text="A staged workflow hand-in is ready for your approval." />
      )}
    </>
  )
}
