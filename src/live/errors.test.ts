import { describe, expect, it } from 'vitest';
import { translate } from '../app/i18n';
import { liveErrorKey, liveErrorText, mediaErrorText } from './errors';
import { mediaError } from './sources/video';

describe('live error texts', () => {
  it('maps every LiveError category of the Rust side', () => {
    expect(liveErrorKey('[live] connection: a.rtmps.youtube.com:443: refused')).toEqual({ key: 'live.err.connection', detail: 'a.rtmps.youtube.com:443: refused' });
    expect(liveErrorKey('[live] server refused: NetStream.Publish.BadName')?.key).toBe('live.err.refused');
    expect(liveErrorKey('[live] timeout waiting for publish')?.key).toBe('live.err.timeout');
    expect(liveErrorKey('[live] server closed the connection')).toEqual({ key: 'live.err.closed', detail: '' });
    expect(liveErrorKey('[live] TLS: invalid peer certificate')?.key).toBe('live.err.tls');
    expect(liveErrorKey('[live] keychain: locked')?.key).toBe('live.err.keychain');
    // A refused or cancelled keychain dialog (another build wrote the key) is not "no key" (QA 2026-12-19).
    expect(liveErrorKey('[live] keychain: access refused: YouTube')).toEqual({ key: 'live.err.keychainRefused', detail: 'YouTube' });
    // QA 2026-12-19: a damaged last show said only "an error occurred while live streaming".
    expect(liveErrorKey('[live] show: damaged file: expected `:` at line 1 column 3003')).toEqual({ key: 'live.err.showDamaged', detail: 'expected `:` at line 1 column 3003' });
    expect(liveErrorKey('[live] command only in the Live Studio window')?.key).toBe('live.err.window');
    expect(liveErrorKey('[live] settings: server URL: query not allowed')).toEqual({ key: 'live.err.serverUrl', detail: 'query not allowed' });
    expect(liveErrorKey('[live] settings: already live')?.key).toBe('live.err.alreadyLive');
    expect(liveErrorKey('[live] settings: start cancelled')?.key).toBe('live.err.cancelled');
    expect(liveErrorKey('[live] settings: at most 16 destinations')?.key).toBe('live.err.settings');
    expect(liveErrorKey('[live] broken pipe')).toEqual({ key: 'live.err.other', detail: 'broken pipe' });
    expect(liveErrorKey('no live error')).toBeNull();
  });

  it('maps the codes of the window engine', () => {
    expect(liveErrorKey('[live] video encoder: GPU process lost')).toEqual({ key: 'live.err.videoEncoder', detail: 'GPU process lost' });
    expect(liveErrorKey('[live] audio encoder: closed')?.key).toBe('live.err.audioEncoder');
    expect(liveErrorKey('[live] video unsupported: avc1.640028 1920×1080')?.key).toBe('live.err.videoUnsupported');
    expect(liveErrorKey('[live] audio unsupported: mp4a.40.2 44100 Hz')?.key).toBe('live.err.audioUnsupported');
    expect(liveErrorKey('[live] microphone rate: 44100 Hz, stream 48000 Hz')?.key).toBe('live.err.micRate');
    expect(liveErrorKey('[live] microphone: the microphone was disconnected')?.key).toBe('live.err.micEnded');
    expect(liveErrorKey('[live] compositor: GL context lost')?.key).toBe('live.err.compositor');
    expect(liveErrorKey('[live] engine timeout: stop')?.key).toBe('live.err.engineTimeout');
    expect(liveErrorKey('[live] push: not live')?.key).toBe('live.err.push');
    // A video that cannot play its file says why in words, never "media error 4" (QA 2026-12-19).
    expect(liveErrorText(mediaError(4, 'x'), (k, v) => translate('de', k, v))).toBe('Dieses Format oder dieser Codec wird hier nicht abgespielt (am sichersten: MP4 mit H.264).');
    expect(liveErrorText(mediaError(3), (k, v) => translate('en', k, v))).toBe('The file is damaged and cannot be played.');
    expect(liveErrorText(mediaError(2), (k, v) => translate('pl', k, v))).toBe('Nie udało się odczytać pliku.');
    expect(liveErrorText(mediaError(undefined), (k, v) => translate('en', k, v))).not.toMatch(/media error|\(/);
    const pl = liveErrorText('[live] video encoder: GPU process lost', (k, v) => translate('pl', k, v));
    expect(pl).toBe('Koder wideo przestał działać. (GPU process lost)');
  });

  it('explains denied, missing and busy devices with the English text only as detail', () => {
    const de = (k: string, v?: Record<string, string | number>) => translate('de', k, v);
    const denied = mediaErrorText(new DOMException('The request is not allowed by the user agent', 'NotAllowedError'), 'camera', de);
    expect(denied).toContain('Kein Zugriff auf die Kamera');
    expect(denied).toContain('Datenschutz & Sicherheit › Kamera');
    expect(denied).toContain('(The request is not allowed by the user agent)');
    expect(mediaErrorText({ name: 'NotFoundError', message: '' }, 'microphone', de)).toBe('Das Mikrofon wurde nicht gefunden.');
    expect(mediaErrorText({ name: 'NotReadableError', message: 'Could not start video source' }, 'camera', (k, v) => translate('en', k, v))).toBe(
      'The camera is in use by another app. (Could not start video source)',
    );
    expect(mediaErrorText({ name: 'AbortError', message: '' }, 'screen', (k, v) => translate('pl', k, v))).toBe('Nagrywanie ekranu zostało przerwane.');
    expect(mediaErrorText(new DOMException('x', 'NotAllowedError'), 'screen', (k, v) => translate('en', k, v))).toContain('Screen & System Audio Recording');
    // Not a media error: the usual live/error texts.
    expect(mediaErrorText(new Error('[live] server closed the connection'), 'camera', de)).toBe('Der Streaming-Server hat die Verbindung beendet.');
  });

  it('explains in the UI language and keeps the detail', () => {
    const de = liveErrorText(new Error('[live] server refused: NetStream.Publish.BadName'), (k, v) => translate('de', k, v));
    expect(de).toBe('Der Streaming-Server hat die Sendung abgelehnt (Streamschlüssel prüfen). (NetStream.Publish.BadName)');
    expect(de).not.toContain('[live]');
    expect(liveErrorText('[live] server closed the connection', (k, v) => translate('pl', k, v))).toBe('Serwer transmisji zakończył połączenie.');
  });

  it('a key still in use is retried, not refused: no advice to check the key (QA2 Live #3)', () => {
    const answer = '[live] key in use: NetStream.Publish.BadName: Already publishing';
    expect(liveErrorKey(answer)).toEqual({ key: 'live.err.keyInUse', detail: 'NetStream.Publish.BadName: Already publishing' });
    for (const lang of ['de', 'en', 'pl'] as const) {
      const text = liveErrorText(answer, (k, v) => translate(lang, k, v));
      expect(text).not.toBe(liveErrorText('[live] server refused: x', (k, v) => translate(lang, k, v)));
      expect(text).not.toContain('live.err');
    }
    expect(liveErrorText(answer, (k, v) => translate('en', k, v))).toMatch(/^The stream key is still in use .*trying again/);
    expect(liveErrorText(answer, (k, v) => translate('en', k, v))).not.toContain('check the stream key');
  });
});
