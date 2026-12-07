/**
 * Entry points for „Präsentation aus …“ in other panels: a small floating menu (context menu of
 * the reader selection, search hits, verse lists, word study, passage guide) and a header button
 * that opens the same menu. The menu lives in its own React root on `document.body`, so panels
 * only call `openPresentMenu` and need no extra markup.
 */
import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Presentation } from 'lucide-react';
import { formatReference, type Lang } from '../../core/bibleref';
import { translate, useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import type { Testament } from '../../ipc/api';
import { dossiersAt } from './dossiers';
import { canonRuns, presentFrom, type PresentSource } from './gather';
import './texts';
import './texts.themes';
import './slides.css';

/** What the user right-clicked or is looking at. */
export type PresentContext =
  | { kind: 'verses'; canonIds: number[]; version?: string; /** Search the verses came from. */ query?: string }
  | { kind: 'word'; testament: Testament; number: number; canonId?: number | null }
  | { kind: 'search'; query: string; canonIds: number[]; total: number; version?: string }
  | { kind: 'collection'; id: number; title: string }
  | { kind: 'guide'; from: number; to: number; version?: string };

export interface MenuEntry {
  label: string;
  source: PresentSource;
  append?: boolean;
}

/** An entry other modules add to the menu (e.g. "Open in new session"), shown below a line. */
export interface ExtraEntry {
  label: string;
  run: () => void;
}

const extraSources: ((ctx: PresentContext) => ExtraEntry[])[] = [];

/** Adds entries to the menu for every context (the function returns none where it has nothing). */
export function registerPresentExtras(fn: (ctx: PresentContext) => ExtraEntry[]): void {
  extraSources.push(fn);
}

function extrasFor(ctx: PresentContext): ExtraEntry[] {
  return extraSources.flatMap((fn) => {
    try {
      return fn(ctx);
    } catch {
      return [];
    }
  });
}

function refLang(): Lang {
  return useSettings.getState().uiLang === 'en' ? 'en' : 'de';
}

function ref(from: number, to: number): string {
  return formatReference(from, to === from ? undefined : to, refLang(), 'short').replace(/(\d)-(\d)/g, '$1–$2');
}

/** The menu entries for a context (pure apart from the UI language). */
export function presentEntries(ctx: PresentContext): MenuEntry[] {
  const lang = useSettings.getState().uiLang;
  const tr = (key: string, vars?: Record<string, string | number>) => translate(lang, key, vars);
  switch (ctx.kind) {
    case 'verses': {
      const runs = canonRuns(ctx.canonIds);
      const first = runs[0];
      if (!first) return [];
      const last = runs.at(-1) ?? first;
      const single = runs.length === 1;
      const main: PresentSource = single
        ? { kind: 'range', from: first.from, to: first.to, version: ctx.version }
        : { kind: 'list', title: runs.map((r) => ref(r.from, r.to)).join('; '), ranges: runs, version: ctx.version };
      const out: MenuEntry[] = [{ label: single ? tr('slides.menu.range', { ref: ref(first.from, first.to) }) : tr('slides.menu.list'), source: main }];
      if (single) {
        out.push({ label: tr('slides.menu.compare', { ref: ref(first.from, first.to) }), source: { kind: 'compare', from: first.from, to: first.to } });
        out.push({ label: tr('slides.menu.guide'), source: { kind: 'guide', from: first.from, to: first.to, version: ctx.version } });
      }
      for (const d of dossiersAt(first.from, last.to, lang).slice(0, 3)) out.push({ label: tr('slides.menu.dossier', { t: d.title }), source: { kind: 'dossier', id: d.id } });
      out.push({ label: tr('slides.menu.append'), source: main, append: true });
      return out;
    }
    case 'word': {
      const source: PresentSource = { kind: 'word', testament: ctx.testament, number: ctx.number, canonId: ctx.canonId ?? null };
      return [
        { label: tr('slides.menu.word'), source },
        { label: tr('slides.menu.append'), source, append: true },
      ];
    }
    case 'search': {
      const source: PresentSource = { kind: 'search', query: ctx.query, canonIds: ctx.canonIds.slice(0, 20), total: ctx.total, version: ctx.version };
      return [
        { label: tr('slides.menu.search'), source },
        { label: tr('slides.menu.append'), source, append: true },
      ];
    }
    case 'collection': {
      const source: PresentSource = { kind: 'collection', id: ctx.id, title: ctx.title };
      return [
        { label: tr('slides.menu.collection'), source },
        { label: tr('slides.menu.append'), source, append: true },
      ];
    }
    case 'guide': {
      const out: MenuEntry[] = [
        { label: tr('slides.menu.guide'), source: { kind: 'guide', from: ctx.from, to: ctx.to, version: ctx.version } },
        { label: tr('slides.menu.range', { ref: ref(ctx.from, ctx.to) }), source: { kind: 'range', from: ctx.from, to: ctx.to, version: ctx.version } },
        { label: tr('slides.menu.compare', { ref: ref(ctx.from, ctx.to) }), source: { kind: 'compare', from: ctx.from, to: ctx.to } },
      ];
      for (const d of dossiersAt(ctx.from, ctx.to, lang).slice(0, 3)) out.push({ label: tr('slides.menu.dossier', { t: d.title }), source: { kind: 'dossier', id: d.id } });
      return out;
    }
  }
}

// -------------------------------------------------------------------------------------------------
// Floating menu
// -------------------------------------------------------------------------------------------------

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function Menu({ x, y, entries, extras, onClose }: { x: number; y: number; entries: MenuEntry[]; extras: ExtraEntry[]; onClose: () => void }) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pos, setPos] = useState({ x, y });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({ x: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)), y: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)) });
    el.querySelector<HTMLButtonElement>('button')?.focus();
  }, [x, y]);

  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('mousedown', down, true);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('mousedown', down, true);
      window.removeEventListener('keydown', key, true);
    };
  }, [onClose]);

  const run = async (entry: MenuEntry) => {
    setBusy(true);
    setError(null);
    const err = await presentFrom(entry.source, { append: entry.append });
    setBusy(false);
    if (err) setError(err);
    else onClose();
  };

  return (
    <div ref={ref} className="slides-popmenu" role="menu" style={{ left: pos.x, top: pos.y }}>
      <div className="slides-popmenu-head">
        <Presentation size={13} aria-hidden /> {t('slides.menu.title')}
      </div>
      {entries.map((e, i) => (
        <button key={i} type="button" role="menuitem" disabled={busy} className={e.append ? 'secondary' : ''} onClick={() => void run(e)}>
          {e.label}
        </button>
      ))}
      {extras.map((e, i) => (
        <button key={`x${i}`} type="button" role="menuitem" disabled={busy} className={i === 0 && entries.length > 0 ? 'extra first' : 'extra'} onClick={() => { onClose(); e.run(); }}>
          {e.label}
        </button>
      ))}
      {busy && <p className="slides-popmenu-note">{t('slides.building')}</p>}
      {error && <p className="slides-popmenu-note error">{error}</p>}
    </div>
  );
}

export function closePresentMenu(): void {
  root?.render(null);
}

/** Opens the menu at a point (client coordinates). */
export function openPresentMenuAt(x: number, y: number, ctx: PresentContext): boolean {
  const entries = presentEntries(ctx);
  const extras = extrasFor(ctx);
  if (entries.length === 0 && extras.length === 0) return false;
  if (!host) {
    host = document.createElement('div');
    host.className = 'slides-popmenu-host';
    document.body.appendChild(host);
    root = createRoot(host);
  }
  root?.render(<Menu key={`${x}:${y}:${Date.now()}`} x={x} y={y} entries={entries} extras={extras} onClose={closePresentMenu} />);
  return true;
}

/** Context menu handler: opens the menu instead of the browser's own. */
export function openPresentMenu(e: { clientX: number; clientY: number; preventDefault: () => void }, ctx: PresentContext): void {
  if (openPresentMenuAt(e.clientX, e.clientY, ctx)) e.preventDefault();
}

/** Header button of a panel that opens the menu below itself. */
export function PresentButton({ context, disabled = false }: { context: PresentContext | null; disabled?: boolean }) {
  const t = useT();
  const onClick = (e: ReactMouseEvent<HTMLButtonElement>) => {
    if (!context) return;
    const r = e.currentTarget.getBoundingClientRect();
    openPresentMenuAt(r.left, r.bottom + 4, context);
  };
  return (
    <button type="button" className="icon-btn" title={t('slides.menu.title')} aria-label={t('slides.menu.title')} disabled={disabled || !context} onClick={onClick}>
      <Presentation size={15} />
    </button>
  );
}
