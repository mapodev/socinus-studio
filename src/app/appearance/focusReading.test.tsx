// @vitest-environment happy-dom
/**
 * Reading aids of focus mode (FEATURES C6): persisted settings, typography presets, the actions
 * and shortcut, the focus menu in German, English and Polish, and the reading ruler over a scroll
 * box (pointer, ↑/↓ steps, dimming, off).
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: () => Promise.resolve(null) }));

const { useSettings } = await import('../store');
const { useUi } = await import('../ui');
const fr = await import('./focusReading');
const { FOCUS_READING_DEFAULTS, FOCUS_READING_KEY, focusTypographyVars, sanitizeFocusReading, toggleContinuous, toggleRuler, useFocusReading } = fr;
const { actionDef } = await import('../actions');
const { FocusMenu } = await import('./FocusMenu');
const { FocusBar } = await import('./FocusBar');
const { useFocusMode } = await import('./focusMode');
const { ReadingRuler } = await import('./ReadingRuler');

beforeEach(() => {
  localStorage.clear();
  useSettings.setState({ uiLang: 'en' });
  useFocusReading.setState({ ...FOCUS_READING_DEFAULTS });
  useFocusMode.setState({ active: false, panelId: null });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('focus reading settings', () => {
  it('start with every aid off and the typography of Settings › Reading', () => {
    expect(FOCUS_READING_DEFAULTS).toEqual({ continuous: false, ruler: false, rulerLines: 2, rulerDim: 0.55, width: null, size: null, leading: null });
  });

  it('repair saved garbage and keep valid values', () => {
    expect(sanitizeFocusReading({ continuous: 'yes', ruler: 1, rulerLines: 99, rulerDim: -3, width: 'huge', size: 'large', leading: 'loose' })).toEqual({
      continuous: false, ruler: false, rulerLines: 5, rulerDim: 0.2, width: null, size: 'large', leading: 'loose',
    });
    expect(sanitizeFocusReading({ rulerLines: 2.6, rulerDim: 0.61 })).toMatchObject({ rulerLines: 3, rulerDim: 0.6 });
  });

  it('are persisted under their own key and read back', async () => {
    useFocusReading.getState().set({ continuous: true, ruler: true, rulerLines: 3, rulerDim: 0.7, width: 'narrow', size: 'medium', leading: 'tight' });
    const saved = JSON.parse(localStorage.getItem(FOCUS_READING_KEY)!) as { state: Record<string, unknown> };
    expect(saved.state).toEqual({ continuous: true, ruler: true, rulerLines: 3, rulerDim: 0.7, width: 'narrow', size: 'medium', leading: 'tight' });
    // Another window (or the next start) reads them back.
    const raw = localStorage.getItem(FOCUS_READING_KEY)!;
    useFocusReading.setState({ ...FOCUS_READING_DEFAULTS });
    localStorage.setItem(FOCUS_READING_KEY, raw);
    await useFocusReading.persist.rehydrate();
    expect(useFocusReading.getState()).toMatchObject({ continuous: true, ruler: true, rulerLines: 3, width: 'narrow' });
    // Older or edited data is repaired on load.
    localStorage.setItem(FOCUS_READING_KEY, JSON.stringify({ state: { ruler: 'on', rulerLines: 0 }, version: 0 }));
    await useFocusReading.persist.rehydrate();
    expect(useFocusReading.getState()).toMatchObject({ ruler: false, rulerLines: 1 });
  });

  it('map the typography presets to the reader variables', () => {
    expect(focusTypographyVars({ width: null, size: null, leading: null })).toEqual({});
    expect(focusTypographyVars({ width: 'narrow', size: 'large', leading: 'loose' })).toEqual({ '--reader-measure': '27.5em', '--focus-scale': '1.3', '--reader-leading': '2' });
    expect(focusTypographyVars({ width: 'wide', size: 'small', leading: 'tight' })).toEqual({ '--reader-measure': '40em', '--focus-scale': '0.9', '--reader-leading': '1.45' });
  });

  it('toggle from the actions with a notice; the ruler has a shortcut', () => {
    const notices: string[] = [];
    vi.spyOn(useUi.getState(), 'showNotice').mockImplementation((n) => void notices.push(n?.text ?? ''));
    expect(actionDef('reading-ruler')?.keys).toBe('mod+alt+u');
    expect(actionDef('continuous-scroll')).toBeDefined();
    toggleRuler();
    expect(useFocusReading.getState().ruler).toBe(true);
    toggleRuler();
    expect(useFocusReading.getState().ruler).toBe(false);
    toggleContinuous();
    expect(useFocusReading.getState().continuous).toBe(true);
    expect(notices).toEqual([
      'Reading ruler on: it follows the pointer or ↑/↓.',
      'Reading ruler off.',
      'Continuous scroll on: chapters follow one another as you scroll.',
    ]);
  });
});

describe('focus menu', () => {
  const LABELS = {
    de: ['Lesehilfen', 'Fortlaufend scrollen', 'Leselineal', 'Satz im Fokusmodus', 'Schmal', 'Groß', 'Weit'],
    en: ['Reading aids', 'Continuous Scroll', 'Reading Ruler', 'Focus mode typography', 'Narrow', 'Large', 'Loose'],
    pl: ['Pomoce do czytania', 'Ciągłe przewijanie', 'Linijka do czytania', 'Układ w trybie skupienia', 'Wąska', 'Duży', 'Luźna'],
  } as const;

  it.each(Object.keys(LABELS) as (keyof typeof LABELS)[])('speaks %s', (lang) => {
    useSettings.setState({ uiLang: lang });
    render(<FocusMenu onClose={() => undefined} />);
    for (const text of LABELS[lang]) expect(screen.getAllByText(text).length, text).toBeGreaterThan(0);
  });

  it('changes and persists the aids and presets', () => {
    render(<FocusMenu onClose={() => undefined} />);
    fireEvent.click(screen.getByLabelText('Continuous Scroll'));
    fireEvent.click(screen.getByLabelText(/Reading Ruler/));
    fireEvent.change(screen.getByRole('slider', { name: 'Height' }), { target: { value: '4' } });
    fireEvent.change(screen.getByRole('slider', { name: 'Dimming' }), { target: { value: '0.8' } });
    fireEvent.click(screen.getByRole('button', { name: 'Wide' }));
    fireEvent.click(screen.getByRole('button', { name: 'Small' }));
    fireEvent.click(screen.getByRole('button', { name: 'Tight' }));
    expect(useFocusReading.getState()).toMatchObject({ continuous: true, ruler: true, rulerLines: 4, rulerDim: 0.8, width: 'wide', size: 'small', leading: 'tight' });
    expect(screen.getByRole('button', { name: 'Wide' }).getAttribute('aria-pressed')).toBe('true');
    // "Default" goes back to Settings › Reading.
    fireEvent.click(screen.getAllByRole('button', { name: 'Default' })[0]!);
    expect(useFocusReading.getState().width).toBeNull();
    expect(JSON.parse(localStorage.getItem(FOCUS_READING_KEY)!).state).toMatchObject({ continuous: true, ruler: true, size: 'small' });
  });

  it('keeps the ruler sliders disabled while the ruler is off', () => {
    render(<FocusMenu onClose={() => undefined} />);
    expect((screen.getByRole('slider', { name: 'Height' }) as HTMLInputElement).disabled).toBe(true);
    act(() => useFocusReading.getState().set({ ruler: true }));
    expect((screen.getByRole('slider', { name: 'Height' }) as HTMLInputElement).disabled).toBe(false);
  });

  it('closes on Esc without leaving focus mode, and on a click outside', () => {
    const onClose = vi.fn();
    render(<FocusMenu onClose={onClose} />);
    const dialog = screen.getByRole('dialog', { name: 'Reading aids' });
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    const outer = vi.fn();
    window.addEventListener('keydown', outer);
    dialog.querySelector('input')!.dispatchEvent(esc);
    window.removeEventListener('keydown', outer);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
    fireEvent.pointerDown(document.body);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('opens from the focus bar', () => {
    act(() => useFocusMode.setState({ active: true, panelId: 'p' }));
    render(<FocusBar macWindowed={false} />);
    const btn = screen.getByRole('button', { name: 'Reading' });
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(btn);
    expect(screen.getByRole('dialog', { name: 'Reading aids' })).toBeTruthy();
    expect(btn.getAttribute('aria-expanded')).toBe('true');
  });
});

describe('reading ruler over a scroll box', () => {
  /** A scroll box 600 px tall with 30 px lines and 2000 px to scroll. */
  function Host() {
    const ref = useRef<HTMLDivElement>(null);
    return (
      <div>
        <div ref={ref} data-testid="scroll" tabIndex={0}>
          <p className="rd-text" style={{ lineHeight: '30px' }}>text</p>
        </div>
        <ReadingRuler scrollRef={ref} />
      </div>
    );
  }
  function setup() {
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(500);
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(2600);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ top: 100, left: 0, bottom: 700, right: 500, width: 500, height: 600, x: 0, y: 100, toJSON: () => ({}) });
    render(<Host />);
    return screen.getByTestId('scroll');
  }
  const band = () => screen.getByTestId('reading-ruler').querySelector<HTMLElement>('.ruler-band')!;

  it('is not drawn while off', () => {
    setup();
    expect(screen.queryByTestId('reading-ruler')).toBeNull();
  });

  it('starts a third down, follows the pointer and dims with the set strength', () => {
    useFocusReading.setState({ ruler: true, rulerDim: 0.7 });
    const scroll = setup();
    const ruler = screen.getByTestId('reading-ruler');
    expect(ruler.getAttribute('aria-hidden')).toBe('true');
    expect(ruler.style.getPropertyValue('--ruler-dim')).toBe('0.7');
    expect(band().style.transform).toBe('translateY(170px)');
    expect(band().style.height).toBe('60px');
    act(() => void scroll.dispatchEvent(new MouseEvent('pointermove', { clientY: 400, bubbles: true })));
    expect(band().style.transform).toBe('translateY(270px)');
  });

  it('moves a line per ↑/↓ before the reader sees the keys, and scrolls at the edge', () => {
    useFocusReading.setState({ ruler: true, rulerLines: 2 });
    const scroll = setup();
    const reader = vi.fn();
    scroll.parentElement!.addEventListener('keydown', reader);
    fireEvent.keyDown(scroll, { key: 'ArrowDown' });
    expect(band().style.transform).toBe('translateY(200px)');
    fireEvent.keyDown(scroll, { key: 'ArrowUp' });
    fireEvent.keyDown(scroll, { key: 'ArrowUp' });
    expect(band().style.transform).toBe('translateY(140px)');
    expect(reader).not.toHaveBeenCalled();
    // Modified arrows stay the reader's.
    fireEvent.keyDown(scroll, { key: 'ArrowDown', altKey: true });
    expect(reader).toHaveBeenCalledTimes(1);
    // At the bottom edge the text scrolls instead.
    for (let i = 0; i < 20; i += 1) fireEvent.keyDown(scroll, { key: 'ArrowDown' });
    expect(band().style.transform).toBe('translateY(540px)');
    expect(scroll.scrollTop).toBeGreaterThan(0);
  });

  it('goes away when turned off', () => {
    useFocusReading.setState({ ruler: true });
    setup();
    expect(screen.getByTestId('reading-ruler')).toBeTruthy();
    act(() => useFocusReading.getState().set({ ruler: false }));
    expect(screen.queryByTestId('reading-ruler')).toBeNull();
  });
});
