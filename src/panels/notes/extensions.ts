/**
 * TipTap extensions of the note editor:
 * - `passageLink` mark: a Bible reference as a link (canon range). `auto` links come from the
 *   autolink plugin and are recomputed while typing; manual links are left alone.
 * - `verseEmbed` node: an embedded passage (anchor). Free editions keep their text in the `text`
 *   attribute; protected ones (RNT 1630, works) keep only the anchor — Rust strips any text on
 *   save — and the node view resolves the text for display.
 * - `dossierEmbed` node: a dispute dossier of a saved rebuttal (ADR 0002): dossier id and language
 *   only; the node view resolves the text through the guard and never writes it back.
 */
import { Extension, Mark, Node, mergeAttributes } from '@tiptap/core';
import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state';
import type { Node as PmNode, MarkType } from '@tiptap/pm/model';
import { ReactNodeViewRenderer } from '@tiptap/react';
import type { Lang } from '../../core/bibleref';
import type { Anchor } from '../../ipc/api';
import { findPassageSpans, sameSpans, type PassageSpan } from './autolink';
import { VerseEmbedView } from './VerseEmbedView';
import { DossierEmbedView } from './DossierEmbedView';
import { DOSSIER_EMBED } from './dossierEmbed';

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    verseEmbed: {
      insertVerseEmbed: (attrs: { anchor: Anchor; text: string | null }) => ReturnType;
    };
  }
}

export const PassageLink = Mark.create({
  name: 'passageLink',
  inclusive: false,
  addAttributes() {
    return {
      from: {
        default: 0,
        parseHTML: (el) => Number(el.getAttribute('data-passage-from')),
        renderHTML: (attrs) => ({ 'data-passage-from': String(attrs.from) }),
      },
      to: {
        default: 0,
        parseHTML: (el) => Number(el.getAttribute('data-passage-to')),
        renderHTML: (attrs) => ({ 'data-passage-to': String(attrs.to) }),
      },
      auto: {
        default: false,
        parseHTML: (el) => el.getAttribute('data-auto') === 'true',
        renderHTML: (attrs) => (attrs.auto ? { 'data-auto': 'true' } : {}),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'a[data-passage-from]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['a', mergeAttributes(HTMLAttributes, { class: 'passage-link' }), 0];
  },
});

/** Text of a text block with one placeholder char per inline leaf, so offsets map to positions. */
function blockText(node: PmNode): string {
  return node.textBetween(0, node.content.size, undefined, '￼');
}

/** Auto links currently in a block, as spans relative to the block start. */
function autoSpans(node: PmNode, type: MarkType): PassageSpan[] {
  const out: PassageSpan[] = [];
  node.forEach((child, offset) => {
    const mark = child.marks.find((m) => m.type === type && m.attrs.auto === true);
    if (!mark) return;
    const last = out[out.length - 1];
    const from = Number(mark.attrs.from);
    const to = Number(mark.attrs.to);
    if (last && last.end === offset && last.canonFrom === from && last.canonTo === to) {
      last.end = offset + child.nodeSize;
    } else {
      out.push({ start: offset, end: offset + child.nodeSize, canonFrom: from, canonTo: to });
    }
  });
  return out;
}

function hasManualLink(node: PmNode, type: MarkType, start: number, end: number): boolean {
  let found = false;
  node.forEach((child, offset) => {
    if (offset < end && offset + child.nodeSize > start && child.marks.some((m) => m.type === type && m.attrs.auto !== true)) found = true;
  });
  return found;
}

/** Keeps automatic passage links in sync with the text of every changed block. */
export const PassageAutolink = Extension.create<{ lang: () => Lang }>({
  name: 'passageAutolink',
  addOptions() {
    return { lang: () => 'de' as Lang };
  },
  addProseMirrorPlugins() {
    const lang = this.options.lang;
    return [
      new Plugin({
        key: new PluginKey('passageAutolink'),
        appendTransaction: (trs, _old, state) => {
          if (!trs.some((t) => t.docChanged)) return null;
          const type = state.schema.marks.passageLink;
          if (!type) return null;
          let tr: Transaction | null = null;
          state.doc.descendants((node, pos) => {
            if (!node.isTextblock) return true;
            if (node.type.name === 'codeBlock') return false;
            const want = findPassageSpans(blockText(node), lang()).filter((s) => !hasManualLink(node, type, s.start, s.end));
            const have = autoSpans(node, type);
            if (sameSpans(want, have)) return false;
            tr ??= state.tr;
            const base = pos + 1;
            for (const s of have) {
              tr.removeMark(base + s.start, base + s.end, type.create({ from: s.canonFrom, to: s.canonTo, auto: true }));
            }
            for (const s of want) {
              tr.addMark(base + s.start, base + s.end, type.create({ from: s.canonFrom, to: s.canonTo, auto: true }));
            }
            return false;
          });
          return tr;
        },
      }),
    ];
  },
});

export const VerseEmbed = Node.create({
  name: 'verseEmbed',
  group: 'block',
  atom: true,
  draggable: true,
  selectable: true,
  addAttributes() {
    return {
      anchor: {
        default: null,
        parseHTML: (el) => {
          try {
            return JSON.parse(el.getAttribute('data-anchor') ?? 'null') as Anchor | null;
          } catch {
            return null;
          }
        },
        renderHTML: (attrs) => ({ 'data-anchor': JSON.stringify(attrs.anchor) }),
      },
      // Free verse text only; never rendered into HTML (clipboard carries just the reference).
      text: { default: null, rendered: false },
    };
  },
  parseHTML() {
    return [{ tag: 'div[data-verse-embed]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-verse-embed': '' })];
  },
  addNodeView() {
    return ReactNodeViewRenderer(VerseEmbedView);
  },
  addCommands() {
    return {
      insertVerseEmbed:
        (attrs) =>
        ({ commands }) =>
          commands.insertContent({ type: this.name, attrs }),
    };
  },
});

export const DossierEmbed = Node.create({
  name: DOSSIER_EMBED,
  group: 'block',
  atom: true,
  draggable: true,
  selectable: true,
  addAttributes() {
    return {
      dossierId: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-dossier-id'),
        renderHTML: (attrs) => ({ 'data-dossier-id': attrs.dossierId as string }),
      },
      lang: {
        default: 'en',
        parseHTML: (el) => el.getAttribute('data-lang') ?? 'en',
        renderHTML: (attrs) => ({ 'data-lang': attrs.lang as string }),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'div[data-dossier-embed]' }];
  },
  // The clipboard gets the reference only, never the resolved text.
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-dossier-embed': '' })];
  },
  addNodeView() {
    return ReactNodeViewRenderer(DossierEmbedView);
  },
});
