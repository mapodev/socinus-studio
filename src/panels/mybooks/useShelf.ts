/** The personal books on the shelf, reloaded after every change in any window and after undo. */
import { useEffect, useState } from 'react';
import { inTauri } from '../../ipc/api';
import { booksApi, type PersonalBook } from '../../ipc/books';
import { useModuleImport } from '../modules/importStore';

export function useShelf(): { books: PersonalBook[]; loaded: boolean; reload: () => void } {
  const revision = useModuleImport((s) => s.revision);
  const [books, setBooks] = useState<PersonalBook[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!inTauri()) return;
    let off: (() => void) | null = null;
    let live = true;
    booksApi
      .onChanged(() => setTick((n) => n + 1))
      .then((f) => {
        if (live) off = f;
        else f();
      })
      .catch(() => undefined);
    return () => {
      live = false;
      off?.();
    };
  }, []);
  useEffect(() => {
    if (!inTauri()) return;
    let live = true;
    booksApi
      .list()
      .then((l) => {
        if (!live) return;
        setBooks(l);
        setLoaded(true);
      })
      .catch(() => live && setLoaded(true));
    return () => {
      live = false;
    };
  }, [revision, tick]);
  return { books, loaded, reload: () => setTick((n) => n + 1) };
}
