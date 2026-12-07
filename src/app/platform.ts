/** Desktop platform of the running webview, read from its user agent (no OS plugin needed). */
export type Platform = 'macos' | 'windows' | 'linux';

/** WKWebView reports "Macintosh", WebView2 "Windows NT", WebKitGTK "X11; Linux" (anything else: Linux). */
export function detectPlatform(userAgent: string): Platform {
  if (/Macintosh|Mac OS X/.test(userAgent)) return 'macos';
  if (/Windows/.test(userAgent)) return 'windows';
  return 'linux';
}

export const PLATFORM: Platform = detectPlatform(typeof navigator === 'undefined' ? '' : navigator.userAgent);
