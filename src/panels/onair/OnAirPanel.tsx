/**
 * "On air" dock (package S9, docs/livestream/PLAN.md §13.2 no. 14 and §13.3): the Live Studio's
 * run sheet mirrored in a workspace window. What is on air (program) and what the next take puts
 * on air (preview), Back / Take / Next / Clear (bridge controls, the same as the palette's), the
 * whole run with the entry on air marked, and a drop target: studio content dragged here goes to
 * the Live Studio through the bridge — on air now, next, or at the end of the run sheet. A field
 * adds a typed passage (verses) or text (a text card). Labels come from the Live Studio and are
 * shown as plain text only.
 */
import {
  BookOpen,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Circle,
  Columns3,
  Eraser,
  FileText,
  GalleryHorizontal,
  Hash,
  Image,
  Languages,
  ListPlus,
  ListStart,
  ListTree,
  MessageSquareQuote,
  Play,
  Presentation,
  Radio,
  RadioTower,
  Scale,
  Trophy,
  UserRound,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent, type RefObject } from 'react';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { liveApi, type LiveControl } from '../../ipc/api';
import { LIVE_DRAG_STATE_EVENT, LIVE_DROP_EVENT, LIVE_ITEM_MIME, passageEntries, textEntry, type LiveDropDetail } from '../../live/content/drag';
import { DROP_VERBS, readDrop, verbAt, watchHtmlDrops, type DropResult, type DropVerb, type HtmlDropState } from '../../live/content/drop';
import { sendToLive } from '../../live/content/send';
import type { RunItem } from '../../live/scene/model';
import type { LiveStateEntry } from '../../ipc/liveBridge';
import { PanelHeader } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { dockView, entryLabel, kindKey, type DockRow } from './model';
import { useLiveState } from './useLiveState';
import './texts';
import './onair.css';

const KIND_ICONS: Record<string, typeof Hash> = {
  verse: BookOpen,
  quiz: Trophy,
  point: Hash,
  outline: ListTree,
  text: FileText,
  quote: MessageSquareQuote,
  word: Languages,
  compare: Columns3,
  person: UserRound,
  timeline: GalleryHorizontal,
  picture: Image,
  dossier: Scale,
  plan: CalendarDays,
  slide: Presentation,
};

function KindIcon({ kind, size = 14 }: { kind: string; size?: number }) {
  const Icon = KIND_ICONS[kind] ?? Circle;
  return <Icon size={size} aria-hidden="true" />;
}

const VERB_ICONS: Record<DropVerb, typeof Radio> = { show: Radio, next: ListStart, queue: ListPlus };

/** How long the confirmation line stays. */
const FLASH_MS = 2600;

interface Flash {
  id: number;
  text: string;
  error: boolean;
}

/** Program or preview: the entry with its kind and document, or what stands there instead. */
function Monitor({ role, entry, live, position, total }: { role: 'program' | 'preview'; entry: LiveStateEntry | null; live: boolean; position: number; total: number }) {
  const t = useT();
  return (
    <div className={`onair-monitor is-${role}${entry ? '' : ' is-empty'}${live ? ' is-live' : ''}`}>
      <div className="onair-monitor-head">
        <span className="onair-monitor-tag">
          {role === 'program' ? <span className="onair-monitor-led" aria-hidden="true" /> : null}
          {t(role === 'program' ? 'onair.program' : 'onair.preview')}
        </span>
        {role === 'program' && position > 0 ? <span className="onair-monitor-pos">{t('onair.position', { n: position, total })}</span> : null}
      </div>
      {/* A new entry mounts anew, so it animates in. */}
      <div className="onair-monitor-body" key={entry?.id ?? 'none'}>
        {entry ? (
          <>
            <span className="onair-monitor-kind">
              <KindIcon kind={entry.kind} size={13} />
              {t(kindKey(entry.kind))}
            </span>
            <span className="onair-monitor-label">{entry.label || t(kindKey(entry.kind))}</span>
            {entry.group?.title ? <span className="onair-monitor-group">{entry.group.title}</span> : null}
          </>
        ) : (
          <span className="onair-monitor-none">{t(role === 'program' ? 'onair.nothing' : 'onair.endOfRun')}</span>
        )}
      </div>
    </div>
  );
}

function RunRow({ row, current }: { row: DockRow; current: RefObject<HTMLLIElement | null> }) {
  const t = useT();
  const e = row.entry;
  return (
    <li ref={row.state === 'onAir' ? current : undefined} className={`onair-row is-${row.state}`} aria-current={row.state === 'onAir' ? 'true' : undefined}>
      <span className="onair-row-mark" aria-hidden="true" />
      <span className="onair-row-icon" title={t(kindKey(e.kind))}>
        <KindIcon kind={e.kind} size={13} />
      </span>
      <span className="onair-row-label">{e.label || t(kindKey(e.kind))}</span>
      {row.state === 'onAir' ? <span className="onair-row-badge is-onair">{t('onair.program')}</span> : row.state === 'next' ? <span className="onair-row-badge">{t('onair.preview')}</span> : null}
    </li>
  );
}

/** The three drop targets over the dock's body (same look as over the Live Studio window). */
function DropZones({ verb }: { verb: DropVerb | null }) {
  const t = useT();
  const [on, setOn] = useState(false);
  // The next frame, so the targets animate in.
  useEffect(() => {
    const id = requestAnimationFrame(() => setOn(true));
    return () => cancelAnimationFrame(id);
  }, []);
  return (
    <div className={`live-drop-veil is-inline${on ? ' is-on' : ''}`} aria-hidden="true">
      <div className="live-drop-title">{t('onair.drop.title')}</div>
      <div className="live-drop-zones">
        {DROP_VERBS.map((v) => {
          const Icon = VERB_ICONS[v];
          return (
            <div key={v} className={`live-drop-zone is-${v}${verb === v ? ' is-over' : ''}`} data-live-verb={v}>
              <span className="live-drop-zone-icon">
                <Icon size={18} aria-hidden="true" />
              </span>
              <span className="live-drop-zone-text">
                <strong>{t(`onair.verb.${v}`)}</strong>
                <small>{t(`onair.verb.${v}.sub`)}</small>
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function OnAirPanel(props: PanelProps) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const { state, ready } = useLiveState();
  const view = useMemo(() => dockView(state), [state]);
  const [busy, setBusy] = useState<LiveControl | null>(null);
  const [flash, setFlash] = useState<Flash | null>(null);
  const [drop, setDrop] = useState<HtmlDropState>({ active: false, verb: null });
  const [armed, setArmed] = useState(false);
  const [text, setText] = useState('');
  const body = useRef<HTMLDivElement>(null);
  const current = useRef<HTMLLIElement>(null);
  const flashId = useRef(0);

  const say = (text: string, error = false) => setFlash({ id: ++flashId.current, text, error });
  useEffect(() => {
    if (!flash) return;
    const id = setTimeout(() => setFlash((f) => (f?.id === flash.id ? null : f)), FLASH_MS);
    return () => clearTimeout(id);
  }, [flash]);

  /** Sends entries to the Live Studio (it opens when closed) and confirms; false when that failed. */
  const deliver = async (verb: DropVerb, entries: RunItem[]): Promise<boolean> => {
    if (entries.length === 0) return true;
    try {
      await sendToLive({ type: 'items', verb, entries }, true);
      const label = entryLabel(entries[0]!, lang, t);
      if (entries.length > 1) say(t('onair.drop.added', { n: entries.length }));
      else say(t(verb === 'show' ? 'onair.drop.shownOne' : verb === 'next' ? 'onair.drop.nextOne' : 'onair.drop.addedOne', { label }));
      return true;
    } catch (e) {
      say(t('onair.error', { reason: e instanceof Error ? e.message : String(e) }), true);
      return false;
    }
  };
  const settle = (r: DropResult, verb: DropVerb | null) => {
    if ('refused' in r) say(t(`onair.drop.${r.refused}`), true);
    else void deliver(verb ?? 'queue', r.entries);
  };
  // Handlers read the latest render (they are attached once).
  const latest = useRef({ settle, lang });
  latest.current = { settle, lang };

  // HTML5 drops (macOS, Linux), also from other windows.
  useEffect(() => {
    const el = body.current;
    if (!el) return;
    return watchHtmlDrops(el, {
      onState: setDrop,
      onDrop: (dt, verb) => {
        const { settle, lang } = latest.current;
        settle(readDrop(dt, { lang, edition: useSettings.getState().defaultVersion }), verb);
      },
    });
  }, []);

  // Pointer drops (Windows) and drags under way in this window: the dock shows itself as a target.
  useEffect(() => {
    const el = body.current;
    if (!el) return;
    const onPointer = (e: Event) => {
      const d = (e as CustomEvent<LiveDropDetail>).detail;
      if (d.phase === 'leave') return setDrop({ active: false, verb: null });
      if (d.phase !== 'drop') return setDrop({ active: true, verb: verbAt(d.el) });
      setDrop({ active: false, verb: null });
      const drag = d.drag;
      if (!drag) return;
      latest.current.settle(drag.entries.length > 0 ? { entries: drag.entries } : { refused: drag.hint ?? 'notHere' }, verbAt(d.el));
    };
    const onPointerState = (e: Event) => setArmed(!!(e as CustomEvent<{ active: boolean }>).detail?.active);
    const onStart = (e: DragEvent) => setArmed(Array.from(e.dataTransfer?.types ?? []).includes(LIVE_ITEM_MIME));
    const onEnd = () => setArmed(false);
    el.addEventListener(LIVE_DROP_EVENT, onPointer);
    window.addEventListener(LIVE_DRAG_STATE_EVENT, onPointerState);
    document.addEventListener('dragstart', onStart);
    document.addEventListener('dragend', onEnd);
    document.addEventListener('drop', onEnd);
    return () => {
      el.removeEventListener(LIVE_DROP_EVENT, onPointer);
      window.removeEventListener(LIVE_DRAG_STATE_EVENT, onPointerState);
      document.removeEventListener('dragstart', onStart);
      document.removeEventListener('dragend', onEnd);
      document.removeEventListener('drop', onEnd);
    };
  }, []);

  // Keeps the entry on air in sight.
  useEffect(() => {
    const el = current.current;
    if (!el || typeof el.scrollIntoView !== 'function') return;
    const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({ block: 'nearest', behavior: still ? 'auto' : 'smooth' });
  }, [view.onAir?.id]);

  const control = async (action: LiveControl) => {
    setBusy(action);
    try {
      await sendToLive({ type: 'control', action });
    } catch (e) {
      say(t('onair.error', { reason: e instanceof Error ? e.message : String(e) }), true);
    } finally {
      setBusy(null);
    }
  };

  const add = (e: FormEvent) => {
    e.preventDefault();
    const typed = text.trim();
    if (!typed) return;
    const verses = passageEntries(typed, lang, useSettings.getState().defaultVersion);
    const card = verses.length > 0 ? null : textEntry(typed);
    // The field empties at once (a second Enter sends nothing twice); what was not sent comes back.
    setText('');
    void deliver('queue', card ? [card] : verses).then((sent) => {
      if (!sent) setText((now) => now || text);
    });
  };

  const live = view.phase === 'live';
  const phaseText = !ready ? '' : view.open ? t(`onair.phase.${view.phase}`) : t('onair.phase.closed');
  const total = view.rows.length;
  const controls: { action: LiveControl; icon: typeof Play; primary?: boolean }[] = [
    { action: 'prev', icon: ChevronLeft },
    { action: 'take', icon: Play, primary: true },
    { action: 'next', icon: ChevronRight },
    { action: 'clear', icon: Eraser },
  ];

  return (
    <div className="panel onair-panel">
      <PanelHeader props={props}>
        <span className="panel-title">{t('panel.onair')}</span>
        {phaseText ? (
          <span className={`onair-phase is-${view.open ? view.phase : 'closed'}`} role="status" aria-label={t('onair.status', { phase: phaseText })}>
            <span className="onair-phase-dot" aria-hidden="true" />
            {phaseText}
          </span>
        ) : null}
      </PanelHeader>
      <div ref={body} className={`onair-body${drop.active ? ' is-dropping' : ''}${armed ? ' is-armed' : ''}${live ? ' is-live' : ''}`} data-live-drop="dock">
        <div className="onair-scroll">
          {!ready ? null : !view.open ? (
            <div className="onair-closed">
              <span className="onair-closed-icon" aria-hidden="true">
                <RadioTower size={30} />
              </span>
              <h3>{t('onair.closed.title')}</h3>
              <p>{t('onair.closed.body')}</p>
              <button type="button" className="onair-open" onClick={() => void liveApi.open(null).catch((e: unknown) => say(t('onair.error', { reason: String(e) }), true))}>
                <RadioTower size={15} aria-hidden="true" />
                {t('onair.open')}
              </button>
            </div>
          ) : (
            <>
              <section className="onair-monitors">
                <Monitor role="program" entry={view.onAir} live={live} position={view.position} total={total} />
                <Monitor role="preview" entry={view.next} live={false} position={0} total={total} />
              </section>
              <div className="onair-controls" role="toolbar" aria-label={t('onair.controls')}>
                {controls.map(({ action, icon: Icon, primary }) => (
                  <button
                    key={action}
                    type="button"
                    className={`onair-control is-${action}${primary ? ' is-primary' : ''}${busy === action ? ' is-busy' : ''}`}
                    // One command at a time: a double click must not take or step twice.
                    onClick={() => (busy === null ? void control(action) : undefined)}
                    aria-disabled={busy !== null}
                    title={t(`onair.${action}.hint`)}
                    aria-label={`${t(`onair.${action}`)}: ${t(`onair.${action}.hint`)}`}
                  >
                    <Icon size={primary ? 18 : 16} aria-hidden="true" />
                    <span>{t(`onair.${action}`)}</span>
                  </button>
                ))}
              </div>
              <section className="onair-run" aria-label={t('onair.run')}>
                <h3 className="onair-run-head">
                  {t('onair.run')}
                  <span className="onair-run-count">{total}</span>
                </h3>
                {total === 0 ? (
                  <p className="onair-run-empty">{t('onair.runEmpty')}</p>
                ) : (
                  <ol className="onair-list">
                    {view.rows.flatMap((row) => [
                      ...(row.heading ? [<li key={`h:${row.entry.id}`} className="onair-group">{row.heading}</li>] : []),
                      <RunRow key={row.entry.id} row={row} current={current} />,
                    ])}
                  </ol>
                )}
              </section>
            </>
          )}
        </div>
        <form className="onair-add" onSubmit={add}>
          <input
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={t('onair.add.placeholder')}
            aria-label={t('onair.add.label')}
            title={t('onair.add.hint')}
            maxLength={2000}
          />
          <button type="submit" className="onair-add-btn" disabled={!text.trim()} aria-label={t('onair.add.submit')} title={t('onair.add.hint')}>
            <ListPlus size={16} aria-hidden="true" />
          </button>
        </form>
        {flash ? (
          <div key={flash.id} className={`onair-flash${flash.error ? ' is-error' : ''}`} aria-hidden="true">
            {flash.text}
          </div>
        ) : null}
        {/* One live region for every confirmation (a new element per message may go unannounced). */}
        <div className="sr-only" role="status" aria-live={flash?.error ? 'assertive' : 'polite'}>
          {flash?.text ?? ''}
        </div>
        {drop.active ? <DropZones verb={drop.verb} /> : null}
      </div>
    </div>
  );
}
