/**
 * Command palette (⌘/Ctrl+K), the "one box": passages ("Joh 3,16"), Strong numbers ("G26"),
 * every panel and action, commands with an argument ("share John 3:16", "search: grace") and
 * search hits from registered sources. Fuzzy matching; recently used items first.
 * Sources register through `registerPaletteSource` (API unchanged).
 */
import { useEffect, useRef, useState } from 'react';
import { useT } from './i18n';
import { useUi } from './ui';
import { runPaletteItem, usePaletteItems } from './palette/usePaletteItems';
import type { PaletteItem, PaletteSection } from './palette/sources';

export { registerPaletteSource } from './palette/sources';
export type { PaletteItem, PaletteSource, PaletteSection } from './palette/sources';

/** Shared list of results with keyboard navigation (palette and start page). */
export function PaletteResults({
  items,
  index,
  setIndex,
  onRun,
  showSections,
  className,
}: {
  items: PaletteItem[];
  index: number;
  setIndex: (i: number) => void;
  onRun: (item: PaletteItem) => void;
  showSections: boolean;
  className?: string;
}) {
  const t = useT();
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    list.current?.querySelector('li.active')?.scrollIntoView({ block: 'nearest' });
  }, [index]);
  let lastSection: PaletteSection | 'recent' | undefined;
  return (
    <ul ref={list} className={className} role="listbox">
      {items.length === 0 && <li className="palette-empty muted">{t('palette.none')}</li>}
      {items.map((it, i) => {
        const section: PaletteSection | 'recent' | undefined = showSections ? (it.recent ? 'recent' : it.section) : undefined;
        const header = showSections && section !== lastSection ? section : undefined;
        lastSection = section;
        return (
          <li key={it.id + i} className="palette-row-wrap" role="presentation">
            {header && <div className="palette-section">{t(`palette.section.${header}`)}</div>}
            <div
              role="option"
              aria-selected={i === index}
              className={`palette-row${i === index ? ' active' : ''}`}
              onMouseMove={() => i !== index && setIndex(i)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onRun(it)}
            >
              <span className="palette-label">{it.label}</span>
              {it.hint && <span className="hint">{it.hint}</span>}
              {it.shortcut && <kbd className="palette-kbd">{it.shortcut}</kbd>}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** Keyboard handling shared by the palette and the start-page box. */
export function paletteKeys(
  e: React.KeyboardEvent,
  items: PaletteItem[],
  index: number,
  setIndex: (i: number) => void,
  run: (item: PaletteItem) => void,
): boolean {
  if (e.key === 'ArrowDown' || (e.key === 'n' && e.ctrlKey)) {
    setIndex(Math.min(items.length - 1, index + 1));
  } else if (e.key === 'ArrowUp' || (e.key === 'p' && e.ctrlKey)) {
    setIndex(Math.max(0, index - 1));
  } else if (e.key === 'Enter') {
    const item = items[index];
    if (item) run(item);
  } else return false;
  e.preventDefault();
  return true;
}

export function CommandPalette() {
  const t = useT();
  const open = useUi((s) => s.palette.open);
  const initial = useUi((s) => s.palette.query);
  const close = useUi((s) => s.closePalette);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const items = usePaletteItems(query, open);

  useEffect(() => {
    if (open) {
      setQuery(initial);
      setIndex(0);
      setTimeout(() => {
        input.current?.focus();
        input.current?.select();
      }, 0);
    }
  }, [open, initial]);

  useEffect(() => setIndex(0), [items.length, query]);

  if (!open) return null;

  const run = (item: PaletteItem) => {
    close();
    runPaletteItem(item, query);
  };

  return (
    <div className="palette-backdrop" onMouseDown={close}>
      <div className="palette" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={t('app.search')}>
        <input
          ref={input}
          value={query}
          placeholder={t('app.search')}
          aria-label={t('app.search')}
          spellCheck={false}
          autoCorrect="off"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              close();
            } else paletteKeys(e, items, index, setIndex, run);
          }}
        />
        <PaletteResults items={items} index={index} setIndex={setIndex} onRun={run} showSections={!query.trim()} />
        <div className="palette-foot">
          <span><kbd>↑</kbd><kbd>↓</kbd> {t('palette.foot.move')}</span>
          <span><kbd>↵</kbd> {t('palette.foot.run')}</span>
          <span><kbd>esc</kbd> {t('palette.foot.close')}</span>
          <span className="palette-foot-tip">{t('palette.foot.tip')}</span>
        </div>
      </div>
    </div>
  );
}
