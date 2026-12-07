/**
 * Loading and debounced saving of a typed note document (Bible study, sermon outline). Edits go
 * into local state at once and are written after a short pause; `flush` writes pending edits
 * (before export, before switching documents).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { userApi } from '../ipc/api';
import { errorText } from './userData';
import { useT } from './i18n';

const SAVE_DELAY_MS = 700;

export interface TypedDocument<T> {
  title: string;
  doc: T | null;
  folderId: number | null;
  status: 'idle' | 'saving' | 'saved' | 'error';
  error: string | null;
  setTitle: (title: string) => void;
  setDoc: (update: (doc: T) => T) => void;
  flush: () => Promise<void>;
}

export function useTypedDocument<T extends object>(id: number | null, parse: (value: unknown) => T | null): TypedDocument<T> {
  const t = useT();
  const [title, setTitleState] = useState('');
  const [doc, setDocState] = useState<T | null>(null);
  const [folderId, setFolderId] = useState<number | null>(null);
  const [status, setStatus] = useState<TypedDocument<T>['status']>('idle');
  const [error, setError] = useState<string | null>(null);
  const current = useRef<{ id: number | null; title: string; doc: T | null; tags: string[] }>({ id, title: '', doc: null, tags: [] });
  const timer = useRef<number | null>(null);
  const dirty = useRef(false);

  const flush = useCallback(async () => {
    if (timer.current != null) window.clearTimeout(timer.current);
    timer.current = null;
    if (!dirty.current) return;
    dirty.current = false;
    const c = current.current;
    if (c.id == null || !c.doc) return;
    try {
      await userApi.updateDocument(c.id, c.title.trim() || t('notes.untitled'), c.doc, c.tags);
      setStatus('saved');
      setError(null);
    } catch (e) {
      setStatus('error');
      setError(errorText(e, t));
    }
  }, [t]);

  const schedule = useCallback(() => {
    dirty.current = true;
    setStatus('saving');
    if (timer.current != null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void flush(), SAVE_DELAY_MS);
  }, [flush]);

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

  return { title, doc, folderId, status, error, setTitle, setDoc, flush };
}
