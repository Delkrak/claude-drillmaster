import * as stylex from '@stylexjs/stylex'
import { colors, font, shape, space } from '../styles/tokens.stylex'
import { HighlightText } from './HighlightText'
import { Markdown } from './Markdown'
import { TextDiff } from './TextDiff'

/** What a step or a rule holds for those who write the workflow (round 39): its notes, and the sentences Owner keeps. */
export interface ForWriters {
  notes?: string
  kept?: string[]
}

export const sameForWriters = (a: ForWriters, b: ForWriters) => (a.notes ?? '') === (b.notes ?? '') && (a.kept ?? []).join('\0') === (b.kept ?? []).join('\0')

/** Whether the words of a search stand in the notes or the kept sentences. */
export const writersMatch = ({ notes, kept }: ForWriters, needle: string) => [notes ?? '', ...(kept ?? [])].some((text) => text.toLowerCase().includes(needle))

const styles = stylex.create({
  box: { display: 'grid', rowGap: space.sm },
  divided: { borderTopWidth: shape.borderWidth, borderTopStyle: 'solid', borderTopColor: colors.rule, paddingTop: space.md, marginTop: space.md },
  label: { margin: 0, color: colors.dim, fontSize: '11.5px', fontWeight: font.weightHeavy, letterSpacing: '0.08em', textTransform: 'uppercase' },
  kept: { margin: 0, paddingBlock: space.xs, paddingInline: space.sm, borderLeftWidth: '3px', borderLeftStyle: 'solid', borderLeftColor: colors.line, backgroundColor: colors.ground, fontSize: font.sizeSm },
  gone: { opacity: 0.6, textDecorationLine: 'line-through' },
  owner: { fontWeight: font.weightHeavy },
})

/** The notes, and under them what Owner keeps, set apart so that no notes can look like it; nothing when there is neither. */
export function WriterNotes({ part, before = null, divided = false, highlight }: { part: ForWriters; before?: ForWriters | null; divided?: boolean; highlight?: string }) {
  const kept = part.kept ?? []
  const gone = (before?.kept ?? []).filter((sentence) => !kept.includes(sentence))
  const isNew = (sentence: string) => before !== null && !(before.kept ?? []).includes(sentence)
  const notesBefore = before && (before.notes ?? '') !== (part.notes ?? '') ? (before.notes ?? 'none') : null
  const hasNotes = Boolean(part.notes) || notesBefore !== null
  if (!hasNotes && !kept.length && !gone.length) return null
  return (
    <div {...stylex.props(styles.box, divided && styles.divided)}>
      {hasNotes && (
        <div data-testid="writer-notes">
          <p {...stylex.props(styles.label)}>Notes</p>
          {notesBefore !== null ? <TextDiff before={notesBefore} after={part.notes ?? 'none'} testId="notes-diff" highlight={highlight} /> : <Markdown text={part.notes!} highlight={highlight} />}
        </div>
      )}
      {kept.map((sentence) => (
        <p key={sentence} {...stylex.props(styles.kept)} data-testid="owner-keeps">
          <span {...stylex.props(styles.owner)}>Owner keeps{isNew(sentence) ? ' (new)' : ''}: </span>
          "<HighlightText text={sentence} query={highlight} />"
        </p>
      ))}
      {gone.map((sentence) => (
        <p key={sentence} {...stylex.props(styles.kept, styles.gone)} data-testid="owner-kept-before">
          <span {...stylex.props(styles.owner)}>Owner kept: </span>"{sentence}"
        </p>
      ))}
    </div>
  )
}
