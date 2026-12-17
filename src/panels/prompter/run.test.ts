// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { useSettings } from '../../app/store';
import { newDeck, type Slide } from '../slides/deck';
import { useSlides } from '../slides/store';
import { PresentationLog } from '../slides/sessionLog';
import type { PreachingInput } from '../../ipc/api';
import { IDLE_CLOCK, type PrompterBlock } from './model';
import { cueLabel, cueOfSlide, currentCueLabel, followSlides, slideOfCue, useRun } from './run';
import '../preachinglog/texts';

const block = (cueId: string, title = cueId, kind: PrompterBlock['kind'] = 'point'): PrompterBlock => ({ cueId, kind, title, plannedS: 60, main: false, paragraphs: [] });
const title = (id: string): Slide => ({ id, kind: 'title', notes: '', title: id, subtitle: '' });

const blocks = [block('song', '', 'song'), block('text', 'Rom 8', 'reading'), block('p1', 'First point'), block('p2', 'Second point')];
const deck = newDeck('Sermon', [title('s0'), title('s1'), title('s2'), title('s3'), title('s4')], 0, 'deck-run');
const cueOf = { s0: 'song', s1: 'song', s2: 'text', s3: 'p1', s4: 'p2' };

beforeEach(() => {
  useSettings.setState({ uiLang: 'en' });
  useRun.setState({ docId: null, blocks: [], current: 0, jump: 0, playing: false, clock: IDLE_CLOCK, deckId: null, cueOf: {}, screen: false });
  useRun.getState().load(7, 'Sermon', blocks);
  useSlides.setState({ deck, mode: 'edit', presenting: false, current: 0, blackout: false, liveSlides: [] });
});

describe('run store', () => {
  it('loads a run sheet, keeps the current cue on reload and resets for another sermon', () => {
    const r = useRun.getState();
    r.goToCue(2, 'click');
    useRun.getState().load(7, 'Sermon', [block('new'), ...blocks]);
    expect(useRun.getState().current).toBe(3);
    useRun.getState().load(8, 'Other', blocks);
    expect(useRun.getState()).toMatchObject({ docId: 8, current: 0, clock: IDLE_CLOCK });
  });

  it('steps through cues by key, scrolls to them, but not after scrolling there', () => {
    const jump = useRun.getState().jump;
    useRun.getState().act('nextCue');
    expect(useRun.getState()).toMatchObject({ current: 1, jump: jump + 1 });
    useRun.getState().goToCue(2, 'scroll');
    expect(useRun.getState()).toMatchObject({ current: 2, jump: jump + 1 });
    useRun.getState().act('prevCue');
    useRun.getState().act('prevCue');
    useRun.getState().act('prevCue');
    expect(useRun.getState().current).toBe(0);
    useRun.getState().act('toggle');
    expect(useRun.getState().playing).toBe(true);
    useRun.getState().act('pause');
    expect(useRun.getState().playing).toBe(false);
    useRun.getState().act('faster');
    expect(useRun.getState().settings.speed).toBe(6);
  });

  it('times cues while the run is on', () => {
    useRun.getState().start(1_000);
    useRun.getState().goToCue(1, 'key', 61_000);
    expect(useRun.getState().clock.spent).toEqual({ song: 60_000 });
    useRun.getState().stop(91_000);
    expect(useRun.getState().clock).toMatchObject({ since: null, spent: { song: 60_000, text: 30_000 } });
  });

  it('labels cues by title or kind', () => {
    expect(cueLabel(blocks[0], 'de')).toBe('Lied');
    expect(cueLabel(blocks[2], 'pl')).toBe('First point');
    expect(cueLabel(undefined, 'en')).toBe('');
  });
});

describe('following the slides', () => {
  beforeEach(() => useRun.getState().linkDeck('deck-run', cueOf, 7));

  it('maps slides to cues and cues to their first slide, only for the run sheet deck', () => {
    expect(cueOfSlide(useRun.getState(), { ...useSlides.getState(), current: 3 })).toBe(2);
    expect(slideOfCue(useRun.getState(), useSlides.getState(), 'text')).toBe(2);
    expect(cueOfSlide(useRun.getState(), { ...useSlides.getState(), deck: { ...deck, id: 'other' } })).toBeNull();
    expect(cueOfSlide(useRun.getState(), { ...useSlides.getState(), mode: 'live' })).toBeNull();
  });

  it('advances the run with the presented slides and starts its clock', () => {
    const off = useSlides.subscribe((s, prev) => followSlides(s, prev, 5_000));
    useSlides.getState().setPresenting(true);
    expect(useRun.getState().clock.startedAt).toBe(5_000);
    useSlides.getState().goTo(3);
    expect(useRun.getState().current).toBe(2);
    useSlides.getState().goTo(4);
    expect(useRun.getState().current).toBe(3);
    expect(currentCueLabel()).toBe('Second point');
    // a cue chosen by key moves the presented slides to it
    useRun.getState().act('prevCue');
    expect(useSlides.getState().current).toBe(3);
    useRun.getState().goToCue(0, 'click');
    expect(useSlides.getState().current).toBe(0);
    useSlides.getState().setPresenting(false);
    off();
  });

  it('records cue times in the session log of the presentation', () => {
    const saved: PreachingInput[] = [];
    let now = 0;
    const log = new PresentationLog(() => now, (i) => saved.push(i), currentCueLabel);
    const unsubscribe = useSlides.subscribe((s, prev) => {
      followSlides(s, prev, now);
      log.update(s, prev);
    });
    const unsubRun = useRun.subscribe((r, prev) => {
      if (r.blocks[r.current]?.cueId !== prev.blocks[prev.current]?.cueId) log.cue(currentCueLabel() ?? '');
    });
    useSlides.getState().setPresenting(true);
    now = 40_000;
    useSlides.getState().goTo(2);
    now = 100_000;
    useSlides.getState().goTo(3);
    useSlides.getState().setPresenting(false);
    unsubscribe();
    unsubRun();
    const labels = saved[0]!.marks.map((m) => `${m.offsetS}:${m.label}`);
    expect(labels).toEqual(['0:Song', '0:s0', '40:Rom 8', '40:s2', '100:First point', '100:s3']);
  });
});
