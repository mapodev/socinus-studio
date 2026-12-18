import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
// A bare window for the Esc listener; storage for the persisted settings.
const stored = new Map<string, string>();
const localStorage = { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v), removeItem: (k: string) => void stored.delete(k) };
vi.stubGlobal('localStorage', localStorage);
vi.stubGlobal('window', Object.assign(new EventTarget(), { localStorage }));

const { useSettings } = await import('../store');
const { recordSettingsChange, undoHandler } = await import('../undo');
const model = await import('./model');
const { APPEARANCE_DEFAULTS, applyReadingVars, readingVars, sanitizeAppearance } = model;
const { connectFocusMode, enterFocus, escBlockers, exitFocus, isFocusEscape, useFocusMode, FOCUS_KINDS } = await import('./focusMode');
const { actionDef } = await import('../actions');
const { useUi } = await import('../ui');

type Listener<T> = (e: T) => void;
function emitter<T>() {
  const ls = new Set<Listener<T>>();
  const on = (l: Listener<T>) => {
    ls.add(l);
    return { dispose: () => ls.delete(l) };
  };
  return { on, fire: (e: T) => ls.forEach((l) => l(e)) };
}

/** A dockview stand-in: every panel is its own group. */
function fakeDock(kinds: string[]) {
  let maxId: string | null = null;
  let activeId: string | null = null;
  const maxChange = emitter<void>();
  const removed = emitter<{ id: string }>();
  const fromJson = emitter<void>();
  const panels = kinds.map((component, i) => {
    const id = `${component}-${i}`;
    return { id, api: { component, setActive: () => void (activeId = id), isMaximized: () => maxId === id } };
  });
  activeId = panels[0]?.id ?? null;
  const dock = {
    get activePanel() {
      return panels.find((p) => p.id === activeId);
    },
    panels,
    getPanel: (id: string) => panels.find((p) => p.id === id),
    hasMaximizedGroup: () => maxId !== null,
    maximizeGroup: (p: { id: string }) => {
      maxId = p.id;
      maxChange.fire();
    },
    exitMaximizedGroup: () => {
      maxId = null;
      maxChange.fire();
    },
    onDidMaximizedGroupChange: maxChange.on,
    onDidRemovePanel: removed.on,
    onDidLayoutFromJSON: fromJson.on,
    toJSON: () => ({ grid: { root: {}, width: 1, height: 1, orientation: 'HORIZONTAL', ...(maxId ? { maximizedNode: { location: [0] } } : {}) }, panels: {} }),
  };
  return {
    dock,
    state: () => ({ maxId, activeId }),
    setActive: (id: string) => void (activeId = id),
    remove: (id: string) => removed.fire({ id }),
    loadLayout: (maximized: string | null) => {
      maxId = maximized;
      fromJson.fire();
    },
  };
}

function fakeWindow(initial = false) {
  let fs = initial;
  return { isFullscreen: async () => fs, setFullscreen: vi.fn(async (on: boolean) => void (fs = on)), get fs() { return fs; } };
}

// The fakes cover the dockview members focus mode uses.
type AnyDock = Parameters<typeof enterFocus>[0] & Parameters<typeof connectFocusMode>[0];
const asDock = (d: unknown) => d as AnyDock;

beforeEach(async () => {
  invoke.mockReset();
  invoke.mockResolvedValue(1);
  await exitFocus(null, null);
});

describe('reading appearance settings', () => {
  it('old persisted settings without the new fields get the defaults', () => {
    const merge = useSettings.persist.getOptions().merge!;
    const current = useSettings.getState();
    const merged = merge({ fontSize: 20, scheme: 'dark' }, current) as typeof current;
    expect(merged.fontSize).toBe(20);
    for (const [k, v] of Object.entries(APPEARANCE_DEFAULTS)) expect(merged[k as keyof typeof APPEARANCE_DEFAULTS], k).toEqual(v);
  });

  it('repairs saved garbage and keeps valid values', () => {
    const merge = useSettings.persist.getOptions().merge!;
    const merged = merge({ readerFont: 'comic', leading: 9, measure: 12, paraSpacing: 'x', letterSpacing: -1, focusFullscreen: 'yes' }, useSettings.getState()) as ReturnType<typeof useSettings.getState>;
    expect(merged).toMatchObject({ readerFont: 'inter', leading: 2.2, measure: 45, paraSpacing: 1, letterSpacing: 0, focusFullscreen: false });
    expect(sanitizeAppearance({ readerFont: 'atkinson', leading: 1.8, measure: 'off', paraSpacing: 1.5, letterSpacing: 0.04, focusFullscreen: true })).toEqual({
      readerFont: 'atkinson', leading: 1.8, measure: 'off', paraSpacing: 1.5, letterSpacing: 0.04, focusFullscreen: true,
    });
    expect(sanitizeAppearance({ leading: 1.7500000002, measure: 64.6 })).toMatchObject({ leading: 1.75, measure: 65 });
  });

  it('setAppearance clamps and only touches the named fields', () => {
    useSettings.setState({ ...APPEARANCE_DEFAULTS, fontSize: 18 });
    useSettings.getState().setAppearance({ leading: 1.1, measure: 200 });
    expect(useSettings.getState()).toMatchObject({ leading: 1.3, measure: 90, readerFont: 'inter', fontSize: 18 });
  });
});

describe('CSS variable mapping', () => {
  it('the defaults set no variable, so each view keeps its own design', () => {
    expect(Object.values(readingVars(APPEARANCE_DEFAULTS)).every((v) => v === null)).toBe(true);
  });

  it('maps font, line height, width, spacing', () => {
    expect(readingVars({ readerFont: 'atkinson', leading: 1.8, measure: 65, paraSpacing: 1.5, letterSpacing: 0.04 })).toEqual({
      '--reader-font': "'Atkinson Hyperlegible Next', 'Inter Text', system-ui, sans-serif",
      '--reader-leading': '1.8',
      '--reader-measure': '32.5em',
      '--reader-para': '1.5',
      '--reader-tracking': '0.04em',
    });
    expect(readingVars({ ...APPEARANCE_DEFAULTS, readerFont: 'system', measure: 'off' })['--reader-measure']).toBe('1000em');
    expect(readingVars({ ...APPEARANCE_DEFAULTS, readerFont: 'system' })['--reader-font']).toMatch(/^system-ui/);
  });

  it('sets and removes the variables on the root element', () => {
    const props = new Map<string, string>();
    const el = { style: { setProperty: (k: string, v: string) => void props.set(k, v), removeProperty: (k: string) => void props.delete(k) } } as unknown as HTMLElement;
    applyReadingVars(readingVars({ ...APPEARANCE_DEFAULTS, leading: 2 }), el);
    expect([...props]).toEqual([['--reader-leading', '2']]);
    applyReadingVars(readingVars(APPEARANCE_DEFAULTS), el);
    expect(props.size).toBe(0);
  });
});

describe('undo of appearance changes', () => {
  it('records one settings patch and its undo restores the old look', async () => {
    useSettings.setState({ ...APPEARANCE_DEFAULTS });
    recordSettingsChange('undo.appearance.font', () => useSettings.getState().setAppearance({ readerFont: 'atkinson', leading: 1.8, measure: 65 }));
    const entry = invoke.mock.calls.find((c) => c[0] === 'undo_record_ui')?.[1] as { entry: { type: string; labelKey: string; scope: string; undo: object; redo: object } };
    expect(entry.entry).toMatchObject({
      type: 'settings.patch', labelKey: 'undo.appearance.font', scope: 'settings',
      undo: { readerFont: 'inter', leading: 1.7, measure: null }, redo: { readerFont: 'atkinson', leading: 1.8, measure: 65 },
    });
    const h = undoHandler('settings.patch')!;
    await h.undo(entry.entry.undo);
    expect(useSettings.getState()).toMatchObject({ readerFont: 'inter', leading: 1.7, measure: null });
    await h.redo(entry.entry.redo);
    expect(useSettings.getState()).toMatchObject({ readerFont: 'atkinson', leading: 1.8, measure: 65 });
  });

  it('a slider drag passes its coalesce key', () => {
    recordSettingsChange('undo.appearance.leading', () => useSettings.getState().setAppearance({ leading: 2 }), 'setting:leading');
    expect(invoke).toHaveBeenCalledWith('undo_record_ui', expect.objectContaining({ entry: expect.objectContaining({ coalesceKey: 'setting:leading' }) }));
  });
});

describe('focus mode', () => {
  it('maximises the active reader and restores the active panel on exit', async () => {
    const f = fakeDock(['lexicon', 'reader', 'notes']);
    expect(await enterFocus(asDock(f.dock), null, false)).toBe(true);
    expect(useFocusMode.getState()).toEqual({ active: true, panelId: 'reader-1' });
    expect(f.state()).toEqual({ maxId: 'reader-1', activeId: 'reader-1' });
    expect(await enterFocus(asDock(f.dock), null, false)).toBe(false);
    await exitFocus(asDock(f.dock), null);
    expect(useFocusMode.getState().active).toBe(false);
    expect(f.state()).toEqual({ maxId: null, activeId: 'lexicon-0' });
  });

  it('prefers the active work panel and knows the focusable kinds', async () => {
    expect([...FOCUS_KINDS]).toEqual(['reader', 'work', 'compare']);
    const f = fakeDock(['reader', 'work']);
    f.setActive('work-1');
    await enterFocus(asDock(f.dock), null, false);
    expect(useFocusMode.getState().panelId).toBe('work-1');
  });

  it('does nothing without a Bible, work or compare panel', async () => {
    const f = fakeDock(['lexicon', 'notes']);
    expect(await enterFocus(asDock(f.dock), null, false)).toBe(false);
    expect(useFocusMode.getState().active).toBe(false);
    expect(f.state().maxId).toBeNull();
  });

  it('restores a group that was maximised before', async () => {
    const f = fakeDock(['notes', 'reader']);
    f.dock.maximizeGroup({ id: 'notes-0' });
    f.setActive('reader-1');
    const off = connectFocusMode(asDock(f.dock));
    await enterFocus(asDock(f.dock), null, false);
    expect(useFocusMode.getState().active).toBe(true);
    expect(f.state().maxId).toBe('reader-1');
    await exitFocus(asDock(f.dock), null);
    expect(f.state()).toEqual({ maxId: 'notes-0', activeId: 'reader-1' });
    off();
  });

  it('goes full screen only when asked, and leaves it only if it entered it', async () => {
    const f = fakeDock(['reader']);
    const w = fakeWindow();
    await enterFocus(asDock(f.dock), w, true);
    expect(w.fs).toBe(true);
    await exitFocus(asDock(f.dock), w);
    expect(w.fs).toBe(false);

    const already = fakeWindow(true);
    await enterFocus(asDock(f.dock), already, true);
    await exitFocus(asDock(f.dock), already);
    expect(already.fs).toBe(true);
    expect(already.setFullscreen).not.toHaveBeenCalled();

    const plain = fakeWindow();
    await enterFocus(asDock(f.dock), plain, false);
    await exitFocus(asDock(f.dock), plain);
    expect(plain.setFullscreen).not.toHaveBeenCalled();
  });

  it('Esc leaves focus mode unless it closes a dialog, the one box, a popover or a text field first', async () => {
    const f = fakeDock(['reader', 'lexicon']);
    const off = connectFocusMode(asDock(f.dock));
    const esc = { key: 'Escape', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };
    const none = { querySelectorAll: () => [] };
    const shown = { getClientRects: () => [{}] as unknown as DOMRectList, checkVisibility: () => true };
    const hidden = { getClientRects: () => [] as unknown as DOMRectList, checkVisibility: () => false };
    const page = (...els: (typeof shown)[]) => ({ querySelectorAll: (sel: string) => (sel.includes('.ctxm') && sel.includes('[aria-modal="true"]') && !sel.includes('listbox') ? els : []) });
    expect(isFocusEscape(esc, none)).toBe(false);
    await enterFocus(asDock(f.dock), null, false);
    expect(isFocusEscape(esc, none)).toBe(true);
    expect(isFocusEscape({ ...esc, key: 'Enter' }, none)).toBe(false);
    expect(isFocusEscape({ ...esc, metaKey: true }, none)).toBe(false);
    // A visible popover, menu or selection closes first; panels in hidden groups (slide list, concordance) do not count.
    expect(isFocusEscape(esc, page(shown))).toBe(false);
    expect(isFocusEscape(esc, page(hidden, hidden))).toBe(true);
    expect(isFocusEscape({ ...esc, target: { tagName: 'INPUT' } as unknown as EventTarget }, none)).toBe(false);
    useUi.setState({ settings: 'reader' });
    expect(isFocusEscape(esc, none)).toBe(false);
    useUi.setState({ settings: null });

    // Decided before the panels react: the reader clearing its selection does not keep focus mode on.
    const e = Object.assign(new Event('keydown', { cancelable: true }), esc);
    window.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(useFocusMode.getState().active).toBe(false));
    expect(f.state().maxId).toBeNull();
    off();
  });

  it('names what Esc would close first, one word each', () => {
    const el = (cls: string[], role: string | null, tag: string, shown = true) => ({
      classList: cls,
      getAttribute: (n: string) => (n === 'role' ? role : null),
      tagName: tag,
      getClientRects: () => (shown ? [{}] : []) as unknown as DOMRectList,
      checkVisibility: () => shown,
    });
    const doc = { querySelectorAll: () => [el(['xl-dialog'], 'dialog', 'DIV'), el([], 'menu', 'UL'), el([], null, 'SECTION'), el(['rd-verse', 'selected'], null, 'SPAN', false)] };
    expect(escBlockers(doc as unknown as Document)).toEqual(['xl-dialog', 'menu', 'section']);
    useUi.setState({ settings: 'reader' });
    expect(escBlockers({ querySelectorAll: () => [] } as unknown as Document)).toEqual(['settings']);
    useUi.setState({ settings: null });
  });

  it('warns when full screen is refused and stays in focus mode', async () => {
    const f = fakeDock(['reader']);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const refused = { isFullscreen: async () => false, setFullscreen: vi.fn(async () => Promise.reject(new Error('not allowed'))) };
    expect(await enterFocus(asDock(f.dock), refused, true)).toBe(true);
    expect(warn).toHaveBeenCalledWith('focus mode: full screen failed', expect.any(Error));
    expect(useFocusMode.getState().active).toBe(true);
    await exitFocus(asDock(f.dock), refused);
    expect(refused.setFullscreen).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('never saves its own maximised group; a deliberately maximised one survives saving and loading', async () => {
    const f = fakeDock(['reader', 'lexicon']);
    const off = connectFocusMode(asDock(f.dock));
    f.loadLayout('lexicon-1');
    expect(f.state().maxId).toBe('lexicon-1');
    expect(f.dock.toJSON().grid).toHaveProperty('maximizedNode');
    await enterFocus(asDock(f.dock), null, false);
    expect(f.state().maxId).toBe('reader-0');
    expect(f.dock.toJSON().grid).not.toHaveProperty('maximizedNode');
    await exitFocus(asDock(f.dock), null);
    expect(f.state().maxId).toBe('lexicon-1');
    expect(f.dock.toJSON().grid).toHaveProperty('maximizedNode');
    off();
  });

  it('ends when its panel closes or another layout is loaded; the loaded layout stays as it is', async () => {
    const f = fakeDock(['reader', 'lexicon']);
    const off = connectFocusMode(asDock(f.dock));
    await enterFocus(asDock(f.dock), null, false);
    f.remove('reader-0');
    expect(useFocusMode.getState().active).toBe(false);

    await enterFocus(asDock(f.dock), null, false);
    f.loadLayout('lexicon-1');
    expect(useFocusMode.getState().active).toBe(false);
    expect(f.state().maxId).toBe('lexicon-1');
    f.dock.exitMaximizedGroup();

    await enterFocus(asDock(f.dock), null, false);
    f.dock.exitMaximizedGroup();
    expect(useFocusMode.getState().active).toBe(false);
    off();
  });

  it('is a View menu action with its own shortcut', () => {
    expect(actionDef('focus-mode')).toMatchObject({ labelKey: 'menu.focus-mode', keys: 'mod+alt+f' });
  });
});
