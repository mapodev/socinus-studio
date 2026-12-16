/**
 * Session log of a presentation (A4): while slides are presented, every slide shown is one time
 * mark — verse and comparison slides by their passage, the others by their title; a work quote by
 * its reference ("author, work"), never its text. When the presentation ends, the session is saved
 * in the preaching log (N20) and the log opens with its outputs (chapters, description, verse list).
 * With slides made from a run sheet (FEATURES A5) every cue that becomes current is a mark too.
 */
import { translate } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { useUi } from '../../app/ui';
import { errorTextNow } from '../../app/userData';
import { openPanel } from '../../app/workspaceApi';
import { preachingApi, type PreachingInput } from '../../ipc/api';
import { dateLabel } from '../preachinglog/chapters';
import { SessionRecorder, spanOf, type MarkInput } from '../preachinglog/recorder';
import type { Slide } from './deck';
import { shownSlides, type SlidesState } from './store';

/** What a slide puts in the session log; `null` for a blank slide. */
export function slideMark(slide: Slide | null | undefined): MarkInput {
  if (!slide) return null;
  const label = (...parts: string[]): MarkInput => {
    const text = parts.map((p) => p.trim()).filter(Boolean).join(' ');
    return text ? { label: text } : null;
  };
  switch (slide.kind) {
    case 'verse': {
      const range = spanOf(slide.source.canonIds);
      return range ? { range } : label(slide.reference);
    }
    case 'compare': {
      const range = spanOf(slide.columns[0]?.source.canonIds ?? []);
      return range ? { range } : label(slide.reference);
    }
    case 'quote':
      // the reference of the quote, never its text
      return label([slide.author, slide.work].filter((s) => s.trim()).join(', '));
    case 'word':
      return label(slide.lemma, slide.strong ? `(${slide.strong})` : '');
    case 'section':
      return label(slide.number, slide.title);
    case 'outline':
      return label(slide.active !== null && slide.items[slide.active] ? slide.items[slide.active]! : slide.title);
    case 'title':
    case 'closing':
      return label(slide.title);
    case 'blank':
      return null;
  }
}

type State = Pick<SlidesState, 'presenting' | 'current' | 'blackout' | 'mode' | 'deck' | 'liveSlides'>;

/** The recorder of one workspace window's presentation. */
export class PresentationLog {
  private recorder: SessionRecorder | null = null;

  constructor(
    private readonly clock: () => number = Date.now,
    private readonly saved: (input: PreachingInput) => void = saveAndOpen,
    /** Label of the run sheet's current cue while its deck is shown (FEATURES A5), else null. */
    private readonly currentCue: () => string | null = () => null,
  ) {}

  /** A cue of the run sheet became current: one time mark while presenting. */
  cue(label: string): void {
    if (this.recorder && label.trim()) this.recorder.mark(this.clock(), { label });
  }

  /** Follows the slides store: start, every slide change, end. */
  update(s: State, prev: State): void {
    if (s.presenting && !prev.presenting) {
      this.recorder = new SessionRecorder(this.clock());
      const cue = this.currentCue();
      if (cue) this.recorder.mark(this.clock(), { label: cue });
    }
    if (s.presenting && this.recorder && !s.blackout) {
      const slides = shownSlides(s);
      this.recorder.mark(this.clock(), slideMark(slides[s.current]));
    }
    if (!s.presenting && prev.presenting && this.recorder) {
      const recorder = this.recorder;
      this.recorder = null;
      const lang = useSettings.getState().uiLang;
      const title = s.mode === 'live' || !prev.deck.title.trim() ? translate(lang, 'preaching.presentationTitle', { date: dateLabel(recorder.startedAt, lang) }) : prev.deck.title;
      const input = recorder.finish(this.clock(), 'presentation', title);
      if (input) this.saved(input);
    }
  }
}

function saveAndOpen(input: PreachingInput): void {
  preachingApi
    .save(input)
    .then((entry) => openPanel('preachinglog', { entryId: entry.id, nav: Date.now() }, { reuse: true }))
    .catch((e: unknown) => {
      const lang = useSettings.getState().uiLang;
      useUi.getState().showNotice({ text: `${translate(lang, 'panel.preachinglog')}: ${errorTextNow(e)}`, error: true });
    });
}
