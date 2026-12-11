import { describe, expect, it } from 'vitest';
import { commentaryRange, commentaryTarget, dayOfYear, formatSize, linkRefs, opensWithTitle, parseStrongLabel, spansText } from './rich';
import { moduleErrorCode, parseRich, versionLabel, versionOption } from '../../ipc/modules';

describe('linkRefs', () => {
  it('links a German reference inside running text', () => {
    const parts = linkRefs('So lehrt es Joh 3,16 ganz deutlich.', 'de');
    const ref = parts.find((p) => p.ref);
    expect(ref?.text).toBe('Joh 3,16');
    expect(ref?.ref).toEqual([43_003_016, 43_003_016]);
    expect(parts.map((p) => p.text).join('')).toBe('So lehrt es Joh 3,16 ganz deutlich.');
  });

  it('links English ranges and keeps plain text without digits untouched', () => {
    const parts = linkRefs('See Romans 8:28-30 for this.', 'en');
    expect(parts.find((p) => p.ref)?.ref).toEqual([45_008_028, 45_008_030]);
    expect(linkRefs('No references here.', 'en')).toEqual([{ text: 'No references here.' }]);
  });

  it('does not link bare numbers', () => {
    expect(linkRefs('In 1580 he wrote 3 letters.', 'en').some((p) => p.ref)).toBe(false);
  });

  it('links Polish forms with the multilingual interpreter', () => {
    const text = 'Zob. J 3,16, Jana 1,1-3 oraz 1 Kor 13,4. Rozdział 3, strona 12,5 – bez linku.';
    const refs = linkRefs(text, 'pl').filter((p) => p.ref);
    expect(refs.map((p) => [p.text, p.ref])).toEqual([
      ['J 3,16', [43_003_016, 43_003_016]],
      ['Jana 1,1-3', [43_001_001, 43_001_003]],
      ['1 Kor 13,4', [46_013_004, 46_013_004]],
    ]);
    expect(linkRefs(text, 'pl').map((p) => p.text).join('')).toBe(text);
  });
});

describe('parseStrongLabel', () => {
  it('reads Hebrew and Greek labels with leading zeros and suffix letters', () => {
    expect(parseStrongLabel('H0430')).toEqual({ testament: 'OT', number: 430 });
    expect(parseStrongLabel('g3056')).toEqual({ testament: 'NT', number: 3056 });
    expect(parseStrongLabel('H1234a')).toEqual({ testament: 'OT', number: 1234 });
  });

  it('rejects other strings', () => {
    expect(parseStrongLabel('X12')).toBeNull();
    expect(parseStrongLabel('G0')).toBeNull();
    expect(parseStrongLabel('G123456')).toBeNull();
  });
});

describe('dayOfYear', () => {
  it('counts from 1 and handles leap years', () => {
    expect(dayOfYear(new Date(2026, 0, 1))).toBe(1);
    expect(dayOfYear(new Date(2026, 11, 31))).toBe(365);
    expect(dayOfYear(new Date(2028, 2, 1))).toBe(61);
    expect(dayOfYear(new Date(2028, 11, 31))).toBe(366);
  });
});

describe('formatSize', () => {
  it('uses the decimal comma for German and units by size', () => {
    expect(formatSize(512, 'en')).toBe('512 B');
    expect(formatSize(1_572_864, 'de')).toBe('1,5 MB');
    expect(formatSize(1_572_864, 'en')).toBe('1.5 MB');
  });
});

describe('commentary ranges', () => {
  it('labels book, chapter and verse entries', () => {
    expect(commentaryRange(43_000_000, 43_999_999, 'de', 'zum ganzen Buch')).toBe('Joh – zum ganzen Buch');
    expect(commentaryRange(43_003_000, 43_003_999, 'de', '')).toBe('Joh 3');
    expect(commentaryRange(43_003_016, 43_003_016, 'de', '')).toContain('3,16');
  });

  it('opens the first verse of book and chapter entries', () => {
    expect(commentaryTarget(43_000_000, 43_999_999)).toEqual([43_001_001, 43_001_001]);
    expect(commentaryTarget(43_003_000, 43_003_999)).toEqual([43_003_001, 43_003_001]);
    expect(commentaryTarget(43_003_016, 43_003_018)).toEqual([43_003_016, 43_003_018]);
  });
});

describe('module IPC helpers', () => {
  it('parses rich bodies defensively', () => {
    const blocks = parseRich('[{"k":"p","s":[{"t":"God ","b":true},{"t":"loved","g":"G25"}]}]');
    expect(blocks).toHaveLength(1);
    expect(spansText(blocks[0]?.s ?? [])).toBe('God loved');
    expect(parseRich('not json')).toEqual([]);
    expect(parseRich('{"k":"p"}')).toEqual([]);
  });

  it('detects a body that already opens with its title', () => {
    const body = parseRich('[{"k":"h1","s":[{"t":"1. Was  Glaube ist"}]},{"k":"p","s":[{"t":"Text"}]}]');
    expect(opensWithTitle(body, '1. Was Glaube ist')).toBe(true);
    expect(opensWithTitle(body, 'Anderer Titel')).toBe(false);
    expect(opensWithTitle(parseRich('[{"k":"p","s":[{"t":"1. Was Glaube ist"}]}]'), '1. Was Glaube ist')).toBe(false);
    expect(opensWithTitle([], 'x')).toBe(false);
    // A note mark in the heading, linked or not, is no part of the title.
    expect(opensWithTitle(parseRich('[{"k":"h2","s":[{"t":"Einleitung"},{"t":"1","sup":true}]}]'), 'Einleitung')).toBe(true);
    expect(opensWithTitle(parseRich('[{"k":"h2","s":[{"t":"Einleitung"},{"t":"12","sup":true,"a":"#fn12"}]}]'), 'Einleitung')).toBe(true);
    expect(opensWithTitle(parseRich('[{"k":"h2","s":[{"t":"E = mc"},{"t":"2","sup":true}]}]'), 'E = mc2')).toBe(true);
  });

  it('extracts module error codes', () => {
    expect(moduleErrorCode('[module:too-large] 5 GiB')).toBe('too-large');
    expect(moduleErrorCode(new Error('[module:drm] encrypted'))).toBe('drm');
    expect(moduleErrorCode('database locked')).toBeNull();
  });

  it('labels imported Bibles by their short name and marks them', () => {
    expect(versionLabel({ code: 'KJV', module: false, short: '' })).toBe('KJV');
    expect(versionLabel({ code: 'U_0123456789', module: true, short: 'NA28' })).toBe('NA28');
    expect(versionLabel({ code: 'U_0123456789', module: true, short: '' })).toBe('U_0123456789');
    expect(versionOption({ code: 'U_0123456789', module: true, short: 'NA28' }, 'Modul')).toBe('NA28 · Modul');
    expect(versionOption({ code: 'LUT1912', module: false, short: '' }, 'Modul')).toBe('LUT1912');
  });
});
