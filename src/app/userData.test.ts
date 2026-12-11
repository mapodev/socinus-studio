import { describe, expect, it } from 'vitest';
import { parseGuardError } from '../ipc/api';
import { anchorLabel, anchorPassage, errorText, passageAnchor } from './userData';

describe('anchors', () => {
  it('turns a passage into a Bible anchor and back', () => {
    const a = passageAnchor({ book: 43, chapter: 3, verse: 16, verseTo: 18 }, 'LUT1912');
    expect(a).toEqual({ type: 'bible', version: 'LUT1912', canonFrom: 43_003_016, canonTo: 43_003_018 });
    if (a.type !== 'bible') throw new Error('bible');
    expect(anchorPassage(a)).toEqual({ book: 43, chapter: 3, verse: 16, verseTo: 18 });
  });

  it('uses verse 0 … 999 for a whole chapter', () => {
    const a = passageAnchor({ book: 45, chapter: 8 });
    expect(a).toMatchObject({ canonFrom: 45_008_000, canonTo: 45_008_999 });
    expect(anchorLabel(a, 'de')).toBe('Röm 8');
    // Deuterocanonical books (67–86) get a label instead of a RangeError.
    expect(anchorLabel({ type: 'bible', canonFrom: 71_003_005, canonTo: 71_003_005 }, 'de')).toBe('Sir 3,5');
    expect(anchorLabel({ type: 'bible', version: 'M_LXX', canonFrom: 71_003_005, canonTo: 71_003_009 }, 'en')).toBe('Sir 3:5-9 M_LXX');
    if (a.type !== 'bible') throw new Error('bible');
    expect(anchorPassage(a)).toEqual({ book: 45, chapter: 8, verse: undefined, verseTo: undefined });
    // Deuterocanonical books (67–86) open too (highlights overview, Sirach).
    expect(anchorPassage({ type: 'bible', canonFrom: 71_003_005, canonTo: 71_003_009 })).toEqual({ book: 71, chapter: 3, verse: 5, verseTo: 9 });
  });

  it('labels anchors per language', () => {
    expect(anchorLabel({ type: 'bible', canonFrom: 43_003_016, canonTo: 43_003_016 }, 'en')).toBe('John 3:16');
    expect(anchorLabel({ type: 'bible', canonFrom: 43_003_016, canonTo: 43_003_016 }, 'de')).toBe('Joh 3,16');
    // Polish UI: Polish short forms, not the German ones (F11).
    expect(anchorLabel({ type: 'bible', canonFrom: 43_003_016, canonTo: 43_003_018 }, 'pl')).toBe('J 3,16-18');
    expect(anchorLabel({ type: 'bible', version: 'PLBG', canonFrom: 58_001_005, canonTo: 58_001_005 }, 'pl')).toBe('Hbr 1,5 PLBG');
    expect(anchorLabel({ type: 'work', workSlug: 'katechismus', lang: 'de', blockId: 4, charStart: 0, charEnd: 9 }, 'de')).toBe('katechismus (de)');
  });
});

describe('guard errors', () => {
  const t = (key: string, vars?: Record<string, string | number>) => `${key}:${vars?.n ?? ''}`;

  it('parses the pause markers of the Rust guard', () => {
    expect(parseGuardError('[read-pause:3] Reading pause …')).toEqual({ kind: 'readPause', minutes: 3 });
    expect(parseGuardError('[export-pause:12] Export pause …')).toEqual({ kind: 'exportPause', minutes: 12 });
    expect(parseGuardError('[guard-blocked] Protected content is locked')).toEqual({ kind: 'blocked' });
    expect(parseGuardError('[guard-unsaved] Protected content is paused')).toEqual({ kind: 'unsaved' });
    expect(parseGuardError('other')).toBeNull();
  });

  it('localizes pauses and passes other errors through', () => {
    expect(errorText('[read-pause:2] …', t)).toBe('guard.readPause:2');
    expect(errorText('[guard-unsaved] …', t)).toBe('guard.unsaved:');
    expect(errorText('not found', t)).toBe('not found');
  });

  it('localizes an expired save ticket', () => {
    expect(errorText('[save-ticket] choose the file again', t)).toBe('userdata.saveTicket:');
    expect(errorText(new Error('[save-ticket] choose the file again'), t)).toBe('userdata.saveTicket:');
  });
});
