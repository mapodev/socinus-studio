/**
 * Befehlspalette (⌘/Strg+K): Stelle („Joh 3,16“), Strong („G26“, „H430“), Panels öffnen.
 * Weitere Quellen (Werke, Notizen, Suche) registrieren sich über `registerPaletteSource`.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { parseQuery, formatReference, canonId } from '../core/bibleref';
import { useLinks, useSettings } from './store';
import { useT, translate } from './i18n';
import { openPanel } from './workspaceApi';
import { PANELS } from '../panels/registry';

export interface PaletteItem {
  id: string;
  label: string;
  hint?: string;
  run: () => void;
}

export type PaletteSource = (query: string) => PaletteItem[] | Promise<PaletteItem[]>;
const sources: PaletteSource[] = [];
export function registerPaletteSource(src: PaletteSource): void {
  sources.push(src);
}

function builtinItems(query: string): PaletteItem[] {
  const lang = useSettings.getState().uiLang;
  const items: PaletteItem[] = [];
  const q = query.trim();
  if (!q) return PANELS.map((p) => ({ id: `open-${p.id}`, label: translate(lang, p.titleKey), hint: translate(lang, 'palette.open'), run: () => openPanel(p.id) }));
  const ref = parseQuery(q, lang === 'en' ? 'en' : 'de', { allowTrailingText: false });
  if (ref) {
    const from = canonId({ book: ref.book, chapter: ref.chapter, verse: ref.verseFrom ?? 1 });
    const label = formatReference(from, undefined, lang === 'en' ? 'en' : 'de', 'long').replace(/,1$/, ref.verseFrom ? ',1' : '');
    items.push({
      id: 'ref',
      label: ref.verseFrom ? label : `${label.replace(/[,:]\d+$/, '')}`,
      hint: translate(lang, 'palette.go'),
      run: () => {
        useLinks.getState().setPassage('A', { book: ref.book, chapter: ref.chapter, verse: ref.verseFrom });
        openPanel('reader', {}, { reuse: true });
      },
    });
  }
  const strong = /^([GHgh])\s?(\d{1,5})$/.exec(q);
  if (strong) {
    const testament = strong[1]!.toUpperCase() === 'H' ? 'OT' : 'NT';
    const number = Number(strong[2]);
    items.push({
      id: 'strong',
      label: `${strong[1]!.toUpperCase()}${number}`,
      hint: translate(lang, 'panel.lexicon'),
      run: () => {
        useLinks.getState().setWord('A', { testament, strong: number });
        openPanel('lexicon', {}, { reuse: true });
      },
    });
  }
  const lower = q.toLowerCase();
  for (const p of PANELS) {
    const title = translate(lang, p.titleKey);
    if (title.toLowerCase().includes(lower)) items.push({ id: `open-${p.id}`, label: title, hint: translate(lang, 'palette.open'), run: () => openPanel(p.id) });
  }
  return items;
}

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT();
  const [query, setQuery] = useState('');
  const [extra, setExtra] = useState<PaletteItem[]>([]);
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setIndex(0);
      setTimeout(() => input.current?.focus(), 0);
    }
  }, [open]);

  useEffect(() => {
    let alive = true;
    Promise.all(sources.map((s) => Promise.resolve(s(query)).catch(() => [])))
      .then((lists) => alive && setExtra(lists.flat()))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [query]);

  const items = useMemo(() => [...builtinItems(query), ...extra].slice(0, 30), [query, extra]);
  if (!open) return null;

  const run = (item: PaletteItem | undefined) => {
    if (!item) return;
    onClose();
    item.run();
  };

  return (
    <div className="palette-backdrop" onMouseDown={onClose}>
      <div className="palette" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <input
          ref={input}
          value={query}
          placeholder={t('app.search')}
          onChange={(e) => {
            setQuery(e.target.value);
            setIndex(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') onClose();
            else if (e.key === 'ArrowDown') { e.preventDefault(); setIndex((i) => Math.min(items.length - 1, i + 1)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setIndex((i) => Math.max(0, i - 1)); }
            else if (e.key === 'Enter') run(items[index]);
          }}
        />
        <ul>
          {items.length === 0 && <li className="muted">{t('palette.none')}</li>}
          {items.map((it, i) => (
            <li key={it.id + i} className={i === index ? 'active' : ''} onMouseEnter={() => setIndex(i)} onClick={() => run(it)}>
              <span>{it.label}</span>
              {it.hint && <span className="hint">{it.hint}</span>}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
