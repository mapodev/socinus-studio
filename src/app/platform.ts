/** Desktop platform of the running webview, read from its user agent (no OS plugin needed). */
export type Platform = 'macos' | 'windows' | 'linux';

/** WKWebView reports "Macintosh", WebView2 "Windows NT", WebKitGTK "X11; Linux" (anything else: Linux). */
export function detectPlatform(userAgent: string): Platform {
  if (/Macintosh|Mac OS X/.test(userAgent)) return 'macos';
  if (/Windows/.test(userAgent)) return 'windows';
  return 'linux';
}

/**
 * `?platform=windows|linux|macos` in the page address overrides the detection, so the Windows/Linux
 * chrome (in-app menu bar, window controls, Ctrl shortcuts) can be checked in any browser.
 */
export function platformOverride(search: string): Platform | null {
  const p = new URLSearchParams(search).get('platform');
  return p === 'macos' || p === 'windows' || p === 'linux' ? p : null;
}

export const PLATFORM: Platform =
  (typeof location === 'undefined' ? null : platformOverride(location.search)) ?? detectPlatform(typeof navigator === 'undefined' ? '' : navigator.userAgent);
