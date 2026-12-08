import { describe, expect, it } from 'vitest';
import { detectPlatform, platformOverride } from './platform';

describe('platformOverride', () => {
  it('reads ?platform= from the page address', () => {
    expect(platformOverride('?platform=windows')).toBe('windows');
    expect(platformOverride('?a=1&platform=linux')).toBe('linux');
    expect(platformOverride('?platform=macos')).toBe('macos');
  });
  it('ignores missing or unknown values', () => {
    expect(platformOverride('')).toBeNull();
    expect(platformOverride('?platform=amiga')).toBeNull();
  });
});

describe('detectPlatform', () => {
  it('recognises WKWebView on macOS', () => {
    expect(detectPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)')).toBe('macos');
  });
  it('recognises WebView2 on Windows', () => {
    expect(detectPlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0')).toBe('windows');
  });
  it('recognises WebKitGTK on Linux', () => {
    expect(detectPlatform('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15')).toBe('linux');
  });
  it('falls back to Linux for unknown agents', () => {
    expect(detectPlatform('')).toBe('linux');
  });
});
