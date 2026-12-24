/**
 * Typesetting of a work section: block types, inline marks, footnotes and marginal notes in the margin
 * column; the user's block highlights (stored as anchors only) with a gutter button to mark a block
 * and click-to-remove on a marked one.
 */
import { Fragment, memo, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { Highlighter, Waves } from 'lucide-react';
import type { GlossaryEntry, Mark, RefSpan, WorkBlock, WorkFootnote, WorkSection } from '../../ipc/api';
import { markClass, type VerseMark } from '../reader/marks';
import { buildRuns, countFootnotes } from './inline';
import { refAttrs } from '../../app/RefHoverCard';

export interface InlineHandlers {
  onRef: (ref: RefSpan, el: HTMLElement) => void;
  onFootnote: (note: WorkFootnote, number: number, el: HTMLElement) => void;
  onGlossary: (entry: GlossaryEntry, el: HTMLElement) => void;
}

interface InlineProps {
  text: string;
  marks: Mark[];
  refs: RefSpan[];
  firstFootnote?: number;
  /** Footnotes of the block by `ordinal`. */
  notes?: Map<number, WorkFootnote>;
  glossary?: Map<string, GlossaryEntry>;
  handlers: InlineHandlers;
}

const activate = (fn: (el: HTMLElement) => void) => ({
  onClick: (e: MouseEvent<HTMLElement>) => {
    e.stopPropagation();
    fn(e.currentTarget);
  },
  onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fn(e.currentTarget);
    }
  },
  role: 'button' as const,
  tabIndex: 0,
});

const COVER_REST = 'image\n';

export function InlineText({ text, marks, refs, firstFootnote = 1, notes, glossary, handlers }: InlineProps) {
  const runs = buildRuns(text, marks, refs, firstFootnote);
  return (
    <>
      {runs.map((run, i) => {
        if (run.kind === 'footnote') {
          const note = notes?.get(run.ordinal);
          return (
            <sup key={i} className="fn-mark" {...(note ? activate((el) => handlers.onFootnote(note, run.number, el)) : {})}>
              {run.number}
            </sup>
          );
        }
        const cls = [
          run.italic && 'it',
          run.bold && 'b',
          run.smallCaps && 'sc',
          run.hebrew && 'he',
          run.href && 'lnk',
        ]
          .filter(Boolean)
          .join(' ');
        // What the book sources leave of a cover picture (the lists of other volumes): hidden, but
        // kept in the DOM, so that text positions stay right.
        if (run.start === 0 && run.text === COVER_REST) return <span key={i} hidden>{run.text}</span>;
        let node: ReactNode = cls ? <span className={cls}>{run.text}</span> : <Fragment>{run.text}</Fragment>;
        const entry = run.glossaryKey ? glossary?.get(run.glossaryKey) : undefined;
        if (entry) {
          node = (
            <span className="gloss" {...activate((el) => handlers.onGlossary(entry, el))}>
              {node}
            </span>
          );
        }
        if (run.ref) {
          const ref = run.ref;
          node = (
            <span className="bref" {...refAttrs(ref.canonFrom, ref.canonTo)} {...activate((el) => handlers.onRef(ref, el))}>
              {node}
            </span>
          );
        }
        return <Fragment key={i}>{node}</Fragment>;
      })}
    </>
  );
}

function blockTag(b: WorkBlock): string {
  switch (b.kind) {
    case 'h':
      return `wb wb-h l${Math.min(4, Math.max(1, b.level ?? 2))}`;
    default:
      return `wb wb-${b.kind}`;
  }
}

interface Row {
  block: WorkBlock;
  randnotes: WorkBlock[];
}

/** Marginal notes belong to the following block (shown beside its start). */
function rowsOf(blocks: readonly WorkBlock[]): Row[] {
  const rows: Row[] = [];
  let pending: WorkBlock[] = [];
  for (const b of blocks) {
    if (b.kind === 'randnote') {
      pending.push(b);
      continue;
    }
    rows.push({ block: b, randnotes: pending });
    pending = [];
  }
  const last = rows.at(-1);
  if (pending.length && last) last.randnotes.push(...pending);
  else if (pending.length) for (const b of pending) rows.push({ block: { ...b, kind: 'p' }, randnotes: [] });
  return rows;
}

export const SectionView = memo(function SectionView({
  section,
  idPrefix,
  targetBlock,
  handlers,
  marks,
  onMarkMenu,
  onMarkRemove,
  markLabel = '',
  onEchoes,
  echoesLabel = '',
}: {
  section: WorkSection;
  idPrefix: string;
  targetBlock: number | null;
  handlers: InlineHandlers;
  /** User highlights by block id. */
  marks?: ReadonlyMap<number, VerseMark>;
  /** Gutter button: choose a colour for the block. */
  onMarkMenu?: (block: WorkBlock, el: HTMLElement) => void;
  /** Plain click on a highlighted block: remove its newest mark. */
  onMarkRemove?: (mark: VerseMark) => void;
  markLabel?: string;
  /** Gutter button: echoes of the block in other works (FEATURES B21b). */
  onEchoes?: (block: WorkBlock) => void;
  echoesLabel?: string;
}) {
  const notesByBlock = new Map<number, Map<number, WorkFootnote>>();
  for (const f of section.footnotes) {
    let m = notesByBlock.get(f.blockId);
    if (!m) notesByBlock.set(f.blockId, (m = new Map()));
    m.set(f.ordinal, f);
  }
  const glossary = new Map(section.glossary.map((g) => [g.key, g]));
  let footnoteNo = 1;
  const numberOf = new Map<number, number>();
  for (const b of section.blocks) {
    numberOf.set(b.id, footnoteNo);
    footnoteNo += countFootnotes(b.marks);
  }

  return (
    <section className="ws" data-section={section.section.id}>
      {rowsOf(section.blocks).map(({ block, randnotes }) => {
        const notes = notesByBlock.get(block.id);
        const first = numberOf.get(block.id) ?? 1;
        const hasSide = randnotes.length > 0 || (notes?.size ?? 0) > 0;
        const content =
          block.kind === 'hr' ? (
            <hr />
          ) : (
            <InlineText
              text={block.text}
              marks={block.marks}
              refs={block.refs}
              firstFootnote={first}
              notes={notes}
              glossary={glossary}
              handlers={handlers}
            />
          );
        const mark = marks?.get(block.id);
        const markable = onMarkMenu && block.kind !== 'hr' && block.text.length > 0;
        return (
          <div
            key={block.id}
            id={`${idPrefix}-b${block.id}`}
            className={`wb-row${targetBlock === block.id ? ' target' : ''}`}
          >
            <div
              className={`${blockTag(block)}${mark ? ` wk-block ${markClass(mark)}` : ''}`}
              role={block.kind === 'h' ? 'heading' : undefined}
              aria-level={block.kind === 'h' ? (block.level ?? 2) + 1 : undefined}
              onClick={
                mark && onMarkRemove
                  ? (e) => {
                      if ((e.target as HTMLElement).closest('button, [role="button"]') || document.documentElement.classList.contains('ro-no-hl')) return;
                      onMarkRemove(mark);
                    }
                  : undefined
              }
            >
              {markable && (
                <button type="button" className="wb-mark-btn" title={markLabel} aria-label={markLabel} onClick={(e) => onMarkMenu(block, e.currentTarget)}>
                  <Highlighter size={13} />
                </button>
              )}
              {onEchoes && block.kind !== 'hr' && block.kind !== 'h' && block.text.length > 0 && (
                <button type="button" className="wb-echo-btn" title={echoesLabel} aria-label={echoesLabel} onClick={() => onEchoes(block)}>
                  <Waves size={13} />
                </button>
              )}
              {content}
            </div>
            {hasSide && (
              <aside className="wb-side">
                {randnotes.map((r) => (
                  <div key={r.id} className="randnote">
                    <InlineText text={r.text} marks={r.marks} refs={r.refs} glossary={glossary} handlers={handlers} />
                  </div>
                ))}
                {notes &&
                  [...notes.values()].map((n) => (
                    <div key={n.id} className="side-note">
                      <span className="side-no">{first + n.ordinal}</span>
                      <InlineText text={n.text} marks={n.marks} refs={n.refs} glossary={glossary} handlers={handlers} />
                    </div>
                  ))}
              </aside>
            )}
          </div>
        );
      })}
    </section>
  );
});
