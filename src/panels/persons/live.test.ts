/** A person and a life on air (package S7): free fields of the app's history data only. */
import { describe, expect, it } from 'vitest';
import { cleanRunItem, MAX_TIMELINE_EVENTS } from '../../live/scene/model';
import { personById } from './history';
import { personEntry, personTimeline } from './live';

describe('history panel entries', () => {
  it('sends Sozzini with portrait, life dates and the summary as the role', () => {
    const e = personEntry(personById('sozzini')!, 'en');
    expect(e).toMatchObject({ kind: 'person', name: 'Faustus Socinus', dates: '1539–1604', portrait: 'sozzini' });
    expect(e.role).toMatch(/^Theologian from Siena/);
    expect(cleanRunItem(e)).toEqual(e);
  });

  it('sends a person without a shipped portrait with none (the card paints a monogram)', () => {
    expect(personEntry(personById('wiszowaty')!, 'de')).toMatchObject({ kind: 'person', portrait: null });
  });

  it("turns a life into a timeline segment: oldest first, at most 12, the focus in the middle", () => {
    const t = personTimeline(personById('sozzini')!, 'en')!;
    expect(t.kind).toBe('timeline');
    expect(t.title).toContain('Faustus Socinus');
    expect(t.events.length).toBeGreaterThanOrEqual(3);
    expect(t.events.length).toBeLessThanOrEqual(MAX_TIMELINE_EVENTS);
    expect(t.events.every((e, i) => i === 0 || e.year >= t.events[i - 1]!.year)).toBe(true);
    expect(t.focus).toBe(Math.floor((t.events.length - 1) / 2));
    expect(cleanRunItem(t)).toEqual(t);
  });
});
