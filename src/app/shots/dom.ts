/**
 * Page helpers of the screenshot mode, shared by the main window (`runner.ts`) and the Live Studio
 * window (`live.ts`): waiting until a page has settled, finding elements, and the steps that act on
 * the page alone.
 */
import type { Step } from './script';

export const sleep = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));

/** IPC calls still running (the page has not settled while any is open). */
let pending = 0;
/** Names of the IPC calls still running (logged when a page does not settle). */
export const running = new Map<string, number>();
const begin = (cmd: string) => running.set(cmd, (running.get(cmd) ?? 0) + 1);
const end = (cmd: string) => {
  const n = (running.get(cmd) ?? 1) - 1;
  if (n > 0) running.set(cmd, n);
  else running.delete(cmd);
};

/** Counts running IPC calls; false if the Tauri bridge cannot be wrapped (then DOM quiet only). */
export function trackInvokes(): boolean {
  const internals = (window as unknown as { __TAURI_INTERNALS__?: { invoke: (...a: unknown[]) => Promise<unknown> } }).__TAURI_INTERNALS__;
  if (!internals) return false;
  const original = internals.invoke.bind(internals);
  const wrapped = (...args: unknown[]) => {
    const cmd = String(args[0]);
    pending += 1;
    begin(cmd);
    return original(...args).finally(() => {
      pending -= 1;
      end(cmd);
    });
  };
  try {
    Object.defineProperty(internals, 'invoke', { value: wrapped, configurable: true, writable: true });
    if (internals.invoke === wrapped) return true;
  } catch {
    /* frozen bridge: count its requests instead */
  }
  // The bridge posts every call as a request to the IPC protocol (`ipc://` / `http://ipc.localhost`).
  const fetchOriginal = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!/^(ipc:|http:\/\/ipc\.localhost)/.test(url)) return fetchOriginal(input, init);
    const cmd = url.replace(/^(ipc:\/\/localhost|http:\/\/ipc\.localhost)\//, '');
    pending += 1;
    begin(cmd);
    return fetchOriginal(input, init).finally(() => {
      pending -= 1;
      end(cmd);
    });
  };
  return false;
}

/** One frame, or 100 ms if frames do not come (a covered window). */
export const frame = () => Promise.race([new Promise<void>((r) => requestAnimationFrame(() => r())), sleep(100)]);

/** Waits until no IPC call runs, nothing is busy and the DOM has been quiet for `quietMs`. */
export async function settle(maxMs = 15000, quietMs = 700): Promise<boolean> {
  await Promise.race([document.fonts.ready, sleep(3000)]);
  const start = performance.now();
  let last = performance.now();
  const observer = new MutationObserver(() => {
    last = performance.now();
  });
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  try {
    while (performance.now() - start < maxMs) {
      await sleep(100);
      if (pending > 0 || document.querySelector('[aria-busy="true"], .panel-loading')) {
        last = performance.now();
        continue;
      }
      if (performance.now() - last >= quietMs) return true;
    }
    return false;
  } finally {
    observer.disconnect();
    await frame();
    await frame();
  }
}

export function find(selector: string, text?: string, nth = 0): HTMLElement {
  const all = [...document.querySelectorAll<HTMLElement>(selector)].filter((el) => !text || (el.textContent ?? '').includes(text));
  const el = all[nth];
  if (!el) throw new Error(`no element ${selector}${text ? ` with "${text}"` : ''}`);
  return el;
}

export async function waitFor(selector: string, text?: string, timeout = 15000): Promise<HTMLElement> {
  const start = performance.now();
  for (;;) {
    try {
      return find(selector, text);
    } catch (e) {
      if (performance.now() - start > timeout) throw e;
      await sleep(100);
    }
  }
}

export function setValue(el: HTMLElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

/**
 * Runs a step that only touches this page (clicks, input, waiting, scrolling …); false for any other
 * step. `log` prints the `text` audit step.
 */
export async function runDomStep(step: Step, log: (message: string) => Promise<unknown> | void): Promise<boolean> {
  if ('click' in step) find(step.click, step.text, step.nth).click();
  else if ('hover' in step) find(step.hover, step.text, step.nth).dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
  else if ('input' in step) setValue(find(step.input, undefined, step.nth), step.value);
  else if ('key' in step) find(step.on).dispatchEvent(new KeyboardEvent('keydown', { key: step.key, bubbles: true, cancelable: true }));
  else if ('scroll' in step) find(step.scroll, step.text, step.nth).scrollIntoView({ block: step.block ?? 'start' });
  else if ('scrollTop' in step) find(step.scrollTop).scrollTop = step.to;
  else if ('wait' in step) await waitFor(step.wait, step.text, step.timeout);
  else if ('sleep' in step) await sleep(step.sleep);
  else if ('text' in step) {
    const els = [...document.querySelectorAll<HTMLElement>(step.text)];
    const text = els.map((el) => el.innerText.replace(/\n{2,}/g, '\n').slice(0, step.max ?? 1500)).join('\n---\n');
    await log(`text ${step.text} (${els.length}): ${text}`);
  } else if ('fire' in step) {
    if (step.soft && !document.querySelector(step.fire)) return true;
    const el = find(step.fire, step.has, step.nth);
    const r = el.getBoundingClientRect();
    const init = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: step.type === 'contextmenu' ? 2 : 0 };
    el.dispatchEvent(step.type.startsWith('key') ? new KeyboardEvent(step.type, { bubbles: true, cancelable: true, key: step.k ?? '' }) : new MouseEvent(step.type, init));
  } else if ('expect' in step) await waitFor(step.expect, step.has, step.timeout ?? 4000);
  else return false;
  return true;
}
