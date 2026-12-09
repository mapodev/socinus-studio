/**
 * "Add to a book" button for other panels (verse lists): a popover in the shared `<Floating>` layer
 * lists the books plus "New Book…"; the chosen book gets the given blocks in one undo entry and
 * opens in the book builder.
 */
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { BookPlus } from 'lucide-react';
import type { Anchor } from '../../ipc/api';
import { bookApi, type BlockData, type BookProject } from '../../ipc/bookbuilder';
import { Floating, insideAny } from '../../app/floating';
import { useT } from '../../app/i18n';
import { useUi } from '../../app/ui';
import { errorText } from '../../app/userData';
import { openPanel } from '../../app/workspaceApi';
import { bibleBlock } from './model';
import './texts';
import './bookbuilder.css';

/** Blocks for stored anchors: one Bible block per passage, a quote block per work passage. */
export function blocksForAnchors(anchors: readonly Anchor[], fallbackVersion: string): BlockData[] {
  return anchors.map((a) =>
    a.type === 'bible' ? bibleBlock([{ from: a.canonFrom, to: a.canonTo }], a.version, fallbackVersion) : { kind: 'quote', anchor: a, note: '' },
  );
}

export function AddToBookButton({ blocks, className }: { blocks: () => BlockData[]; className?: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [books, setBooks] = useState<BookProject[]>([]);
  const button = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);

  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (!open) return;
    setLoaded(false);
    bookApi
      .projects()
      .then(setBooks)
      .catch(() => setBooks([]))
      .finally(() => setLoaded(true));
    const down = (e: PointerEvent) => !insideAny(e.target, button.current, box.current) && setOpen(false);
    window.addEventListener('pointerdown', down, true);
    return () => window.removeEventListener('pointerdown', down, true);
  }, [open]);

  // Keyboard: the first entry takes the focus once the list is there.
  useEffect(() => {
    if (open && loaded) box.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [open, loaded]);

  const close = () => {
    setOpen(false);
    button.current?.focus();
  };

  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = [...(box.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const go = (i: number) => items[(i + items.length) % items.length]?.focus();
    if (e.key === 'ArrowDown') go(at + 1);
    else if (e.key === 'ArrowUp') go(at - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(items.length - 1);
    else if (e.key === 'Escape' || e.key === 'Tab') close();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const add = async (projectId: number | null) => {
    setOpen(false);
    const data = blocks();
    if (data.length === 0) return;
    const target = projectId == null ? { newTitle: t('book.defaultTitle') } : { projectId };
    try {
      const r = await bookApi.addBlocks(target, data);
      openPanel('bookbuilder', { projectId: r.project.id, nav: Date.now() }, { reuse: true });
    } catch (e) {
      useUi.getState().showNotice({ text: t('book.addFailed', { error: errorText(e, t) }), error: true });
    }
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        className={className ?? 'bb-icon'}
        title={t('book.addListTo')}
        aria-label={t('book.addListTo')}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <BookPlus size={15} />
      </button>
      {open && (
        <Floating anchor={button} side="bottom" align="end" className="bb-menu" floatingRef={box} role="menu" aria-label={t('book.addTo')} onKeyDown={onKey}>
          {books.map((b) => (
            <button key={b.id} type="button" role="menuitem" className="bb-menu-item" tabIndex={-1} onClick={() => void add(b.id)}>
              {b.title}
            </button>
          ))}
          {books.length > 0 && <div className="bb-menu-sep" role="separator" />}
          <button type="button" role="menuitem" className="bb-menu-item" tabIndex={-1} onClick={() => void add(null)}>
            {t('book.addToNew')}
          </button>
        </Floating>
      )}
    </>
  );
}
