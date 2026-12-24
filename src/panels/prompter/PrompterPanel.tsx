/**
 * Teleprompter panel (FEATURES A5): a sermon's run sheet as big, auto-scrolling text with the cue
 * list beside it. Space plays and pauses, ↑/↓ change the speed, Page Up/Down and ←/→ (presenter
 * remotes, foot pedals) go from cue to cue, M mirrors, +/− change the text size. The run clock
 * shows elapsed against planned time per cue; the current cue follows the presented slides made
 * from the run sheet and the reading line. "On second screen" shows the same picture full screen on
 * another screen (the presentation window's mechanism).
 *
 * Params: `documentId` (+ `nav`) of the sermon. Passage text is resolved through
 * `user_resolve_quotes`, which charges reads of protected editions like the reader does.
 */
import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { ChevronLeft, ChevronRight, FlipHorizontal2, Minus, MonitorUp, MonitorX, Pause, Play, Plus, RotateCcw, Square, Timer, Type } from 'lucide-react';
import { inTauri, userApi } from '../../ipc/api';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { LIST_DELAY_MS, errorText, useUserData } from '../../app/userData';
import { rangeLabel, type CanonRange } from '../../app/docTitle';
import { openPanel } from '../../app/workspaceApi';
import { PanelHeader } from '../PanelHeader';
import { usePanelVisible } from '../usePanelVisible';
import type { PanelProps } from '../registry';
import { parseSermon, type SermonDoc } from '../sermon/model';
import { buildRunSheet } from '../sermon/runsheet';
import { clock as fmt } from '../sermon/timing';
import { effectiveWpm } from '../sermon/timing';
import { usePassageWords } from '../sermon/usePassageWords';
import { elapsedS, prompterBlocks, prompterKey, prompterRanges, timeStatus } from './model';
import { initRun, useRun } from './run';
import { closeScreen, openScreen } from './screen';
import { PrompterView } from './PrompterView';
import './texts';
import './prompter.css';

export function PrompterPanel(props: PanelProps) {
  const t = useT();
  const visible = usePanelVisible(props.api);
  const paramDoc = (props.params.documentId as number | null | undefined) ?? null;
  const nav = props.params.nav as number | undefined;
  const [selected, setSelected] = useState<number | null>(paramDoc ?? useRun.getState().docId);
  const sermons = useUserData(() => userApi.listDocuments({ kind: 'sermon' }), ['documents'], [], { delayMs: LIST_DELAY_MS, visible });

  useEffect(() => {
    if (paramDoc != null) setSelected(paramDoc);
  }, [paramDoc, nav]);
  useEffect(() => {
    if ((props.params.documentId ?? null) !== selected) props.api.updateParameters({ ...props.params, documentId: selected });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- push only a changed selection into the params
  }, [selected]);
  useEffect(() => initRun(), []);

  return (
    <div className="panel prompter-panel">
      <PanelHeader props={props}>
        <span className="panel-title">{t('panel.prompter')}</span>
        <select className="prompter-pick" value={selected ?? ''} aria-label={t('prompter.choose')} onChange={(e) => setSelected(e.target.value ? Number(e.target.value) : null)}>
          <option value="">{t('prompter.choose')}</option>
          {(sermons.data ?? []).map((d) => (
            <option key={d.id} value={d.id}>
              {d.title}
            </option>
          ))}
        </select>
      </PanelHeader>
      {selected == null ? (
        <p className="muted prompter-placeholder">{sermons.data && sermons.data.length === 0 ? t('prompter.none') : t('prompter.choose')}</p>
      ) : (
        <SermonPrompter key={selected} id={selected} visible={visible} />
      )}
    </div>
  );
}

function SermonPrompter({ id, visible }: { id: number; visible: boolean }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const loaded = useUserData(() => userApi.getDocument(id), ['documents'], [id], { delayMs: LIST_DELAY_MS, visible });
  const doc = useMemo<SermonDoc | null>(() => (loaded.data ? parseSermon(loaded.data.doc) : null), [loaded.data]);
  const title = loaded.data?.title ?? '';
  const words = usePassageWords(doc);
  const sheet = useMemo(() => (doc ? (doc.runSheet ?? buildRunSheet(doc, effectiveWpm(doc, uiLang), words, uiLang)) : null), [doc, words, uiLang]);
  const texts = usePassageTexts(doc, sheet);
  const blocks = useMemo(
    () => (doc && sheet ? prompterBlocks(doc, sheet, (r) => texts.get(`${r.canonFrom}-${r.canonTo}`), (r) => rangeLabel(r, uiLang)) : []),
    [doc, sheet, texts, uiLang],
  );
  useEffect(() => {
    if (doc) useRun.getState().load(id, title, blocks);
  }, [id, title, blocks, doc]);

  const run = useRun();
  const mine = run.docId === id;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (run.clock.since == null) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [run.clock.since]);

  if (loaded.error) return <p className="error small prompter-placeholder">{errorText(loaded.error, t)}</p>;
  if (!doc || !mine) return <p className="muted prompter-placeholder">{t('prompter.loading')}</p>;

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const el = e.target as HTMLElement;
    if (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA') return;
    // a focused button takes Space and Enter itself
    if (el.tagName === 'BUTTON' && (e.key === ' ' || e.key === 'Enter')) return;
    const action = prompterKey(e.key);
    if (!action) return;
    e.preventDefault();
    // the prompter's keys do not also step the presentation (a cue step moves the slides itself)
    e.stopPropagation();
    run.act(action);
  };
  const running = run.clock.since != null;

  return (
    <div className="prompter-layout" tabIndex={0} onKeyDown={onKey} data-testid="prompter-root">
      <div className="prompter-toolbar" role="toolbar" aria-label={t('panel.prompter')}>
        <button type="button" className="icon-btn" title={t('prompter.prev')} aria-label={t('prompter.prev')} onClick={() => run.act('prevCue')}>
          <ChevronLeft size={16} />
        </button>
        <button type="button" className={`icon-btn prompter-play${run.playing ? ' active' : ''}`} title={t(run.playing ? 'prompter.pause' : 'prompter.play')} aria-label={t(run.playing ? 'prompter.pause' : 'prompter.play')} onClick={() => run.act('toggle')}>
          {run.playing ? <Pause size={16} /> : <Play size={16} />}
        </button>
        <button type="button" className="icon-btn" title={t('prompter.next')} aria-label={t('prompter.next')} onClick={() => run.act('nextCue')}>
          <ChevronRight size={16} />
        </button>
        <span className="prompter-sep" />
        <button type="button" className="icon-btn" title={t('prompter.slower')} aria-label={t('prompter.slower')} onClick={() => run.act('slower')}>
          <Minus size={14} />
        </button>
        <span className="prompter-speed small">{t('prompter.speed', { n: run.settings.speed })}</span>
        <button type="button" className="icon-btn" title={t('prompter.faster')} aria-label={t('prompter.faster')} onClick={() => run.act('faster')}>
          <Plus size={14} />
        </button>
        <button type="button" className="icon-btn" title={t('prompter.smaller')} aria-label={t('prompter.smaller')} onClick={() => run.act('smaller')}>
          <Type size={12} />
        </button>
        <button type="button" className="icon-btn" title={t('prompter.bigger')} aria-label={t('prompter.bigger')} onClick={() => run.act('bigger')}>
          <Type size={17} />
        </button>
        <button type="button" className={`icon-btn${run.settings.mirror ? ' active' : ''}`} aria-pressed={run.settings.mirror} title={t('prompter.mirror')} aria-label={t('prompter.mirror')} onClick={() => run.act('mirror')}>
          <FlipHorizontal2 size={15} />
        </button>
        <span className="prompter-sep" />
        {running ? (
          <button type="button" className="sermon-action prompter-run" onClick={() => run.stop()}>
            <Square size={13} /> {t('prompter.stopRun')}
          </button>
        ) : (
          <button type="button" className="sermon-action prompter-run" onClick={() => run.start()}>
            <Timer size={13} /> {t('prompter.startRun')}
          </button>
        )}
        <button type="button" className="icon-btn" title={t('prompter.resetRun')} aria-label={t('prompter.resetRun')} onClick={() => run.reset()}>
          <RotateCcw size={14} />
        </button>
        {inTauri() &&
          (run.screen ? (
            <button type="button" className="sermon-action prompter-screen" onClick={() => void closeScreen()}>
              <MonitorX size={14} /> {t('prompter.screenClose')}
            </button>
          ) : (
            <button type="button" className="sermon-action prompter-screen" onClick={() => void openScreen()}>
              <MonitorUp size={14} /> {t('prompter.screen')}
            </button>
          ))}
        <button type="button" className="study-add" onClick={() => openPanel('sermon', { documentId: id, nav: Date.now() }, { reuse: true })}>
          {t('prompter.openSermon')}
        </button>
      </div>
      {!doc.runSheet && <p className="muted small prompter-note">{t('prompter.noSheet')}</p>}
      {blocks.length === 0 ? (
        <p className="muted prompter-placeholder">{t('prompter.empty')}</p>
      ) : (
        <div className="prompter-body">
          <ol className="prompter-cues" aria-label={t('prompter.cues')}>
            {blocks.map((b, i) => {
              const spent = elapsedS(run.clock, b.cueId, now);
              const status = timeStatus(spent, b.plannedS);
              return (
                <li key={b.cueId} className={`prompter-cue-row${i === run.current ? ' current' : ''}`} data-status={spent > 0 ? status : 'none'}>
                  <button type="button" aria-current={i === run.current ? 'step' : undefined} onClick={() => run.goToCue(i, 'click')}>
                    <span className="prompter-cue-kind">{t(`runsheet.kind.${b.kind}`)}</span>
                    <span className="prompter-cue-name">{b.title}</span>
                    <span className="prompter-cue-plan small">{spent > 0 ? `${fmt(spent)} / ${fmt(b.plannedS)}` : fmt(b.plannedS)}</span>
                  </button>
                </li>
              );
            })}
          </ol>
          <PrompterView
            blocks={blocks}
            current={run.current}
            jump={run.jump}
            playing={run.playing}
            settings={run.settings}
            clock={run.clock}
            live={run.live}
            t={t}
            onCue={run.screen ? undefined : (i) => run.goToCue(i, 'scroll')}
            onEnd={() => run.setPlaying(false)}
          />
        </div>
      )}
      <p className="muted small prompter-keys">{t('prompter.keys')}</p>
    </div>
  );
}

/** Text of the passages the prompter shows, through `user_resolve_quotes` (read throttle). */
function usePassageTexts(doc: SermonDoc | null, sheet: ReturnType<typeof buildRunSheet> | null): ReadonlyMap<string, string> {
  const [texts, setTexts] = useState<ReadonlyMap<string, string>>(new Map());
  const ranges = useMemo<CanonRange[]>(() => (doc && sheet ? prompterRanges(doc, sheet).slice(0, 50) : []), [doc, sheet]);
  const key = `${doc?.version ?? ''}|${ranges.map((r) => `${r.canonFrom}-${r.canonTo}`).join(',')}`;
  useEffect(() => {
    const [version, list] = key.split('|') as [string, string];
    if (!list || !inTauri()) {
      setTexts(new Map());
      return;
    }
    let alive = true;
    const keys = list.split(',');
    userApi
      .resolveQuotes(
        keys.map((k) => {
          const [from, to] = k.split('-').map(Number) as [number, number];
          return { type: 'bible', version: version || null, canonFrom: from, canonTo: to };
        }),
        version || undefined,
      )
      .then((quotes) => {
        if (!alive) return;
        const out = new Map<string, string>();
        quotes.forEach((q, i) => {
          if (q && !q.error) out.set(keys[i]!, q.parts.map((p) => p.text).join(' ').replace(/\s+/g, ' ').trim());
        });
        setTexts(out);
      })
      .catch(() => alive && setTexts(new Map()));
    return () => {
      alive = false;
    };
  }, [key]);
  return texts;
}
