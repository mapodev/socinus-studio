// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => undefined }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => undefined }));

const { applyPrefs, changedKeys, collectPrefs, copyversesPref, COPYVERSES_MAX_BYTES, createPrefsBridge, fontSizeOf, fontStepOf, prefsToApply, readSource, samePref } = await import('./prefs');
const { useCopyVersesPrefs } = await import('../copyverses/templates');
type PrefMap = import('./prefs').PrefMap;
const { useSettings, FONT_SIZE_DEFAULT } = await import('../store');
const { useSpeech } = await import('../speech/store');
const { useCiteSettings } = await import('../cite/settings');
const { MARK_COLOR_KEY } = await import('./markColor');
const catalogue = (await import('../../../docs/sync/catalogue.json')).default as { prefs: Record<string, { type: string; studio?: string }> };

beforeEach(() => {
  localStorage.clear();
  useSettings.setState({ uiLang: 'de', fontSize: FONT_SIZE_DEFAULT, bibleByLang: { de: 'LUT1912', en: 'BSB', pl: 'PLBG' }, defaultVersion: 'LUT1912', redLetters: true, editionOrder: [] });
  useSpeech.setState({ rate: 1, continueChapters: true, headings: false, voices: { de: 'Anna' } });
});

describe('collectPrefs', () => {
  it('emits only whitelisted Studio keys, integers instead of fractions, and never voices', () => {
    useSettings.setState({ leading: 1.75, letterSpacing: 0.02, paraSpacing: 1.25, editionOrder: ['KJV', 'bad code', 'LUT1912'] });
    useSpeech.setState({ rate: 1.25 });
    localStorage.setItem(MARK_COLOR_KEY, 'violet');
    const p = collectPrefs(readSource());
    for (const k of Object.keys(p)) {
      expect(catalogue.prefs[k], k).toBeTruthy();
      expect(catalogue.prefs[k]?.studio, k).toBeTruthy();
    }
    expect(p['studio.appearance']).toMatchObject({ leadingMilli: 1750, letterSpacingMilliEm: 20, paraSpacingMilli: 1250 });
    expect(p['studio.speech']).toEqual({ rateMilli: 1250, continueChapters: true, headings: false });
    expect(JSON.stringify(p)).not.toContain('Anna');
    expect(p['studio.editionOrder']).toEqual(['KJV', 'LUT1912']);
    expect(p['shared.markColor']).toBe('violet');
    expect(p['shared.bibleByLang.de']).toBe('LUT1912');
    // canonical JSON only: no number with a fraction anywhere
    expect(JSON.stringify(p)).not.toMatch(/\d\.\d/);
  });

  it('turns the text size into steps of 2 px around the default', () => {
    expect(fontStepOf(FONT_SIZE_DEFAULT)).toBe(0);
    expect(fontStepOf(22)).toBe(2);
    expect(fontStepOf(19)).toBe(1); // between two steps: rounds
    expect(fontStepOf(12)).toBe(-3);
    expect(fontSizeOf(2)).toBe(22);
    expect(fontSizeOf(40)).toBe(32);
    expect(fontSizeOf(-9)).toBe(12);
  });
});

describe('prefsToApply', () => {
  const local: PrefMap = { 'shared.redLetters': true, 'shared.bibleByLang.de': 'LUT1912', 'shared.fontStep': 0 };
  it('takes differing values of known keys and editions this computer has', () => {
    const remote = { 'shared.redLetters': false, 'shared.bibleByLang.de': 'ELB1905', 'shared.fontStep': 0, 'app.copyFormat': {}, 'studio.unknown': 1 };
    expect(prefsToApply(remote, local, () => true)).toEqual({ 'shared.redLetters': false, 'shared.bibleByLang.de': 'ELB1905' });
    expect(prefsToApply({ 'shared.bibleByLang.de': 'M_LXXE' }, local, (c) => c !== 'M_LXXE')).toEqual({});
  });
  it('never takes names of Object.prototype for known keys', () => {
    const remote = JSON.parse('{"__proto__": {"shared.redLetters": false}, "constructor": 1, "toString": "x", "hasOwnProperty": 2}') as PrefMap;
    const out = prefsToApply(remote, local, () => true);
    expect(out).toEqual({});
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
  });
  it('compares objects by content, not key order', () => {
    expect(samePref({ a: 1, b: [1, 2] }, { b: [1, 2], a: 1 })).toBe(true);
    expect(changedKeys({ x: { a: 1 } }, { x: { a: 1 }, y: 2 })).toEqual(['y']);
  });
});

describe('applyPrefs', () => {
  it('sets the Bible of the current language and keeps a size between two steps', () => {
    useSettings.setState({ fontSize: 19 });
    applyPrefs({ 'shared.bibleByLang.de': 'ELB1905', 'shared.fontStep': 1, 'studio.reader.headings': false, 'shared.markColor': 'teal' });
    const s = useSettings.getState();
    expect(s.bibleByLang.de).toBe('ELB1905');
    expect(s.defaultVersion).toBe('ELB1905');
    expect(s.fontSize).toBe(19);
    expect(s.headings).toBe(false);
    expect(localStorage.getItem(MARK_COLOR_KEY)).toBe('teal');
    applyPrefs({ 'shared.fontStep': 3 });
    expect(useSettings.getState().fontSize).toBe(24);
  });
  it('scales fractions back and ignores values this version does not know', () => {
    applyPrefs({
      'studio.appearance': { readerFont: 'atkinson', leadingMilli: 1900, measure: 'off', paraSpacingMilli: 500, letterSpacingMilliEm: 40, focusFullscreen: true },
      'studio.speech': { rateMilli: 1500, continueChapters: false, headings: true },
      'studio.cite': { style: 'no-such-style', citeLang: 'pl', footnoteFormat: 'word', errataAddress: 'x@y.z' },
    });
    const s = useSettings.getState();
    expect([s.readerFont, s.leading, s.measure, s.paraSpacing, s.letterSpacing, s.focusFullscreen]).toEqual(['atkinson', 1.9, 'off', 0.5, 0.04, true]);
    expect(useSpeech.getState()).toMatchObject({ rate: 1.5, continueChapters: false, headings: true, voices: { de: 'Anna' } });
    const c = useCiteSettings.getState();
    expect(c.citeLang).toBe('pl');
    expect(c.style).not.toBe('no-such-style');
    expect(c.errataAddress).toBe('x@y.z');
  });
});

/**
 * A fake of the Rust side, as it behaves: pushes are local changes (`sync_local`) that `pull`
 * returns at once; the file (`remote`) sees them only after a cycle; other devices change the file.
 */
function harness(initial: PrefMap | null) {
  let remote = initial;
  let pending: PrefMap = {};
  let local: PrefMap = { a: 1, b: 1, c: 1 };
  const pushes: [PrefMap, boolean][] = [];
  const bridge = createPrefsBridge({
    pull: async () => (remote ? { ...remote, ...pending } : null),
    push: async (values, onlyMissing) => {
      pushes.push([values, onlyMissing]);
      if (remote) for (const [k, v] of Object.entries(values)) if (!onlyMissing || !(k in remote || k in pending)) pending[k] = v;
    },
    hasEdition: async () => true,
    read: () => ({ ...local }),
    apply: (patch) => (local = { ...local, ...patch }),
  });
  return {
    bridge,
    pushes,
    setLocal: (p: PrefMap) => (local = { ...local, ...p }),
    /** Another device changed the file, and a cycle merged it (local changes not synced yet are newer). */
    setRemote: (p: PrefMap) => (remote = { ...(remote ?? {}), ...p, ...pending }),
    cycle: () => {
      if (remote) remote = { ...remote, ...pending };
      pending = {};
    },
    local: () => local,
    remote: () => remote,
  };
}

describe('preference bridge', () => {
  it('after joining, the file wins and only missing keys are filled from here', async () => {
    const h = harness({ a: 2 });
    await h.bridge.pull(true);
    expect(h.local()).toEqual({ a: 2, b: 1, c: 1 });
    expect(h.pushes).toEqual([[{ a: 2, b: 1, c: 1 }, true]]);
    h.cycle();
    expect(h.remote()).toEqual({ a: 2, b: 1, c: 1 });
  });

  it('pushes only what the user changed; applying echoes nothing', async () => {
    const h = harness({ a: 1, b: 1, c: 1 });
    await h.bridge.pull(false);
    h.setRemote({ b: 5 }); // another device
    h.setLocal({ a: 9 });
    h.bridge.local();
    await h.bridge.idle();
    expect(h.pushes).toEqual([[{ a: 9 }, false]]);
    await h.bridge.pull(false);
    expect(h.local()).toEqual({ a: 9, b: 5, c: 1 });
    h.bridge.local(); // the store subscription after applying
    await h.bridge.idle();
    expect(h.pushes.length).toBe(1);
    h.cycle();
    expect(h.remote()).toEqual({ a: 9, b: 5, c: 1 });
  });

  it('a pull while the user still changes a setting does not take the change back', async () => {
    const h = harness({ a: 1, b: 1, c: 1 });
    await h.bridge.pull(false);
    h.setLocal({ a: 7 }); // the slider moves, its debounce has not fired yet
    h.setRemote({ b: 3 });
    await h.bridge.pull(false); // another key arrived meanwhile
    expect(h.local()).toEqual({ a: 7, b: 3, c: 1 });
    expect(h.pushes).toEqual([[{ a: 7 }, false]]);
    h.bridge.local(); // the debounce fires: nothing more to send
    await h.bridge.idle();
    expect(h.pushes.length).toBe(1);
    h.cycle();
    expect(h.remote()).toEqual({ a: 7, b: 3, c: 1 });
  });

  it('an edit made while a pull waits for the IPC is neither overwritten nor lost', async () => {
    const h = harness({ a: 1, b: 1, c: 1 });
    await h.bridge.pull(false);
    h.setRemote({ a: 3, b: 3 });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = createPrefsBridge({
      pull: async () => {
        await gate;
        return { ...h.remote() };
      },
      push: async (values) => void h.pushes.push([values, false]),
      hasEdition: async () => true,
      read: () => h.local(),
      apply: (p) => h.setLocal(p),
    });
    const pulling = slow.pull(false);
    await Promise.resolve();
    h.setLocal({ a: 8 }); // during the wait
    release();
    await pulling;
    expect(h.local()).toEqual({ a: 8, b: 3, c: 1 });
    slow.local();
    await slow.idle();
    expect(h.pushes).toEqual([[{ a: 8 }, false]]);
  });

  it('a value changed but not synced yet is not taken back by the next start', async () => {
    const h = harness({ a: 1, b: 1, c: 1 });
    await h.bridge.pull(false);
    h.setLocal({ c: 4 });
    h.bridge.local();
    await h.bridge.idle();
    // quit before the cycle; the next start pulls again from the device's own values
    h.setLocal({ c: 1 }); // a stale value in the web view must not win either
    const fresh = createPrefsBridge({ pull: async () => ({ a: 1, b: 1, c: 4 }), push: async () => undefined, hasEdition: async () => true, read: () => h.local(), apply: (p) => h.setLocal(p) });
    await fresh.pull(true);
    expect(h.local().c).toBe(4);
  });

  it('a change back to the value before a remote change is still sent', async () => {
    const h = harness({ a: 1, b: 1, c: 1 });
    await h.bridge.pull(false);
    h.setRemote({ a: 2 });
    await h.bridge.pull(false);
    expect(h.local().a).toBe(2);
    h.setLocal({ a: 1 });
    h.bridge.local();
    await h.bridge.idle();
    expect(h.pushes).toEqual([[{ a: 1 }, false]]);
  });

  it('a value limited to this computer\'s range is not written back with another change (§7.2 rule 5)', async () => {
    let local: PrefMap = { s: { rateMilli: 1000, headings: false } };
    const pushes: PrefMap[] = [];
    const bridge = createPrefsBridge({
      pull: async () => ({ s: { rateMilli: 4000, headings: false } }),
      push: async (v) => void pushes.push(v),
      hasEdition: async () => true,
      read: () => local,
      apply: (p) => (local = { s: { ...(p.s as object), rateMilli: Math.min(2000, (p.s as { rateMilli: number }).rateMilli) } }),
    });
    await bridge.pull(false);
    expect(local.s).toEqual({ rateMilli: 2000, headings: false });
    local = { s: { rateMilli: 2000, headings: true } }; // the user changes another field
    bridge.local();
    await bridge.idle();
    expect(pushes).toEqual([{ s: { rateMilli: 4000, headings: true } }]);
    local = { s: { rateMilli: 1500, headings: true } }; // the user sets the rate: that is sent
    bridge.local();
    await bridge.idle();
    expect(pushes.at(-1)).toEqual({ s: { rateMilli: 1500, headings: true } });
  });

  it('does nothing while not linked', async () => {
    const h = harness(null);
    await h.bridge.pull(true);
    h.setLocal({ a: 5 });
    h.bridge.local();
    await h.bridge.idle();
    expect(h.local()).toEqual({ a: 5, b: 1, c: 1 });
    expect(h.remote()).toBeNull();
  });
});

describe('studio.copyverses (Copy Bible Verses)', () => {
  const opts = { layout: 'lines', refPos: 'before', refForm: 'long', arrange: 'interleaved', quotes: false, headings: true } as const;

  it('sends options, editions and templates, never the passage', () => {
    useCopyVersesPrefs.setState({ options: opts, editions: ['LUT1912', 'bad code', 'KJV'], passage: 'Joh 3,16 geheim', templates: [{ name: 'Predigt', options: opts }] });
    const p = collectPrefs(readSource());
    expect(p['studio.copyverses']).toEqual({ options: opts, editions: ['LUT1912', 'KJV'], templates: [{ name: 'Predigt', options: opts }] });
    expect(JSON.stringify(p)).not.toContain('geheim');
    expect(catalogue.prefs['studio.copyverses']?.type).toBe('json<=4096');
  });

  it('keeps within 4096 bytes by leaving out the oldest templates', () => {
    const templates = Array.from({ length: 30 }, (_, i) => ({ name: `Vorlage ${i} ${'x'.repeat(45)}`, options: opts }));
    const v = copyversesPref({ options: opts, editions: ['KJV'], templates }) as { templates: { name: string }[] };
    expect(new TextEncoder().encode(JSON.stringify(v)).length).toBeLessThanOrEqual(COPYVERSES_MAX_BYTES);
    expect(v.templates.length).toBeLessThan(30);
    expect(v.templates.at(-1)?.name).toBe(templates[29]!.name);
  });

  it('applies a synced value checked part by part and keeps the passage', () => {
    useCopyVersesPrefs.setState({ options: { ...opts, layout: 'running' }, editions: [], passage: 'Röm 8', templates: [] });
    applyPrefs({ 'studio.copyverses': { options: { ...opts, layout: 'nonsense' }, editions: ['KJV', 42, 'evil code'], templates: [{ name: 'Gut', options: opts }, { name: '', options: {} }, 'x'] } });
    const st = useCopyVersesPrefs.getState();
    expect(st.options.layout).toBe('running'); // an unknown layout falls back to the default
    expect(st.options.refPos).toBe('before');
    expect(st.editions).toEqual(['KJV']);
    expect(st.templates).toEqual([{ name: 'Gut', options: opts }]);
    expect(st.passage).toBe('Röm 8');
  });
});

describe('mark style (shared.markStyle)', () => {
  it('is sent once chosen, applied from the file and only for the two known styles', async () => {
    const { MARK_STYLE_KEY } = await import('./markColor');
    expect(collectPrefs(readSource())['shared.markStyle']).toBeUndefined();
    localStorage.setItem(MARK_STYLE_KEY, 'underline');
    expect(collectPrefs(readSource())['shared.markStyle']).toBe('underline');
    localStorage.setItem(MARK_STYLE_KEY, 'zigzag');
    expect(collectPrefs(readSource())['shared.markStyle']).toBeUndefined();
    // a phone's choice applies even before this computer chose one
    localStorage.removeItem(MARK_STYLE_KEY);
    expect(prefsToApply({ 'shared.markStyle': 'underline' }, collectPrefs(readSource()), () => true)).toEqual({ 'shared.markStyle': 'underline' });
    applyPrefs({ 'shared.markStyle': 'underline' });
    expect(localStorage.getItem(MARK_STYLE_KEY)).toBe('underline');
    applyPrefs({ 'shared.markStyle': 'dots' });
    expect(localStorage.getItem(MARK_STYLE_KEY)).toBe('underline');
    expect(catalogue.prefs['shared.markStyle']?.type).toBe('enum:fill,underline');
  });
});
