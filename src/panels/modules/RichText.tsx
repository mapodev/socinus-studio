/**
 * Renders a module body (rich-text JSON from `src-tauri/src/modules/rich.rs`) as React elements —
 * never as HTML. Links: Bible ranges and verse references detected in the text move the link group
 * (or open the reader) and show the verse hover card, Strong links open word study, anchors call
 * `onAnchor` (EPUB links).
 */
import { Fragment, useMemo, type ReactElement } from 'react';
import { refAttrs } from '../../app/RefHoverCard';
import type { LinkGroup, Passage } from '../../app/store';
import { useLinks } from '../../app/store';
import { openPanel } from '../../app/workspaceApi';
import { parseRich, type RichBlock, type RichSpan } from '../../ipc/modules';
import { passageOf } from '../work/refs';
import { linkRefs, parseStrongLabel } from './rich';

/** Moves link group `group` (or group A in a new reader) to a canon range. */
export function goToRange(group: LinkGroup | null, from: number, to: number): void {
  const p: Passage = passageOf(from, to);
  const g = group ?? 'A';
  useLinks.getState().setPassage(g, p);
  if (!group) openPanel('reader', { group: g }, { reuse: true });
}

/** Opens word study (and the link group's word) for a Strong label like `G3056`. */
export function goToStrong(group: LinkGroup | null, label: string): void {
  const s = parseStrongLabel(label);
  if (!s) return;
  const g = group ?? 'A';
  useLinks.getState().setWord(g, { testament: s.testament, strong: s.number });
  openPanel('lexicon', { group: g }, { reuse: true });
}

interface Props {
  /** JSON body or parsed blocks. */
  body: string | RichBlock[];
  group: LinkGroup | null;
  /** Language of the text: picks the reference parser (German or English book names). */
  lang: string;
  onAnchor?: (anchor: string) => void;
  /** Detect verse references in plain text (default true). */
  detectRefs?: boolean;
  className?: string;
}

function spanClass(s: RichSpan): string | undefined {
  const c = [s.b && 'b', s.i && 'i', s.u && 'u', s.red && 'red'].filter(Boolean).join(' ');
  return c || undefined;
}

function SpanView({ s, group, lang, onAnchor, detectRefs }: { s: RichSpan; group: LinkGroup | null; lang: string; onAnchor?: (a: string) => void; detectRefs: boolean }) {
  const cls = spanClass(s);
  let inner: ReactElement;
  if (s.r) {
    const [from, to] = s.r;
    inner = (
      <button type="button" className="mr-link ref" onClick={() => goToRange(group, from, to)} {...refAttrs(from, to, group)}>
        {s.t}
      </button>
    );
  } else if (s.g) {
    const g = s.g;
    inner = (
      <button type="button" className="mr-link strong" onClick={() => goToStrong(group, g)} title={g}>
        {s.t}
      </button>
    );
  } else if (s.a && onAnchor) {
    const a = s.a;
    inner = (
      <button type="button" className="mr-link anchor" onClick={() => onAnchor(a)}>
        {s.t}
      </button>
    );
  } else if (detectRefs) {
    inner = (
      <>
        {linkRefs(s.t, lang).map((p, i) =>
          p.ref ? (
            <button key={i} type="button" className="mr-link ref" onClick={() => goToRange(group, p.ref![0], p.ref![1])} {...refAttrs(p.ref![0], p.ref![1], group)}>
              {p.text}
            </button>
          ) : (
            <Fragment key={i}>{p.text}</Fragment>
          ),
        )}
      </>
    );
  } else {
    inner = <>{s.t}</>;
  }
  if (s.sup) return <sup className={cls}>{inner}</sup>;
  return cls ? <span className={cls}>{inner}</span> : inner;
}

export function RichText({ body, group, lang, onAnchor, detectRefs = true, className }: Props) {
  const blocks = useMemo(() => (typeof body === 'string' ? parseRich(body) : body), [body]);
  return (
    <div className={`mr-rich${className ? ` ${className}` : ''}`} lang={lang || undefined}>
      {blocks.map((b, i) => {
        const id = b.ids?.[0];
        const extra = (b.ids ?? []).slice(1).map((x) => <span key={x} id={x} data-anchor={x} />);
        const content = (b.s ?? []).map((s, j) => <SpanView key={j} s={s} group={group} lang={lang} onAnchor={onAnchor} detectRefs={detectRefs} />);
        const anchorProps = id ? { 'data-anchor': id } : {};
        switch (b.k) {
          case 'h1':
            return (
              <h2 key={i} className="mr-h1" {...anchorProps}>
                {extra}
                {content}
              </h2>
            );
          case 'h2':
            return (
              <h3 key={i} className="mr-h2" {...anchorProps}>
                {extra}
                {content}
              </h3>
            );
          case 'h3':
            return (
              <h4 key={i} className="mr-h3" {...anchorProps}>
                {extra}
                {content}
              </h4>
            );
          case 'li':
            return (
              <div key={i} className="mr-li" {...anchorProps}>
                {extra}
                {content}
              </div>
            );
          case 'q':
            return (
              <blockquote key={i} className="mr-q" {...anchorProps}>
                {extra}
                {content}
              </blockquote>
            );
          case 'hr':
            return <hr key={i} className="mr-hr" />;
          default:
            return (
              <p key={i} className="mr-p" {...anchorProps}>
                {extra}
                {content}
              </p>
            );
        }
      })}
    </div>
  );
}
