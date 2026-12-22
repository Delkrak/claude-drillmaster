// References in the texts of a workflow (round 35, D21): `{{step build "write tests"}}` is a link to that step.
import { createContext, useContext } from 'react'
import { href } from '../router'
import type { WorkflowPage } from '../types'
import type { RefHref } from './refText'

export const RefLinks = createContext<RefHref>(() => undefined)
export const useRefLinks = () => useContext(RefLinks)

/** The links of a workflow page: a stage or step on the process page, a policy or rule on the policies page. */
export function refHrefOf(projectId: string, at: string | null, page: Pick<WorkflowPage, 'links'> | null): RefHref {
  const links = new Map(Object.entries(page?.links ?? {}))
  return (ref) => {
    const link = links.get(ref)
    if (!link) return undefined
    return link.kind === 'stage' || link.kind === 'step' ? href.process(projectId, at, link.guid) : href.policies(projectId, at, link.guid)
  }
}
