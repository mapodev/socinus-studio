/**
 * The quick lookup's side in a workspace window (FEATURES N44):
 *
 * - opens what the popup or the tray item left (`quick:open` → `quickApi.takePending`; also once at
 *   start, for a window created for it);
 * - sends the tray menu contents in the UI language: verse of the day, recent passages (user
 *   history), the readings due in running plans. Sent at start, when language, Bible, history or
 *   plans change, and every few minutes (the day changes); Rust ignores an unchanged model.
 */
import { inTauri, listenHere, listenUserDataChanged, quickApi, todayApi, userApi, QUICK_OPEN, type TrayEntry, type TrayModel } from '../ipc/api';
import type { QuickTarget } from '../ipc/quick';
import { translate, type UiLang } from '../app/i18n';
import { PLATFORM } from '../app/platform';
import { useLinks, useSettings } from '../app/store';
import { openPanel } from '../app/workspaceApi';
import { registerAction } from '../app/actions';
import { localDate } from '../panels/home/home';
import { PLANS, appReadingPlan, dayLabel, dayNumber, readingPassage, todayReadings } from '../panels/plans/plans';
import { customReadingPlan } from '../panels/plans/builder/generate';
import { plansApi } from '../ipc/plans';
import { passageLabel } from './resolve';
import { useWindows } from '../app/windows/workspace';
import { currentLabel, type WindowInfo } from '../ipc/windows';
import './texts';

const RECENT_MAX = 8;

// The popup is also reachable from the one box (⌘K) and the shortcuts list.
registerAction('quick-lookup', { labelKey: 'tray.lookup', keywords: 'quick lookup schnellsuche popup hotkey szybkie wyszukiwanie', run: () => quickApi.show() });
const REFRESH_MS = 5 * 60_000;

/** Opens a lookup target in this window. */
export function openTarget(target: QuickTarget): void {
  switch (target.kind) {
    case 'passage': {
      const p = readingPassage([target.from, target.to]);
      useLinks.getState().setPassage('A', p);
      openPanel('reader', {}, { reuse: true });
      break;
    }
    case 'strong':
      useLinks.getState().setWord('A', { testament: target.testament, strong: target.number });
      openPanel('wordstudy', {}, { reuse: true });
      break;
    case 'word':
      openPanel('search', { query: target.text }, { reuse: true });
      break;
    case 'plans':
      openPanel('plans', {}, { reuse: true });
      break;
  }
}

/** Recent passages from the history entries: newest first, each passage once. */
export function recentEntries(history: readonly { anchor: { type: string; canonFrom?: number; canonTo?: number } }[], lang: UiLang, max = RECENT_MAX): TrayEntry[] {
  const seen = new Set<string>();
  const out: TrayEntry[] = [];
  for (const h of history) {
    const a = h.anchor;
    if (a.type !== 'bible' || a.canonFrom == null || a.canonTo == null) continue;
    const key = `${a.canonFrom}-${a.canonTo}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ label: passageLabel(a.canonFrom, a.canonTo, lang), target: { kind: 'passage', from: a.canonFrom, to: a.canonTo } });
    if (out.length >= max) break;
  }
  return out;
}

function labels(lang: UiLang): TrayModel['labels'] {
  const tr = (k: string) => translate(lang, k);
  return {
    open: tr('tray.open'),
    lookup: tr('tray.lookup'),
    verseOfDay: tr('tray.verseOfDay'),
    recent: tr('tray.recent'),
    plans: tr('tray.plans'),
    presentation: tr('tray.presentation'),
    nextSlide: tr('tray.nextSlide'),
    prevSlide: tr('tray.prevSlide'),
    endPresentation: tr('tray.endPresentation'),
    keepRunning: tr(PLATFORM === 'macos' ? 'tray.keepRunning' : 'tray.keepRunningTray'),
    quit: tr('tray.quit'),
  };
}

let verseCache: { key: string; entry: TrayEntry | null } | null = null;

async function verseOfDay(lang: UiLang, version: string, date: string): Promise<TrayEntry | null> {
  const key = `${lang}|${version}|${date}`;
  if (verseCache?.key === key) return verseCache.entry;
  const today = await todayApi.today(date, lang, version).catch(() => null);
  const v = today?.verse;
  const entry = v ? { label: `${passageLabel(v.canonId, v.canonId, lang)} – ${v.text}`, target: { kind: 'passage' as const, from: v.canonId, to: v.canonId } } : null;
  verseCache = { key, entry };
  return entry;
}

async function planEntries(lang: UiLang): Promise<TrayEntry[]> {
  const [progress, custom, app] = await Promise.all([userApi.plans().catch(() => []), plansApi.customList().catch(() => []), plansApi.appList().catch(() => [])]);
  const plans = [...custom.map((p) => customReadingPlan(p, '')), ...app.map((p) => appReadingPlan(p, '')), ...PLANS];
  const out: TrayEntry[] = todayReadings(progress, dayNumber(new Date()), plans).map((r) => {
    const reading = r.day.readings[0];
    const label = translate(lang, 'tray.planLine', { plan: r.plan.title[lang], day: r.status.today, length: r.status.length, reading: dayLabel(r.day, lang) });
    const target: QuickTarget = reading ? { kind: 'passage', from: reading[0], to: reading[1] } : { kind: 'plans' };
    return { label: r.done ? `✓ ${label}` : label, target };
  });
  if (progress.length > 0) out.push({ label: translate(lang, 'panel.plans'), target: { kind: 'plans' } });
  return out;
}

/** The tray model for the current settings. */
export async function buildTrayModel(): Promise<TrayModel> {
  const { uiLang: lang, defaultVersion } = useSettings.getState();
  const [verse, history, plans] = await Promise.all([
    verseOfDay(lang, defaultVersion, localDate(new Date())),
    userApi.listHistory(40).catch(() => []),
    planEntries(lang),
  ]);
  return { labels: labels(lang), verse, recent: recentEntries(history, lang), plans };
}

/**
 * Whether window `self` builds the tray model: there is one tray, so one window does it (the
 * focused workspace window, else the first one listed), not every window with the same queries
 * on the user-db lane. Before the window list is known every window builds (the tray dedupes).
 */
export function buildsTray(list: readonly WindowInfo[], self: string): boolean {
  if (list.length === 0 || !list.some((w) => w.label === self)) return true;
  return (list.find((w) => w.focused) ?? list[0]!).label === self;
}

/** Starts the bridge in a workspace window; returns the stop function. */
export function startQuickBridge(): () => void {
  if (!inTauri()) return () => undefined;
  let timer: number | undefined;
  let alive = true;
  const push = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (!buildsTray(useWindows.getState().list, currentLabel())) return;
      void buildTrayModel()
        .then((m) => quickApi.trayUpdate(m))
        .catch(() => undefined);
    }, 400);
  };
  const take = () => {
    void quickApi
      .takePending()
      .then((t) => t && openTarget(t))
      .catch(() => undefined);
  };
  const stops: (() => void)[] = [];
  // A listener that arrives after the stop is removed at once (no leak on a fast unmount).
  const keep = (u: () => void) => (alive ? stops.push(u) : u());
  void listenHere(QUICK_OPEN, take).then(keep);
  void listenUserDataChanged((area) => {
    if (area === 'history' || area === 'plans' || area === 'all') push();
  }).then(keep);
  stops.push(
    useSettings.subscribe((s, prev) => {
      if (s.uiLang !== prev.uiLang || s.defaultVersion !== prev.defaultVersion) push();
    }),
  );
  const interval = window.setInterval(push, REFRESH_MS);
  take();
  push();
  return () => {
    alive = false;
    window.clearTimeout(timer);
    window.clearInterval(interval);
    for (const s of stops) s();
  };
}
