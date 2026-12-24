/**
 * Script format of the screenshot mode (`npm run shots`, `docs/screenshots/shots.json`) and its
 * pure helpers. A script is a list of shots; each shot is a list of steps that put the app into
 * a state, then a `capture`. Steps are plain objects with one leading key (see `Step`).
 */

export interface PanelSpec {
  kind: string;
  params?: Record<string, unknown>;
  /** Index of an earlier panel of the same layout and the side to dock on (default: right of the previous). */
  ref?: number;
  dir?: 'right' | 'left' | 'below' | 'above' | 'within';
  /** Width (px) of the panel's group after the layout is built. */
  width?: number;
  height?: number;
  /** Make this panel the active one of its group (default: the last added of a group stays active). */
  active?: boolean;
}

export type Step =
  /** Appearance (`light`, `cream`, `dark`, `black`). */
  | { theme: string }
  /** Interface language (`de`, `en`, `pl`). */
  | { lang: string }
  /** Settings store values (`useSettings.setState`). */
  | { settings: Record<string, unknown> }
  /** Replaces the workspace of the main window with these panels. */
  | { layout: PanelSpec[]; maximize?: number }
  /** Passage of a link group (`group` default A). */
  | { passage: { book: number; chapter: number; verse?: number; verseTo?: number; group?: string } }
  /** Word focus of a link group. */
  | { word: { testament: 'OT' | 'NT'; strong: number; group?: string } }
  /**
   * Calls an IPC function, e.g. `userApi.addNote`, or one of `demo.ts` (`demo.openLive`); the result
   * is kept under `as` for `$name.path`.
   * With `pick`, the result is a list and the first entry whose fields contain the given values is kept.
   */
  | { call: string; args?: unknown[]; as?: string; pick?: Record<string, string | number> }
  /** Sets state of, or calls a function of, a panel store (`slides`, `rail`). */
  | { store: string; state?: Record<string, unknown>; fn?: string; args?: unknown[] }
  /** Runs an app action (`actions.ts`), e.g. `palette`. */
  | { action: string }
  /**
   * DOM click on the first element matching `click` (optionally containing `text`). `settle` = the most
   * milliseconds to wait for the page afterwards, for pages that never come to rest (reading aloud).
   */
  | { click: string; text?: string; nth?: number; settle?: number }
  /** Moves the pointer over the first matching element (hover cards, tooltips). */
  | { hover: string; text?: string; nth?: number }
  /** Types a value into an input or textarea (React-compatible input event). */
  | { input: string; value: string; nth?: number }
  /** Dispatches a key event on an element (`Enter`, `ArrowDown` …). */
  | { key: string; on: string }
  /** Scrolls an element into view (block start or center). */
  | { scroll: string; text?: string; nth?: number; block?: 'start' | 'center' }
  /** Scrolls a scroll container by pixels (`to` = scrollTop); `settle` as for `click`. */
  | { scrollTop: string; to: number; settle?: number }
  /** Waits until a selector exists (optionally containing `text`). */
  | { wait: string; text?: string; timeout?: number }
  /** Waits a fixed time (animations, debounced inputs). */
  | { sleep: number }
  /** Opens the quick-lookup popup with a query. */
  | { quick: string }
  /**
   * Snapshot of a window (`window` default `main`) into `<out>/<capture>`; `crop` = selector of the
   * element to cut out (main window only). Names starting with `_` are intermediates for `compose`; `settle`
   * as for `click`.
   */
  | { capture: string; window?: string; crop?: string; settle?: number }
  /**
   * Runs steps inside the Live Studio window (open it with `demo.openLive` first): the steps that act
   * on a page alone, and `call` for the functions of `live.ts` (`stage.show`).
   */
  | { live: Step[] }
  /** Logs the visible text of all elements matching `text`, each cut at `max` (audit aid). */
  | { text: string; max?: number }
  /** Dispatches a DOM event (`contextmenu`, `dblclick`, `mousedown`, `keydown` with `k` …) on an element (audit aid). */
  | { fire: string; type: string; has?: string; nth?: number; k?: string; soft?: boolean }
  /** Fails the shot unless an element matching `expect` (optionally containing `has`) appears. */
  | { expect: string; has?: string; timeout?: number };

export interface Shot {
  name: string;
  steps: Step[];
}

/** Several captures placed side by side on a plain background (done by `scripts/shots.mjs`). */
export interface Compose {
  name: string;
  from: string[];
  /** Size of each capture in percent (default 50). */
  scale?: number;
}

export interface Script {
  /** Steps run once before the shots (demo notes, highlights, verse lists …). */
  setup?: Step[];
  /** `scripts/shots.mjs` puts a demo sync file with two other devices into `~/Dropbox` of the throw-away home. */
  demoSync?: boolean;
  /**
   * `scripts/shots.mjs` puts generated audiobooks and a sync file with listening time into the
   * throw-away home and hands their paths over as `$audiobooks.folder` and `$audiobooks.listening`.
   */
  demoAudiobooks?: boolean;
  /** Values for `$name.path` from the start (set by `scripts/shots.mjs`). */
  vars?: Record<string, unknown>;
  /** Window chrome to draw (`?platform=`, `src/app/platform.ts`), e.g. `windows` for Store images; default: this Mac's. */
  platform?: 'macos' | 'windows' | 'linux';
  /** Window size in points (`scripts/shots.mjs` hands it to Rust); default 1440 × 900. */
  window?: [number, number];
  /** Exact size in pixels of every image before it is reduced (`scripts/shots.mjs`, e.g. `1920x1080`). */
  resize?: string;
  shots: Shot[];
  compose?: Compose[];
}

/** Checks the overall shape; steps are checked when they run. */
export function parseScript(raw: unknown): Script {
  if (!raw || typeof raw !== 'object') throw new Error('script: not an object');
  const s = raw as Partial<Script>;
  if (!Array.isArray(s.shots)) throw new Error('script: shots missing');
  for (const shot of s.shots) {
    if (!shot || typeof shot.name !== 'string' || !Array.isArray(shot.steps)) throw new Error('script: every shot needs name and steps');
  }
  const platform = s.platform === 'macos' || s.platform === 'windows' || s.platform === 'linux' ? { platform: s.platform } : {};
  const vars = s.vars && typeof s.vars === 'object' ? { vars: s.vars } : {};
  return { setup: Array.isArray(s.setup) ? s.setup : [], shots: s.shots, ...vars, ...platform, ...(Array.isArray(s.compose) ? { compose: s.compose } : {}) };
}

/** Which shots to run: `only` = comma-separated names (without `.png`), empty = all. */
export function selectShots(shots: Shot[], only: string | null | undefined): Shot[] {
  const wanted = (only ?? '').split(',').map((s) => s.trim().replace(/\.png$/, '')).filter(Boolean);
  if (wanted.length === 0) return shots;
  return shots.filter((s) => wanted.includes(s.name.replace(/\.png$/, '')));
}

const VAR = /^\$([A-Za-z_]\w*)((?:\.\w+)*)$/;

/** Replaces strings `$name.path` by values kept from earlier `call` steps (deeply). */
export function resolveVars(value: unknown, vars: Record<string, unknown>): unknown {
  if (typeof value === 'string') {
    const m = VAR.exec(value);
    if (!m) return value;
    let v: unknown = vars[m[1]!];
    for (const key of m[2]!.split('.').filter(Boolean)) {
      v = v != null && typeof v === 'object' ? (v as Record<string, unknown>)[key] : undefined;
    }
    if (v === undefined) throw new Error(`script: ${value} is undefined`);
    return v;
  }
  if (Array.isArray(value)) return value.map((v) => resolveVars(v, vars));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveVars(v, vars)]));
  }
  return value;
}

/** The first entry of `list` whose fields contain all values of `pick` (case-insensitive). */
export function pickEntry(list: unknown, pick: Record<string, string | number>): unknown {
  if (!Array.isArray(list)) throw new Error('script: pick needs a list');
  const found = list.find(
    (item: unknown) =>
      item != null &&
      typeof item === 'object' &&
      Object.entries(pick).every(([k, v]) => String((item as Record<string, unknown>)[k] ?? '').toLowerCase().includes(String(v).toLowerCase())),
  );
  if (found === undefined) throw new Error(`script: no entry with ${JSON.stringify(pick)}`);
  return found;
}

/** The key that names a step's kind (its first key). */
export function stepKind(step: Step): string {
  return Object.keys(step)[0] ?? '';
}
