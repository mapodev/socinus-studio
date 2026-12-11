/**
 * Wiki links in the note editor (V040 §1): `[[` opens an autocomplete of notes, studies, sermons,
 * own books and Bible passages; the chosen target becomes an inline `wikiLink` node that stores a
 * stable reference only (document uid, book code, canon range, or a title that may not exist yet).
 * Typing a whole `[[…]]` turns it into a link too. Rust (`user::links`) indexes the nodes for
 * "Linked from" and "In your notes"; inserting or removing one is an ordinary, undoable edit.
 */
import { Extension, InputRule, Node, mergeAttributes } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import { formatReference, parseQuery, type DisplayLang } from '../../core/bibleref';

export type WikiTarget = 'doc' | 'book' | 'ref' | 'title';

export interface WikiAttrs {
  target: WikiTarget;
  /** Document uid, book code, or the title (`title`); empty for `ref`. */
  key: string;
  /** Canon range of `ref` (0 otherwise). */
  from: number;
  to: number;
  label: string;
}

export const WIKI_LINK = 'wikiLink';
/** Longest query the autocomplete looks at (and longest typed `[[…]]`). */
export const MAX_WIKI_QUERY = 100;

/** The open `[[query` right before the cursor in a text block's text, if any. */
export function findWikiQuery(textBefore: string): { query: string; start: number } | null {
  const start = textBefore.lastIndexOf('[[');
  if (start < 0) return null;
  const query = textBefore.slice(start + 2);
  if (query.length > MAX_WIKI_QUERY || /[\]\n￼]/.test(query) || query.includes('[')) return null;
  return { query, start };
}

/** A Bible passage in German, English or Polish form ("Joh 1,1", "John 1:1"), else null. */
export function parsePassageQuery(text: string, lang: DisplayLang): { from: number; to: number } | null {
  const t = text.trim();
  if (!/\d/.test(t)) return null;
  for (const l of [lang, 'de', 'en'] as const) {
    const r = parseQuery(t, l);
    if (r) return { from: r.canonFrom, to: r.canonTo };
  }
  return null;
}

/** The link a typed `[[text]]` or `[[target|label]]` stands for: a passage, else a title. */
export function wikiFromText(text: string, lang: DisplayLang): WikiAttrs | null {
  const [rawTarget, rawLabel] = text.split('|');
  const target = (rawTarget ?? '').trim();
  if (!target) return null;
  const label = (rawLabel ?? '').trim() || target;
  const p = parsePassageQuery(target, lang);
  if (p) return { target: 'ref', key: '', from: p.from, to: p.to, label: rawLabel?.trim() ? label : formatReference(p.from, p.to, lang, 'short') };
  return { target: 'title', key: target, from: 0, to: 0, label };
}

export const WikiLink = Node.create<{ lang: () => DisplayLang }>({
  name: WIKI_LINK,
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addOptions() {
    return { lang: () => 'de' as DisplayLang };
  },
  addAttributes() {
    return {
      target: { default: 'title', parseHTML: (el) => el.getAttribute('data-wiki-target') ?? 'title', renderHTML: (a) => ({ 'data-wiki-target': a.target as string }) },
      key: { default: '', parseHTML: (el) => el.getAttribute('data-wiki-key') ?? '', renderHTML: (a) => ({ 'data-wiki-key': a.key as string }) },
      from: { default: 0, parseHTML: (el) => Number(el.getAttribute('data-wiki-from') ?? 0), renderHTML: (a) => (a.from ? { 'data-wiki-from': String(a.from) } : {}) },
      to: { default: 0, parseHTML: (el) => Number(el.getAttribute('data-wiki-to') ?? 0), renderHTML: (a) => (a.to ? { 'data-wiki-to': String(a.to) } : {}) },
      label: { default: '', parseHTML: (el) => el.textContent ?? '', rendered: false },
    };
  },
  parseHTML() {
    return [{ tag: 'a[data-wiki-target]' }];
  },
  renderHTML({ node, HTMLAttributes }) {
    return ['a', mergeAttributes(HTMLAttributes, { class: `wiki-link wiki-${node.attrs.target as string}`, role: 'link' }), (node.attrs.label as string) || '…'];
  },
  renderText({ node }) {
    return `[[${node.attrs.label as string}]]`;
  },
  addInputRules() {
    const lang = this.options.lang;
    return [
      new InputRule({
        find: /\[\[([^[\]\n]{1,100})\]\]$/,
        handler: ({ state, range, match }) => {
          const attrs = wikiFromText(match[1] ?? '', lang());
          if (!attrs) return null;
          state.tr.replaceWith(range.from, range.to, this.type.create(attrs));
        },
      }),
    ];
  },
});

/** What the autocomplete shows: the query and the document range it replaces. */
export interface WikiQueryState {
  query: string;
  from: number;
  to: number;
  rect: { left: number; right: number; top: number; bottom: number };
}

export interface WikiSuggestOptions {
  /** The open query changed (`null`: none). */
  onChange: (state: WikiQueryState | null) => void;
  /** Keys while a query is open; `true` = handled (arrows, Enter, Tab, Escape). */
  onKey: (event: KeyboardEvent) => boolean;
}

function queryAt(view: EditorView): WikiQueryState | null {
  const { selection } = view.state;
  if (!selection.empty || !view.hasFocus()) return null;
  const $from = selection.$from;
  if (!$from.parent.isTextblock) return null;
  const before = $from.parent.textBetween(0, $from.parentOffset, undefined, '￼');
  const found = findWikiQuery(before);
  if (!found) return null;
  const c = view.coordsAtPos($from.pos);
  return { query: found.query, from: $from.pos - found.query.length - 2, to: $from.pos, rect: { left: c.left, right: c.right, top: c.top, bottom: c.bottom } };
}

/** Watches the text before the cursor for `[[` and hands keys to the open autocomplete. */
export const WikiSuggest = Extension.create<WikiSuggestOptions>({
  name: 'wikiSuggest',
  addOptions() {
    return { onChange: () => undefined, onKey: () => false };
  },
  addProseMirrorPlugins() {
    const opts = this.options;
    let open = false;
    let last = '';
    const report = (view: EditorView) => {
      const s = queryAt(view);
      open = s !== null;
      const key = s ? `${s.query}\u0000${s.from}` : '';
      if (key === last) return;
      last = key;
      opts.onChange(s);
    };
    return [
      new Plugin({
        key: new PluginKey('wikiSuggest'),
        view: () => ({
          update: (view) => report(view),
          destroy: () => opts.onChange(null),
        }),
        props: {
          handleKeyDown: (_view, event) => open && opts.onKey(event),
          handleDOMEvents: {
            blur: () => {
              open = false;
              last = '';
              opts.onChange(null);
              return false;
            },
          },
        },
      }),
    ];
  },
});
