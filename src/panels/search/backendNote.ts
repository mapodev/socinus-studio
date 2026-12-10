/** Search notes for errors from the search backend. */
import './texts';
import './grammar/texts';

/** `[search:wildShort]` etc. of a wildcard error from the backend. */
function wildKey(error: string): string | null {
  return /\[search:(wild[A-Za-z]+)\]/.exec(error)?.[1] ?? null;
}

/** Search note for a backend error: wildcard errors in the UI language, others as they come. */
export function backendNote(error: string, t: (key: string, vars?: Record<string, string | number>) => string): string {
  const wild = wildKey(error);
  return wild ? t(`search.wild.${wild}`) : t('search.err.backend', { msg: error });
}
