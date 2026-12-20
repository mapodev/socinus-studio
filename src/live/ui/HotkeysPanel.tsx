/**
 * Hotkeys of the Live Studio (1.0.0 package L, `hotkeys.ts`): the side section lists the bound keys
 * and runs them; "Edit" opens the sheet with every action, its keys (recorded by pressing them),
 * the system-wide switch per key and what stands against a key (reserved, moved, refused by the
 * system).
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Globe, Keyboard, Plus, RotateCcw, TriangleAlert, X } from 'lucide-react';
import { useStore } from 'zustand';
import { confirmStep } from '../../app/confirm';
import { addTexts, useT } from '../../app/i18n';
import { shortcutFromEvent } from '../../quick/hotkey';
import { audioOffersOf } from '../audio/inputs';
import { mixOf } from '../audio/model';
import { shownChannels } from '../audio/plan';
import {
  assignKey,
  defaultMap,
  globalProblemText,
  hasRealModifier,
  HOTKEY_GROUPS,
  hotkeyAction,
  hotkeyActions,
  hotkeyActionsVersion,
  hotkeysOf,
  keyLabel,
  keysOf,
  MAX_GLOBAL,
  MAX_KEYS_PER_ACTION,
  removeKey,
  setGlobal,
  setHotkeyMap,
  sharedKey,
  startHotkeys,
  subscribeHotkeyActions,
  type Binding,
  type HotkeyAction,
} from '../hotkeys';
import type { LiveShow } from '../scene/model';
import { useLive, useLiveStore, useSpeech, type LiveStore } from '../store';
import { channelName } from './MixerPanel';
import { sceneLabel } from './ScenesPanel';
import './HotkeysPanel.css';

addTexts({
  de: {
    'live.hotkeys.title': 'Tastenkürzel',
    'live.hotkeys.edit': 'Bearbeiten …',
    'live.hotkeys.none': 'Keine Tasten belegt.',
    'live.hotkeys.intro': 'Tasten mit ⌘/Strg oder Alt wirken überall im Live-Studio, andere nur, wenn kein Textfeld den Fokus hat. Mit dem Globus wirkt eine Taste auch, wenn eine andere App vorn ist.',
    'live.hotkeys.reset': 'Standard',
    'live.hotkeys.resetConfirm': 'Alle Tastenkürzel auf den Standard zurücksetzen?',
    'live.hotkeys.close': 'Schließen',
    'live.hotkeys.add': 'Taste für „{action}“ hinzufügen',
    'live.hotkeys.press': 'Tasten drücken … (Esc bricht ab)',
    'live.hotkeys.change': 'Taste {key} für „{action}“ ändern',
    'live.hotkeys.remove': 'Taste {key} entfernen',
    'live.hotkeys.global': 'Systemweit (auch wenn eine andere App vorn ist)',
    'live.hotkeys.globalFull': 'Höchstens {n} systemweite Tasten.',
    'live.hotkeys.moved': 'Die Taste gehörte zu „{action}“ und wurde hierher verschoben.',
    'live.hotkeys.full': 'Höchstens {n} Tasten je Aktion.',
    'live.hotkeys.invalid': 'Diese Taste kann nicht belegt werden.',
    'live.hotkeys.problems': '{n} systemweite Taste(n) wirken nur im Live-Studio.',
    'live.hotkeys.channelNone': 'kein Kanal',
    'live.hotkeys.sceneNone': 'keine Szene',
  },
  en: {
    'live.hotkeys.title': 'Hotkeys',
    'live.hotkeys.edit': 'Edit …',
    'live.hotkeys.none': 'No keys bound.',
    'live.hotkeys.intro': 'Keys with ⌘/Ctrl or Alt work anywhere in the Live Studio, others only while no text field has the focus. With the globe a key also works while another app is in front.',
    'live.hotkeys.reset': 'Defaults',
    'live.hotkeys.resetConfirm': 'Reset every hotkey to the defaults?',
    'live.hotkeys.close': 'Close',
    'live.hotkeys.add': 'Add a key for “{action}”',
    'live.hotkeys.press': 'Press the keys … (Esc cancels)',
    'live.hotkeys.change': 'Change key {key} of “{action}”',
    'live.hotkeys.remove': 'Remove key {key}',
    'live.hotkeys.global': 'System-wide (also while another app is in front)',
    'live.hotkeys.globalFull': 'At most {n} system-wide keys.',
    'live.hotkeys.moved': 'The key belonged to “{action}” and moved here.',
    'live.hotkeys.full': 'At most {n} keys per action.',
    'live.hotkeys.invalid': 'This key cannot be bound.',
    'live.hotkeys.problems': '{n} system-wide key(s) work in the Live Studio only.',
    'live.hotkeys.channelNone': 'no channel',
    'live.hotkeys.sceneNone': 'no scene',
  },
  pl: {
    'live.hotkeys.title': 'Skróty klawiszowe',
    'live.hotkeys.edit': 'Edytuj …',
    'live.hotkeys.none': 'Brak przypisanych klawiszy.',
    'live.hotkeys.intro': 'Klawisze z ⌘/Ctrl lub Alt działają w całym studiu na żywo, pozostałe tylko wtedy, gdy żadne pole tekstowe nie ma fokusu. Z globusem klawisz działa także, gdy na wierzchu jest inna aplikacja.',
    'live.hotkeys.reset': 'Domyślne',
    'live.hotkeys.resetConfirm': 'Przywrócić wszystkie skróty domyślne?',
    'live.hotkeys.close': 'Zamknij',
    'live.hotkeys.add': 'Dodaj klawisz dla „{action}”',
    'live.hotkeys.press': 'Naciśnij klawisze … (Esc anuluje)',
    'live.hotkeys.change': 'Zmień klawisz {key} dla „{action}”',
    'live.hotkeys.remove': 'Usuń klawisz {key}',
    'live.hotkeys.global': 'W całym systemie (także gdy na wierzchu jest inna aplikacja)',
    'live.hotkeys.globalFull': 'Najwyżej {n} klawiszy ogólnosystemowych.',
    'live.hotkeys.moved': 'Klawisz należał do „{action}” i został przeniesiony tutaj.',
    'live.hotkeys.full': 'Najwyżej {n} klawisze na czynność.',
    'live.hotkeys.invalid': 'Tego klawisza nie można przypisać.',
    'live.hotkeys.problems': 'Klawisze ogólnosystemowe ({n}) działają tylko w studiu na żywo.',
    'live.hotkeys.channelNone': 'brak kanału',
    'live.hotkeys.sceneNone': 'brak sceny',
  },
});

type T = (key: string, vars?: Record<string, string | number>) => string;

function useActions(): HotkeyAction[] {
  useSyncExternalStore(subscribeHotkeyActions, hotkeyActionsVersion);
  return hotkeyActions();
}

/** What a numbered action acts on now: the scene at its place, the mixer channel at its row. */
function useDetail(store: LiveStore): (id: string) => string | null {
  const t = useT();
  const show = useLive((s) => s.show);
  const media = useLive((s) => s.media);
  return (id: string) => {
    const scene = /^scene-(\d)$/.exec(id);
    if (scene) {
      const s = show.scenes[Number(scene[1]) - 1];
      return s ? sceneLabel(s, show, t) : t('live.hotkeys.sceneNone');
    }
    const mute = /^mute-(\d)$/.exec(id);
    if (mute) {
      const c = channelAt(show, store, Number(mute[1]));
      return c ? channelName(c, t, { sources: show.sources, media: media?.items ?? null, label: '' }) : t('live.hotkeys.channelNone');
    }
    return null;
  };
}

function channelAt(show: LiveShow, store: LiveStore, n: number) {
  return shownChannels(mixOf(show), show.sources, audioOffersOf(store).ids())[n - 1]?.channel ?? null;
}

/** "Scene 2 · Talk". */
function actionName(action: HotkeyAction, t: T, detail: (id: string) => string | null): string {
  const d = detail(action.id);
  return d ? `${action.label(t)} · ${d}` : action.label(t);
}

export function HotkeysPanel() {
  const t = useT();
  const store = useLiveStore();
  const speech = useSpeech();
  const state = hotkeysOf(store);
  const map = useStore(state, (s) => s.map);
  const global = useStore(state, (s) => s.global);
  const actions = useActions();
  const detail = useDetail(store);
  const [open, setOpen] = useState(false);

  // The keys work as long as the Live Studio is open (the panel is part of its shell).
  useEffect(() => {
    const runner = startHotkeys(store, speech);
    return () => runner.dispose();
  }, [store, speech]);

  const bound = actions.filter((a) => keysOf(map, a.id).length > 0);
  const problems = map.bindings.filter((b) => b.global && global[b.key] && !global[b.key]!.registered).length;

  return (
    <section className="live-section live-hotkeys" aria-labelledby="live-hotkeys-title">
      <div className="live-row">
        <h2 id="live-hotkeys-title">{t('live.hotkeys.title')}</h2>
        <button type="button" className="live-primary-soft" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <Keyboard size={14} aria-hidden />
          {t('live.hotkeys.edit')}
        </button>
      </div>
      {bound.length === 0 ? (
        <p className="live-note">{t('live.hotkeys.none')}</p>
      ) : (
        <ul className="live-hotkeys-summary">
          {bound.map((a) => (
            <li key={a.id}>
              <span className="live-hotkeys-summary-name">{actionName(a, t, detail)}</span>
              {keysOf(map, a.id).map((b) => (
                <kbd key={b.key}>
                  {keyLabel(b.key)}
                  {b.global ? <Globe size={10} aria-label={t('live.hotkeys.global')} /> : null}
                </kbd>
              ))}
            </li>
          ))}
        </ul>
      )}
      {problems > 0 ? (
        <p className="live-warn">
          <TriangleAlert size={12} aria-hidden /> {t('live.hotkeys.problems', { n: problems })}
        </p>
      ) : null}
      {open ? <HotkeysSheet onClose={() => setOpen(false)} /> : null}
    </section>
  );
}

interface Note {
  action: string;
  text: string;
}

function HotkeysSheet({ onClose }: { onClose: () => void }) {
  const t = useT();
  const store = useLiveStore();
  const state = hotkeysOf(store);
  const map = useStore(state, (s) => s.map);
  const global = useStore(state, (s) => s.global);
  const actions = useActions();
  const detail = useDetail(store);
  const [capture, setCapture] = useState<{ action: string; slot: number } | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) close.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // While a key is recorded, no hotkey runs.
  useEffect(() => {
    state.setState({ capturing: capture !== null });
    return () => state.setState({ capturing: false });
  }, [state, capture]);

  const nameOf = (id: string) => {
    const a = hotkeyAction(id);
    return a ? actionName(a, t, detail) : id;
  };

  const record = (e: React.KeyboardEvent, action: string, slot: number) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
      setCapture(null);
      return;
    }
    const key = shortcutFromEvent(e.nativeEvent);
    if (!key) return; // only modifiers so far
    const result = assignKey(state.getState().map, action, slot, key);
    setCapture(null);
    if (!result.ok) {
      const why = result.why;
      const text =
        why === 'full' ? t('live.hotkeys.full', { n: MAX_KEYS_PER_ACTION }) : why === 'invalid' ? t('live.hotkeys.invalid') : t(`live.hotkeys.reserved.${why}`);
      setNote({ action, text: `${keyLabel(key)}: ${text}` });
      return;
    }
    setHotkeyMap(store, result.map);
    setNote(result.movedFrom ? { action, text: t('live.hotkeys.moved', { action: nameOf(result.movedFrom) }) } : null);
  };

  const toggleGlobal = (b: Binding) => {
    const next = setGlobal(state.getState().map, b.key, !b.global);
    if (next === state.getState().map && !b.global) {
      setNote({ action: b.action, text: hasRealModifier(b.key) ? t('live.hotkeys.globalFull', { n: MAX_GLOBAL }) : t('live.hotkeys.global.no-modifier') });
      return;
    }
    setHotkeyMap(store, next);
    setNote(null);
  };

  const reset = async () => {
    if (!(await confirmStep(t('live.hotkeys.resetConfirm')))) return;
    setHotkeyMap(store, defaultMap());
    setNote(null);
  };

  return (
    <div ref={ref} className="live-hotkeys-sheet" role="dialog" aria-label={t('live.hotkeys.title')} tabIndex={-1}>
      <div className="live-hotkeys-sheet-head">
        <h3>{t('live.hotkeys.title')}</h3>
        <button type="button" title={t('live.hotkeys.resetConfirm')} onClick={() => void reset()}>
          <RotateCcw size={13} aria-hidden />
          {t('live.hotkeys.reset')}
        </button>
        <button type="button" aria-label={t('live.hotkeys.close')} title={t('live.hotkeys.close')} onClick={onClose}>
          <X size={15} />
        </button>
      </div>
      <div className="live-hotkeys-sheet-body">
        <p className="live-hotkeys-intro">{t('live.hotkeys.intro')}</p>
        {HOTKEY_GROUPS.map((group) => {
          const list = actions.filter((a) => a.group === group);
          if (list.length === 0) return null;
          return (
            <section key={group} className="live-hotkeys-group" aria-labelledby={`live-hotkeys-${group}`}>
              <h4 id={`live-hotkeys-${group}`}>{t(`live.hotkeys.group.${group}`)}</h4>
              <ul>
                {list.map((a) => {
                  const keys = keysOf(map, a.id);
                  const name = actionName(a, t, detail);
                  const capturing = capture?.action === a.id ? capture.slot : null;
                  const warnings = keys.flatMap((b) => {
                    const out: string[] = [];
                    if (sharedKey(b.key)) out.push(`${keyLabel(b.key)}: ${t('live.hotkeys.shared')}`);
                    const answer = b.global ? global[b.key] : undefined;
                    if (answer && !answer.registered && answer.problem) out.push(`${keyLabel(b.key)}: ${globalProblemText(answer.problem, t)}`);
                    return out;
                  });
                  return (
                    <li key={a.id} className="live-hotkeys-row">
                      <span className="live-hotkeys-name">{name}</span>
                      <span className="live-hotkeys-keys">
                        {keys.map((b, slot) => (
                          <span key={b.key} className="live-hotkeys-key" data-global={b.global || undefined}>
                            {capturing === slot ? (
                              <CaptureButton label={t('live.hotkeys.press')} onKey={(e) => record(e, a.id, slot)} onCancel={() => setCapture(null)} />
                            ) : (
                              <button type="button" className="live-hotkeys-kbd" aria-label={t('live.hotkeys.change', { key: keyLabel(b.key), action: name })} onClick={() => setCapture({ action: a.id, slot })}>
                                <kbd>{keyLabel(b.key)}</kbd>
                              </button>
                            )}
                            <button
                              type="button"
                              className="live-hotkeys-icon"
                              aria-pressed={b.global}
                              aria-label={t('live.hotkeys.global')}
                              title={hasRealModifier(b.key) ? t('live.hotkeys.global') : t('live.hotkeys.global.no-modifier')}
                              disabled={!hasRealModifier(b.key) && !b.global}
                              onClick={() => toggleGlobal(b)}
                            >
                              <Globe size={12} />
                            </button>
                            <button type="button" className="live-hotkeys-icon" aria-label={t('live.hotkeys.remove', { key: keyLabel(b.key) })} onClick={() => setHotkeyMap(store, removeKey(state.getState().map, b.key))}>
                              <X size={12} />
                            </button>
                          </span>
                        ))}
                        {keys.length < MAX_KEYS_PER_ACTION ? (
                          capturing === keys.length ? (
                            <CaptureButton label={t('live.hotkeys.press')} onKey={(e) => record(e, a.id, keys.length)} onCancel={() => setCapture(null)} />
                          ) : (
                            <button type="button" className="live-hotkeys-icon" aria-label={t('live.hotkeys.add', { action: name })} title={t('live.hotkeys.add', { action: name })} onClick={() => setCapture({ action: a.id, slot: keys.length })}>
                              <Plus size={12} />
                            </button>
                          )
                        ) : null}
                      </span>
                      {note?.action === a.id ? (
                        <p className="live-hotkeys-note" role="status">
                          {note.text}
                        </p>
                      ) : null}
                      {warnings.map((w) => (
                        <p key={w} className="live-hotkeys-note live-warn">
                          <TriangleAlert size={11} aria-hidden /> {w}
                        </p>
                      ))}
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}

/** Records the next key press (focused at once; leaving it cancels). */
function CaptureButton({ label, onKey, onCancel }: { label: string; onKey: (e: React.KeyboardEvent) => void; onCancel: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <button ref={ref} type="button" className="live-hotkeys-capture" aria-live="polite" onKeyDown={onKey} onBlur={onCancel}>
      {label}
    </button>
  );
}
