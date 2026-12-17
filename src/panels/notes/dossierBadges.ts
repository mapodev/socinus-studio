/**
 * Dossier badges in the note editor (FEATURES N02): after every passage link (and every `[[…]]`
 * passage link) whose passage has a dispute dossier, a small badge. It is a decoration, never part
 * of the document; it carries the dossier title only (bundled index) and opens the dossier page,
 * which reads the full text through the guard.
 */
import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node as PmNode } from '@tiptap/pm/model';
import { chipDossiers } from '../dossier/docCheckRanges';
import { WIKI_LINK } from './wikiShared';

export interface BadgeSpot {
  /** Document position right after the link. */
  pos: number;
  canonFrom: number;
  canonTo: number;
  dossiers: { id: string; title: string }[];
}

/** Positions after the passage links of `doc` that have dossiers. */
export function badgeSpots(doc: PmNode, lang: string): BadgeSpot[] {
  const out: BadgeSpot[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    let cur: { from: number; to: number; end: number } | null = null;
    const flush = () => {
      if (!cur) return;
      const dossiers = chipDossiers({ canonFrom: cur.from, canonTo: cur.to }, lang).map((d) => ({ id: d.id, title: d.title }));
      if (dossiers.length > 0) out.push({ pos: cur.end, canonFrom: cur.from, canonTo: cur.to, dossiers });
      cur = null;
    };
    node.forEach((child, offset) => {
      const start = pos + 1 + offset;
      const end = start + child.nodeSize;
      if (child.type.name === WIKI_LINK && child.attrs.target === 'ref') {
        flush();
        cur = { from: Number(child.attrs.from), to: Number(child.attrs.to), end };
        flush();
        return;
      }
      const m = child.marks.find((x) => x.type.name === 'passageLink');
      if (m && cur && cur.end === start && cur.from === Number(m.attrs.from) && cur.to === Number(m.attrs.to)) {
        cur.end = end;
        return;
      }
      flush();
      if (m) cur = { from: Number(m.attrs.from), to: Number(m.attrs.to), end };
    });
    flush();
    return false;
  });
  return out;
}

const SVG = 'http://www.w3.org/2000/svg';
const SCALE_PATHS = ['M12 3v18', 'm19 8 3 8a5 5 0 0 1-6 0zV7', 'M3 7h1a17 17 0 0 0 8-2 17 17 0 0 0 8 2h1', 'm5 8 3 8a5 5 0 0 1-6 0zV7', 'M7 21h10'];

function scaleIcon(): SVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
  for (const d of SCALE_PATHS) {
    const p = document.createElementNS(SVG, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  }
  return svg;
}

/** The badge element of one spot (title only). */
export function badgeElement(spot: BadgeSpot, label: (title: string) => string, open: (id: string) => void): HTMLElement {
  const wrap = document.createElement('span');
  wrap.className = 'dossier-badges';
  wrap.contentEditable = 'false';
  for (const d of spot.dossiers) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'dossier-badge';
    b.dataset.dossierId = d.id;
    b.title = label(d.title);
    b.setAttribute('aria-label', label(d.title));
    b.appendChild(scaleIcon());
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      open(d.id);
    });
    wrap.appendChild(b);
  }
  return wrap;
}

export const dossierBadgesKey = new PluginKey<DecorationSet>('dossierBadges');

export interface DossierBadgesOptions {
  /** Interface language of the titles. */
  lang: () => string;
  /** Tooltip of a badge ("Dispute dossier: …"). */
  label: (title: string) => string;
  open: (id: string) => void;
}

function decorations(doc: PmNode, o: DossierBadgesOptions): DecorationSet {
  const lang = o.lang();
  const spots = badgeSpots(doc, lang);
  return DecorationSet.create(
    doc,
    spots.map((s) =>
      Decoration.widget(s.pos, () => badgeElement(s, o.label, o.open), {
        side: -1,
        ignoreSelection: true,
        stopEvent: () => true,
        key: `dossier-${lang}-${s.canonFrom}-${s.canonTo}-${s.dossiers.map((d) => d.id).join(',')}`,
      }),
    ),
  );
}

/** Decorates passage links that have dossiers. Dispatch a transaction with meta `dossierBadgesKey` to redraw (language change). */
export const DossierBadges = Extension.create<DossierBadgesOptions>({
  name: 'dossierBadges',
  addOptions() {
    return { lang: () => 'en', label: (t: string) => t, open: () => undefined };
  },
  addProseMirrorPlugins() {
    const o = this.options;
    return [
      new Plugin<DecorationSet>({
        key: dossierBadgesKey,
        state: {
          init: (_, state) => decorations(state.doc, o),
          apply: (tr, old) => (tr.docChanged || tr.getMeta(dossierBadgesKey) ? decorations(tr.doc, o) : old),
        },
        props: {
          decorations: (state) => dossierBadgesKey.getState(state),
        },
      }),
    ];
  },
});
