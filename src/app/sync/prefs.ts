/**
 * Synced preferences (sync spec §7.4): the whitelisted settings Studio shares with the other
 * devices of the sync file. Only reading settings that make sense on every device travel (Bible per
 * language, red letters, mark colour and style, text size as a step, reader options, edition order, reading
 * appearance, citation and read-aloud options, Copy Bible Verses options and templates); interface
 * language, theme, zoom, windows, panels and voices stay on the computer.
 *
 * The bridge runs in the main window only. It pulls the file's values (at start, after linking,
 * when another device changed one) and applies those that differ, then pushes only the keys the
 * user changed here since: a remote value that arrived meanwhile is never overwritten by a stale
 * local one. After joining, the file's values win; keys the file lacks are filled from here.
 */
import { api, syncApi, listenSyncShared, inTauri, MARK_COLORS } from '../../ipc/api';
import { currentLabel } from '../../ipc/windows';
import { useSettings, FONT_SIZE_DEFAULT } from '../store';
import { UI_LANGS, type UiLang } from '../i18n';
import { sanitizeAppearance, type ReadingAppearance } from '../appearance/model';
import { useCiteSettings, type CiteLangSetting } from '../cite/settings';
import { CITE_STYLE_IDS } from '../../core/cite/styles';
import { FOOTNOTE_FORMATS } from '../../core/cite/formats';
import { useSpeech, clampRate } from '../speech/store';
import { MARK_COLOR_EVENT, MARK_COLOR_KEY, MARK_STYLE_KEY } from './markColor';
import { MAX_EDITIONS, MAX_TEMPLATES, sanitizeOptions, useCopyVersesPrefs, type NamedTemplate } from '../copyverses/templates';
import type { CopyOptions } from '../copyverses/format';

export { MARK_COLOR_EVENT, MARK_COLOR_KEY, MARK_STYLE_KEY, rememberMarkColor, rememberMarkStyle } from './markColor';

export type PrefMap = Record<string, unknown>;

/** Reader options synced between Studio computers (`studio.reader.*`). */
export const READER_KEYS = ['verseNumbers', 'paragraphs', 'versePerLine', 'showHighlights', 'headings', 'notes', 'hebrewAccents', 'hebrewVowels'] as const;
type ReaderKey = (typeof READER_KEYS)[number];

/** Citation languages of `studio.cite` (`auto` = the language of the quoted text). */
const CITE_LANG_SETTINGS: readonly CiteLangSetting[] = ['auto', 'de', 'en', 'pl'];

const EDITION_RE = /^(?:[A-Z][A-Z0-9]{1,15}|M_[A-Z0-9]{4,12}|U_[A-Za-z0-9_]{1,38})$/;
const FONT_SIZE_MIN = 12;
const FONT_SIZE_MAX = 32;

/** Text size as a step from each app's default (§7.4 `shared.fontStep`: 2 px per step in Studio). */
export const fontStepOf = (fontSize: number): number => Math.round((fontSize - FONT_SIZE_DEFAULT) / 2);
export const fontSizeOf = (step: number): number => Math.max(FONT_SIZE_MIN, Math.min(FONT_SIZE_MAX, FONT_SIZE_DEFAULT + 2 * step));

/** What the bridge reads: the local settings (separated so the mapping is a pure function). */
export interface PrefSource {
  bibleByLang: Record<UiLang, string>;
  redLetters: boolean;
  fontSize: number;
  reader: Record<ReaderKey, boolean>;
  editionOrder: string[];
  appearance: ReadingAppearance;
  markColor: string | null;
  /** The mark style of the colour buttons (`shared.markStyle`); `null` = never chosen. */
  markStyle: string | null;
  cite: { style: string; citeLang: string; footnoteFormat: string; errataAddress: string };
  speech: { rate: number; continueChapters: boolean; headings: boolean };
  /** Copy Bible Verses: options, editions and named templates (never the passage typed last). */
  copyverses: { options: CopyOptions; editions: string[]; templates: NamedTemplate[] };
}

/** Largest canonical size of `studio.copyverses` (catalogue type `json<=4096`). */
export const COPYVERSES_MAX_BYTES = 4096;

const utf8Len = (x: unknown) => new TextEncoder().encode(JSON.stringify(x)).length;

/**
 * `studio.copyverses` (sync spec §7.4): the options, the editions and the named templates of the
 * dialog, without the passage. Over the size limit, the oldest templates stay out (the newest
 * ones travel); a value that still does not fit is not emitted at all.
 */
export function copyversesPref(c: PrefSource['copyverses']): Record<string, unknown> | null {
  const editions = c.editions.filter((x) => EDITION_RE.test(x)).slice(0, MAX_EDITIONS);
  const options = sanitizeOptions(c.options);
  let templates = c.templates
    .filter((x) => typeof x.name === 'string' && x.name.trim() !== '')
    .map((x) => ({ name: x.name.slice(0, 60), options: sanitizeOptions(x.options) }))
    .slice(-MAX_TEMPLATES);
  let v = { options, editions, templates };
  while (utf8Len(v) > COPYVERSES_MAX_BYTES && templates.length > 0) {
    templates = templates.slice(1);
    v = { options, editions, templates };
  }
  return utf8Len(v) <= COPYVERSES_MAX_BYTES ? v : null;
}

/** A synced `studio.copyverses` value as the dialog's state (each part checked; the passage stays). */
export function copyversesFrom(v: Record<string, unknown>, cur: PrefSource['copyverses']): PrefSource['copyverses'] {
  const editions = Array.isArray(v.editions) ? v.editions.filter((x): x is string => typeof x === 'string' && EDITION_RE.test(x)).slice(0, MAX_EDITIONS) : cur.editions;
  const templates = Array.isArray(v.templates)
    ? v.templates
        .filter((x): x is NamedTemplate => isObj(x) && typeof x.name === 'string' && x.name.trim() !== '')
        .map((x) => ({ name: x.name.slice(0, 60), options: sanitizeOptions(x.options) }))
        .slice(-MAX_TEMPLATES)
    : cur.templates;
  return { options: isObj(v.options) ? sanitizeOptions(v.options) : cur.options, editions, templates };
}

const milli = (x: number) => Math.round(x * 1000);

/** Local settings → synced values (only valid, canonical ones: integers, no floats, §3.1). */
export function collectPrefs(s: PrefSource): PrefMap {
  const out: PrefMap = {};
  for (const l of UI_LANGS) if (EDITION_RE.test(s.bibleByLang[l] ?? '')) out[`shared.bibleByLang.${l}`] = s.bibleByLang[l];
  out['shared.redLetters'] = s.redLetters;
  if (s.markColor && (MARK_COLORS as readonly string[]).includes(s.markColor)) out['shared.markColor'] = s.markColor;
  if (s.markStyle === 'fill' || s.markStyle === 'underline') out['shared.markStyle'] = s.markStyle;
  out['shared.fontStep'] = fontStepOf(s.fontSize);
  for (const k of READER_KEYS) out[`studio.reader.${k}`] = s.reader[k];
  out['studio.editionOrder'] = s.editionOrder.filter((c) => EDITION_RE.test(c)).slice(0, 50);
  const a = s.appearance;
  out['studio.appearance'] = {
    readerFont: a.readerFont,
    leadingMilli: milli(a.leading),
    measure: a.measure,
    paraSpacingMilli: milli(a.paraSpacing),
    letterSpacingMilliEm: milli(a.letterSpacing),
    focusFullscreen: a.focusFullscreen,
  };
  out['studio.cite'] = { style: s.cite.style, citeLang: s.cite.citeLang, footnoteFormat: s.cite.footnoteFormat, errataAddress: s.cite.errataAddress };
  out['studio.speech'] = { rateMilli: milli(s.speech.rate), continueChapters: s.speech.continueChapters, headings: s.speech.headings };
  const cv = copyversesPref(s.copyverses);
  if (cv) out['studio.copyverses'] = cv;
  return out;
}

/** Canonical comparison (key order does not matter). */
export function samePref(a: unknown, b: unknown): boolean {
  return stable(a) === stable(b);
}
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v) ?? 'undefined';
}

/** The keys whose value differs between two maps (keys of `next` only). */
export function changedKeys(prev: PrefMap, next: PrefMap): string[] {
  return Object.keys(next).filter((k) => !samePref(prev[k], next[k]));
}

/**
 * The remote values to apply here: keys Studio knows whose remote value differs from the local
 * one. A text size step equal to the local size's step is no change (a size between two steps
 * stays); editions this computer does not have are left out (`hasEdition`). Keys come from the
 * sync file: only own keys of `local` count, never `constructor`, `__proto__` and the like.
 */
export function prefsToApply(remote: PrefMap, local: PrefMap, hasEdition: (code: string) => boolean): PrefMap {
  const out: PrefMap = {};
  for (const [k, v] of Object.entries(remote)) {
    if (!Object.hasOwn(local, k) && k !== 'shared.markColor' && k !== 'shared.markStyle') continue;
    if (samePref(local[k], v)) continue;
    if (k.startsWith('shared.bibleByLang.') && !(typeof v === 'string' && hasEdition(v))) continue;
    if (k === 'studio.editionOrder' && !Array.isArray(v)) continue;
    out[k] = v;
  }
  return out;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Applies synced values to the local settings (each setter clamps and checks its own values). */
export function applyPrefs(patch: PrefMap): void {
  const set = useSettings.getState();
  const byLang: Partial<Record<UiLang, string>> = {};
  for (const l of UI_LANGS) {
    const v = patch[`shared.bibleByLang.${l}`];
    if (typeof v === 'string') byLang[l] = v;
  }
  if (Object.keys(byLang).length) {
    useSettings.setState((s) => {
      const bibleByLang = { ...s.bibleByLang, ...byLang };
      return { bibleByLang, defaultVersion: bibleByLang[s.uiLang] ?? s.defaultVersion };
    });
  }
  if (typeof patch['shared.redLetters'] === 'boolean') set.setReaderOption('redLetters', patch['shared.redLetters']);
  const color = patch['shared.markColor'];
  if (typeof color === 'string' && (MARK_COLORS as readonly string[]).includes(color)) {
    try {
      localStorage.setItem(MARK_COLOR_KEY, color);
    } catch {
      /* storage unavailable */
    }
  }
  const style = patch['shared.markStyle'];
  if (style === 'fill' || style === 'underline') {
    try {
      localStorage.setItem(MARK_STYLE_KEY, style);
    } catch {
      /* storage unavailable */
    }
  }
  const step = patch['shared.fontStep'];
  if (typeof step === 'number' && Number.isInteger(step) && fontStepOf(useSettings.getState().fontSize) !== step) set.setFontSize(fontSizeOf(step));
  for (const k of READER_KEYS) {
    const v = patch[`studio.reader.${k}`];
    if (typeof v === 'boolean') set.setReaderOption(k, v);
  }
  const order = patch['studio.editionOrder'];
  if (Array.isArray(order)) set.setEditionOrder(order.filter((c): c is string => typeof c === 'string' && EDITION_RE.test(c)).slice(0, 50));
  const a = patch['studio.appearance'];
  if (isObj(a)) {
    const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x / 1000 : undefined);
    const cur = useSettings.getState();
    set.setAppearance(
      sanitizeAppearance({
        readerFont: a.readerFont ?? cur.readerFont,
        leading: num(a.leadingMilli) ?? cur.leading,
        measure: a.measure === undefined ? cur.measure : a.measure,
        paraSpacing: num(a.paraSpacingMilli) ?? cur.paraSpacing,
        letterSpacing: num(a.letterSpacingMilliEm) ?? cur.letterSpacing,
        focusFullscreen: typeof a.focusFullscreen === 'boolean' ? a.focusFullscreen : cur.focusFullscreen,
      }),
    );
  }
  const c = patch['studio.cite'];
  if (isObj(c)) {
    const cur = useCiteSettings.getState();
    const style = CITE_STYLE_IDS.find((x) => x === c.style) ?? cur.style;
    const footnoteFormat = FOOTNOTE_FORMATS.find((x) => x === c.footnoteFormat) ?? cur.footnoteFormat;
    const citeLang = CITE_LANG_SETTINGS.find((x) => x === c.citeLang) ?? cur.citeLang;
    const errataAddress = typeof c.errataAddress === 'string' ? c.errataAddress.slice(0, 500) : cur.errataAddress;
    useCiteSettings.setState({ style, footnoteFormat, citeLang, errataAddress });
  }
  const cv = patch['studio.copyverses'];
  if (isObj(cv)) {
    const cur = useCopyVersesPrefs.getState();
    useCopyVersesPrefs.setState(copyversesFrom(cv, { options: cur.options, editions: cur.editions, templates: cur.templates }));
  }
  const sp = patch['studio.speech'];
  if (isObj(sp)) {
    useSpeech.setState((s) => ({
      rate: typeof sp.rateMilli === 'number' ? clampRate(sp.rateMilli / 1000) : s.rate,
      continueChapters: typeof sp.continueChapters === 'boolean' ? sp.continueChapters : s.continueChapters,
      headings: typeof sp.headings === 'boolean' ? sp.headings : s.headings,
    }));
  }
}

/** The local settings as the bridge reads them. */
export function readSource(): PrefSource {
  const s = useSettings.getState();
  const cite = useCiteSettings.getState();
  const sp = useSpeech.getState();
  let markColor: string | null = null;
  let markStyle: string | null = null;
  try {
    markColor = localStorage.getItem(MARK_COLOR_KEY);
    markStyle = localStorage.getItem(MARK_STYLE_KEY);
  } catch {
    /* storage unavailable */
  }
  return {
    bibleByLang: s.bibleByLang,
    redLetters: s.redLetters,
    fontSize: s.fontSize,
    reader: Object.fromEntries(READER_KEYS.map((k) => [k, s[k]])) as Record<ReaderKey, boolean>,
    editionOrder: s.editionOrder,
    appearance: { readerFont: s.readerFont, leading: s.leading, measure: s.measure, paraSpacing: s.paraSpacing, letterSpacing: s.letterSpacing, focusFullscreen: s.focusFullscreen },
    markColor,
    markStyle,
    cite: { style: cite.style, citeLang: cite.citeLang, footnoteFormat: cite.footnoteFormat, errataAddress: cite.errataAddress },
    speech: { rate: sp.rate, continueChapters: sp.continueChapters, headings: sp.headings },
    copyverses: (({ options, editions, templates }) => ({ options, editions, templates }))(useCopyVersesPrefs.getState()),
  };
}

/** What the bridge talks to (the IPC in the app, fakes in tests). */
export interface PrefsPort {
  pull: () => Promise<PrefMap | null>;
  push: (values: PrefMap, onlyMissing: boolean) => Promise<unknown>;
  hasEdition: (code: string) => Promise<boolean>;
  read: () => PrefMap;
  apply: (patch: PrefMap) => void;
}

/**
 * The bridge's state machine: `pull` applies the file's values and (after linking) fills keys the
 * file lacks; `local` pushes the keys the user changed since the last pull or push.
 */
export function createPrefsBridge(port: PrefsPort) {
  // the values as last pulled or pushed: a difference to `port.read()` is a change of the user
  let last: PrefMap = port.read();
  let chain: Promise<void> = Promise.resolve();
  const queue = (f: () => Promise<void>) => (chain = chain.then(f, f).catch(() => undefined));
  // the file's value of each applied key and what this computer made of it (limited to its own
  // range, spec §7.2 rule 5): a sub-field the user did not touch is sent back as the file had it
  const origin = new Map<string, { file: unknown; here: unknown }>();
  const outgoing = (k: string, v: unknown): unknown => {
    const o = origin.get(k);
    if (!o || !isObj(v) || !isObj(o.file) || !isObj(o.here)) return v;
    const out: Record<string, unknown> = { ...v };
    for (const [f, x] of Object.entries(v)) if (f in o.file && samePref(x, o.here[f])) out[f] = o.file[f];
    return out;
  };
  /** Sends what the user changed since `last` (inside the queue, so it is never overtaken). */
  const flush = async () => {
    const now = port.read();
    const keys = changedKeys(last, now);
    last = now;
    if (keys.length) await port.push(Object.fromEntries(keys.map((k) => [k, outgoing(k, now[k])])), false);
  };
  return {
    /**
     * Applies the values this device holds for the sync set. Changes of the user not sent yet
     * (a slider still moving) go first, so the pull cannot take them back. Applying echoes nothing:
     * `last` becomes the applied state, and store subscriptions only see no difference.
     */
    pull: (fillMissing: boolean) =>
      queue(async () => {
        await flush();
        const remote = await port.pull();
        if (!remote) return;
        const codes = new Map<string, boolean>();
        for (const v of Object.entries(remote).filter(([k]) => k.startsWith('shared.bibleByLang.')).map(([, v]) => v)) {
          if (typeof v === 'string' && !codes.has(v)) codes.set(v, await port.hasEdition(v));
        }
        // changed by the user while this pull waited: kept, and sent by the next `local`
        const before = port.read();
        const busy = new Set(changedKeys(last, before));
        const patch = Object.fromEntries(Object.entries(prefsToApply(remote, before, (c) => codes.get(c) ?? false)).filter(([k]) => !busy.has(k)));
        if (Object.keys(patch).length) port.apply(patch);
        const now = port.read();
        for (const k of Object.keys(remote)) if (!busy.has(k) && Object.hasOwn(now, k)) origin.set(k, { file: remote[k], here: now[k] });
        last = Object.fromEntries(Object.keys(now).map((k) => [k, busy.has(k) ? last[k] : now[k]]));
        if (fillMissing) await port.push(Object.fromEntries(Object.entries(now).filter(([k]) => !busy.has(k))), true);
      }),
    /** The user changed settings (debounced by the caller). */
    local: () => void queue(flush),
    /** Settled after every queued pull and push (tests). */
    idle: () => chain,
  };
}

/** Starts the bridge in the main window; returns the stop function. */
export function startPrefsSync(): () => void {
  if (!inTauri() || currentLabel() !== 'main') return () => undefined;
  let editions: Promise<Set<string>> | null = null;
  const bridge = createPrefsBridge({
    pull: () => syncApi.prefs().catch(() => null),
    push: (values, onlyMissing) => syncApi.putPrefs(values, onlyMissing).catch(() => 0),
    hasEdition: async (code) => {
      editions ??= api.listVersions().then((v) => new Set(v.map((x) => x.code))).catch(() => new Set<string>());
      return (await editions).has(code);
    },
    read: () => collectPrefs(readSource()),
    apply: applyPrefs,
  });
  let timer: number | undefined;
  // settings move in small steps (sliders): one push after they rest
  const onLocal = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(bridge.local, 800);
  };
  const unsubs = [useSettings.subscribe(onLocal), useCiteSettings.subscribe(onLocal), useSpeech.subscribe(onLocal), useCopyVersesPrefs.subscribe(onLocal)];
  const onStorage = (e: StorageEvent) => {
    if (e.key === MARK_COLOR_KEY || e.key === MARK_STYLE_KEY) onLocal();
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener(MARK_COLOR_EVENT, onLocal);
  let stopShared: (() => void) | null = null;
  let alive = true;
  void listenSyncShared((s) => {
    if (s.prefs || s.linked) void bridge.pull(!!s.linked || !!s.fill);
  }).then((u) => (alive ? (stopShared = u) : u()));
  void bridge.pull(true);
  return () => {
    alive = false;
    window.clearTimeout(timer);
    unsubs.forEach((u) => u());
    window.removeEventListener('storage', onStorage);
    window.removeEventListener(MARK_COLOR_EVENT, onLocal);
    stopShared?.();
  };
}
