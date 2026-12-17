/**
 * Saved searches in the Search panel (V030 F10): "Save search" next to a tab's filters, the list of
 * saved searches in the panel header (run, rename, delete; all undoable), and the hook that
 * applies a saved search handed over as panel parameter `savedRun` (from the list or the one box)
 * after checking its filters against what is installed.
 */
import { useCallback, useEffect, useEffectEvent, useRef, useState, type ReactNode, type RefObject } from 'react';
import { BookmarkPlus, Bookmark, Pencil, Trash2, X } from 'lucide-react';
import { useT } from '../../../app/i18n';
import { useSettings } from '../../../app/store';
import { errorText, useUserData } from '../../../app/userData';
import { useDialogFocus } from '../../../app/focusTrap';
import { PLATFORM } from '../../../app/platform';
import { Floating, insideAny } from '../../../app/floating';
import { api, inTauri } from '../../../ipc/api';
import { searchesApi, type SavedSearch, type SavedSearchKind } from '../../../ipc/searches';
import type { PanelProps } from '../../registry';
import {
  canSave,
  checkFilters,
  cleanFilters,
  defaultName,
  knownKind,
  resolvedVersion,
  runParams,
  savedRunOf,
  sortSaved,
  type CheckData,
  type CheckIssue,
  type SavedDraft,
  type SavedRun,
} from './model';
import '../meaningTexts';
import './texts';
import './saved.css';

/** Runs already applied (a remounted tab must not apply the same run twice). */
const applied = new Set<number>();

/** Loads what the run's filters refer to and replaces what is gone by the tab's default. */
async function checkRun(r: SavedRun, defaultVersion: string): Promise<{ run: SavedRun; issues: CheckIssue[] }> {
  const f = r.filters;
  const d: CheckData = { defaultVersion };
  try {
    if (f.version || f.scope) d.versions = await api.listVersions();
    if (f.scope && Object.keys(f.scope).length > 0) d.books = await api.listBooks(resolvedVersion(r.kind, f, d) ?? defaultVersion);
    if (r.kind === 'works' && (f.workId != null || f.work || f.author || f.lang)) d.works = await api.searchWorkFacets();
  } catch {
    // Content not readable right now: apply what was saved; the search shows its own error.
  }
  const { filters, issues } = checkFilters(r.kind, f, d);
  return { run: { ...r, filters }, issues };
}

/**
 * Calls `apply` once for each new saved run of this tab's kind in the panel parameters, after
 * its filters were checked. Returns the hint about filter values that were no longer available
 * (to be shown in the tab), or `null`.
 */
export function useSavedRun(props: PanelProps, kinds: readonly SavedSearchKind[], apply: (r: SavedRun) => void): ReactNode {
  const t = useT();
  const defaultVersion = useSettings((s) => s.defaultVersion);
  const [issues, setIssues] = useState<CheckIssue[]>([]);
  const run = savedRunOf(props.params);
  const ref = useRef(apply);
  ref.current = apply;
  const panel = useRef(props);
  panel.current = props;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const onRun = useEffectEvent(() => {
    if (!run || !kinds.includes(run.kind) || applied.has(run.nonce)) return;
    applied.add(run.nonce);
    void checkRun(run, defaultVersion).then((c) => {
      if (!mounted.current) return;
      ref.current(c.run);
      setIssues(c.issues);
      // The run is done: it must not come back with the saved layout (restart, new window) and
      // overwrite what the user typed since.
      const p = panel.current;
      if (savedRunOf(p.params)?.nonce === run.nonce) p.api.updateParameters({ ...p.params, savedRun: undefined });
    });
  });
  // Once per new saved run, not on every parameter update.
  const nonce = run?.nonce;
  useEffect(() => onRun(), [nonce]);
  if (issues.length === 0) return null;
  return (
    <p className="saved-run-note" role="status">
      <span>{issues.map((i) => t(i.key, i.args)).join(' ')}</span>
      <button type="button" className="icon-btn" aria-label={t('search.saved.dismiss')} title={t('search.saved.dismiss')} onClick={() => setIssues([])}>
        <X size={12} aria-hidden="true" />
      </button>
    </p>
  );
}

/** Switches the panel to the tab of each new saved run (also when `tab` itself did not change). */
export function useSavedRunTab(props: PanelProps, setTab: (kind: SavedSearchKind) => void): void {
  const run = savedRunOf(props.params);
  const onRun = useEffectEvent(() => {
    if (run) setTab(run.kind);
  });
  const nonce = run?.nonce;
  useEffect(() => onRun(), [nonce]);
}

/** Closes a popover when the pointer goes down outside its toggle (`wrap`) and the floating box (`pop`). */
function useOutside(wrap: RefObject<HTMLElement | null>, pop: RefObject<HTMLElement | null>, open: boolean, close: () => void): void {
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      if (!insideAny(e.target, wrap.current, pop.current)) close();
    };
    document.addEventListener('pointerdown', down, true);
    return () => document.removeEventListener('pointerdown', down, true);
  }, [wrap, pop, open, close]);
}

const undoKey = () => (PLATFORM === 'macos' ? '⌘Z' : 'Ctrl+Z');

/** "Save search": asks for a name (the query by default) and stores the tab's search. */
export function SaveSearchButton({ draft }: { draft: SavedDraft }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  /** Success notes fade; errors stay until the next attempt. */
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const wrap = useRef<HTMLSpanElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDialogFocus(ref, open, { onClose: close });
  useOutside(wrap, ref, open, close);
  useEffect(() => {
    if (!note || note.error) return;
    const id = setTimeout(() => setNote(null), 4000);
    return () => clearTimeout(id);
  }, [note]);
  if (!inTauri()) return null;
  const save = async () => {
    const n = name.trim();
    if (!n) return;
    try {
      const r = await searchesApi.create({
        name: n,
        kind: draft.kind,
        query: draft.query.trim(),
        filters: cleanFilters(draft.filters),
      });
      setOpen(false);
      setNote({ text: t(r.existed ? 'search.saved.exists' : 'search.saved.done', { name: r.search.name }), error: false });
    } catch (e) {
      setNote({ text: errorText(e, t), error: true });
    }
  };
  return (
    <span className="saved-save" ref={wrap}>
      <button
        type="button"
        className="search-link saved-save-btn"
        disabled={!canSave(draft)}
        aria-expanded={open}
        onClick={() => {
          setNote(null);
          setName(defaultName(draft, (a) => t(`meaning.scope.${a}`)));
          setOpen((o) => !o);
        }}
      >
        <BookmarkPlus size={13} aria-hidden="true" /> {t('search.saved.save')}
      </button>
      <span role="status" className={`saved-note${note?.error ? ' error' : ''}`}>
        {note?.text}
      </span>
      {open && (
        <Floating anchor={wrap} align="start" gap={4} floatingRef={ref} className="saved-pop" role="dialog" aria-label={t('search.saved.save')}>
          <form
            className="saved-name-pop"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <label>
              <span>{t('search.saved.name')}</span>
              <input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} onFocus={(e) => e.currentTarget.select()} spellCheck={false} />
            </label>
            <div className="saved-actions">
              <button type="button" className="saved-btn" onClick={() => setOpen(false)}>
                {t('search.saved.cancel')}
              </button>
              <button type="submit" className="saved-btn primary" disabled={!name.trim()}>
                {t('search.saved.ok')}
              </button>
            </div>
          </form>
        </Floating>
      )}
    </span>
  );
}

function SavedRow({ s, onRun, onDelete }: { s: SavedSearch; onRun: (s: SavedSearch) => void; onDelete: (s: SavedSearch) => Promise<void> }) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(s.name);
  const [error, setError] = useState<string | null>(null);
  const pencil = useRef<HTMLButtonElement>(null);
  /** Renaming ended with Enter or Escape: focus goes back to the pencil (once). */
  const refocus = useRef(false);
  /** The new name this row waits for to focus the pencil again once the list re-sorted. */
  const pendingName = useRef<string | null>(null);
  /** The name shown now (the list may have reloaded while the rename was on its way). */
  const shown = useRef(s.name);
  shown.current = s.name;
  const known = knownKind(s.kind);
  const detail = [
    known ? t(`search.tab.${s.kind}`) : `${s.kind} · ${t('search.saved.unavailable')}`,
    s.filters.version ?? (s.kind === 'works' ? (s.filters.work?.title ?? s.filters.author ?? t('search.saved.allWorks')) : null),
    s.query !== s.name ? s.query : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const cancel = useRef(false);
  useEffect(() => {
    if (pendingName.current == null || pendingName.current !== s.name) return;
    pendingName.current = null;
    pencil.current?.focus();
  }, [s.name]);
  const rename = async () => {
    const n = name.trim();
    const back = refocus.current;
    refocus.current = false;
    setEditing(false);
    if (cancel.current || !n || n === s.name) {
      if (back) pencil.current?.focus();
      return;
    }
    try {
      const r = await searchesApi.rename(s.id, n);
      if (back && r.name !== shown.current) pendingName.current = r.name;
    } catch (e) {
      setError(errorText(e, t));
    }
    if (back) pencil.current?.focus();
  };
  return (
    <li className={`saved-row${known ? '' : ' unavailable'}`}>
      {editing ? (
        <input
          className="saved-rename"
          autoFocus
          value={name}
          maxLength={120}
          aria-label={t('search.saved.rename')}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => void rename()}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' && e.key !== 'Escape') return;
            e.stopPropagation();
            cancel.current = e.key === 'Escape';
            refocus.current = true;
            e.currentTarget.blur();
          }}
        />
      ) : (
        <button
          type="button"
          className="saved-run"
          disabled={!known}
          onClick={() => onRun(s)}
          title={known ? t('search.saved.run', { name: s.name }) : t('search.saved.unavailableHint')}
        >
          <span className="saved-name">{s.name}</span>
          <span className="saved-detail">{detail}</span>
        </button>
      )}
      <button
        ref={pencil}
        type="button"
        className="icon-btn"
        onClick={() => {
          cancel.current = false;
          refocus.current = false;
          setError(null);
          setName(s.name);
          setEditing(true);
        }}
        aria-label={`${t('search.saved.rename')}: ${s.name}`}
        title={t('search.saved.rename')}
      >
        <Pencil size={13} />
      </button>
      <button
        type="button"
        className="icon-btn"
        onClick={() => {
          setError(null);
          onDelete(s).catch((e: unknown) => setError(errorText(e, t)));
        }}
        aria-label={`${t('search.saved.delete')}: ${s.name}`}
        title={t('search.saved.delete')}
      >
        <Trash2 size={13} />
      </button>
      {error && (
        <span className="saved-error" role="alert">
          {error}
        </span>
      )}
    </li>
  );
}

/** Header button with the list of saved searches; a click shows the search in this panel. */
export function SavedSearchesMenu({ props }: { props: PanelProps }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const wrap = useRef<HTMLSpanElement>(null);
  const title = useRef<HTMLElement>(null);
  /** Row to focus once the list reloaded after a delete (the next one, else the title). */
  const focusAt = useRef<number | null>(null);
  const close = useCallback(() => setOpen(false), []);
  useDialogFocus(ref, open, { onClose: close });
  useOutside(wrap, ref, open, close);
  const { data } = useUserData(() => (inTauri() ? searchesApi.list() : Promise.resolve([])), ['searches'], []);
  const list = sortSaved(data ?? [], lang);
  const focusAfterReload = useEffectEvent(() => {
    const i = focusAt.current;
    if (i == null || !open) return;
    focusAt.current = null;
    const rows = ref.current?.querySelectorAll<HTMLElement>('.saved-row') ?? [];
    const row = rows[Math.min(i, rows.length - 1)];
    (row?.querySelector<HTMLElement>('.saved-run:not(:disabled), .icon-btn') ?? title.current)?.focus();
  });
  useEffect(() => focusAfterReload(), [data]);
  if (!inTauri()) return null;
  const run = (s: SavedSearch) => {
    const params = runParams(s);
    if (!params) return;
    setOpen(false);
    props.api.updateParameters({ ...props.params, ...params });
  };
  const remove = async (s: SavedSearch) => {
    focusAt.current = list.findIndex((x) => x.id === s.id);
    try {
      await searchesApi.delete(s.id);
    } catch (e) {
      focusAt.current = null;
      throw e;
    }
  };
  return (
    <span className="saved-menu" ref={wrap}>
      <button
        type="button"
        className={`icon-btn${open ? ' on' : ''}`}
        aria-expanded={open}
        aria-label={t('search.saved.list')}
        title={t('search.saved.list')}
        onClick={() => setOpen((o) => !o)}
      >
        <Bookmark size={15} />
        {list.length > 0 && <span className="saved-count">{list.length}</span>}
      </button>
      {open && (
        <Floating anchor={wrap} align="end" gap={4} floatingRef={ref} className="saved-pop saved-list-pop" role="dialog" aria-label={t('search.saved.list')}>
          <strong className="saved-title" ref={title} tabIndex={-1}>
            {t('search.saved.list')}
          </strong>
          {list.length === 0 ? (
            <p className="saved-empty">{t('search.saved.empty')}</p>
          ) : (
            <>
              <ul>
                {list.map((s) => (
                  <SavedRow key={s.id} s={s} onRun={run} onDelete={remove} />
                ))}
              </ul>
              <p className="saved-hint">{t('search.saved.undoHint', { key: undoKey() })}</p>
            </>
          )}
        </Floating>
      )}
    </span>
  );
}
