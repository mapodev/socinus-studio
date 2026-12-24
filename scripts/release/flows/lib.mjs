/**
 * Shared machinery of the feature flows (release tests, stage `ui`; runner:
 * scripts/release/ui-flows.mjs, contract: docs/RELEASE.md "Release tests").
 *
 * One `App` per run: it starts the debug binary with a throw-away home folder and the QA hook
 * (`SOZZINI_QA_DIR`, src-tauri/src/qahook.rs), evaluates scripts in the window `main` and reads
 * their answers. Flow steps receive a `ctx` (see `Ctx`) with these helpers; inside page scripts
 * (`ctx.page(body)`) the helpers of `PAGE_HELPERS` are in scope.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { tolerantScale } from '../perf.mjs';

/** Identifier of debug builds (`run_identifier` in src-tauri/src/lib.rs): its own data folders. */
export const DEBUG_IDENTIFIER = process.env.SOZZINI_QA_IDENTIFIER ?? 'de.mapodev.socinusstudio.dev';
if (DEBUG_IDENTIFIER === 'de.mapodev.socinusstudio') throw new Error('SOZZINI_QA_IDENTIFIER names the installed app: the flows would run on real user data');
/** Public CI logs (GitHub Actions) get check names only: a detail may quote a protected work. */
export const QUIET = process.env.GITHUB_ACTIONS === 'true';

/**
 * Factor of every wait limit in the window (`waitFor`, and `evaluate` around it): the load-tolerant
 * one of the normal test runs, so a slow runner has the time to answer.
 */
export const WAIT_SCALE = Number(tolerantScale());

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Functions every page script can use (`ctx.page`). `qa()` loads the test bridge
 * (src/app/qa/bridge.ts) on first use.
 */
export const PAGE_HELPERS = `
    const invoke = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args ?? {});
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const qa = async () => {
      if (!window.__sozziniQa) window.dispatchEvent(new Event('sozzini-qa'));
      for (let i = 0; i < 200 && !window.__sozziniQa; i++) await sleep(50);
      if (!window.__sozziniQa) throw new Error('the test bridge did not load (src/app/qa/bridge.ts: only in debug builds made with SOZZINI_QA_BUILD=1)');
      return window.__sozziniQa;
    };
    /** Polls fn (or a selector) until it returns something truthy, at most timeout × WAIT_SCALE. */
    const waitFor = async (what, timeout = 10000, label) => {
      const fn = typeof what === 'string' ? () => document.querySelector(what) : what;
      const t0 = performance.now();
      for (;;) {
        let v;
        try { v = await fn(); } catch { v = null; }
        if (v) return v;
        if (performance.now() - t0 > timeout * ${WAIT_SCALE}) throw new Error('timed out waiting for ' + (label || (typeof what === 'string' ? what : 'a condition')));
        await sleep(100);
      }
    };
    /** Waits until nothing is busy and the DOM has been quiet for quietMs. */
    const settle = async (maxMs = 10000, quietMs = 500) => {
      let last = performance.now();
      const obs = new MutationObserver(() => { last = performance.now(); });
      obs.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
      const t0 = performance.now();
      try {
        while (performance.now() - t0 < maxMs) {
          await sleep(100);
          if (document.querySelector('[aria-busy="true"], .panel-loading')) { last = performance.now(); continue; }
          if (performance.now() - last >= quietMs) return true;
        }
        return false;
      } finally { obs.disconnect(); }
    };
    const setValue = (el, value) => {
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const click = (el) => {
      if (!el) throw new Error('nothing to click');
      for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
        const Ev = type.startsWith('pointer') && typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;
        el.dispatchEvent(new Ev(type, { bubbles: true, cancelable: true, button: 0, view: window }));
      }
      el.click();
    };
    /**
     * Enters a field as a click into it does: focus(), and where the web view sends no focus
     * events (a window without focus — WebView2 and WebKit then only move document.activeElement)
     * the focusin and focus a real focus change would send.
     */
    const enter = (el) => {
      if (!el) throw new Error('nothing to enter');
      let sent = false;
      const seen = () => { sent = true; };
      el.addEventListener('focusin', seen);
      el.focus();
      el.removeEventListener('focusin', seen);
      if (!sent) {
        el.dispatchEvent(new FocusEvent('focusin', { bubbles: true, relatedTarget: null }));
        el.dispatchEvent(new FocusEvent('focus', { relatedTarget: null }));
      }
      return el;
    };
    /** Leaves a field as a click elsewhere does: the counterpart of \`enter\` (focusout, blur). */
    const leave = (el) => {
      if (!el) return;
      let sent = false;
      const seen = () => { sent = true; };
      el.addEventListener('focusout', seen);
      el.blur();
      el.removeEventListener('focusout', seen);
      if (sent) return;
      el.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
      el.dispatchEvent(new FocusEvent('blur', { relatedTarget: null }));
    };
    /**
     * Runs an app action as the menu does. The app drops a repeat of the same action within 250 ms
     * (src/app/actions.ts runAction: a native menu accelerator and the keydown both fire), so a
     * second Undo right after the first waits that out instead of being swallowed.
     */
    const runAction = async (id) => {
      const q = await qa();
      const last = (window.__qaLastAction ??= {})[id] ?? -1e9;
      const wait = 300 - (performance.now() - last);
      if (wait > 0) await sleep(wait);
      window.__qaLastAction[id] = performance.now();
      q.run(id);
    };
    /** Edit › Undo of the app timeline (no text field keeps the focus). */
    const appUndo = async () => { document.activeElement?.blur?.(); await runAction('edit-undo'); };
    const mac = navigator.platform.startsWith('Mac');
    /** keydown (+ keyup) on el; mod = the platform's command key (⌘ on macOS, Ctrl elsewhere). */
    const key = (el, k, opts = {}) => {
      const init = { key: k, code: opts.code ?? (k.length === 1 ? 'Key' + k.toUpperCase() : k), bubbles: true, cancelable: true,
        metaKey: !!opts.meta || (!!opts.mod && mac), ctrlKey: !!opts.ctrl || (!!opts.mod && !mac), shiftKey: !!opts.shift, altKey: !!opts.alt };
      const target = el || document.activeElement || document.body;
      const ev = new KeyboardEvent('keydown', init);
      target.dispatchEvent(ev);
      target.dispatchEvent(new KeyboardEvent('keyup', init));
      return ev.defaultPrevented;
    };
    /**
     * Waits until the open data package (source words, cross references) is attached: after a
     * first start the app checks it in the background and reads empty stand-ins until then.
     */
    const openDataReady = (timeout = 120000) => waitFor(async () => (await invoke('content_status')).openData === 'available', timeout, 'open data package checked');
    /** Closes every panel and opens one reader at John 3 (the layout each area starts from). */
    const resetLayout = async (passage = { book: 43, chapter: 3 }) => {
      const q = await qa();
      // Texts of buttons and labels are matched in English: the flows start from the English UI.
      if (q.settings().uiLang !== 'en') { q.run('lang-en'); await waitFor(() => document.documentElement.lang === 'en', 5000, 'English UI'); }
      q.closeAll();
      await sleep(150);
      q.setPassage('A', passage);
      const id = q.open('reader', {});
      await settle();
      return id;
    };
    /** Text of the reader's verse spans (verse numbers and note markers left out). */
    const verseText = (el) => { const c = el.cloneNode(true); c.querySelectorAll('.rd-vnum, sup, .rd-note, button').forEach((n) => n.remove()); return (c.textContent || '').replace(/\\s+/g, ' ').trim(); };
    const byText = (selector, text, root = document) => [...root.querySelectorAll(selector)].find((e) => (e.textContent || '').trim().includes(text)) || null;
    const visible = (el) => !!el && el.getClientRects().length > 0;
    /**
     * Visible buttons, fields and lists without a style of the app: they still have the web view's
     * own border (outset, inset) or its button colour. Tag, class and the class of the parent only.
     */
    const unstyledControls = () => {
      const probe = document.body.appendChild(document.createElement('button'));
      // The web view's own style, not the base style the app gives every button.
      probe.style.cssText = 'all: revert';
      const system = getComputedStyle(probe).backgroundColor;
      probe.remove();
      const name = (e) => e.tagName.toLowerCase() + (typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\\s+/).join('.') : '');
      const out = new Set();
      for (const e of document.querySelectorAll('button, select, textarea, input:not([type]), input[type="text"], input[type="search"], input[type="number"], input[type="password"], input[type="submit"]')) {
        if (!visible(e)) continue;
        const c = getComputedStyle(e);
        const border = ['outset', 'inset'].includes(c.borderTopStyle) && parseFloat(c.borderTopWidth) > 0;
        if (border || (e.tagName === 'BUTTON' && c.backgroundColor === system)) out.add(name(e.parentElement) + ' > ' + name(e));
      }
      return [...out];
    };
    /** A/B/C chips of panel headers whose letter is not in the middle: a panel's button style reached them. */
    const crookedChips = () => {
      const out = [];
      for (const e of [...document.querySelectorAll('.link-chip')].filter(visible)) {
        const c = document.createRange();
        c.selectNodeContents(e);
        const r = e.getBoundingClientRect();
        const k = c.getBoundingClientRect();
        const off = [(k.left + k.right - r.left - r.right) / 2, (k.top + k.bottom - r.top - r.bottom) / 2];
        if (off.some((d) => Math.abs(d) > 1.5)) out.push(e.textContent.trim() + ' ' + off.map((d) => d.toFixed(1)).join('/'));
      }
      return out;
    };
    /**
     * Faults of a toolbar's layout in German, Polish and English, with the box at its own width and
     * narrowed: controls lying over each other, out of the bar, or with content larger than
     * themselves. Controls are named by tag and class only. Ends in English at the own width.
     */
    const toolbarFaults = async (bar, box, widths = [900, 700, 540, 420]) => {
      const q = await qa();
      const faults = [];
      const own = box.style.cssText;
      const id = (e) => e.tagName.toLowerCase() + '.' + String(e.className).split(' ').join('.');
      try {
        for (const lang of ['de', 'pl', 'en']) {
          q.run('lang-' + lang);
          await waitFor(() => document.documentElement.lang === lang, 5000, lang + ' UI');
          for (const w of [0, ...widths]) {
            box.style.cssText = w ? own + ';flex:none;width:' + w + 'px' : own;
            await sleep(120);
            const at = lang + (w ? ' ' + w : ' own') + ': ';
            const outer = bar.getBoundingClientRect();
            const all = [...bar.querySelectorAll('button, select, [class$="-label"]')].filter(visible).filter((e) => !e.parentElement.closest('button'));
            const rects = all.map((e) => e.getBoundingClientRect());
            all.forEach((e, i) => {
              const r = rects[i];
              if (r.left < outer.left - 1 || r.right > outer.right + 1 || r.top < outer.top - 1 || r.bottom > outer.bottom + 1) faults.push(at + id(e) + ' leaves the bar');
              if (e.tagName === 'BUTTON') {
                const c = document.createRange();
                c.selectNodeContents(e);
                const k = c.getBoundingClientRect();
                if (k.left < r.left - 1 || k.right > r.right + 1 || k.top < r.top - 1 || k.bottom > r.bottom + 1) faults.push(at + id(e) + ' is smaller than its content');
              }
              for (let j = i + 1; j < all.length; j++) {
                const o = rects[j];
                if (Math.min(r.right, o.right) - Math.max(r.left, o.left) > 1 && Math.min(r.bottom, o.bottom) - Math.max(r.top, o.top) > 1) faults.push(at + id(e) + ' over ' + id(all[j]));
              }
            });
          }
        }
      } finally {
        box.style.cssText = own;
        q.run('lang-en');
        await waitFor(() => document.documentElement.lang === 'en', 5000, 'English UI');
      }
      return faults;
    };
    /** Deletes an audiobook over IPC (the app asks with a native dialog the hook cannot answer) and lets the panel follow. */
    const deleteBook = async (id) => { await invoke('audiobook_delete', { id }); await sleep(700); };
    /** Every entry of the app log after a revision, page by page (the app gives at most 500 at once), and the revision reached. */
    const logPages = async (after) => {
      const entries = [];
      for (;;) {
        const p = await invoke('log_entries', { after, limit: 500 });
        entries.push(...p.entries);
        after = p.rev;
        if (!p.more) return { entries, rev: after };
      }
    };
    /** Where the app log stands now, for logErrors. */
    const logSeq = async () => (await logPages(0)).rev;
    /** Errors of the app log since logSeq: window errors (ui:*), failed IPC calls, panics. */
    const logErrors = async (after) => {
      const p = await logPages(after);
      // The page of a book deleted by deleteBook asks for it once more and goes back to the shelf.
      const gone = (e) => e.target === 'ui:ipc' && /^audiobook_get\\b.*not.?found/i.test(String(e.message));
      return p.entries.filter((e) => !gone(e)).filter((e) => e.target === 'panic' || (e.target.startsWith('ui') && (e.level === 'error' || e.target === 'ui:ipc'))).map((e) => e.level + ' ' + e.target + ': ' + String(e.message).split('\\n')[0].slice(0, 160));
    };
`;

/**
 * What an app-log error of `logErrors` ("<level> <target>: <message>") is, without its message
 * (which may quote user or protected text): level and target, for a failed IPC call the command
 * (`warn ui:ipc user_get_document`), for a window error the error type (`error ui:onerror
 * TypeError`). `null` for anything else.
 */
export function errorSignature(line) {
  const m = /^(error|warn|info) ((?:ui[:\w-]*)|panic): ?(.*)$/.exec(line);
  if (!m) return null;
  const [, level, target, message] = m;
  const word = (target === 'ui:ipc' ? /^([a-z][\w:|-]*)/ : /^([A-Z]\w*(?:Error|Exception))\b/).exec(message)?.[1];
  return word ? `${level} ${target} ${word}` : `${level} ${target}`;
}

/**
 * Why a check failed, for the public CI log (`ui-flows:     why: …` under its ✗ line): facts
 * that hold no app text — booleans, numbers, null, and single words such as an error name
 * (`NotAllowedError`), a tag name or which code path was taken. Anything else (a string with a
 * space, punctuation or more than 32 characters, an object) is withheld as `?`; arrays keep their
 * first 8 facts. Keys are identifiers. `null` when there are no facts.
 */
export function publicFacts(facts) {
  if (!facts || typeof facts !== 'object' || Array.isArray(facts)) return null;
  const one = (v) => {
    if (v === null || v === undefined) return 'null';
    if (typeof v === 'boolean') return String(v);
    if (typeof v === 'number') return Number.isFinite(v) ? String(Math.round(v * 100) / 100) : 'NaN';
    if (typeof v === 'string' && /^[A-Za-z][\w.:#-]{0,31}$/.test(v)) return v;
    return '?';
  };
  const parts = [];
  for (const [k, v] of Object.entries(facts)) {
    if (!/^[A-Za-z]\w{0,23}$/.test(k)) continue;
    parts.push(`${k}=${Array.isArray(v) ? `[${v.slice(0, 8).map(one).join(',')}]` : one(v)}`);
  }
  return parts.length ? parts.join(' ') : null;
}

/** A flow's own label (of a `waitFor`) as one word for `publicFacts`: "Link to… button" → `Link-to-button`. */
function labelWord(label) {
  const w = String(label).normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32).replace(/-+$/, '');
  return /^[A-Za-z]/.test(w) ? w : w ? `w-${w}`.slice(0, 32) : '?';
}

/**
 * Why a step threw, for the public CI log (ctx.check `why`): the kind of failure and, for a wait
 * that timed out, its label — written in the flow, never app text. A page error keeps only its
 * type (`TypeError`), never its message.
 */
export function thrownFacts(error) {
  const message = String(error?.message ?? error ?? '');
  const wait = /^timed out waiting for (.+)$/s.exec(message);
  if (wait) return { threw: 'timeout', waitingFor: labelWord(wait[1]) };
  if (message === 'nothing to click') return { threw: 'nothingToClick' };
  if (message.startsWith('no answer from the window within')) return { threw: 'pageTimeout' };
  if (message === 'the app is not running') return { threw: 'appGone' };
  const name = error?.pageError ?? error?.name;
  return { threw: typeof name === 'string' && /^[A-Za-z]\w{0,31}$/.test(name) ? name : 'Error' };
}

/** Where a debug build keeps its data and logs under the given home folder. */
export function appDirs(home) {
  if (process.platform === 'darwin') {
    return { data: join(home, 'Library', 'Application Support', DEBUG_IDENTIFIER), logs: join(home, 'Library', 'Logs', DEBUG_IDENTIFIER), extra: [] };
  }
  if (process.platform === 'win32') {
    // Windows resolves known folders, not HOME: the debug build's own folders of this user.
    const roaming = process.env.APPDATA ?? join(process.env.USERPROFILE ?? '', 'AppData', 'Roaming');
    const local = process.env.LOCALAPPDATA ?? join(process.env.USERPROFILE ?? '', 'AppData', 'Local');
    return { data: join(roaming, DEBUG_IDENTIFIER), logs: join(local, DEBUG_IDENTIFIER, 'logs'), extra: [join(local, DEBUG_IDENTIFIER)] };
  }
  return { data: join(home, '.local', 'share', DEBUG_IDENTIFIER), logs: join(home, '.local', 'share', DEBUG_IDENTIFIER, 'logs'), extra: [] };
}

/** The physical path of `p` (macOS: /var → /private/var) where it exists. */
function physical(p) {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

/** Whether `p` is `dir` or inside it. */
function within(p, dir) {
  const r = relative(dir, p);
  return r === '' || (!r.startsWith('..') && !isAbsolute(r));
}

/**
 * Whether `home` may serve as the app's throw-away home: neither the user's home (nor a folder
 * above it) nor anything inside the user's Library, where WebKit storage, keychains and
 * preferences of the user live.
 */
export function throwawayHome(home, userHome = homedir()) {
  const h = physical(home);
  const u = physical(userHome);
  return !within(u, h) && !within(h, join(u, 'Library'));
}

/** The throw-away keychain of a home folder (macOS), its default keychain during a run. */
export function keychainPath(home) {
  return join(home, 'Library', 'Keychains', 'ui-flows.keychain-db');
}

/** `security` (macOS) with the given environment. */
function security(args, env) {
  const r = spawnSync('/usr/bin/security', args, { env, encoding: 'utf8', timeout: 30_000 });
  return { ok: r.status === 0, out: `${r.stdout ?? ''}`.trim(), err: `${r.stderr ?? ''}${r.error ? r.error.message : ''}`.trim() };
}

/** The default keychain and search list of the user (macOS), as the user's own processes see them. */
function userKeychains() {
  const env = { ...process.env, HOME: homedir() };
  delete env.CFFIXED_USER_HOME;
  return `${security(['default-keychain', '-d', 'user'], env).out}|${security(['list-keychains', '-d', 'user'], env).out}`;
}

export class App {
  constructor({ bin, content, home, qa }) {
    // Never the user's home or Library: the app writes WebKit storage, keychain items and preferences there.
    if (!throwawayHome(home)) throw new Error(`ui-flows: ${home} is not a throw-away folder (the user's home or Library)`);
    Object.assign(this, { bin, content, home, qa });
    /** The run's own keychain (macOS, `isolate`). */
    this.keychain = null;
    this.proc = null;
    this.out = '';
    /** Output of every start (stdout/stderr: Rust panics print `panicked` there). */
    this.allOut = '';
    this.seq = 0;
    this.dirs = appDirs(home);
    this.aside = [];
  }

  /**
   * Makes this run's home the app's only one. macOS and Linux: the throw-away `home` (HOME, see
   * `env`). On macOS HOME alone is not enough: Foundation resolves the folders of WebKit storage
   * (~/Library/WebKit/<binary>: local storage, IndexedDB), caches and preferences through
   * NSHomeDirectory(), which ignores HOME and follows CFFIXED_USER_HOME; without it every debug run
   * shared the user's WebKit storage, and a run that ended without a reader open made every later
   * run fail its first start. The keychain follows HOME: a fresh home has none, so the run gets an
   * empty keychain of its own as the default (no password, never locks, so nothing asks), deleted
   * by `restore()`; the user's keychain list is checked to stay as it was. Windows has no
   * throw-away home for the app: folders of an earlier debug run are moved aside for this run and
   * put back by `restore()` (on CI runners there are none).
   */
  isolate() {
    if (process.platform === 'darwin') return this.isolateMac();
    if (process.platform !== 'win32') return;
    const stamp = Date.now();
    for (const d of [this.dirs.data, ...this.dirs.extra]) {
      if (!existsSync(d)) continue;
      const to = `${d}.ui-flows-aside-${stamp}`;
      renameSync(d, to);
      this.aside.push([d, to]);
      console.log(`ui-flows: moved ${d} aside for this run`);
    }
  }

  isolateMac() {
    const env = this.env();
    const before = userKeychains();
    const kc = keychainPath(this.home);
    ensureDir(dirname(kc));
    ensureDir(join(this.home, 'Library', 'Preferences'));
    // create-keychain also puts it on the (throw-away) search list; no settings = no timeout, no lock on sleep.
    for (const args of [['create-keychain', '-p', '', kc], ['set-keychain-settings', kc], ['default-keychain', '-d', 'user', '-s', kc]]) {
      const r = security(args, env);
      if (!r.ok) {
        console.log(`ui-flows: no keychain of its own (security ${args[0]}: ${r.err}); the app finds none in this run`);
        break;
      }
      if (args[0] === 'create-keychain') this.keychain = kc;
    }
    if (userKeychains() !== before) throw new Error("ui-flows: the user's keychain list changed while the run's keychain was made");
    const own = security(['default-keychain', '-d', 'user'], env).out.includes(kc);
    console.log(`ui-flows: throw-away home ${this.home} (WebKit storage, preferences${own ? ', keychain' : ''})`);
  }

  /**
   * Cleans up after `isolate`: macOS deletes the run's keychain; Windows puts the folders of the
   * earlier run back (WebView2 may hold files for a few seconds).
   */
  async restore() {
    if (process.platform === 'darwin' && this.keychain) {
      const r = security(['delete-keychain', this.keychain], this.env());
      if (!r.ok) console.log(`ui-flows: could not delete the run's keychain ${this.keychain}: ${r.err}`);
      this.keychain = null;
    }
    if (process.platform !== 'win32') return;
    for (const d of [this.dirs.data, ...this.dirs.extra]) {
      for (let i = 0; existsSync(d) && i < 20; i++) {
        try {
          rmSync(d, { recursive: true, force: true });
        } catch {
          await sleep(1000);
        }
      }
      if (existsSync(d)) console.log(`ui-flows: could not remove ${d} of this run`);
    }
    for (const [d, to] of this.aside) {
      try {
        if (!existsSync(d)) renameSync(to, d);
        else console.log(`ui-flows: ${d} is in use; the earlier one stays at ${to}`);
      } catch (e) {
        console.log(`ui-flows: could not restore ${d} from ${to}: ${e.message}`);
      }
    }
    this.aside = [];
  }

  env() {
    const env = { ...process.env, HOME: this.home, SOZZINI_QA_DIR: this.qa, SOZZINI_BUDGET: '1', SOZZINI_CONTENT_DIR: this.content };
    // macOS: WebKit storage, caches and preferences follow NSHomeDirectory(), not HOME (`isolate`).
    if (process.platform === 'darwin') env.CFFIXED_USER_HOME = this.home;
    else delete env.CFFIXED_USER_HOME;
    // Never the user's browser or Downloads folder: shop links are only logged, the audiobook
    // watch watches the throw-away home's Downloads (plan 1.0.0 AB5, flows/audiobookshop.mjs).
    env.SOZZINI_NO_BROWSER = '1';
    env.SOZZINI_WATCH_DIR = join(this.home, 'Downloads');
    // Linux resolves the data folders through XDG_* first (GitHub's runners set some of them).
    for (const k of ['XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME', 'SOZZINI_DATA_DIR', 'SOZZINI_SHOTS']) delete env[k];
    if (process.platform === 'linux') env.WEBKIT_DISABLE_COMPOSITING_MODE = '1';
    return env;
  }

  /** Starts the app; true once the reader shows a chapter (startup mark `chapter-ready`). */
  async start() {
    this.out = '';
    this.proc = spawn(this.bin, [], { env: this.env(), stdio: ['ignore', 'pipe', 'pipe'] });
    const take = (b) => {
      this.out += b;
      this.allOut += b;
    };
    this.proc.stdout.on('data', take);
    this.proc.stderr.on('data', take);
    for (let t = 0; t < 240 && !this.out.includes('STARTUP|chapter-ready|'); t++) {
      if (this.proc.exitCode !== null) break;
      await sleep(500);
    }
    return this.out.includes('STARTUP|chapter-ready|');
  }

  running() {
    return this.proc && this.proc.exitCode === null && this.proc.signalCode === null;
  }

  /**
   * Quits the app. macOS: SIGTERM (as the flows of 0.4.0 did). Windows and Linux: the app's own
   * Quit command (`app_quit`, saves the workspace), SIGTERM / kill when it does not exit.
   */
  async quit() {
    if (!this.running()) return;
    const done = new Promise((r) => this.proc.once('exit', r));
    if (process.platform !== 'darwin') {
      try {
        await this.evaluate(`setTimeout(() => invoke('app_quit'), 50); return true;`, 5000);
      } catch {
        /* window gone already */
      }
      await Promise.race([done, sleep(15000)]);
    }
    if (this.running()) {
      this.proc.kill('SIGTERM');
      await Promise.race([done, sleep(15000)]);
    }
    if (this.running()) this.proc.kill('SIGKILL');
  }

  /** Evaluates an async function body in the window `main` and returns its JSON result (within `timeoutMs` × `WAIT_SCALE`). */
  async evaluate(body, timeoutMs = 30000) {
    const id = ++this.seq;
    const js = `(async () => {
    const emit = (p) => window.__TAURI_INTERNALS__.invoke('plugin:event|emit', { event: 'qa-result', payload: p });
    ${PAGE_HELPERS}
    try { emit({ id: ${id}, ok: true, value: await (async () => { ${body} })() }); }
    catch (e) { emit({ id: ${id}, ok: false, error: String(e && e.message || e), name: e && typeof e.name === 'string' ? e.name : null }); }
  })();`;
    writeFileSync(join(this.qa, 'eval.js'), js);
    const results = join(this.qa, 'result.txt');
    for (let t = 0; t < (timeoutMs * WAIT_SCALE) / 250; t++) {
      await sleep(250);
      if (!existsSync(results)) continue;
      for (const line of readFileSync(results, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        let r;
        try {
          r = JSON.parse(line);
          if (typeof r === 'string') r = JSON.parse(r);
        } catch {
          continue;
        }
        if (r.id === id) {
          // The type of a page error (TypeError, …) for thrownFacts; its message may quote the app.
          if (!r.ok) throw Object.assign(new Error(r.error), { pageError: r.name ?? null });
          return r.value;
        }
      }
      if (!this.running()) throw new Error('the app is not running');
    }
    throw new Error(`no answer from the window within ${timeoutMs * WAIT_SCALE} ms (is this a debug build with the QA hook?)`);
  }

  /** Folders that may hold the app's data: under the throw-away home every app folder (as 0.4.0). */
  dataRoots() {
    if (process.platform === 'win32') return [this.dirs.data];
    const roots = [];
    for (const base of [join(this.home, 'Library', 'Application Support'), join(this.home, '.local', 'share')]) {
      if (!existsSync(base)) continue;
      for (const d of readdirSync(base)) roots.push(join(base, d));
    }
    return roots;
  }

  /** Text of the session files the app wrote. */
  sessionFiles() {
    const texts = [];
    for (const d of this.dataRoots()) {
      for (const f of ['sessions.json', 'windows.json']) {
        const p = join(d, f);
        if (existsSync(p)) texts.push(readFileSync(p, 'utf8'));
      }
    }
    return texts;
  }

  /** Text of every log file the app wrote. */
  appLog() {
    const files = [];
    const walk = (d) => {
      if (!existsSync(d)) return;
      for (const e of readdirSync(d, { withFileTypes: true })) {
        if (e.isDirectory()) walk(join(d, e.name));
        else if (e.name.endsWith('.log')) files.push(join(d, e.name));
      }
    };
    if (process.platform === 'win32') walk(this.dirs.logs);
    else {
      walk(join(this.home, 'Library', 'Logs'));
      walk(join(this.home, '.local', 'share'));
    }
    return files.map((f) => readFileSync(f, 'utf8')).join('\n');
  }
}

/** Makes a folder (and parents). */
export function ensureDir(d) {
  mkdirSync(d, { recursive: true });
  return d;
}

/**
 * A minimal MCP client over stdio (JSON-RPC, one line per message) for flows that drive the app's
 * MCP server (`<binary> --mcp`, src-tauri/src/mcp/) next to the running window.
 */
export class McpClient {
  constructor(bin, env) {
    this.proc = spawn(bin, ['--mcp'], { env, stdio: ['pipe', 'pipe', 'ignore'] });
    this.buf = '';
    this.waiting = new Map();
    this.next = 1;
    this.proc.stdout.on('data', (b) => {
      this.buf += b.toString('utf8');
      let i;
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i).trim();
        this.buf = this.buf.slice(i + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          this.waiting.get(msg.id)?.(msg);
          this.waiting.delete(msg.id);
        } catch {
          /* not JSON-RPC */
        }
      }
    });
  }

  request(method, params, timeoutMs = 60000) {
    const id = ++this.next;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        resolve({ error: { message: `no answer within ${timeoutMs} ms` } });
      }, timeoutMs);
      this.waiting.set(id, (m) => {
        clearTimeout(timer);
        resolve(m);
      });
      this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) })}\n`);
    });
  }

  async init() {
    const r = await this.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'ui-flows', version: '1' } });
    this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    return r;
  }

  /** { isError, text, json } of a tool call; isError null for a protocol failure. */
  async tool(name, args) {
    const r = await this.request('tools/call', { name, arguments: args });
    if (r.error) return { isError: null, text: JSON.stringify(r.error), json: null };
    const text = r.result?.content?.[0]?.text ?? '';
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* plain text */
    }
    return { isError: r.result?.isError === true, text, json };
  }

  close() {
    try {
      this.proc.stdin.end();
    } catch {
      /* gone */
    }
    setTimeout(() => this.proc.kill(), 3000).unref();
  }
}
