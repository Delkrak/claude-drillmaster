import * as stylex from '@stylexjs/stylex'
import { useEffect, useRef, useState } from 'react'
import { colors, font, shape, space } from '../styles/tokens.stylex'
import { highlightNode } from './HighlightText'
import { useRefLinks, type RefPreview, type RefResolver } from './refs'
import { parseRef } from './refText'
import { renderInlineMarkdown, renderMarkdown, type MarkdownRenderProps } from './markdownParse'

export { firstSentencePlain } from './markdownParse'

const styles = stylex.create({
  root: {
    display: 'grid',
    rowGap: space.sm,
    fontFamily: font.sans,
    fontSize: '14px',
    fontWeight: font.weightMedium,
    lineHeight: 1.55,
    color: colors.line,
    maxWidth: '65ch',
  },
  fullWidth: {
    maxWidth: '100%',
  },
  dim: {
    color: colors.dim,
  },
  struck: {
    textDecoration: 'line-through',
  },
  paragraph: {
    margin: 0,
  },
  heading: {
    margin: 0,
    paddingTop: space.xs,
    color: colors.dim,
    fontSize: '11.5px',
    fontWeight: font.weightHeavy,
    letterSpacing: '0.08em',
    textTransform: 'uppercase',
    lineHeight: 1.35,
  },
  list: {
    margin: 0,
    paddingLeft: '20px',
    display: 'grid',
    rowGap: space.xs,
  },
  listItem: {
    margin: 0,
  },
  code: {
    fontFamily: font.mono,
    fontSize: '13px',
    backgroundColor: colors.codeGround,
    borderRadius: '4px',
    paddingInline: '4px',
    paddingBlock: '1px',
  },
  pre: {
    margin: 0,
    paddingBlock: space.sm,
    paddingInline: space.md,
    borderRadius: shape.radiusSm,
    backgroundColor: colors.surface,
    borderWidth: shape.borderWidth,
    borderStyle: 'solid',
    borderColor: colors.panelRule,
    overflowX: 'auto',
  },
  preCode: {
    fontFamily: font.mono,
    fontSize: '13px',
    lineHeight: 1.45,
    color: colors.line,
  },
  strong: {
    fontWeight: font.weightHeavy,
  },
  em: {
    fontStyle: 'italic',
  },
  link: {
    color: colors.line,
    textDecoration: 'underline',
    textUnderlineOffset: '2px',
  },
  refLink: {
    display: 'inline',
    color: { default: colors.line, ':hover': colors.accent },
    backgroundColor: { default: colors.surfaceBand, ':hover': colors.accentSoft },
    borderWidth: 0,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: { default: colors.rule, ':hover': colors.accent },
    borderRadius: '3px',
    paddingInline: '5px',
    paddingBlock: '1px',
    textDecoration: 'none',
    fontWeight: font.weightBold,
    fontSize: '0.93em',
    cursor: 'pointer',
    outline: { default: 'none', ':focus-visible': `2px solid ${colors.accent}` },
    outlineOffset: '1px',
  },
  refKindSubtle: {
    color: colors.dim,
    fontWeight: font.weightMedium,
  },
  refSectionSym: {
    color: colors.dim,
    fontWeight: font.weightBold,
    marginRight: '2px',
  },
  refUnresolved: {
    display: 'inline',
    color: colors.dim,
    backgroundColor: colors.ground,
    borderWidth: shape.borderWidth,
    borderStyle: 'dashed',
    borderColor: colors.panelRule,
    borderRadius: '4px',
    paddingInline: '5px',
    paddingBlock: '1px',
    fontSize: '0.94em',
  },
  popover: {
    position: 'fixed',
    zIndex: 40,
    width: 'min(420px, calc(100vw - 24px))',
    pointerEvents: 'none',
    backgroundColor: colors.surface,
    borderWidth: shape.borderWidth,
    borderStyle: 'solid',
    borderColor: colors.panelRule,
    borderRadius: shape.radiusLg,
    boxShadow: '0 12px 32px rgba(23, 26, 24, 0.16)',
    paddingBlock: '10px',
    paddingInline: '14px',
    fontFamily: font.sans,
    color: colors.line,
    display: 'grid',
    rowGap: '6px',
    textAlign: 'start',
  },
  popHead: {
    display: 'flex',
    alignItems: 'baseline',
    gap: space.sm,
    flexWrap: 'wrap',
  },
  popEyebrow: {
    fontSize: '10.5px',
    fontWeight: font.weightHeavy,
    letterSpacing: '0.07em',
    textTransform: 'uppercase',
    color: colors.dim,
  },
  popTitle: {
    fontSize: font.sizeSm,
    fontWeight: font.weightHeavy,
    color: colors.line,
  },
  popBody: {
    margin: 0,
    fontSize: '13.5px',
    fontWeight: font.weightMedium,
    lineHeight: 1.5,
    color: colors.line,
  },
  popVerifiedWrap: {
    display: 'grid',
    rowGap: '2px',
    marginTop: '4px',
    paddingTop: '8px',
    borderTopWidth: shape.borderWidth,
    borderTopStyle: 'solid',
    borderTopColor: colors.rule,
  },
  popVerifiedLabel: {
    fontSize: '11px',
    fontWeight: font.weightHeavy,
    letterSpacing: '0.08em',
    textTransform: 'uppercase',
    color: colors.dim,
  },
  popVerified: {
    margin: 0,
    fontSize: '13.5px',
    fontWeight: font.weightMedium,
    lineHeight: 1.5,
    color: colors.line,
  },
  popRules: {
    margin: 0,
    padding: 0,
    listStyle: 'none',
    display: 'grid',
    rowGap: '8px',
  },
  popRuleItem: {
    display: 'grid',
    rowGap: '2px',
    paddingTop: '6px',
    borderTopWidth: shape.borderWidth,
    borderTopStyle: 'solid',
    borderTopColor: colors.rule,
  },
  popRuleItemFirst: {
    paddingTop: 0,
    borderTopWidth: 0,
  },
  popRuleName: {
    fontSize: font.sizeXs,
    fontWeight: font.weightHeavy,
    color: colors.dim,
  },
  firstSentence: {
    fontWeight: font.weightBold,
  },
})

function RefHoverCard({ preview, rect }: { preview: RefPreview; rect: DOMRect }) {
  const cardWidth = Math.min(420, window.innerWidth - 24)
  const left = Math.max(12, Math.min(rect.left, window.innerWidth - cardWidth - 12))
  const showAbove = rect.bottom + 220 > window.innerHeight && rect.top > 180
  const style = showAbove
    ? { left, bottom: Math.max(12, window.innerHeight - rect.top + 8) }
    : { left, top: Math.min(rect.bottom + 8, window.innerHeight - 60) }

  const titleLabel =
    preview.kind === 'rule' && preview.sectionNumber !== undefined
      ? `§${preview.sectionNumber} ${preview.title}`
      : preview.title

  return (
    <div role="tooltip" data-testid="ref-preview" style={style} {...stylex.props(styles.popover)}>
      <div {...stylex.props(styles.popHead)}>
        <span {...stylex.props(styles.popEyebrow)}>{preview.eyebrow}</span>
        <span {...stylex.props(styles.popTitle)}>{titleLabel}</span>
      </div>
      {preview.body && <p {...stylex.props(styles.popBody)}>{preview.body}</p>}
      {preview.verifiedBy && (
        <div {...stylex.props(styles.popVerifiedWrap)}>
          <span {...stylex.props(styles.popVerifiedLabel)}>Verified by</span>
          <p {...stylex.props(styles.popVerified)}>{preview.verifiedBy}</p>
        </div>
      )}
      {preview.rules && preview.rules.length > 0 && (
        <ul {...stylex.props(styles.popRules)}>
          {preview.rules.slice(0, 6).map((r, idx) => (
            <li key={r.name + idx} {...stylex.props(styles.popRuleItem, idx === 0 && styles.popRuleItemFirst)}>
              <span {...stylex.props(styles.popRuleName)}>
                §{r.sectionNumber} {r.name}
              </span>
              <p {...stylex.props(styles.popBody)}>{r.rule}</p>
              {r.verifiedBy && <p {...stylex.props(styles.popVerified)}>Verified by: {r.verifiedBy}</p>}
            </li>
          ))}
          {preview.rules.length > 6 && (
            <li {...stylex.props(styles.popVerified)}>+{preview.rules.length - 6} more rules — click to view policy</li>
          )}
        </ul>
      )}
    </div>
  )
}

function formatRefContent(refText: string, preview?: RefPreview) {
  const parsed = parseRef(refText)
  if (!parsed) return { kind: undefined, content: refText }
  const { kind, parts } = parsed
  if (kind === 'rule' && parts.length >= 2) {
    const [policy, ...ruleParts] = parts
    const ruleLabel = ruleParts.join(' ')
    return {
      kind,
      content: preview?.sectionNumber ? (
        <>
          <span {...stylex.props(styles.refSectionSym)}>§{preview.sectionNumber}</span>{' '}
          <span>{ruleLabel}</span>
        </>
      ) : (
        <>
          <span>{policy}</span>{' '}
          <span {...stylex.props(styles.refSectionSym)}>§</span>{' '}
          <span>{ruleLabel}</span>
        </>
      ),
    }
  }
  if (kind === 'step' && parts.length >= 2) {
    const [stage, ...stepParts] = parts
    return {
      kind,
      content: (
        <>
          <span {...stylex.props(styles.refKindSubtle)}>step{preview?.stepNumber ? ` ${preview.stepNumber}` : ''}</span>{' '}
          {preview?.stepNumber ? (
            stepParts.join(' ')
          ) : (
            <>
              {stage} <span {...stylex.props(styles.refKindSubtle)}>›</span> {stepParts.join(' ')}
            </>
          )}
        </>
      ),
    }
  }
  if (kind === 'stage') {
    return {
      kind,
      content: (
        <>
          <span {...stylex.props(styles.refKindSubtle)}>stage{preview?.stageNumber !== undefined ? ` ${preview.stageNumber}` : ''}</span> {parts.join(' ')}
        </>
      ),
    }
  }
  if (kind === 'policy') {
    return {
      kind,
      content: (
        <>
          <span {...stylex.props(styles.refKindSubtle)}>policy{preview?.policyNumber !== undefined ? ` ${preview.policyNumber}` : ''}</span> {parts.join(' ')}
        </>
      ),
    }
  }
  return {
    kind,
    content: (
      <>
        <span {...stylex.props(styles.refKindSubtle)}>{kind}</span> {parts.join(' ')}
      </>
    ),
  }
}

export function InlineRef({ refText, resolver }: { refText: string; resolver: RefResolver }) {
  const anchorRef = useRef<HTMLAnchorElement | null>(null)
  const [rect, setRect] = useState<DOMRect | null>(null)
  const to = resolver.href(refText)
  const preview = resolver.preview(refText)
  const { kind, content } = formatRefContent(refText, preview)

  useEffect(() => {
    if (!rect) return
    const hide = () => setRect(null)
    window.addEventListener('scroll', hide, { passive: true })
    return () => window.removeEventListener('scroll', hide)
  }, [rect])

  const open = () => {
    if (!preview || !anchorRef.current) return
    setRect(anchorRef.current.getBoundingClientRect())
  }
  const close = () => setRect(null)

  if (!to) {
    return (
      <span data-ref-kind={kind} {...stylex.props(styles.refUnresolved)}>
        {content}
      </span>
    )
  }

  return (
    <>
      <a
        ref={anchorRef}
        href={to}
        data-testid="ref-link"
        data-ref-kind={kind}
        onMouseEnter={open}
        onMouseLeave={close}
        onFocus={open}
        onBlur={close}
        {...stylex.props(styles.refLink)}
      >
        {content}
      </a>
      {rect && preview && <RefHoverCard preview={preview} rect={rect} />}
    </>
  )
}

/** Renders process instructions and compliance rules as safe markdown blocks (no raw HTML). */
export function Markdown({
  text,
  emphasizeFirstSentence = false,
  dim = false,
  struck = false,
  fullWidth = false,
  highlight,
}: {
  text: string
  emphasizeFirstSentence?: boolean
  dim?: boolean
  struck?: boolean
  fullWidth?: boolean
  highlight?: string
}) {
  const resolver = useRefLinks()
  const props: MarkdownRenderProps = {
    refHref: resolver.href,
    renderRef: (ref, key) => <InlineRef key={key} refText={ref} resolver={resolver} />,
    root: stylex.props(styles.root, fullWidth && styles.fullWidth, dim && styles.dim, struck && styles.struck),
    paragraph: stylex.props(styles.paragraph),
    heading: stylex.props(styles.heading),
    list: stylex.props(styles.list),
    listItem: stylex.props(styles.listItem),
    code: stylex.props(styles.code),
    pre: stylex.props(styles.pre),
    preCode: stylex.props(styles.preCode),
    strong: stylex.props(styles.strong),
    em: stylex.props(styles.em),
    link: stylex.props(styles.link),
    firstSentence: stylex.props(styles.firstSentence),
  }
  const rendered = renderMarkdown(text, { emphasizeFirstSentence, props })
  return <>{highlight ? highlightNode(rendered, highlight) : rendered}</>
}

/** Renders inline markdown (`code`, **bold**, *italic*, optional links) inside single-line summaries and headings. */
export function InlineMarkdown({ text, allowLinks = false, highlight }: { text: string; allowLinks?: boolean; highlight?: string }) {
  const resolver = useRefLinks()
  const props: MarkdownRenderProps = {
    refHref: resolver.href,
    renderRef: allowLinks ? (ref, key) => <InlineRef key={key} refText={ref} resolver={resolver} /> : undefined,
    code: stylex.props(styles.code),
    strong: stylex.props(styles.strong),
    em: stylex.props(styles.em),
    link: stylex.props(styles.link),
  }
  const rendered = renderInlineMarkdown(text, { props, allowLinks })
  return <>{highlight ? highlightNode(rendered, highlight) : rendered}</>
}
