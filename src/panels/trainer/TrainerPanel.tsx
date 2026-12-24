/**
 * Vocabulary and parsing trainer (FEATURES N13): three tabs — vocabulary cards from decks with
 * spaced repetition (`VocabTab`), parsing of real forms (`ParseTab`) and progress (`ProgressTab`).
 * The tabs follow the WAI-ARIA tab pattern (arrow keys, Home/End). State in user.db (local, in
 * backups, not synced).
 */
import './trainer.css';
import './texts';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Layers } from 'lucide-react';
import { inTauri, trainerApi, type DeckWords, type TrainerState, type VocabCard } from '../../ipc/api';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { errorText, useUserDataChanged } from '../../app/userData';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { dayNumber } from '../plans/plans';
import { cardKey, reviewsOn } from './scheduler';
import { VocabTab } from './VocabTab';
import { ParseTab } from './ParseTab';
import { ProgressTab } from './ProgressTab';

const TABS = ['vocab', 'parse', 'progress'] as const;
type Tab = (typeof TABS)[number];

const EMPTY: TrainerState = { decks: [], cards: [], days: [], parse: [], goal: 20, lookups: 0 };

export function TrainerPanel(props: PanelProps) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [group] = usePanelGroup(props);
  const initial = TABS.includes(props.params.tab as Tab) ? (props.params.tab as Tab) : 'vocab';
  const [tab, setTab] = useState<Tab>(initial);
  const [state, setState] = useState<TrainerState | null>(inTauri() ? null : EMPTY);
  const [cards, setCards] = useState(new Map<string, VocabCard>());
  const [error, setError] = useState<string | null>(null);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);

  const load = useCallback(() => {
    if (!inTauri()) return;
    trainerApi
      .state(dayNumber(new Date()))
      .then((s) => {
        setState(s);
        setCards(new Map(s.cards.map((c) => [cardKey(c), c])));
        setError(null);
      })
      .catch((e: unknown) => (setState((s) => s ?? EMPTY), setError(errorText(e, t))));
  }, [t]);
  useEffect(load, [load]);
  useUserDataChanged(['trainer', 'all'], load);

  const onSaved = useCallback((c: VocabCard) => setCards((m) => new Map(m).set(cardKey(c), c)), []);
  const deckWords = useCallback(
    async (id: number): Promise<DeckWords | null> => {
      const deck = state?.decks.find((d) => d.id === id);
      return deck ? trainerApi.deckWords(deck.spec, lang) : null;
    },
    [state, lang],
  );

  const onTabKey = (e: ReactKeyboardEvent, i: number) => {
    const next = e.key === 'ArrowRight' ? (i + 1) % TABS.length : e.key === 'ArrowLeft' ? (i + TABS.length - 1) % TABS.length : e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    setTab(TABS[next]!);
    tabs.current[next]?.focus();
  };

  const today = dayNumber(new Date());
  const done = useMemo(() => (state ? reviewsOn(state.days, today) : 0), [state, today]);
  const id = props.api?.id ?? 'trainer';

  return (
    <div className="panel trainer">
      <PanelHeader props={props}>
        <Layers size={15} aria-hidden />
        <span className="panel-title">{t('panel.trainer')}</span>
        {state && (
          <span className={`tr-goal${done >= state.goal ? ' met' : ''}`} title={done >= state.goal ? t('trainer.goalReached') : undefined}>
            {t('trainer.goalBar', { done, goal: state.goal })}
          </span>
        )}
      </PanelHeader>
      <div className="tr-tabs" role="tablist" aria-label={t('trainer.tabs')}>
        {TABS.map((x, i) => (
          <button
            key={x}
            ref={(el) => {
              tabs.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`${id}-tab-${x}`}
            aria-selected={tab === x}
            aria-controls={`${id}-pane-${x}`}
            tabIndex={tab === x ? 0 : -1}
            className="tr-tab"
            onClick={() => setTab(x)}
            onKeyDown={(e) => onTabKey(e, i)}
          >
            {t(`trainer.tab.${x}`)}
          </button>
        ))}
      </div>
      <div className="tr-scroll" role="tabpanel" id={`${id}-pane-${tab}`} aria-labelledby={`${id}-tab-${tab}`}>
        <div className="tr-wrap">
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          {!state && <p className="muted">{t('trainer.loading')}</p>}
          {state && tab === 'vocab' && <VocabTab state={state} cards={cards} group={group} onSaved={onSaved} reload={load} />}
          {state && tab === 'parse' && <ParseTab state={state} deckWords={deckWords} reload={load} />}
          {state && tab === 'progress' && <ProgressTab state={state} cards={cards} reload={load} />}
        </div>
      </div>
    </div>
  );
}
