/** Text sources (package D): layout, ticker geometry and the painter's repaint rules. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TextSource } from '../scene/model';
import { deps, env, fakeCanvases, flush, type FakeBitmap } from './testFakes';
import { countdownLabel, cssFontOf, formatCountdown, hasCountdown, layoutText, LINE_HEIGHT, PADDING, secondsUntil, TICKER_JOIN, tickerLine, tickerRuns, textPainter, wrapParagraph } from './text';

const text = (patch: Partial<TextSource> = {}): TextSource => ({
  id: 't',
  kind: 'text',
  name: '',
  text: 'Hello world',
  font: 'display',
  colour: '#ffffff',
  background: null,
  align: 'start',
  size: 20,
  bold: false,
  outline: null,
  outlineWidth: 4,
  shadow: null,
  wrap: true,
  ticker: false,
  tickerSpeed: 100,
  ...patch,
});

/** 10 px per character (size 20, half a font size per character). */
const measure = (t: string) => Array.from(t).length * 10;

describe('text layout', () => {
  it('wraps at the width and breaks words longer than a line', () => {
    expect(wrapParagraph('one two three', 70, measure)).toEqual(['one two', 'three']);
    expect(wrapParagraph('abcdefghij xy', 40, measure)).toEqual(['abcd', 'efgh', 'ij', 'xy']);
    expect(wrapParagraph('', 40, measure)).toEqual(['']);
  });

  it('aligns, centres vertically and scales the font with the output', () => {
    const box = { w: 400, h: 200 };
    const l = layoutText(text({ text: 'a\nb', align: 'centre' }), box, 2, 'Inter', measure);
    expect(l.font).toBe('400 40.00px Inter');
    expect(l.px).toBe(40);
    expect(l.align).toBe('center');
    expect(l.lines.map((x) => x.text)).toEqual(['a', 'b']);
    expect(l.lines.every((x) => x.x === 200)).toBe(true);
    const lh = 40 * LINE_HEIGHT;
    expect(l.lines[0]!.y).toBeCloseTo((200 - 2 * lh) / 2 + lh / 2);
    expect(l.lines[1]!.y - l.lines[0]!.y).toBeCloseTo(lh);
    // Right alignment keeps the padding and the outline off the edge.
    const r = layoutText(text({ align: 'end', outline: '#000000', outlineWidth: 5 }), box, 1, 'Inter', measure);
    expect(r.lines[0]!.x).toBeCloseTo(400 - 20 * PADDING - 5);
  });

  it('starts at the top when the text is taller than the box, and keeps paragraphs without wrap', () => {
    const l = layoutText(text({ text: 'aaa bbb ccc ddd eee', wrap: true }), { w: 50, h: 30 }, 1, 'Inter', measure);
    expect(l.lines.length).toBeGreaterThan(2);
    expect(l.lines[0]!.y).toBeCloseTo(20 * PADDING + (20 * LINE_HEIGHT) / 2);
    const nowrap = layoutText(text({ text: 'aaa bbb ccc\nddd', wrap: false }), { w: 50, h: 300 }, 1, 'Inter', measure);
    expect(nowrap.lines.map((x) => x.text)).toEqual(['aaa bbb ccc', 'ddd']);
  });

  it('uses the bold weight and the app font family', () => {
    expect(cssFontOf(text({ bold: true, size: 64 }), 0.5, "'Inter Display'")).toBe("700 32.00px 'Inter Display'");
  });
});

describe('ticker geometry', () => {
  it('joins paragraphs into one line', () => {
    expect(tickerLine(' First \n\n Second ')).toBe(`First${TICKER_JOIN}Second`);
  });

  it('enters at the right edge and repeats with a gap', () => {
    // Box 100 wide, text 50, gap 20: one run every 70 px of travel.
    expect(tickerRuns(0, 100, 50, 20)).toEqual([]);
    expect(tickerRuns(10, 100, 50, 20)).toEqual([90]);
    expect(tickerRuns(100, 100, 50, 20)).toEqual([0, 70]);
    expect(tickerRuns(160, 100, 50, 20)).toEqual([10, 80]);
    // Far along, only the visible runs are listed.
    const far = tickerRuns(1_000_000, 100, 50, 20);
    expect(far.length).toBeGreaterThan(0);
    expect(far.every((x) => x + 50 > 0 && x < 100)).toBe(true);
  });
});

describe('countdowns (package N)', () => {
  it('writes the time left and never goes below zero', () => {
    expect(formatCountdown(300)).toBe('5:00');
    expect(formatCountdown(299.9)).toBe('4:59');
    expect(formatCountdown(65)).toBe('1:05');
    expect(formatCountdown(3900)).toBe('1:05:00');
    expect(formatCountdown(-4)).toBe('0:00');
  });

  it('counts to a time of day: later today, just passed, or tomorrow', () => {
    const at = (h: number, m: number, s = 0) => new Date(2026, 11, 20, h, m, s);
    expect(secondsUntil('10:00', at(9, 45))).toBe(900);
    expect(secondsUntil('10:00', at(9, 59, 59))).toBe(1);
    expect(secondsUntil('10:00', at(10, 30))).toBe(0);
    expect(secondsUntil('10:00', at(23, 0))).toBe(11 * 3600);
    expect(countdownLabel({ mode: 'until', seconds: 5, at: '10:00' }, null, at(9, 58, 30))).toBe('1:30');
    // A duration runs only while on air.
    expect(countdownLabel({ mode: 'duration', seconds: 300, at: '10:00' }, null, at(0, 0))).toBe('5:00');
    expect(countdownLabel({ mode: 'duration', seconds: 300, at: '10:00' }, 61.5, at(0, 0))).toBe('3:59');
    expect(hasCountdown(text({ text: 'In {time}', countdown: { mode: 'duration', seconds: 60, at: '10:00' } }))).toBe(true);
    expect(hasCountdown(text({ text: 'In a minute', countdown: { mode: 'duration', seconds: 60, at: '10:00' } }))).toBe(false);
    expect(hasCountdown(text({ text: 'In {time}' }))).toBe(false);
  });
});

describe('text painter', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function setup(now = { t: 0 }) {
    const c = fakeCanvases();
    const sent: FakeBitmap[] = [];
    const errors: unknown[] = [];
    const p = textPainter((b) => void sent.push(b as unknown as FakeBitmap), deps({ canvas: c.make as never, now: () => now.t }), (e) => errors.push(e));
    return { c, sent, errors, p, now };
  }

  it('paints at the box size once per change of what it shows', async () => {
    const { c, sent, p } = setup();
    const e = env({ box: { w: 640, h: 120 }, onAir: true });
    p.update(text(), e);
    await flush();
    expect(sent).toHaveLength(1);
    expect([sent[0]!.width, sent[0]!.height]).toEqual([640, 120]);
    const fills = c.canvases.at(-1)!.ctx.calls.filter((x) => x.op === 'fillText');
    expect(fills.map((x) => x.args[0])).toEqual(['Hello world']);
    // The name and the same values again change nothing.
    p.update(text({ name: 'Title' }), e);
    p.update(text(), { ...e });
    await flush();
    expect(sent).toHaveLength(1);
    p.update(text({ colour: '#ff0000' }), e);
    await flush();
    p.update(text({ colour: '#ff0000' }), env({ box: { w: 320, h: 120 } }));
    await flush();
    expect(sent.map((b) => b.width)).toEqual([640, 640, 320]);
  });

  it('an empty text shows nothing, not its background band; text again paints it', async () => {
    const { c, sent, p } = setup();
    const e = env({ box: { w: 400, h: 100 }, onAir: true });
    // Never painted: nothing to take off either.
    p.update(text({ text: '  \n ', background: '#102040' }), e);
    await flush();
    expect(sent).toEqual([]);
    expect(c.canvases.flatMap((x) => x.ctx.calls)).toEqual([]);
    p.update(text({ background: '#102040' }), e);
    await flush();
    expect(sent).toHaveLength(1);
    // Emptied: the picture goes (null), with no band painted.
    const before = c.canvases.flatMap((x) => x.ctx.calls).length;
    p.update(text({ text: '', background: '#102040' }), e);
    await flush();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toBeNull();
    expect(c.canvases.flatMap((x) => x.ctx.calls)).toHaveLength(before);
    // A ticker without text does not run either.
    p.update(text({ text: ' ', ticker: true, background: '#102040' }), e);
    await vi.advanceTimersByTimeAsync(500);
    expect(sent).toHaveLength(2);
    p.repaint();
    await flush();
    expect(sent).toHaveLength(2);
    // A running ticker emptied: its picture goes and it stops.
    p.update(text({ text: 'Breaking news', ticker: true, background: '#102040' }), e);
    await vi.advanceTimersByTimeAsync(300);
    const running = sent.length;
    expect(running).toBeGreaterThan(3);
    p.update(text({ text: '', ticker: true, background: '#102040' }), e);
    await flush();
    expect(sent.at(-1)).toBeNull();
    const after = sent.length;
    await vi.advanceTimersByTimeAsync(500);
    expect(sent).toHaveLength(after);
  });

  it('draws background, shadow and outline under the fill', async () => {
    const { c, p } = setup();
    p.update(text({ background: '#00000080', outline: '#000000', outlineWidth: 3, shadow: '#00000099' }), env({ box: { w: 400, h: 100 }, scale: 2 }));
    await flush();
    const calls = c.canvases.at(-1)!.ctx.calls;
    const bg = calls.find((x) => x.op === 'fillRect')!;
    expect(bg.fillStyle).toBe('#00000080');
    const stroke = calls.find((x) => x.op === 'strokeText')!;
    const fill = calls.find((x) => x.op === 'fillText')!;
    expect(stroke.lineWidth).toBe(12);
    expect(stroke.shadowColor).toBe('#00000099');
    expect(fill.shadowColor).toBe('transparent');
    expect(calls.indexOf(stroke)).toBeLessThan(calls.indexOf(fill));
  });

  it('runs a ticker only on air, at most 30 frames a second, and keeps its place when the speed changes', async () => {
    const now = { t: 0 };
    const { c, sent, p } = setup(now);
    const e = env({ box: { w: 200, h: 40 }, fps: 60, onAir: true });
    p.update(text({ ticker: true, text: 'abc' }), e);
    await flush();
    const first = sent.length;
    expect(first).toBe(1);
    now.t = 1000;
    vi.advanceTimersByTime(1000);
    expect(sent.length - first).toBeGreaterThanOrEqual(29);
    expect(sent.length - first).toBeLessThanOrEqual(31);
    // At 100 px/s after one second the run's left edge is at 200 − 100.
    /** Left edge of the first run in the last frame. */
    const x = () => {
      const calls = c.canvases.at(-1)!.ctx.calls;
      const start = calls.map((k) => k.op).lastIndexOf('clearRect');
      return calls.slice(start).find((k) => k.op === 'fillText')!.args[1] as number;
    };
    expect(x()).toBeCloseTo(100);
    // Twice as fast from here on: the same place now, then twice the travel.
    p.update(text({ ticker: true, text: 'abc', tickerSpeed: 200 }), e);
    now.t = 1000;
    vi.advanceTimersByTime(34);
    expect(x()).toBeCloseTo(100);
    now.t = 1250;
    vi.advanceTimersByTime(34);
    expect(x()).toBeCloseTo(50);
    // Off air: the timer stops and one resting picture is painted.
    p.update(text({ ticker: true, text: 'abc', tickerSpeed: 200 }), { ...e, onAir: false });
    await flush();
    const resting = sent.length;
    vi.advanceTimersByTime(2000);
    expect(sent.length).toBe(resting);
    expect(x()).toBeCloseTo(20 * PADDING);
  });

  /** The text of the last picture. */
  const shownIn = (c: ReturnType<typeof fakeCanvases>) => {
    const calls = c.canvases.at(-1)!.ctx.calls;
    const start = calls.map((k) => k.op).lastIndexOf('clearRect');
    return calls.slice(start).filter((k) => k.op === 'fillText').map((k) => k.args[0]).join(' ');
  };

  it('runs a countdown from going to program, paints once a second and starts again in the program', async () => {
    const now = { t: 0 };
    const { c, sent, p } = setup(now);
    const shown = () => shownIn(c);
    const cd = text({ text: 'Starting in {time}', countdown: { mode: 'duration', seconds: 120, at: '10:00' } });
    const e = env({ box: { w: 400, h: 60 }, onAir: false, inProgram: false });
    p.update(cd, e);
    await flush();
    expect(shown()).toBe('Starting in 2:00');
    vi.advanceTimersByTime(3000);
    expect(sent).toHaveLength(1);
    p.update(cd, { ...e, onAir: true, inProgram: true });
    await flush();
    expect(shown()).toBe('Starting in 2:00');
    now.t = 1000;
    vi.advanceTimersByTime(250);
    await flush();
    expect(shown()).toBe('Starting in 1:59');
    now.t = 1500;
    vi.advanceTimersByTime(250);
    await flush();
    expect(sent).toHaveLength(3);
    now.t = 200_000;
    vi.advanceTimersByTime(250);
    await flush();
    expect(shown()).toBe('Starting in 0:00');
    // Off air and on again: from the full time.
    p.update(cd, e);
    await flush();
    const resting = sent.length;
    vi.advanceTimersByTime(5000);
    expect(sent).toHaveLength(resting);
    p.update(cd, { ...e, onAir: true, inProgram: true });
    await flush();
    expect(shown()).toBe('Starting in 2:00');
    p.dispose();
  });

  it('a duration rests in the preview of studio mode and starts again with the broadcast; a time of day runs on (audit B2)', async () => {
    const now = { t: 0 };
    const { c, sent, p } = setup(now);
    const cd = text({ text: 'Starting in {time}', countdown: { mode: 'duration', seconds: 120, at: '10:00' } });
    const preview = env({ box: { w: 400, h: 60 }, onAir: true, inProgram: false });
    p.update(cd, preview);
    await flush();
    now.t = 60_000;
    vi.advanceTimersByTime(1000);
    await flush();
    expect(shownIn(c)).toBe('Starting in 2:00');
    expect(sent).toHaveLength(1);
    // Taken to program: it starts now, not a minute ago.
    const program = { ...preview, inProgram: true };
    p.update(cd, program);
    await flush();
    now.t = 90_000;
    vi.advanceTimersByTime(250);
    await flush();
    expect(shownIn(c)).toBe('Starting in 1:30');
    // The broadcast starts: from the full time. The same start again (other changes) keeps it running.
    p.update(cd, { ...program, starts: 1 });
    await flush();
    expect(shownIn(c)).toBe('Starting in 2:00');
    now.t = 95_000;
    vi.advanceTimersByTime(250);
    await flush();
    p.update({ ...cd, colour: '#ff0000' }, { ...program, starts: 1 });
    await flush();
    expect(shownIn(c)).toBe('Starting in 1:55');
    p.dispose();
  });

  it('a countdown to a time of day runs in the preview too, and a broadcast start changes nothing', async () => {
    vi.setSystemTime(new Date(2026, 11, 20, 9, 58, 0));
    const { c, sent, p } = setup();
    const cd = text({ text: 'Starting in {time}', countdown: { mode: 'until', seconds: 5, at: '10:00' } });
    const preview = env({ box: { w: 400, h: 60 }, onAir: true, inProgram: false });
    p.update(cd, preview);
    await flush();
    vi.advanceTimersByTime(30_000);
    await flush();
    expect(shownIn(c)).toBe('Starting in 1:30');
    const n = sent.length;
    p.update(cd, { ...preview, starts: 1 });
    await flush();
    expect(sent).toHaveLength(n);
    p.dispose();
  });

  it('paints again on repaint and stops on dispose', async () => {
    const { sent, p } = setup();
    p.update(text({ ticker: true }), env());
    await flush();
    p.repaint();
    await flush();
    const n = sent.length;
    p.dispose();
    vi.advanceTimersByTime(1000);
    expect(sent.length).toBe(n);
  });
});
