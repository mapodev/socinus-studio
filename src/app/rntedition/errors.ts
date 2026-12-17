/** Localized text of an RNT reading edition error (`[rnt-edition-…]` codes of `commands/rntedition.rs`). */
import { RNT_EDITION_MAX_VERSES } from '../../ipc/api';
import { errorText } from '../userData';
import './texts';

type T = (key: string, vars?: Record<string, string | number>) => string;

const KEYS: Record<string, string> = {
  'rnt-edition-cancelled': 'rntedition.cancelled',
  'rnt-edition-busy': 'rntedition.busy',
  'rnt-edition-scope': 'rntedition.err.scope',
  'rnt-edition-too-large': 'rntedition.tooLarge',
  'rnt-edition-missing': 'rntedition.err.missing',
};

export function rntEditionErrorText(e: unknown, t: T, maxVerses = RNT_EDITION_MAX_VERSES): string {
  const message = e instanceof Error ? e.message : String(e);
  const code = /\[(rnt-edition-[a-z-]+)\]/.exec(message)?.[1];
  const key = code ? KEYS[code] : undefined;
  return key ? t(key, { max: maxVerses }) : errorText(e, t);
}
