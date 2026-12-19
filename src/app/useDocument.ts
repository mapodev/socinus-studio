/**
 * Loading and debounced saving of a typed note document (Bible study, sermon outline). Edits go
 * into local state at once and are written after a short pause; `flush` writes pending edits
 * (before export, before switching documents). `onBlur` on the editor root ends its undo entry:
 * typing after focus came back is a new entry (as in the note editor). `step` makes a tool action
 * (move, mark, insert, remove, an option) one undo entry of its own, whether or not focus ever
 * leaves the editor.
 */
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type FocusEvent } from 'react';
import { userApi } from '../ipc/api';
import { changeDeletes, changeTouches, errorText, isBusyError, useUserDataChanged } from './userData';
import { useT } from './i18n';
import { createAutosave, createOwnEcho, flushOnHide } from './autosave';
import { registerUnsaved } from './unsaved';
import { sealUndo } from './undo';

export interface TypedDocument<T> {
  /** The document shown: `id`, or after a conflict copy the copy (every action must use this). */
  docId: number | null;
  title: string;
  doc: T | null;
  folderId: number | null;
  status: 'idle' | 'saving' | 'saved' | 'error';
  error: string | null;
  setTitle: (title: string) => void;
  setDoc: (update: (doc: T) => T) => void;
  /**
   * A tool action (move, mark, insert, remove, an option): one undo entry of its own. Typing
   * before it is written and closed first, and typing after it starts a new entry. Blur cannot
   * be relied on for that: focus stays in the editor when a tool button inside it is clicked
   * (WebKit does not even focus the button), and a window without focus gets no blur events.
   */
  step: (update: (doc: T) => T) => void;
  flush: () => Promise<void>;
  /** Drops the pending edits (the document is being deleted: a later save would recreate it). */
  cancel: () => void;
  onBlur: (e: FocusEvent<HTMLElement>) => void;
}

/**
 * `onRedirect` hears of a conflict copy: the panel follows it (shows the copy and passes its id as
 * `id` next, which keeps the editor state instead of reloading). It also hears of the way back to
 * the original when app undo removed the copy.
 */
export function useTypedDocument<T extends object>(
  id: number | null,
  parse: (value: unknown) => T | null,
  onRedirect?: (copyId: number) => void,
  panelId?: string,
): TypedDocument<T> {
  const t = useT();
  const [docId, setDocId] = useState<number | null>(id);
  const onRedirectRef = useRef(onRedirect);
  onRedirectRef.current = onRedirect;
  const [title, setTitleState] = useState('');
  const [doc, setDocState] = useState<T | null>(null);
  const [folderId, setFolderId] = useState<number | null>(null);
  const [status, setStatus] = useState<TypedDocument<T>['status']>('idle');
  const [error, setError] = useState<string | null>(null);
  const current = useRef<{ id: number | null; title: string; doc: T | null; tags: string[] }>({ id, title: '', doc: null, tags: [] });
  // Autosave (≤ 1 s of typing at risk, FEATURES 0.7).
  const save = useRef<() => Promise<void>>(async () => undefined);
  const autosave = useMemo(() => createAutosave(() => save.current()), []);
  useEffect(() => flushOnHide(autosave), [autosave]);
  const flush = useCallback(() => autosave.flush(), [autosave]);
  // A save that failed (full disk, a title over the limit) leaves the edit unsaved: closing the
  // panel or quitting asks first instead of dropping it (`unsaved.ts`). It stays so while the next
  // edits or retries are on their way, until a save succeeds.
  const saveFailed = useRef(false);
  useEffect(
    () => registerUnsaved(() => (saveFailed.current ? { title: current.current.title.trim() || t('notes.untitled'), panelId } : null)),
    [panelId, t],
  );
  const cancel = useCallback(() => {
    autosave.cancel();
    saveFailed.current = false;
  }, [autosave]);
  /** The document as last loaded or saved (JSON): a change event with other content reloads. */
  const known = useRef('');
  /** Own saves: their change events skip the refetch. */
  const echo = useMemo(() => createOwnEcho(), []);
  /** The version shown (`updatedAt`): saves are written on top of it. */
  const base = useRef<{ id: number | null; at: number | null }>({ id: null, at: null });
  /** After a conflict copy, edits of `from` go to the copy `to` (the other text stays untouched). */
  const redirect = useRef<{ from: number; to: number } | null>(null);
  const targetOf = (doc: number) => (redirect.current?.from === doc ? redirect.current.to : doc);

  /** Writes the state `c` (taken when the edit was made, so a document switch cannot redirect it). */
  const write = async (c: typeof current.current) => {
    if (c.id == null || !c.doc) return;
    try {
      const target = targetOf(c.id);
      echo.start();
      const saved = await userApi.updateDocument(target, c.title.trim() || t('notes.untitled'), c.doc, c.tags, base.current.id === target ? base.current.at : null).then(
        (r) => (echo.done(true), r),
        (e: unknown) => {
          echo.done(false);
          throw e;
        },
      );
      const copy = saved.conflictCopy;
      if (copy) {
        // changed meanwhile (sync, undo, another window): the edit is a conflict copy and editing
        // goes on there
        redirect.current = { from: c.id, to: copy.id };
        base.current = { id: copy.id, at: copy.updatedAt };
        known.current = JSON.stringify(copy.doc);
        saveFailed.current = false;
        setStatus('saved');
        setError(t(saved.restored ? 'notes.savedAsNew' : 'notes.savedAsCopy'));
        setDocId(copy.id);
        setFolderId(copy.folderId);
        onRedirectRef.current?.(copy.id);
        return;
      }
      base.current = { id: target, at: saved.updatedAt };
      known.current = JSON.stringify(saved.doc);
      saveFailed.current = false;
      setStatus('saved');
      setError(null);
    } catch (e) {
      // held by another process for a moment: written with the next try, nothing is lost
      if (isBusyError(e)) {
        setStatus('saving');
        autosave.touch();
        return;
      }
      saveFailed.current = true;
      autosave.failed();
      setStatus('error');
      setError(errorText(e, t));
    }
  };

  // The latest `write`: an older one would save the untitled fallback and messages in the language
  // the editor had when `schedule` was made.
  const writeRef = useRef(write);
  writeRef.current = write;

  const schedule = useCallback(() => {
    const c = current.current;
    save.current = () => writeRef.current(c);
    setStatus('saving');
    autosave.touch();
  }, [autosave]);

  // Loads only when the document id changes (a language switch must not reload the editor).
  const open = useEffectEvent((id: number | null) => {
    if (id != null && redirect.current?.to === id) {
      // the panel follows the conflict copy this editor already shows: keep the state (pending
      // edits of the original id still go to the copy through `redirect`)
      current.current = { ...current.current, id };
      return () => void flush();
    }
    current.current = { id, title: '', doc: null, tags: [] };
    redirect.current = null;
    setDocId(id);
    setDocState(null);
    setError(null);
    setStatus('idle');
    if (id == null) return;
    let alive = true;
    userApi
      .getDocument(id)
      .then((d) => {
        if (!alive) return;
        const parsed = parse(d.doc);
        if (!parsed) {
          setError(errorText(new Error(`document ${id} has kind ${d.kind}`), t));
          return;
        }
        current.current = { id, title: d.title, doc: parsed, tags: d.tags };
        known.current = JSON.stringify(d.doc);
        base.current = { id, at: d.updatedAt };
        setTitleState(d.title);
        setDocState(parsed);
        setFolderId(d.folderId);
      })
      .catch((e: unknown) => alive && setError(errorText(e, t)));
    return () => {
      alive = false;
      void flush();
    };
  });
  useEffect(() => open(id), [id]);

  // App undo/redo or another window changed this document: show it unless edits are pending. App
  // undo of the save that made the conflict copy shown here goes back to the original.
  const refresh = (force: boolean) => {
    const at = current.current.id;
    if (at == null || autosave.pending()) return;
    const target = targetOf(at);
    userApi
      .getDocument(target)
      .then((d) => {
        const json = JSON.stringify(d.doc);
        const parsed = parse(d.doc);
        if (current.current.id !== at || targetOf(at) !== target || autosave.pending()) return;
        base.current = { id: target, at: d.updatedAt };
        if ((json === known.current && !force) || !parsed) return;
        known.current = json;
        current.current = { id: at, title: d.title, doc: parsed, tags: d.tags };
        setTitleState(d.title);
        setDocState(parsed);
        setFolderId(d.folderId);
      })
      .catch((e: unknown) => {
        const back = redirect.current?.to === target ? redirect.current.from : null;
        if (back == null || !String(e).includes('not found')) return;
        redirect.current = null;
        setDocId(back);
        setError(null);
        // the panel follows back (and passes `back` as `id`, which reloads); otherwise reload here
        if (current.current.id === back) refresh(true);
        else onRedirectRef.current?.(back);
      });
  };
  useUserDataChanged(['documents'], (area, change) => {
    // the echo of an own save needs no refetch (`area: all` comes from undo, sync or restore)
    if (area === 'documents' && echo.isEcho()) return;
    // a save in another editor names its document: no refetch of this one
    const at = current.current.id;
    if (!changeTouches(change, at, at == null ? null : targetOf(at))) return;
    // deleted (by this panel, which leaves it, or elsewhere): there is nothing to fetch any more
    if (at != null && changeDeletes(change, targetOf(at))) return;
    refresh(false);
  });

  const setTitle = useCallback(
    (next: string) => {
      current.current = { ...current.current, title: next };
      setTitleState(next);
      schedule();
    },
    [schedule],
  );

  const setDoc = useCallback(
    (update: (d: T) => T) => {
      const prev = current.current.doc;
      if (!prev) return;
      const next = update(prev);
      current.current = { ...current.current, doc: next };
      setDocState(next);
      schedule();
    },
    [schedule],
  );

  const step = useCallback(
    (update: (d: T) => T) => {
      if (!current.current.doc) return;
      // Typing still pending is written now, with the state it was typed in (`schedule` took it).
      const typed = autosave.flush();
      setDoc(update);
      // In this order on the user-db lane (FIFO): the typing, a seal, the step, a seal.
      void typed
        .catch(() => undefined)
        .then(() => {
          sealUndo();
          return autosave.flush();
        })
        .then(sealUndo, sealUndo);
    },
    [autosave, setDoc],
  );

  const onBlur = useCallback(
    (e: FocusEvent<HTMLElement>) => {
      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
      void autosave.flush().then(sealUndo, sealUndo);
    },
    [autosave],
  );

  return { docId, title, doc, folderId, status, error, setTitle, setDoc, step, flush, cancel, onBlur };
}
