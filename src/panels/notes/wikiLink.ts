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
import type { DisplayLang } from '../../core/bibleref';
import { findWikiQuery, WIKI_LINK, wikiFromText } from './wikiShared';

export { findWikiQuery, MAX_WIKI_QUERY, parsePassageQuery, WIKI_LINK, wikiFromText, type WikiAttrs, type WikiTarget } from './wikiShared';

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
