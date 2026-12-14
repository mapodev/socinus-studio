// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { allowsContextMenu, installContextMenuGuard, previewClipboardGuard } from './protect';

// happy-dom gives import.meta.url an http scheme; the tests run from the repository root.
const file = (name: string) => readFileSync(join(process.cwd(), 'src/quick', name), 'utf8');

describe('quick popup copy protection (protected previews)', () => {
  it('cancels copy and cut only for protected previews', () => {
    let cancelled = 0;
    const e = { preventDefault: () => void cancelled++ };
    previewClipboardGuard(true)(e);
    expect(cancelled).toBe(1);
    previewClipboardGuard(false)(e);
    expect(cancelled).toBe(1);
  });

  it('keeps the WebView context menu closed outside the input', () => {
    const off = installContextMenuGuard(window);
    const preview = document.createElement('p');
    const input = document.createElement('input');
    document.body.append(preview, input);
    const onPreview = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    preview.dispatchEvent(onPreview);
    expect(onPreview.defaultPrevented).toBe(true);
    const onInput = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    input.dispatchEvent(onInput);
    expect(onInput.defaultPrevented).toBe(false);
    expect(allowsContextMenu(null)).toBe(false);
    off();
    const after = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    preview.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
  });

  it('makes protected previews unselectable in CSS', () => {
    const css = file('quick.css');
    expect(css).toMatch(/\.qk-preview\.protected, \.qk-preview\.protected \* \{ user-select: none; -webkit-user-select: none; \}/);
  });

  it('wires the guard into the popup', () => {
    const popup = file('QuickPopup.tsx');
    expect(popup).toContain("className={`qk-preview${preview?.protected ? ' protected' : ''}`}");
    expect(popup).toContain('onCopy={previewClipboardGuard(!!preview?.protected)}');
    expect(popup).toContain('onCut={previewClipboardGuard(!!preview?.protected)}');
    const main = file('main.tsx');
    expect(main).toMatch(/^installContextMenuGuard\(\);$/m);
  });
});
