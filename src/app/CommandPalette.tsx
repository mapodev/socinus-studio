/**
 * Command palette (⌘/Ctrl+K), the "one box": passages ("Joh 3,16"), Strong numbers ("G26"),
 * every panel and action, commands with an argument ("share John 3:16", "search: grace") and
 * search hits from registered sources. Fuzzy matching; recently used items first.
 * Sources register through `registerPaletteSource` (API unchanged).
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useDialogFocus } from './focusTrap';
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
  id,
}: {
  /** Id of the listbox; options get `<id>-<index>` for `aria-activedescendant` of the input. */
  id?: string;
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
    <ul ref={list} id={id} className={className} role="listbox">
      {items.length === 0 && <li className="palette-empty muted">{t('palette.none')}</li>}
      {items.map((it, i) => {
        const section: PaletteSection | 'recent' | undefined = showSections ? (it.recent ? 'recent' : it.section) : undefined;
        const header = showSections && section !== lastSection ? section : undefined;
        lastSection = section;
        return (
          <li key={it.id + i} className="palette-row-wrap" role="presentation">
            {header && <div className="palette-section">{t(`palette.section.${header}`)}</div>}
            <div
              id={id ? optionId(id, i) : undefined}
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

/** Id of result `i` of the listbox `listId`. */
export const optionId = (listId: string, i: number) => `${listId}-${i}`;

/** Combobox attributes of the input that drives a `PaletteResults` list (screen readers follow the active row). */
export function comboboxProps(listId: string, count: number, index: number) {
  return {
    role: 'combobox',
    'aria-controls': listId,
    'aria-expanded': count > 0,
    'aria-autocomplete': 'list',
    'aria-activedescendant': count > 0 ? optionId(listId, index) : undefined,
  } as const;
}

/**
 * The selected row of a result list (palette and start page). A new query starts at the first row;
 * while the sources publish their results one after another, a row the user picked (keys, mouse)
 * stays selected by its item, so Enter opens what is highlighted. `reset` goes back to the first row.
 */
export function usePaletteIndex(items: readonly PaletteItem[], query: string): { index: number; setIndex: (i: number) => void; reset: () => void } {
  const [sel, setSel] = useState<{ query: string; index: number; id: string | null }>({ query, index: 0, id: null });
  let index = 0;
  if (sel.query === query) {
    const at = sel.id == null ? -1 : items.findIndex((it) => it.id === sel.id);
    index = at >= 0 ? at : Math.min(sel.index, Math.max(0, items.length - 1));
  }
  const latest = useRef({ items, query });
  latest.current = { items, query };
  const setIndex = useCallback((i: number) => {
    const { items: list, query: q } = latest.current;
    setSel({ query: q, index: i, id: list[i]?.id ?? null });
  }, []);
  const reset = useCallback(() => setSel({ query: latest.current.query, index: 0, id: null }), []);
  return { index, setIndex, reset };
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
  const input = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const listId = useId();
  const items = usePaletteItems(query, open);
  const { index, setIndex, reset } = usePaletteIndex(items, query);
  // Focus goes to the input (below); Tab stays in the dialog, Esc closes, focus returns afterwards.
  useDialogFocus(dialog, open, { onClose: close, modal: true, autoFocus: false });

  useEffect(() => {
    if (open) {
      setQuery(initial);
      reset();
      setTimeout(() => {
        input.current?.focus();
        input.current?.select();
      }, 0);
    }
  }, [open, initial, reset]);

  if (!open) return null;

  const run = (item: PaletteItem) => {
    close();
    runPaletteItem(item, query);
  };

  return (
    // a11y-ignore: backdrop click closes; Esc does the same by keyboard
    <div className="palette-backdrop" onMouseDown={close}>
      <div ref={dialog} className="palette" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={t('app.search')}>
        <input
          ref={input}
          value={query}
          placeholder={t('app.search')}
          aria-label={t('app.search')}
          {...comboboxProps(listId, items.length, index)}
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
        <PaletteResults id={listId} items={items} index={index} setIndex={setIndex} onRun={run} showSections={!query.trim()} />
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
