/** Presenter view in the main window: current and next slide, notes, clock and elapsed time. */
import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, EyeOff, RotateCcw, X } from 'lucide-react';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { SlideCanvas } from './SlideCanvas';
import { runAction, stopPresentation } from './presentation';
import { shownSlides, useSlides } from './store';

function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, []);
  return now;
}

export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(h > 0 ? 2 : 1, '0');
  return `${h > 0 ? `${h}:` : ''}${mm}:${String(s).padStart(2, '0')}`;
}

export function PresenterView() {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const state = useSlides();
  const slides = shownSlides(state);
  const { current, blackout, startedAt, deck } = state;
  const now = useNow();
  const slide = slides[current] ?? null;
  const next = slides[current + 1] ?? null;
  const atEnd = current >= slides.length;
  const clock = new Date(now).toLocaleTimeString(uiLang === 'en' ? 'en-GB' : uiLang, { hour: '2-digit', minute: '2-digit' });

  return (
    <div className="slides-presenter">
      <div className="slides-presenter-bar">
        <div className="slides-presenter-time">
          <span className="slides-presenter-label">{t('slides.presenter.clock')}</span>
          <span className="slides-presenter-clock">{clock}</span>
        </div>
        <div className="slides-presenter-time">
          <span className="slides-presenter-label">{t('slides.presenter.elapsed')}</span>
          <span className="slides-presenter-clock">{formatElapsed(startedAt ? now - startedAt : 0)}</span>
          <button type="button" className="icon-btn" title={t('slides.presenter.resetTimer')} aria-label={t('slides.presenter.resetTimer')} onClick={state.resetTimer}>
            <RotateCcw size={14} />
          </button>
        </div>
        <div className="slides-presenter-count">
          {Math.min(current + 1, slides.length)} / {slides.length}
        </div>
        <div className="slides-presenter-keys">{t('slides.presenter.keys')}</div>
      </div>
      <div className="slides-presenter-main">
        <div className="slides-presenter-current">
          <div className="slides-presenter-caption">
            {t('slides.presenter.current')}
            {blackout && <span className="slides-badge">{t('slides.presenter.blackActive')}</span>}
          </div>
          <div className="slides-stage">
            <SlideCanvas slide={slide} style={deck.style} theme={deck.theme} format={deck.format} blackout={blackout || atEnd} className="large" />
          </div>
        </div>
        <div className="slides-presenter-side">
          <div className="slides-presenter-caption">{t('slides.presenter.next')}</div>
          {next ? (
            <SlideCanvas slide={next} style={deck.style} theme={deck.theme} format={deck.format} />
          ) : (
            <div className="slides-presenter-end" style={{ aspectRatio: deck.format === '16:9' ? '16 / 9' : '4 / 3' }}>
              {t('slides.presenter.end')}
            </div>
          )}
          <div className="slides-presenter-caption">{t('slides.presenter.notes')}</div>
          <div className="slides-presenter-notes">{slide?.notes ? slide.notes : <span className="muted">{t('slides.presenter.noNotes')}</span>}</div>
        </div>
      </div>
      <div className="slides-presenter-controls">
        <button type="button" className="secondary-btn" onClick={() => runAction('prev')}>
          <ChevronLeft size={16} aria-hidden /> {t('slides.presenter.prev')}
        </button>
        <button type="button" className="primary-btn" onClick={() => runAction('next')}>
          {t('slides.presenter.nextBtn')} <ChevronRight size={16} aria-hidden />
        </button>
        <button type="button" className={`secondary-btn${blackout ? ' active' : ''}`} aria-pressed={blackout} onClick={() => runAction('blackout')}>
          <EyeOff size={15} aria-hidden /> {t('slides.presenter.black')}
        </button>
        <span className="spacer" />
        <button type="button" className="secondary-btn danger" onClick={() => void stopPresentation()}>
          <X size={15} aria-hidden /> {t('slides.presenter.stop')}
        </button>
      </div>
    </div>
  );
}
