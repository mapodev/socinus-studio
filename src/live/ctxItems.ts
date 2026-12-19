/**
 * "Show on stream" in the context menus of verses and search hits (docs/livestream/PLAN.md §2.7):
 * opens the Live Studio (or brings it forward) and puts the verses on its lower third. Only the
 * edition and canon ids travel; the Live Studio reads the text itself (every edition is free).
 */
import { addTexts } from '../app/i18n';
import { contribute } from '../app/contextmenu/registry';
import '../app/contextmenu/hooks';
import { liveApi } from '../ipc/api';
import './content/ctx';

addTexts({
  de: { 'ctx.verse.live': 'Im Livestream zeigen' },
  en: { 'ctx.verse.live': 'Show on stream' },
  pl: { 'ctx.verse.live': 'Pokaż w transmisji' },
});

/** Most verses one cue may carry (the Rust side enforces the same bound). */
export const MAX_CUE_VERSES = 200;

export function showOnStream(version: string, canonIds: readonly number[]): Promise<void> {
  return liveApi.open({ version, canonIds: canonIds.slice(0, MAX_CUE_VERSES) });
}

contribute({
  id: 'verse.live',
  kinds: ['verse', 'verses'],
  group: 'present',
  order: 20,
  label: 'ctx.verse.live',
  run: (t) => showOnStream(t.version, t.canonIds),
});
contribute({
  id: 'searchHit.live',
  kinds: ['searchHit'],
  group: 'present',
  order: 20,
  label: 'ctx.verse.live',
  run: (t) => showOnStream(t.version, [t.canonId]),
});
