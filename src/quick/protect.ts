/**
 * Copy protection of the quick-lookup popup (as in the reader: `.rd-scroll.protected` and
 * `blockCopy`). A preview of the Racovian NT cannot be selected, copied or cut, and the WebView
 * context menu (Copy, Look Up, Share …) never opens; ↩ copies through the guard
 * (`share_protected`) instead.
 */

/** Copy/cut handler of the preview: cancels the event while a protected preview is shown. */
export function previewClipboardGuard(isProtected: boolean): (e: { preventDefault: () => void }) => void {
  return (e) => {
    if (isProtected) e.preventDefault();
  };
}

/** Whether the WebView's own context menu may open here: only in the text input (paste). */
export function allowsContextMenu(target: EventTarget | null): boolean {
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
}

/** Keeps the WebView context menu closed in the popup, except in the input field. */
export function installContextMenuGuard(win: Window = window): () => void {
  const onMenu = (e: MouseEvent) => {
    if (!allowsContextMenu(e.target)) e.preventDefault();
  };
  win.addEventListener('contextmenu', onMenu);
  return () => win.removeEventListener('contextmenu', onMenu);
}
