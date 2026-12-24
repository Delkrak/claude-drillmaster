import * as stylex from '@stylexjs/stylex'
import { useEffect, useState } from 'react'
import { api } from '../../api'
import { colors, font, shape, space } from '../../styles/tokens.stylex'
import { timeOfDay } from '../../time'
import type { ItemMark, RedoPart, ShownMeasure, StepProcess, WorkItemArtifact, WorkItemPage, WorkItemPageStep } from '../../types'
import { ActionRow, ArtifactList, BulletList, CallLine, CallList, DeeperButton, DeeperLink, DetailSection, KeptOutput, Label, Level, MarkCard, Para, PrBadge, ProcessHead, Quote, ReportBox, UnderStep } from '../../ui/item/route'
import { parseRef } from '../../ui/refText'
import { toneOfMeasure } from '../measures'
import { StepSpecBody } from '../workflow/StepProcess'
import { formatCompactCost, formatDuration } from './stepMetrics'
import { asSentence, hasEvidence, keptOutputName, markLabel, whoDecided } from './words'

export type DetailDepth = 1 | 2 | 3

function StepProcessSummary({ process, processHref }: { process: StepProcess; processHref?: string }) {
  return (
    <StepSpecBody
      process={process}
      actions={
        processHref ? (
          <DeeperLink to={processHref} testId="step-rules-link">
            go to step rules ›
          </DeeperLink>
        ) : undefined
      }
    />
  )
}

function MarkText({ mark, measures, placed }: { mark: ItemMark; measures: readonly ShownMeasure[]; placed: boolean }) {
  const tone = toneOfMeasure(measures, mark.measure)
  return (
    <MarkCard tone={tone}>
      <Label tone={tone}>
        {markLabel(mark)} · {timeOfDay(mark.at)}
      </Label>
      {mark.prompts.map((prompt) => (
        <Quote key={prompt}>{prompt}</Quote>
      ))}
      <DetailSection>
        <Label>why it counts</Label>
        <Para>{mark.why}</Para>
      </DetailSection>
    </MarkCard>
  )
}

/** Where a work item's artifact is served, by its name. */
export type ArtifactUrl = (name: string) => string

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`

/** One redone step's part of the redo work counted on this step (round 33): its time, cost, hand-ins and rejections. */
const redoPartLine = (part: RedoPart) =>
  [
    formatDuration(part.working_seconds),
    formatCompactCost(part.cost),
    plural(part.hand_ins, 'hand-in', 'hand-ins'),
    plural(part.rejections, 'rejection', 'rejections'),
  ]
    .filter(Boolean)
    .join(' · ')

const redoStyles = stylex.create({
  list: {
    display: 'grid',
    rowGap: '6px',
    marginTop: '4px',
  },
  row: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: space.sm,
    paddingBlock: '5px',
    paddingInline: space.md,
    borderRadius: shape.radiusSm,
    backgroundColor: colors.ground,
    borderWidth: shape.borderWidth,
    borderStyle: 'solid',
    borderColor: colors.rule,
    fontSize: font.sizeSm,
  },
  step: {
    fontWeight: font.weightBold,
    color: colors.line,
  },
  meta: {
    color: colors.dim,
    fontSize: font.sizeXs,
    fontWeight: font.weightMedium,
    fontVariantNumeric: 'tabular-nums',
  },
})

function cleanStepRef(raw: string | null, fallbackName: string): string {
  if (!raw) return fallbackName
  const parsed = parseRef(`step ${raw}`)
  if (parsed && parsed.parts.length >= 2) {
    const [stage, ...rest] = parsed.parts
    return `${stage} › ${rest.join(' ')}`
  }
  return raw
}

/** The redo work this step called (round 33): it counts on this step, a part per redone step. */
function RedoParts({ parts }: { parts: readonly RedoPart[] }) {
  return (
    <DetailSection>
      <Label>redo work counted on this step</Label>
      <div data-testid="redo-parts" {...stylex.props(redoStyles.list)}>
        {parts.map((part, index) => (
          <div key={part.step ?? index} {...stylex.props(redoStyles.row)}>
            <span {...stylex.props(redoStyles.step)}>{cleanStepRef(part.step, part.name)}</span>
            <span {...stylex.props(redoStyles.meta)}>{redoPartLine(part)}</span>
          </div>
        ))}
      </div>
    </DetailSection>
  )
}

function WhatHappened({ step, measures, artifactUrl }: { step: WorkItemPageStep; measures: readonly ShownMeasure[]; artifactUrl?: ArtifactUrl }) {
  const { happened } = step
  const redoParts = step.redo_parts ?? []
  const nothingHappened = !happened.skip && !happened.not_done && happened.verdicts.length === 0 && !happened.submitted && happened.reports.length === 0 && step.marks.length === 0 && redoParts.length === 0
  return (
    <>
      {step.marks.map((mark, index) => (
        <MarkText key={index} mark={mark} measures={measures} placed />
      ))}
      {happened.skip && (
        <DetailSection>
          <Label>skipped</Label>
          <Para>{asSentence(happened.skip.why)}</Para>
        </DetailSection>
      )}
      {happened.not_done && (
        <DetailSection>
          <Label>not done</Label>
          <Para>{asSentence(happened.not_done)}</Para>
        </DetailSection>
      )}
      {happened.verdicts.map((verdict) => (
        <DetailSection key={verdict.at}>
          <Label tone={verdict.accepted ? undefined : 'sand'}>
            {verdict.accepted ? 'passed' : 'sent back'} · {whoDecided(verdict.by)}
            {verdict.redo ? ' · redo' : ''} · {timeOfDay(verdict.at)}
          </Label>
          {verdict.by !== 'agent' && <Para>{verdict.why}</Para>}
          {verdict.redo_steps && verdict.redo_steps.length > 0 && (
            <Para>Asked to redo {verdict.redo_steps.map((s) => cleanStepRef(s, s)).join(', ')}.</Para>
          )}
        </DetailSection>
      ))}
      {redoParts.length > 0 && <RedoParts parts={redoParts} />}
      {step.status === 'here' && (
        <Label tone="sand">{happened.waiting_for === 'drillmaster' ? "waiting for Drillmaster's review" : happened.waiting_for === 'owner' ? 'waiting for you' : 'Agent is working on this step'}</Label>
      )}
      {happened.submitted && (
        <ReportBox>
          <Label>Agent reported</Label>
          <Para>{happened.submitted}</Para>
          {artifactUrl && happened.submitted_artifacts.length > 0 && <ArtifactList testId="handed-in-artifacts" artifacts={happened.submitted_artifacts} urlOf={artifactUrl} />}
        </ReportBox>
      )}
      {nothingHappened && <Para quiet>{step.status === 'here' ? 'Nothing reported here yet.' : 'Not reached yet.'}</Para>}
    </>
  )
}

function Evidence({ step }: { step: WorkItemPageStep }) {
  return (
    <>
      {step.evidence.self_check.map((check) => (
        <ReportBox key={check.rule}>
          <Label>
            {check.accepted ? '✓' : '✗'} Agent checked rule {check.rule}
          </Label>
          <Para>{check.evidence}</Para>
        </ReportBox>
      ))}
      {step.evidence.kept_output.map((output, index) => (
        <DetailSection key={index}>
          <Label>{keptOutputName(output.name)}, as the tool printed them</Label>
          <KeptOutput lines={output.lines} />
        </DetailSection>
      ))}
    </>
  )
}

export function StepRunSection({
  step,
  measures,
  initialDepth = 1,
  onOpenDeeper,
  artifactUrl,
}: {
  step: WorkItemPageStep
  measures: readonly ShownMeasure[]
  initialDepth?: DetailDepth
  onOpenDeeper?: (depth: DetailDepth) => void
  artifactUrl?: (name: string) => string
}) {
  const isReached = step.status === 'passed' || step.status === 'here'
  const showsEvidence = isReached && hasEvidence(step)
  const hasCalls = isReached && step.calls.length > 0

  // Group additional reported artifacts (e.g. assumptions, impediments) by kind into clean toggle pills.
  const reportsByKind = new Map<string, WorkItemPageStep['happened']['reports']>()
  for (const report of step.happened.reports) {
    const list = reportsByKind.get(report.kind) ?? []
    list.push(report)
    reportsByKind.set(report.kind, list)
  }
  const reportGroups = [...reportsByKind.entries()]
  const hasSummaryReport = Boolean(step.happened.skip || step.happened.not_done || step.happened.verdicts.length || step.happened.submitted || step.marks.length || step.redo_parts?.length || step.status === 'here')

  const [showReport, setShowReport] = useState(true)
  const [openKinds, setOpenKinds] = useState<Set<string>>(() => new Set())
  const [showEvidence, setShowEvidence] = useState(initialDepth >= 2)
  const [showCalls, setShowCalls] = useState(initialDepth >= 3)

  const evidenceOpen = showsEvidence && showEvidence
  const callsOpen = hasCalls && showCalls
  const hasToggles = hasSummaryReport || reportGroups.length > 0 || showsEvidence || hasCalls

  const toggleKind = (kind: string) =>
    setOpenKinds((current) => {
      const next = new Set(current)
      if (next.has(kind)) next.delete(kind)
      else next.add(kind)
      return next
    })

  return (
    <div data-testid="step-detail">
      <Level>
        {hasToggles && (
          <ActionRow>
            {hasSummaryReport && (
              <DeeperButton active={showReport} onOpen={() => setShowReport((v) => !v)}>
                report
              </DeeperButton>
            )}
            {reportGroups.map(([kind, reports]) => (
              <DeeperButton key={kind} active={openKinds.has(kind)} onOpen={() => toggleKind(kind)}>
                {kind}
                {reports.length > 1 ? ` · ${reports.length}` : ''} ›
              </DeeperButton>
            ))}
            {showsEvidence && (
              <DeeperButton
                active={evidenceOpen}
                onOpen={() => {
                  const next = !evidenceOpen
                  setShowEvidence(next)
                  onOpenDeeper?.(next ? 2 : 1)
                }}
              >
                the evidence ›
              </DeeperButton>
            )}
            {hasCalls && (
              <DeeperButton
                active={callsOpen}
                onOpen={() => {
                  const next = !callsOpen
                  setShowCalls(next)
                  onOpenDeeper?.(next ? 3 : evidenceOpen ? 2 : 1)
                }}
              >
                every tool call · {step.calls.length} ›
              </DeeperButton>
            )}
          </ActionRow>
        )}

        {showReport && <WhatHappened step={step} measures={measures} artifactUrl={artifactUrl} />}
      </Level>

      {reportGroups
        .filter(([kind]) => openKinds.has(kind))
        .map(([kind, reports]) => (
          <Level key={kind} deeper>
            {reports.map((report, index) => (
              <ReportBox key={index}>
                <Label>{kind}</Label>
                <Para>{report.text}</Para>
                {artifactUrl && report.artifacts.length > 0 && <ArtifactList testId="report-artifacts" artifacts={report.artifacts} urlOf={artifactUrl} />}
              </ReportBox>
            ))}
          </Level>
        ))}

      {evidenceOpen && (
        <Level deeper>
          <Evidence step={step} />
        </Level>
      )}

      {callsOpen && (
        <Level deeper>
          <CallList>
            {step.calls.map((call, index) => (
              <CallLine key={index} time={timeOfDay(call.at)} tool={call.tool} failed={call.failed} did={call.did} />
            ))}
          </CallList>
        </Level>
      )}
    </div>
  )
}

export function StepDetail({
  step,
  measures,
  depth,
  onOpenDeeper,
  processHref,
  stepProcess,
  artifactUrl,
}: {
  step: WorkItemPageStep
  measures: readonly ShownMeasure[]
  depth: DetailDepth
  onOpenDeeper: (depth: DetailDepth) => void
  processHref?: string
  stepProcess?: StepProcess
  artifactUrl?: ArtifactUrl
}) {
  const isReached = step.status === 'passed' || step.status === 'here'
  const showsEvidence = isReached && hasEvidence(step)
  const hasCalls = isReached && step.calls.length > 0

  // Group additional reports (e.g. assumptions, impediments) by kind into clean toggle pills; each keeps the files reported with it.
  const reportsByKind = new Map<string, WorkItemPageStep['happened']['reports']>()
  for (const report of step.happened.reports) {
    const list = reportsByKind.get(report.kind) ?? []
    list.push(report)
    reportsByKind.set(report.kind, list)
  }
  const reportGroups = [...reportsByKind.entries()]
  const hasSummaryReport = Boolean(step.happened.skip || step.happened.not_done || step.happened.verdicts.length || step.happened.submitted || step.marks.length || step.redo_parts?.length || step.status === 'here')

  const [showReport, setShowReport] = useState(true)
  const [openKinds, setOpenKinds] = useState<Set<string>>(() => new Set())
  const [showEvidence, setShowEvidence] = useState(depth >= 2)
  const [showCalls, setShowCalls] = useState(depth >= 3)

  const evidenceOpen = showsEvidence && showEvidence
  const callsOpen = hasCalls && showCalls
  const hasToggles = hasSummaryReport || reportGroups.length > 0 || showsEvidence || hasCalls || (!stepProcess && Boolean(processHref))

  const toggleKind = (kind: string) =>
    setOpenKinds((current) => {
      const next = new Set(current)
      if (next.has(kind)) next.delete(kind)
      else next.add(kind)
      return next
    })

  return (
    <UnderStep testId="step-detail">
      <Level>
        {stepProcess && <StepProcessSummary process={stepProcess} processHref={processHref} />}

        {hasToggles && (
          <ActionRow>
            {hasSummaryReport && (
              <DeeperButton active={showReport} onOpen={() => setShowReport((v) => !v)}>
                report
              </DeeperButton>
            )}
            {reportGroups.map(([kind, reports]) => (
              <DeeperButton key={kind} active={openKinds.has(kind)} onOpen={() => toggleKind(kind)}>
                {kind}
                {reports.length > 1 ? ` · ${reports.length}` : ''} ›
              </DeeperButton>
            ))}
            {showsEvidence && (
              <DeeperButton
                active={evidenceOpen}
                onOpen={() => {
                  const next = !evidenceOpen
                  setShowEvidence(next)
                  onOpenDeeper(next ? 2 : 1)
                }}
              >
                the evidence ›
              </DeeperButton>
            )}
            {hasCalls && (
              <DeeperButton
                active={callsOpen}
                onOpen={() => {
                  const next = !callsOpen
                  setShowCalls(next)
                  onOpenDeeper(next ? 3 : evidenceOpen ? 2 : 1)
                }}
              >
                every tool call · {step.calls.length} ›
              </DeeperButton>
            )}
            {!stepProcess && processHref && (
              <DeeperLink to={processHref} testId="step-rules-link">
                go to step rules ›
              </DeeperLink>
            )}
          </ActionRow>
        )}

        {showReport && <WhatHappened step={step} measures={measures} artifactUrl={artifactUrl} />}
      </Level>

      {reportGroups
        .filter(([kind]) => openKinds.has(kind))
        .map(([kind, reports]) => (
          <Level key={kind} deeper>
            {reports.map((report, index) => (
              <ReportBox key={index}>
                <Label>{kind}</Label>
                <Para>{report.text}</Para>
                {artifactUrl && report.artifacts.length > 0 && <ArtifactList testId="report-artifacts" artifacts={report.artifacts} urlOf={artifactUrl} />}
              </ReportBox>
            ))}
          </Level>
        ))}

      {evidenceOpen && (
        <Level deeper>
          <Evidence step={step} />
        </Level>
      )}

      {callsOpen && (
        <Level deeper>
          <CallList>
            {step.calls.map((call, index) => (
              <CallLine key={index} time={timeOfDay(call.at)} tool={call.tool} failed={call.failed} did={call.did} />
            ))}
          </CallList>
        </Level>
      )}
    </UnderStep>
  )
}

export function DeliveryDetail({
  delivered,
  projectId,
  workItemId,
}: {
  delivered: NonNullable<WorkItemPage['delivered']>
  projectId?: string
  workItemId?: string
}) {
  const [showSummary, setShowSummary] = useState(true)
  const [showAdded, setShowAdded] = useState(delivered.added_steps.length > 0)
  const [showArtifacts, setShowArtifacts] = useState(false)
  const [openAuthors, setOpenAuthors] = useState<Set<string>>(() => new Set())
  const [pr, setPr] = useState<string | null>(null)
  // A delivery before 0.15 kept files of its own; new ones go with reports and hand-ins.
  const artifacts = delivered.artifacts

  useEffect(() => {
    if (!projectId || !workItemId) return
    let active = true
    api
      .workItemDetail(projectId, workItemId)
      .then((detail) => {
        if (!active) return
        setPr(detail.item.pr ?? null)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [projectId, workItemId])

  const toggleAuthor = (author: string) =>
    setOpenAuthors((current) => {
      const next = new Set(current)
      if (next.has(author)) next.delete(author)
      else next.add(author)
      return next
    })

  return (
    <UnderStep testId="delivery-detail">
      <Level>
        <ActionRow>
          <DeeperButton active={showSummary} onOpen={() => setShowSummary((v) => !v)}>
            summary
          </DeeperButton>
          {artifacts.length > 0 && (
            <DeeperButton active={showArtifacts} onOpen={() => setShowArtifacts((v) => !v)}>
              artifacts · {artifacts.length} ›
            </DeeperButton>
          )}
          {delivered.added_steps.length > 0 && (
            <DeeperButton active={showAdded} onOpen={() => setShowAdded((v) => !v)}>
              added after delivery · {delivered.added_steps.length} ›
            </DeeperButton>
          )}
          {delivered.post_mortems.map((postMortem) => {
            const name = 'Agent'
            const count = postMortem.keep.length + postMortem.change.length
            return (
              <DeeperButton key={postMortem.author} active={openAuthors.has(postMortem.author)} onOpen={() => toggleAuthor(postMortem.author)}>
                {name} post-mortem · {count} ›
              </DeeperButton>
            )
          })}
        </ActionRow>

        {showSummary && (
          <ReportBox>
            <ProcessHead>
              <Label>delivered · {timeOfDay(delivered.at)}</Label>
              {pr && <PrBadge pr={pr} />}
            </ProcessHead>
            {delivered.summary ? <Para>{delivered.summary}</Para> : <Para quiet>No delivery summary recorded.</Para>}
          </ReportBox>
        )}

        {showArtifacts && projectId && workItemId && artifacts.length > 0 && (
          <ArtifactList artifacts={artifacts} urlOf={(name) => api.artifactUrl(projectId, workItemId, name)} />
        )}

        {showAdded &&
          delivered.added_steps.map((addedStep) => (
            <ReportBox key={addedStep.at}>
              <Label tone="sand">added after delivery · {timeOfDay(addedStep.at)}</Label>
              <Para>{addedStep.text}</Para>
              {addedStep.why && <Para quiet>{addedStep.why}</Para>}
            </ReportBox>
          ))}
      </Level>

      {delivered.post_mortems
        .filter((postMortem) => openAuthors.has(postMortem.author))
        .map((postMortem) => {
          const name = 'Agent'
          return (
            <Level key={postMortem.author} deeper>
              {postMortem.keep.length > 0 && (
                <ReportBox>
                  <Label>{name}: keep</Label>
                  <BulletList items={postMortem.keep} />
                </ReportBox>
              )}
              {postMortem.change.length > 0 && (
                <ReportBox>
                  <Label tone="sand">{name}: change</Label>
                  <BulletList items={postMortem.change} />
                </ReportBox>
              )}
            </Level>
          )
        })}
    </UnderStep>
  )
}

/** A work item Owner had abandoned (issue #44): when, why, Owner's words, and the post mortems. */
export function AbandonedDetail({ abandoned }: { abandoned: NonNullable<WorkItemPage['abandoned']> }) {
  const [openAuthors, setOpenAuthors] = useState<Set<string>>(() => new Set())
  const toggleAuthor = (author: string) =>
    setOpenAuthors((current) => {
      const next = new Set(current)
      if (next.has(author)) next.delete(author)
      else next.add(author)
      return next
    })
  return (
    <UnderStep testId="abandoned-detail">
      <Level>
        <ActionRow>
          {abandoned.post_mortems.map((postMortem) => (
            <DeeperButton key={postMortem.author} active={openAuthors.has(postMortem.author)} onOpen={() => toggleAuthor(postMortem.author)}>
              Agent post-mortem · {postMortem.keep.length + postMortem.change.length} ›
            </DeeperButton>
          ))}
        </ActionRow>
        <ReportBox>
          <ProcessHead>
            <Label tone="sand">
              abandoned{abandoned.step ? ` at step ${abandoned.step}` : ''} · {timeOfDay(abandoned.at)}
            </Label>
          </ProcessHead>
          <Para>{abandoned.why}</Para>
          {abandoned.quote && <Para quiet>Owner: “{abandoned.quote}”</Para>}
        </ReportBox>
      </Level>
      {abandoned.post_mortems
        .filter((postMortem) => openAuthors.has(postMortem.author))
        .map((postMortem) => {
          const name = 'Agent'
          return (
            <Level key={postMortem.author} deeper>
              {postMortem.keep.length > 0 && (
                <ReportBox>
                  <Label>{name}: keep</Label>
                  <BulletList items={postMortem.keep} />
                </ReportBox>
              )}
              {postMortem.change.length > 0 && (
                <ReportBox>
                  <Label tone="sand">{name}: change</Label>
                  <BulletList items={postMortem.change} />
                </ReportBox>
              )}
            </Level>
          )
        })}
    </UnderStep>
  )
}

export const NoStepMarksDetail =({ marks, measures }: { marks: readonly ItemMark[]; measures: readonly ShownMeasure[] }) => (
  <UnderStep testId="no-step-detail">
    <Level>
      {marks.map((mark, index) => (
        <MarkText key={index} mark={mark} measures={measures} placed={false} />
      ))}
    </Level>
  </UnderStep>
)
