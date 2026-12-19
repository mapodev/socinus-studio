/**
 * Studio mode and transitions of the Live Studio (1.0.0 package I, `studio.ts`): the dock panel
 * "Transitions" (studio mode on/off, cut/fade/slide with its length and direction, the panic scene
 * and its button and key) and the line under the preview that lists outputs stopped while live with
 * "Resume" (`HaltedOutputs`). The big "Transition" button sits between preview and program
 * (`PreviewPanel`).
 */
import { useEffect, useState } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Siren, TriangleAlert } from 'lucide-react';
import { addTexts, useT } from '../../app/i18n';
import { resumeOutput } from '../broadcast';
import { MAX_TRANSITION_MS, MIN_TRANSITION_MS, SLIDE_DIRECTIONS, studioOf, TRANSITION_KINDS, type SlideDirection, type Transition } from '../scene/model';
import { useLive, useLiveStore, useSpeech } from '../store';
import { addPanicScene, panic, patchStudio, setStudioMode } from '../studio';
import { formatName } from './CanvasEditor';
import { sceneLabel } from './ScenesPanel';
import './TransitionPanel.css';

addTexts({
  de: {
    'live.studio.title': 'Übergänge',
    'live.studio.mode': 'Studiomodus (Vorschau und Programm)',
    'live.studio.modeHint': 'Bearbeiten in der Vorschau, „Übergang“ schickt sie ins Programm.',
    'live.studio.quickHint': 'Ein Klick auf eine Szene schickt sie sofort ins Programm.',
    'live.studio.kind': 'Übergang',
    'live.studio.kind.cut': 'Schnitt',
    'live.studio.kind.fade': 'Überblenden',
    'live.studio.kind.slide': 'Schieben',
    'live.studio.ms': 'Dauer (ms)',
    'live.studio.direction': 'Richtung',
    'live.studio.direction.left': 'Nach links',
    'live.studio.direction.right': 'Nach rechts',
    'live.studio.direction.up': 'Nach oben',
    'live.studio.direction.down': 'Nach unten',
    'live.studio.transition': 'Übergang',
    'live.studio.transitionTitle': 'Vorschau ins Programm schicken ({kind})',
    'live.studio.preview': 'Vorschau',
    'live.studio.program': 'Programm',
    'live.studio.panicScene': 'Sichere Szene (Notfall)',
    'live.studio.panicNone': 'Keine',
    'live.studio.panicCreate': '„Gleich zurück“-Szene anlegen',
    'live.studio.panicName': 'Gleich zurück',
    'live.studio.panicText': 'Gleich geht es weiter',
    'live.studio.panic': 'Notfall: {scene}',
    'live.studio.panicKey': 'Taste {key} schneidet sofort auf die sichere Szene.',
    'live.studio.panicNeedsScene': 'Erst eine sichere Szene wählen.',
    'live.halted.lag': 'Ausgabe {format} angehalten (Encoder zu langsam).',
    'live.halted.failed': 'Ausgabe {format} angehalten (Encoder erneut ausgefallen).',
    'live.halted.off': 'Ausgeschaltet: {list}.',
    'live.halted.resume': 'Wieder aufnehmen',
  },
  en: {
    'live.studio.title': 'Transitions',
    'live.studio.mode': 'Studio mode (preview and program)',
    'live.studio.modeHint': 'Edit in the preview; “Transition” takes it to program.',
    'live.studio.quickHint': 'A click on a scene puts it on program at once.',
    'live.studio.kind': 'Transition',
    'live.studio.kind.cut': 'Cut',
    'live.studio.kind.fade': 'Fade',
    'live.studio.kind.slide': 'Slide',
    'live.studio.ms': 'Duration (ms)',
    'live.studio.direction': 'Direction',
    'live.studio.direction.left': 'To the left',
    'live.studio.direction.right': 'To the right',
    'live.studio.direction.up': 'Upwards',
    'live.studio.direction.down': 'Downwards',
    'live.studio.transition': 'Transition',
    'live.studio.transitionTitle': 'Take the preview to program ({kind})',
    'live.studio.preview': 'Preview',
    'live.studio.program': 'Program',
    'live.studio.panicScene': 'Safe scene (panic)',
    'live.studio.panicNone': 'None',
    'live.studio.panicCreate': 'Create a “Be right back” scene',
    'live.studio.panicName': 'Be right back',
    'live.studio.panicText': 'Be right back',
    'live.studio.panic': 'Panic: {scene}',
    'live.studio.panicKey': 'Key {key} cuts to the safe scene at once.',
    'live.studio.panicNeedsScene': 'Choose a safe scene first.',
    'live.halted.lag': 'Output {format} stopped (encoder too slow).',
    'live.halted.failed': 'Output {format} stopped (its encoder failed again).',
    'live.halted.off': 'Turned off: {list}.',
    'live.halted.resume': 'Resume',
  },
  pl: {
    'live.studio.title': 'Przejścia',
    'live.studio.mode': 'Tryb studia (podgląd i program)',
    'live.studio.modeHint': 'Edycja w podglądzie, „Przejście” wysyła go do programu.',
    'live.studio.quickHint': 'Kliknięcie sceny od razu wysyła ją do programu.',
    'live.studio.kind': 'Przejście',
    'live.studio.kind.cut': 'Cięcie',
    'live.studio.kind.fade': 'Przenikanie',
    'live.studio.kind.slide': 'Przesunięcie',
    'live.studio.ms': 'Czas (ms)',
    'live.studio.direction': 'Kierunek',
    'live.studio.direction.left': 'W lewo',
    'live.studio.direction.right': 'W prawo',
    'live.studio.direction.up': 'W górę',
    'live.studio.direction.down': 'W dół',
    'live.studio.transition': 'Przejście',
    'live.studio.transitionTitle': 'Wyślij podgląd do programu ({kind})',
    'live.studio.preview': 'Podgląd',
    'live.studio.program': 'Program',
    'live.studio.panicScene': 'Bezpieczna scena (awaria)',
    'live.studio.panicNone': 'Brak',
    'live.studio.panicCreate': 'Utwórz scenę „Zaraz wracamy”',
    'live.studio.panicName': 'Zaraz wracamy',
    'live.studio.panicText': 'Zaraz wracamy',
    'live.studio.panic': 'Awaria: {scene}',
    'live.studio.panicKey': 'Klawisz {key} od razu przełącza na bezpieczną scenę.',
    'live.studio.panicNeedsScene': 'Najpierw wybierz bezpieczną scenę.',
    'live.halted.lag': 'Wyjście {format} zatrzymane (koder za wolny).',
    'live.halted.failed': 'Wyjście {format} zatrzymane (koder ponownie zawiódł).',
    'live.halted.off': 'Wyłączone: {list}.',
    'live.halted.resume': 'Wznów',
  },
});

type T = (key: string, vars?: Record<string, string | number>) => string;

const mac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || navigator.userAgent);

/** The panic key: Cmd+Shift+P on the Mac, Ctrl+Shift+P elsewhere (not taken by the app menu). */
export const PANIC_KEY = mac ? '⌘⇧P' : 'Ctrl+Shift+P';

/** Whether a key event is the panic key. */
export function isPanicKey(e: Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>, onMac = mac): boolean {
  const mod = onMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  return mod && e.shiftKey && !e.altKey && (e.code === 'KeyP' || e.key.toLowerCase() === 'p');
}

/** "Fade · 300 ms", "Slide ← · 500 ms", "Cut". */
export function transitionLabel(tr: Transition, t: T): string {
  const kind = t(`live.studio.kind.${tr.kind}`);
  if (tr.kind === 'cut') return kind;
  const arrow = tr.kind === 'slide' ? ` ${ARROWS[tr.direction]}` : '';
  return `${kind}${arrow} · ${tr.ms} ms`;
}

const ARROWS: Record<SlideDirection, string> = { left: '←', right: '→', up: '↑', down: '↓' };
const ARROW_ICONS = { left: ArrowLeft, right: ArrowRight, up: ArrowUp, down: ArrowDown } as const;

export function TransitionPanel() {
  const t = useT();
  const store = useLiveStore();
  const show = useLive((s) => s.show);
  const studio = studioOf(show);
  const tr = studio.transition;
  const panicScene = show.scenes.find((s) => s.id === studio.panicSceneId);
  // The length field keeps what is typed until it is left or confirmed.
  const [msText, setMsText] = useState<string | null>(null);

  // The panic key works anywhere in the window (also while typing: it types nothing).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isPanicKey(e)) return;
      e.preventDefault();
      panic(store);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [store]);

  const setTransition = (patch: Partial<Transition>) => patchStudio(store, { transition: { ...tr, ...patch } });
  const commitMs = () => {
    if (msText === null) return;
    const v = Number(msText);
    setMsText(null);
    if (Number.isFinite(v)) setTransition({ ms: Math.round(Math.min(MAX_TRANSITION_MS, Math.max(MIN_TRANSITION_MS, v))) });
  };

  return (
    <section className="live-dock-panel live-studio-panel" aria-labelledby="live-studio-title">
      <div className="live-dock-head">
        <h2 id="live-studio-title">{t('live.studio.title')}</h2>
      </div>
      <div className="live-studio-body">
        <label className="live-studio-check" title={t(studio.on ? 'live.studio.modeHint' : 'live.studio.quickHint')}>
          <input type="checkbox" checked={studio.on} onChange={(e) => setStudioMode(store, e.target.checked)} />
          <span>{t('live.studio.mode')}</span>
        </label>
        <div className="live-studio-row">
          <div className="live-segments" role="group" aria-label={t('live.studio.kind')}>
            {TRANSITION_KINDS.map((kind) => (
              <button key={kind} type="button" aria-pressed={tr.kind === kind} onClick={() => setTransition({ kind })}>
                {t(`live.studio.kind.${kind}`)}
              </button>
            ))}
          </div>
        </div>
        {tr.kind !== 'cut' ? (
          <div className="live-studio-row">
            <label className="live-studio-ms">
              <span>{t('live.studio.ms')}</span>
              <input
                type="number"
                min={MIN_TRANSITION_MS}
                max={MAX_TRANSITION_MS}
                step={50}
                value={msText ?? String(tr.ms)}
                onChange={(e) => setMsText(e.target.value)}
                onBlur={commitMs}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitMs();
                }}
              />
            </label>
            {tr.kind === 'slide' ? (
              <div className="live-segments" role="group" aria-label={t('live.studio.direction')}>
                {SLIDE_DIRECTIONS.map((direction) => {
                  const Icon = ARROW_ICONS[direction];
                  return (
                    <button key={direction} type="button" aria-pressed={tr.direction === direction} aria-label={t(`live.studio.direction.${direction}`)} title={t(`live.studio.direction.${direction}`)} onClick={() => setTransition({ direction })}>
                      <Icon size={13} />
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : null}
        <label className="live-studio-field">
          <span>{t('live.studio.panicScene')}</span>
          <select value={studio.panicSceneId ?? ''} onChange={(e) => patchStudio(store, { panicSceneId: e.target.value || null })}>
            <option value="">{t('live.studio.panicNone')}</option>
            {show.scenes.map((scene) => (
              <option key={scene.id} value={scene.id}>
                {sceneLabel(scene, show, t)}
              </option>
            ))}
          </select>
        </label>
        {panicScene ? null : (
          <button type="button" className="live-studio-create" onClick={() => addPanicScene(store, t('live.studio.panicName'), t('live.studio.panicText'))}>
            {t('live.studio.panicCreate')}
          </button>
        )}
        <button
          type="button"
          className="live-panic"
          disabled={!panicScene || panicScene.id === show.programSceneId}
          title={panicScene ? t('live.studio.panicKey', { key: PANIC_KEY }) : t('live.studio.panicNeedsScene')}
          aria-keyshortcuts={mac ? 'Meta+Shift+P' : 'Control+Shift+P'}
          onClick={() => panic(store)}
        >
          <Siren size={14} />
          <span>{t('live.studio.panic', { scene: panicScene ? sceneLabel(panicScene, show, t) : '—' })}</span>
          <kbd>{PANIC_KEY}</kbd>
        </button>
      </div>
    </section>
  );
}

/**
 * Outputs stopped while live (the lag fallback, or an encoder that failed again) with the
 * destinations turned off for them, and "Resume" (`broadcast.ts`). Turning one of those
 * destinations on again in the destination panel resumes the output too.
 */
export function HaltedOutputs() {
  const t = useT();
  const store = useLiveStore();
  const speech = useSpeech();
  const halted = useLive((s) => s.halted);
  const phase = useLive((s) => s.phase);
  const formats = useLive((s) => s.show.formats);
  const dests = useLive((s) => s.settings.config.destinations);

  useEffect(
    () =>
      store.subscribe((s, prev) => {
        if (s.settings === prev.settings || s.phase !== 'live') return;
        for (const h of s.halted) {
          if (s.settings.config.destinations.some((d) => d.enabled && d.output === h.format)) void resumeOutput(store, speech.current, h.format);
        }
      }),
    [store, speech],
  );

  if (phase !== 'live' || halted.length === 0) return null;
  return (
    <div className="live-halted" role="status">
      {halted.map((h) => {
        const f = formats.find((x) => x.id === h.format);
        const names = h.destinations.map((id) => dests.find((d) => d.id === id)?.name || id);
        return (
          <p key={h.format}>
            <TriangleAlert size={14} aria-hidden="true" />
            <span>
              {t(`live.halted.${h.reason}`, { format: f ? formatName(f, formats) : h.format })}
              {names.length > 0 ? ` ${t('live.halted.off', { list: names.join(', ') })}` : ''}
            </span>
            <button type="button" onClick={() => void resumeOutput(store, speech.current, h.format)}>
              {t('live.halted.resume')}
            </button>
          </p>
        );
      })}
    </div>
  );
}
