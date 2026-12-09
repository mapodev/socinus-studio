/**
 * Loading and debounced saving of a typed note document (Bible study, sermon outline). Edits go
 * into local state at once and are written after a short pause; `flush` writes pending edits
 * (before export, before switching documents). `onBlur` on the editor root ends its undo entry:
 * typing after focus came back is a new entry (as in the note editor).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type FocusEvent } from 'react';
import { userApi } from '../ipc/api';
import { errorText, useUserDataChanged } from './userData';
import { useT } from './i18n';
import { createAutosave, flushOnHide } from './autosave';
import { sealUndo } from './undo';

export interface TypedDocument<T> {
  title: string;
  doc: T | null;
  folderId: number | null;
  status: 'idle' | 'saving' | 'saved' | 'error';
  error: string | null;
  setTitle: (title: string) => void;
  setDoc: (update: (doc: T) => T) => void;
  flush: () => Promise<void>;
  onBlur: (e: FocusEvent<HTMLElement>) => void;
}

export function useTypedDocument<T extends object>(id: number | null, parse: (value: unknown) => T | null): TypedDocument<T> {
  const t = useT();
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
  /** The document as last loaded or saved (JSON): a change event with other content reloads. */
  const known = useRef('');

  /** Writes the state `c` (taken when the edit was made, so a document switch cannot redirect it). */
  const write = async (c: typeof current.current) => {
    if (c.id == null || !c.doc) return;
    try {
      const saved = await userApi.updateDocument(c.id, c.title.trim() || t('notes.untitled'), c.doc, c.tags);
      known.current = JSON.stringify(saved.doc);
      setStatus('saved');
      setError(null);
    } catch (e) {
      setStatus('error');
      setError(errorText(e, t));
    }
  };

  const schedule = useCallback(() => {
    const c = current.current;
    save.current = () => write(c);
    setStatus('saving');
    autosave.touch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autosave]);

  useEffect(() => {
    current.current = { id, title: '', doc: null, tags: [] };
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
        setTitleState(d.title);
        setDocState(parsed);
        setFolderId(d.folderId);
      })
      .catch((e: unknown) => alive && setError(errorText(e, t)));
    return () => {
      alive = false;
      void flush();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // App undo/redo or another window changed this document: show it unless edits are pending.
  useUserDataChanged(['documents'], () => {
    const at = current.current.id;
    if (at == null || autosave.pending()) return;
    userApi
      .getDocument(at)
      .then((d) => {
        const json = JSON.stringify(d.doc);
        const parsed = parse(d.doc);
        if (current.current.id !== at || autosave.pending() || json === known.current || !parsed) return;
        known.current = json;
        current.current = { id: at, title: d.title, doc: parsed, tags: d.tags };
        setTitleState(d.title);
        setDocState(parsed);
        setFolderId(d.folderId);
      })
      .catch(() => undefined);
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

  const onBlur = useCallback(
    (e: FocusEvent<HTMLElement>) => {
      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
      void autosave.flush().then(sealUndo, sealUndo);
    },
    [autosave],
  );

  return { title, doc, folderId, status, error, setTitle, setDoc, flush, onBlur };
}
