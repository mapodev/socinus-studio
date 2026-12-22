/**
 * The "On air" button of the workspace panels (packages S6 and S7): one header button per panel
 * (word study, compare, persons, timeline, atlas, dossier, plans) that opens a small menu with
 * "Show on stream" (verb `show`: on air at once) and "Add to run sheet" (verb `queue`), plus the
 * panel's own entries (the editions of a comparison, "Add today's readings" …). The entries are
 * built only when one is chosen, then sent with `sendToLive` (opening a closed Live Studio, which
 * takes them once it has loaded). A short pulse confirms the send; a red dot shows while the
 * Live Studio is streaming. The panels' own `live.ts` modules build the entries (free fields and
 * references only, never protected text).
 */
import './onair.css';
import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { create } from 'zustand';
import { Radio } from 'lucide-react';
import { addTexts, translate, useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { useUi } from '../../app/ui';
import { errorText } from '../../app/userData';
import { popupMenu } from '../../app/contextmenu/open';
import type { MenuNode } from '../../app/contextmenu/types';
import { inTauri, listenHere, liveBridgeApi, LIVE_STATE, type LiveBridgeState, type LiveVerb } from '../../ipc/api';
import type { RunItem } from '../scene/model';
import { sendToLive } from './send';

addTexts({
  de: {
    'live.onAir.button': 'Auf Sendung',
    'live.onAir.title': 'Live-Studio: im Livestream zeigen oder zum Ablaufplan hinzufügen',
    'live.onAir.live': 'Der Livestream läuft',
    'live.onAir.show': 'Im Livestream zeigen',
    'live.onAir.queue': 'Zum Ablaufplan hinzufügen',
    'live.onAir.shown': 'Im Livestream.',
    'live.onAir.queued': 'Im Ablaufplan des Live-Studios.',
    'live.onAir.nothing': 'Hier gibt es nichts für den Livestream.',
  },
  en: {
    'live.onAir.button': 'On air',
    'live.onAir.title': 'Live Studio: show on stream or add to the run sheet',
    'live.onAir.live': 'The stream is live',
    'live.onAir.show': 'Show on stream',
    'live.onAir.queue': 'Add to run sheet',
    'live.onAir.shown': 'On the stream.',
    'live.onAir.queued': 'In the Live Studio’s run sheet.',
    'live.onAir.nothing': 'Nothing here can go on the stream.',
  },
  pl: {
    'live.onAir.button': 'Na antenie',
    'live.onAir.title': 'Studio na żywo: pokaż w transmisji lub dodaj do planu',
    'live.onAir.live': 'Transmisja trwa',
    'live.onAir.show': 'Pokaż w transmisji',
    'live.onAir.queue': 'Dodaj do planu transmisji',
    'live.onAir.shown': 'W transmisji.',
    'live.onAir.queued': 'W planie Studia na żywo.',
    'live.onAir.nothing': 'Tu nie ma nic do transmisji.',
  },
});

/** A panel's own menu entry below the two verbs (a checkbox when `checked` is set). */
export interface OnAirExtra {
  id: string;
  label: string;
  checked?: boolean;
  enabled?: boolean;
  run: () => unknown;
}

const tr = (key: string, vars?: Record<string, string | number>) => translate(useSettings.getState().uiLang, key, vars);
const notice = (text: string, error = false) => useUi.getState().showNotice({ text, error });

/**
 * Builds the entries and sends them with `verb`, opening a closed Live Studio; says what happened.
 * Resolves whether anything was sent.
 */
export async function sendEntries(build: () => RunItem[] | Promise<RunItem[]>, verb: Extract<LiveVerb, 'show' | 'queue'>): Promise<boolean> {
  try {
    const entries = await build();
    if (entries.length === 0) {
      notice(tr('live.onAir.nothing'), true);
      return false;
    }
    await sendToLive({ type: 'items', verb, entries }, true);
    notice(tr(verb === 'show' ? 'live.onAir.shown' : 'live.onAir.queued'));
    return true;
  } catch (e) {
    notice(errorText(e, tr), true);
    return false;
  }
}

/** Whether the Live Studio streams (`live:state` phase), shared by every mounted button. */
const usePhase = create<{ live: boolean }>(() => ({ live: false }));
let listening = false;
function listenPhase(): void {
  if (listening || !inTauri()) return;
  listening = true;
  const set = (s: LiveBridgeState | null) => usePhase.setState({ live: s?.phase === 'live' });
  let heard = false;
  void listenHere<LiveBridgeState | null>(LIVE_STATE, (e) => {
    heard = true;
    set(e.payload);
  })
    .then(() => liveBridgeApi.state())
    .then((s) => {
      if (!heard) set(s);
    })
    .catch(() => undefined);
}

/** How long the confirmation pulse lasts (CSS keeps the same length). */
export const PULSE_MS = 900;

export function OnAirButton({ build, extras, disabled = false }: { build: () => RunItem[] | Promise<RunItem[]>; extras?: () => OnAirExtra[]; disabled?: boolean }) {
  const t = useT();
  const live = usePhase((s) => s.live);
  const [sent, setSent] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    listenPhase();
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  const send = async (verb: 'show' | 'queue') => {
    if (!(await sendEntries(build, verb))) return;
    setSent((n) => n + 1);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setSent(0), PULSE_MS);
  };

  const open = (e: ReactMouseEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const own = extras?.() ?? [];
    const nodes: MenuNode[] = [
      { type: 'item', id: 'onair.show', label: t('live.onAir.show'), enabled: true },
      { type: 'item', id: 'onair.queue', label: t('live.onAir.queue'), enabled: true },
      ...(own.length > 0 ? [{ type: 'separator' } as const] : []),
      ...own.map((x): MenuNode => ({ type: 'item', id: `onair.x.${x.id}`, label: x.label, enabled: x.enabled ?? true, ...(x.checked === undefined ? {} : { checked: x.checked }) })),
    ];
    void popupMenu(
      nodes,
      (n) => {
        if (n.id === 'onair.show' || n.id === 'onair.queue') void send(n.id === 'onair.show' ? 'show' : 'queue');
        else own.find((x) => `onair.x.${x.id}` === n.id)?.run();
      },
      { x: r.left, y: r.bottom + 4, keyboard: e.detail === 0 },
    );
  };

  return (
    <button
      type="button"
      className={`icon-btn onair-btn${sent ? ' sent' : ''}${live ? ' live' : ''}`}
      title={live ? `${t('live.onAir.title')} · ${t('live.onAir.live')}` : t('live.onAir.title')}
      aria-label={t('live.onAir.button')}
      aria-haspopup="menu"
      disabled={disabled}
      onClick={open}
      data-qa="onair"
    >
      <Radio size={15} aria-hidden />
      {live && <span className="onair-dot" aria-hidden />}
      {sent > 0 && <span key={sent} className="onair-ring" aria-hidden />}
    </button>
  );
}
