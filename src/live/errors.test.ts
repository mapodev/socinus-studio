import { describe, expect, it } from 'vitest';
import { translate } from '../app/i18n';
import { liveErrorKey, liveErrorText } from './errors';

describe('live error texts', () => {
  it('maps every LiveError category of the Rust side', () => {
    expect(liveErrorKey('[live] connection: a.rtmps.youtube.com:443: refused')).toEqual({ key: 'live.err.connection', detail: 'a.rtmps.youtube.com:443: refused' });
    expect(liveErrorKey('[live] server refused: NetStream.Publish.BadName')?.key).toBe('live.err.refused');
    expect(liveErrorKey('[live] timeout waiting for publish')?.key).toBe('live.err.timeout');
    expect(liveErrorKey('[live] server closed the connection')).toEqual({ key: 'live.err.closed', detail: '' });
    expect(liveErrorKey('[live] TLS: invalid peer certificate')?.key).toBe('live.err.tls');
    expect(liveErrorKey('[live] keychain: locked')?.key).toBe('live.err.keychain');
    expect(liveErrorKey('[live] command only in the Live Studio window')?.key).toBe('live.err.window');
    expect(liveErrorKey('[live] settings: server URL: query not allowed')).toEqual({ key: 'live.err.serverUrl', detail: 'query not allowed' });
    expect(liveErrorKey('[live] settings: already live')?.key).toBe('live.err.alreadyLive');
    expect(liveErrorKey('[live] settings: start cancelled')?.key).toBe('live.err.cancelled');
    expect(liveErrorKey('[live] settings: at most 16 destinations')?.key).toBe('live.err.settings');
    expect(liveErrorKey('[live] broken pipe')).toEqual({ key: 'live.err.other', detail: 'broken pipe' });
    expect(liveErrorKey('no live error')).toBeNull();
  });

  it('explains in the UI language and keeps the detail', () => {
    const de = liveErrorText(new Error('[live] server refused: NetStream.Publish.BadName'), (k, v) => translate('de', k, v));
    expect(de).toBe('Der Streaming-Server hat die Sendung abgelehnt (Streamschlüssel prüfen). (NetStream.Publish.BadName)');
    expect(de).not.toContain('[live]');
    expect(liveErrorText('[live] server closed the connection', (k, v) => translate('pl', k, v))).toBe('Serwer transmisji zakończył połączenie.');
  });
});
