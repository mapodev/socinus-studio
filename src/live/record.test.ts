import { describe, expect, it } from 'vitest';
import { formatElapsed, formatRemaining, formatSize, recordedFormats, recordErrorText, withRecordChoice } from './record';
import { canvasFormat, checkShow, type LiveShow } from './scene/model';

const t = (key: string, vars?: Record<string, string | number>) => `${key}${vars ? ` ${JSON.stringify(vars)}` : ''}`;

function show(active: string[], recording?: LiveShow['recording']): LiveShow {
  const formats = [canvasFormat('landscape', { w: 1920, h: 1080 }, { fps: 30, kbps: 6000 }, active.includes('landscape')), canvasFormat('portrait', { w: 1080, h: 1920 }, { fps: 30, kbps: 6000 }, active.includes('portrait'))];
  return { schema: 1, formats, sources: [], scenes: [{ id: 'scene-1', name: '', items: [] }], programSceneId: 'scene-1', ...(recording ? { recording } : {}) };
}

describe('recording formats', () => {
  it('records the primary format unless both are chosen', () => {
    expect(recordedFormats(show(['landscape', 'portrait']))).toEqual(['landscape']);
    expect(recordedFormats(show(['portrait']))).toEqual(['portrait']);
    expect(recordedFormats(show(['landscape', 'portrait'], { formats: 'both' }))).toEqual(['landscape', 'portrait']);
    expect(recordedFormats(show(['portrait'], { formats: 'both' }))).toEqual(['portrait']);
  });

  it('keeps the choice in the show, and checkShow keeps only it', () => {
    const s = withRecordChoice(show(['landscape']), 'both');
    expect(s.recording).toEqual({ formats: 'both' });
    expect(withRecordChoice(s, 'both')).toBe(s);
    const checked = checkShow({ ...s, recording: { formats: 'both', folder: '/somewhere' } });
    expect(checked.ok && checked.show.recording).toEqual({ formats: 'both' });
    const unknown = checkShow({ ...s, recording: { formats: 'all' } });
    expect(unknown.ok && unknown.show.recording).toEqual({ formats: 'primary' });
    const none = checkShow(show(['landscape']));
    expect(none.ok && 'recording' in none.show).toBe(false);
  });
});

describe('recording figures', () => {
  it('formats sizes, times and the time left', () => {
    expect(formatSize(1536 * 1024 ** 2, 'en')).toBe('1.5 GB');
    expect(formatSize(340 * 1024 ** 2, 'de')).toBe('340 MB');
    expect(formatSize(2.25 * 1024 ** 4, 'de')).toBe('2,3 TB');
    expect(formatElapsed(5_400)).toBe('0:05');
    expect(formatElapsed(3_723_000)).toBe('1:02:03');
    expect(formatRemaining(30, t)).toBe('live.record.lessThanMinute');
    expect(formatRemaining(45 * 60 + 59, t)).toBe('live.record.minutes {"m":45}');
    expect(formatRemaining(3 * 3600 + 20 * 60, t)).toBe('live.record.hoursMinutes {"h":3,"m":20}');
  });

  it('explains a refused start with the free space', () => {
    expect(recordErrorText(new Error('[live] record: low disk space: 1073741824'), t, 'en')).toBe('live.record.err.lowDisk {"free":"1 GB"}');
    expect(recordErrorText('[live] record: folder: denied', t, 'en')).toBe('live.record.err.other {"message":"folder: denied"}');
    expect(recordErrorText('[live] settings: already live', t, 'en')).toBe('live.err.alreadyLive');
  });
});
