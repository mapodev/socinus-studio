/**
 * Live mode for services: type a passage, Enter puts it on the projector at once (opening the
 * presentation window if needed); a history lists what was shown and shows it again on click.
 */
import { useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, EyeOff, Play, Plus, X } from 'lucide-react';
import { useT } from '../../app/i18n';
import { errorText } from '../../app/userData';
import { useSettings } from '../../app/store';
import { inTauri } from '../../ipc/api';
import { parsePassages, randomId, verseSlides } from './deck';
import { loadPassages, refLang } from './build';
import { SlideCanvas } from './SlideCanvas';
import { VersionSelect, useVersions } from './SourcePane';
import { presentOrNotify, runAction, startPresentation, stopPresentation } from './presentation';
import { useSlides } from './store';

export function LiveView() {
  const t = useT();
  const defaultVersion = useSettings((s) => s.defaultVersion);
  const versions = useVersions();
  const [version, setVersion] = useState(defaultVersion);
  const [query, setQuery] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const state = useSlides();
  const { liveSlides, liveHistory, current, blackout, presenting, deck } = state;
  const slide = liveSlides[current] ?? null;

  const show = async (text: string, code: string) => {
    const edition = versions.find((v) => v.code === code);
    if (!edition) return setMessage(t('content.missing'));
    const ranges = parsePassages(text, refLang(edition), useSettings.getState().uiLang);
    if (ranges.length === 0) return setMessage(t('slides.badPassage'));
    setBusy(true);
    setMessage(null);
    try {
      const passages = await loadPassages(ranges, edition);
      const slides = passages.flatMap((p) => verseSlides(p));
      if (slides.length === 0) return setMessage(t('slides.noVerses'));
      state.setLiveSlides(slides, { query: text.trim(), version: code, shownAt: Date.now() });
      if (!useSlides.getState().presenting && inTauri()) await startPresentation();
      setQuery('');
    } catch (e) {
      setMessage(errorText(e, t));
    } finally {
      setBusy(false);
      input.current?.focus();
    }
  };

  const toDeck = () => {
    if (liveSlides.length === 0) return;
    state.setSlides([...deck.slides, ...liveSlides.map((s) => ({ ...s, id: randomId() }))], deck.slides.length);
  };

  return (
    <div className="slides-live">
      <div className="slides-live-main">
        <div className="slides-stage">
          <SlideCanvas slide={slide} style={deck.style} theme={deck.theme} format={deck.format} blackout={blackout} className="large" />
        </div>
        <div className="slides-presenter-controls">
          <button type="button" className="secondary-btn" disabled={liveSlides.length === 0} onClick={() => runAction('prev')}>
            <ChevronLeft size={16} aria-hidden /> {t('slides.presenter.prev')}
          </button>
          <span className="slides-presenter-count">{liveSlides.length > 0 ? `${Math.min(current + 1, liveSlides.length)} / ${liveSlides.length}` : ''}</span>
          <button type="button" className="secondary-btn" disabled={liveSlides.length === 0} onClick={() => runAction('next')}>
            {t('slides.presenter.nextBtn')} <ChevronRight size={16} aria-hidden />
          </button>
          <button type="button" className={`secondary-btn${blackout ? ' active' : ''}`} aria-pressed={blackout} onClick={() => runAction('blackout')}>
            <EyeOff size={15} aria-hidden /> {t('slides.presenter.black')}
          </button>
          <span className="spacer" />
          <button type="button" className="secondary-btn" disabled={liveSlides.length === 0} onClick={toDeck}>
            <Plus size={15} aria-hidden /> {t('slides.live.toDeck')}
          </button>
          {presenting ? (
            <button type="button" className="secondary-btn danger" onClick={() => void stopPresentation()}>
              <X size={15} aria-hidden /> {t('slides.presenter.stop')}
            </button>
          ) : (
            <button type="button" className="primary-btn" disabled={!inTauri() || liveSlides.length === 0} onClick={() => void presentOrNotify()}>
              <Play size={15} aria-hidden /> {t('slides.present')}
            </button>
          )}
        </div>
      </div>
      <aside className="slides-side">
        <section>
          <h3>{t('slides.live.title')}</h3>
          <form
            className="slides-form"
            onSubmit={(e) => {
              e.preventDefault();
              void show(query, version);
            }}
          >
            <input
              ref={input}
              className="slides-live-input"
              value={query}
              autoFocus
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('slides.live.placeholder')}
              aria-label={t('slides.live.placeholder')}
            />
            <VersionSelect value={version} onChange={setVersion} versions={versions} />
            <button type="submit" className="primary-btn" disabled={busy || !query.trim()}>
              <Play size={14} aria-hidden /> {t('slides.live.show')}
            </button>
          </form>
          <p className="slides-hint">{t('slides.live.hint')}</p>
          {message && <p className="slides-message" role="status">{message}</p>}
        </section>
        <section className="slides-live-history">
          <h3>
            {t('slides.live.history')}
            {liveHistory.length > 0 && (
              <button type="button" className="text-btn" onClick={state.clearLiveHistory}>
                {t('slides.live.clear')}
              </button>
            )}
          </h3>
          {liveHistory.length === 0 && <p className="slides-hint">{t('slides.live.noHistory')}</p>}
          <ul>
            {liveHistory.map((h) => (
              <li key={`${h.version}:${h.query}`}>
                <button type="button" onClick={() => void show(h.query, h.version)}>
                  <span className="slides-live-ref">{h.query}</span>
                  <span className="slides-live-meta">
                    {versions.find((v) => v.code === h.version)?.title ?? h.version} ·{' '}
                    {new Date(h.shownAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      </aside>
    </div>
  );
}
