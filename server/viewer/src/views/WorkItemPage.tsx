import * as stylex from '@stylexjs/stylex'
import { RefLinks, refHrefOf } from '../ui/refs'
import { useEffect, useMemo, useState } from 'react'
import { api, usePolled } from '../api'
import { href } from '../router'
import { colors, font, shape, space } from '../styles/tokens.stylex'
import { dayAndTime } from '../time'
import type { StepProcess, WorkflowPageStage, WorkItemPage as Page } from '../types'
import { DeeperButton, RouteColumn } from '../ui/item/route'
import { ItemTitle, Strong } from '../ui/item/Title'
import { Loading } from '../ui/Loading'
import { Shell } from '../ui/Shell'
import { Key, type KeyMark } from '../ui/workflow/Key'
import { stopKindOf } from '../ui/workflow/marks'
import { Tip } from '../ui/workflow/Tip'
import { ItemLabels } from './item/Labels'
import { ItemMeasuresCard } from './item/ItemMeasuresCard'
import { Route, type OpenedDepths } from './item/Route'
import type { DetailDepth } from './item/StepDetail'
import { WorkItemTimelineModal } from './item/TimelineModal'
import { keyMeasuresOf } from './measures'
import { ProjectNav, stagedIndicatorOf } from './ProjectNav'

export function ItemState({ page }: { page: Page }) {
  if (page.stopped) {
    return (
      <>
        stopped <Strong>{dayAndTime(page.stopped.at)}</Strong>
        {page.stopped.step ? <> at step {page.stopped.step}</> : null}: {page.stopped.why.trim().split('\n')[0]}
      </>
    )
  }
  if (page.abandoned) {
    return (
      <>
        abandoned <Strong>{dayAndTime(page.abandoned.at)}</Strong>
        {page.abandoned.step ? <> at step {page.abandoned.step}</> : null}
      </>
    )
  }
  if (page.delivered) {
    return (
      <>
        delivered <Strong>{dayAndTime(page.delivered.at)}</Strong>
      </>
    )
  }
  const currentStep = page.stages.flatMap((stage) => stage.steps).find((step) => step.status === 'here')
  return currentStep ? (
    <>
      in progress at <Strong>{currentStep.name}</Strong>
    </>
  ) : (
    <>waiting to be delivered</>
  )
}

const styles = stylex.create({
  holdingList: {
    margin: 0,
    paddingLeft: space.lg,
    fontSize: font.sizeSm,
    lineHeight: 1.55,
    color: colors.dim,
    display: 'grid',
    rowGap: '2px',
  },
  redoCard: {
    backgroundColor: colors.surface,
    borderWidth: shape.borderWidth,
    borderStyle: 'solid',
    borderColor: colors.rule,
    borderRadius: shape.radiusLg,
    boxShadow: shape.shadow,
    marginBottom: space.lg,
    overflow: 'hidden',
    fontFamily: font.sans,
    color: colors.line,
  },
  redoHead: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.sm,
    paddingBlock: space.sm,
    paddingInline: space.lg,
    minHeight: '38px',
    backgroundColor: colors.surfaceBand,
    borderBottomWidth: shape.borderWidth,
    borderBottomStyle: 'solid',
    borderBottomColor: colors.rule,
  },
  redoTitle: {
    margin: 0,
    fontSize: '12px',
    fontWeight: font.weightHeavy,
    letterSpacing: '0.06em',
    textTransform: 'uppercase',
    color: colors.dim,
  },
  redoCount: {
    fontSize: font.sizeXs,
    fontWeight: font.weightBold,
    color: colors.line,
    fontVariantNumeric: 'tabular-nums',
  },
  redoList: {
    margin: 0,
    padding: 0,
    listStyle: 'none',
  },
  redoRow: {
    display: 'grid',
    gridTemplateColumns: '64px minmax(0, 1fr)',
    alignItems: 'start',
    columnGap: space.md,
    paddingBlock: space.md,
    paddingInline: space.lg,
    fontSize: font.sizeSm,
    lineHeight: 1.5,
  },
  redoRowDivider: {
    borderTopWidth: shape.borderWidth,
    borderTopStyle: 'solid',
    borderTopColor: colors.rule,
  },
  redoRowDone: {
    color: colors.dim,
  },
  redoRowNow: {
    backgroundColor: colors.ground,
  },
  redoRowBody: {
    display: 'grid',
    rowGap: '4px',
    minWidth: 0,
  },
  redoRowTop: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.sm,
  },
  redoStepGroup: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: space.sm,
    minWidth: 0,
  },
  redoStepNum: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontFamily: font.mono,
    fontSize: '11.5px',
    fontWeight: font.weightHeavy,
    lineHeight: 1,
    height: '19px',
    minWidth: '30px',
    color: colors.dim,
    backgroundColor: colors.surface,
    borderWidth: shape.borderWidth,
    borderStyle: 'solid',
    borderColor: colors.panelRule,
    borderRadius: '4px',
    paddingInline: '5px',
    fontVariantNumeric: 'tabular-nums',
    flexShrink: 0,
  },
  redoPillNow: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '60px',
    height: '20px',
    borderRadius: '4px',
    backgroundColor: colors.accentSoft,
    color: colors.accent,
    fontSize: '11px',
    fontWeight: font.weightHeavy,
    letterSpacing: '0.05em',
    textTransform: 'uppercase',
  },
  redoPillDone: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '60px',
    height: '20px',
    borderRadius: '4px',
    backgroundColor: colors.surfaceBand,
    borderWidth: shape.borderWidth,
    borderStyle: 'solid',
    borderColor: colors.rule,
    color: colors.dim,
    fontSize: '11px',
    fontWeight: font.weightBold,
    letterSpacing: '0.04em',
    textTransform: 'uppercase',
  },
  redoStep: {
    fontWeight: font.weightHeavy,
    color: colors.line,
  },
  redoStepDone: {
    fontWeight: font.weightBold,
    color: colors.dim,
  },
  redoMeta: {
    fontSize: font.sizeXs,
    fontWeight: font.weightMedium,
    color: colors.dim,
    whiteSpace: 'nowrap',
  },
  redoWhy: {
    margin: 0,
    fontSize: font.sizeSm,
    color: colors.line,
    lineHeight: 1.5,
  },
})

/** Each stop and take-over of the work item (issue #54): who held it, as it changed. */
function ItemHolding({ holding }: { holding: Page['holding'] }) {
  if (holding.length === 0) return null
  const at = (step: string | null) => (step ? ` at ${step}` : '')
  return (
    <ul data-testid="item-holding" {...stylex.props(styles.holdingList)}>
      {holding.map((entry) => (
        <li key={`${entry.at}-${entry.kind}`}>
          {dayAndTime(entry.at)}:{' '}
          {entry.kind === 'stopped' ? `stopped${at(entry.step)}: ${entry.why}` : entry.kind === 'left' ? `left without a stop${at(entry.step)}: ${entry.why}` : `taken over by another session${at(entry.step)}`}
        </li>
      ))}
    </ul>
  )
}

const ASKED_BY: Record<string, string> = { agent: 'Agent', drillmaster: "Drillmaster's gate", owner: 'your gate' }

/** The redo queue of the work item (round 33): which steps, who asked, why, and which are left. */
function RedoBandView({ band, stages }: { band: NonNullable<Page['redo']>; stages: Page['stages'] }) {
  const totalRows = band.done.length + band.left.length
  const findStepNum = (entry: { step: string | null; name: string }) => {
    for (const stage of stages) {
      for (const step of stage.steps) {
        if (step.name === entry.name && (!entry.step || entry.step.startsWith(stage.name) || entry.step.startsWith(`"${stage.name}"`))) {
          return `${stage.n}.${step.n}`
        }
      }
    }
    return null
  }
  return (
    <section data-testid="redo-band" aria-label="redo queue" {...stylex.props(styles.redoCard)}>
      <header {...stylex.props(styles.redoHead)}>
        <h3 {...stylex.props(styles.redoTitle)}>Redo queue</h3>
        <span {...stylex.props(styles.redoCount)}>
          {band.left.length} {band.left.length === 1 ? 'step' : 'steps'} left
        </span>
      </header>
      {totalRows > 0 && (
        <ul {...stylex.props(styles.redoList)}>
          {band.done.map((done, idx) => {
            const num = findStepNum(done)
            return (
              <li key={`done-${done.at}`} data-testid="redo-done" {...stylex.props(styles.redoRow, styles.redoRowDone, idx > 0 && styles.redoRowDivider)}>
                <span {...stylex.props(styles.redoPillDone)}>done</span>
                <div {...stylex.props(styles.redoRowBody)}>
                  <div {...stylex.props(styles.redoRowTop)}>
                    <span {...stylex.props(styles.redoStepGroup)}>
                      {num && <span {...stylex.props(styles.redoStepNum)}>{num}</span>}
                      <span {...stylex.props(styles.redoStepDone)}>{done.name}</span>
                    </span>
                    <span {...stylex.props(styles.redoMeta)}>redone {dayAndTime(done.at)}</span>
                  </div>
                </div>
              </li>
            )
          })}
          {band.left.map((left, idx) => {
            const num = findStepNum(left)
            return (
              <li
                key={`left-${left.step}`}
                data-testid="redo-left"
                {...stylex.props(styles.redoRow, left.now && styles.redoRowNow, (band.done.length > 0 || idx > 0) && styles.redoRowDivider)}
              >
                <span {...stylex.props(left.now ? styles.redoPillNow : styles.redoPillDone)}>{left.now ? 'now' : 'next'}</span>
                <div {...stylex.props(styles.redoRowBody)}>
                  <div {...stylex.props(styles.redoRowTop)}>
                    <span {...stylex.props(styles.redoStepGroup)}>
                      {num && <span {...stylex.props(styles.redoStepNum)}>{num}</span>}
                      <span {...stylex.props(styles.redoStep)}>{left.name}</span>
                    </span>
                    <span {...stylex.props(styles.redoMeta)}>
                      {left.gate} gate · asked by {ASKED_BY[left.by] ?? left.by}
                    </span>
                  </div>
                  <p {...stylex.props(styles.redoWhy)}>{left.why}</p>
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

function keyMarksOf(page: Page): KeyMark[] {
  const steps = page.stages.flatMap((stage) => stage.steps)
  const verdicts = steps.flatMap((step) => step.happened.verdicts)
  const isDrawn: Record<KeyMark, boolean> = {
    always: steps.some((step) => stopKindOf(step) === 'always'),
    if: steps.some((step) => stopKindOf(step) === 'if'),
    approve: steps.some((step) => stopKindOf(step) === 'approve'),
    review: steps.some((step) => stopKindOf(step) === 'review'),
    passed: verdicts.some((verdict) => verdict.by === 'drillmaster' && verdict.accepted),
    sentBack: verdicts.some((verdict) => verdict.by !== 'agent' && !verdict.accepted),
    skipped: steps.some((step) => step.status === 'skipped'),
    ahead: steps.some((step) => step.status === 'ahead' || step.status === 'here'),
    workItem: false,
    waiting: false,
    here: steps.some((step) => step.status === 'here'),
    delivered: page.delivered !== null,
    afterDelivery: page.delivered !== null,
  }
  return (Object.keys(isDrawn) as KeyMark[]).filter((mark) => isDrawn[mark])
}

export function WorkItemPage({ projectId, workItemId, at }: { projectId: string; workItemId: string; at: string | null }) {
  const loaded = usePolled(() => api.workItemPage(projectId, workItemId, at), `${projectId}/${workItemId}@${at ?? 'now'}`, at ? null : undefined, projectId)
  const loadedWorkflow = usePolled(() => api.workflowPage(projectId, at), `${projectId}@${at ?? 'now'}:wf`, at ? null : undefined, projectId)
  const stepProcesses = useMemo(() => {
    const map = new Map<string, StepProcess>()
    if (loadedWorkflow.status === 'ready') {
      for (const stage of loadedWorkflow.data.stages) {
        for (const step of stage.steps) map.set(step.guid, step.process)
      }
    }
    return map
  }, [loadedWorkflow])
  const workflowStages = useMemo(() => {
    const map = new Map<string, WorkflowPageStage>()
    if (loadedWorkflow.status === 'ready') {
      for (const stage of loadedWorkflow.data.stages) map.set(stage.guid, stage)
    }
    return map
  }, [loadedWorkflow])
  const [opened, setOpened] = useState<OpenedDepths>(new Map())
  const [timelineOpen, setTimelineOpen] = useState(false)

  useEffect(() => {
    setOpened(new Map())
    setTimelineOpen(false)
  }, [workItemId])

  const onOpen = (key: string, depth: DetailDepth | null) =>
    setOpened((current) => {
      if (depth === null) {
        const next = new Map(current)
        next.delete(key)
        return next
      }
      return new Map([[key, depth]])
    })

  const page = loaded.status === 'ready' ? loaded.data : null
  const staged = loadedWorkflow.status === 'ready' ? stagedIndicatorOf(loadedWorkflow.data.staged) : null
  return (
    <RefLinks.Provider value={refHrefOf(projectId, at, loadedWorkflow.status === 'ready' ? loadedWorkflow.data : null)}>
    <Shell
      title={page ? `Work item ${page.issue}` : 'Work item'}
      version={page?.workflow_version}
      aside={<ProjectNav projectId={projectId} at={at} version={page?.workflow_version} nowHref={href.workItem(projectId, workItemId)} currentPage="workItem" staged={staged} />}
    >
      <Loading loaded={loaded}>
        {(loadedPage) => (
          <RouteColumn>
            <ItemTitle
              itemKey={loadedPage.key}
              title={loadedPage.title}
              issue={loadedPage.issue}
              state={<ItemState page={loadedPage} />}
              actions={
                <DeeperButton
                  testId="open-timeline-btn"
                  tip="See all gathered information in a timeline with approximate token usage"
                  active={timelineOpen}
                  onOpen={() => setTimelineOpen(true)}
                >
                  gathered timeline ›
                </DeeperButton>
              }
              labels={<ItemLabels labels={loadedPage.labels} records={loadedPage.label_records} />}
              notes={<ItemHolding holding={loadedPage.holding} />}
              description={loadedPage.description}
            />
            {loadedPage.redo && <RedoBandView band={loadedPage.redo} stages={loadedPage.stages} />}
            {timelineOpen && <WorkItemTimelineModal projectId={projectId} page={loadedPage} at={at} onClose={() => setTimelineOpen(false)} />}
            <ItemMeasuresCard page={loadedPage} />
            <Route
              projectId={projectId}
              page={loadedPage}
              opened={opened}
              onOpen={onOpen}
              processHref={href.process(projectId, at)}
              stepHref={(guid) => href.process(projectId, at, guid)}
              stepProcesses={stepProcesses}
              workflowStages={workflowStages}
            />
            <div style={{ height: '16px' }} />
            <Key
              placement="sticky-bottom"
              marks={keyMarksOf(loadedPage)}
              measures={keyMeasuresOf(
                loadedPage.measures,
                new Set([...loadedPage.stages.flatMap((stage) => stage.steps.flatMap((step) => step.marks)), ...loadedPage.marks_no_step].map((mark) => mark.measure)),
              )}
            />
          </RouteColumn>
        )}
      </Loading>
      <Tip />
    </Shell>
    </RefLinks.Provider>
  )
}
