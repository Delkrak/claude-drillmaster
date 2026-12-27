import { showText } from './refs.js'
import type { HandInError } from './events.js'
import { extractFirstJsonObject, InvalidAnswer } from './review.js'
import { judgedParts, partGuidsNamed } from './retro.js'
import { comparable, sentencesOf, sentencesTouched } from './sentences.js'
import { canonicalJson, withLabelsByGuid } from './updates.js'
import type { WorkflowDocument } from './workflow.js'

const MAX_ANSWER_IN_ERROR = 300

/** Drillmaster's review of a hand-in as it answered it (round 39, D6), before the code checks its errors. */
export interface StageReview {
  errors: { at: string; quote: string; why: string; fix: string }[]
  warnings: { at: string; why: string }[]
  review: string
}

export function readStageReviewAnswer(answer: unknown): StageReview {
  const reviewAnswer = (typeof answer === 'string' ? extractFirstJsonObject(answer) : answer) as { errors?: unknown; warnings?: unknown; review?: unknown } | undefined
  const unreadable = (what: string) => new InvalidAnswer(`${what}: ${JSON.stringify(answer).slice(0, MAX_ANSWER_IN_ERROR)}`)
  if (!reviewAnswer || typeof reviewAnswer.review !== 'string') throw unreadable("Drillmaster's review has no review")
  const listOf = (name: 'errors' | 'warnings') => {
    const list = reviewAnswer[name] ?? []
    if (!Array.isArray(list)) throw unreadable(`Drillmaster's review has ${name} that are no list`)
    return list.map((entry: unknown) => (entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : { why: entry }))
  }
  const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
  return {
    errors: listOf('errors').map((error) => ({ at: text(error.at), quote: text(error.quote), why: text(error.why), fix: text(error.fix) })),
    warnings: listOf('warnings').flatMap((warning) => (text(warning.why) ? [{ at: text(warning.at), why: text(warning.why) }] : [])),
    review: reviewAnswer.review.trim() || 'Nothing to add.',
  }
}

/** The steps and rules the staged changes add, or change in more than their notes and kept sentences (round 39, Q7, D8). */
export function partsToJudge(before: WorkflowDocument, after: WorkflowDocument) {
  // By GUID: a rule or a label that got another name changes no step that refers to it.
  const written = (workflow: WorkflowDocument) =>
    new Map(
      judgedParts(workflow).map(({ part, kind }) => {
        const { notes: _notes, kept: _kept, ...judged } = part
        const { n: _n, ...rest } = judged as typeof judged & { n?: number }
        return [part.guid, canonicalJson(kind === 'step' ? withLabelsByGuid(workflow, rest as { if?: string }) : rest)] as const
      }),
    )
  const [was, is] = [written(before), written(after)]
  return judgedParts(after).filter(({ part }) => was.get(part.guid) !== is.get(part.guid))
}

/** The errors of a review that count, and its warnings (round 39, D8). `after` has the sentences Owner keeps. */
export function checkReview(before: WorkflowDocument, after: WorkflowDocument, review: StageReview): { errors: HandInError[]; warnings: string[] } {
  // The stored text is split, and then shown: a name in a reference can have a full stop of its own.
  const parts = judgedParts(after).map((candidate) => {
    const stored = sentencesOf(candidate.text)
    return { ...candidate, stored, shown: stored.map((sentence) => showText(after, sentence)) }
  })
  const judged = new Set(partsToJudge(before, after).map(({ part }) => part.guid))
  const errors: HandInError[] = []
  const warnings = review.warnings.map(({ at, why }) => (at ? `${at}: ${why}` : why))
  for (const { at, quote, why, fix } of review.errors) {
    const named = partGuidsNamed(after, at)
    const found = parts
      .filter(({ part }) => named.includes(part.guid))
      .map((candidate) => ({ ...candidate, touched: sentencesTouched(candidate.shown, quote) }))
      .find(({ touched }) => touched.length)
    if (!found) {
      warnings.push(`Could not place an error${at ? ` at ${at}` : ''}${quote ? `, on "${quote}"` : ''}: ${why || 'no reason given'}`)
      continue
    }
    if (!judged.has(found.part.guid)) continue
    const sentences = found.touched.map((index) => found.stored[index]!)
    const kept = new Set((found.part.kept ?? []).map(comparable))
    if (sentences.every((sentence) => kept.has(comparable(sentence)))) continue
    if (errors.some((error) => error.part_guid === found.part.guid && error.sentences.join('\n') === sentences.join('\n'))) continue
    errors.push({ n: errors.length + 1, part_guid: found.part.guid, kind: found.kind, at: found.ref, sentences, text: found.touched.map((index) => found.shown[index]!).join(' '), why, fix })
  }
  return { errors, warnings }
}

/** The review as Owner and Agent read it: its warnings first (round 39, D10). */
export const reviewText = (warnings: readonly string[], review: string) => (warnings.length ? ['Warnings:', ...warnings.map((warning) => `- ${warning}`), '', review].join('\n') : review)
