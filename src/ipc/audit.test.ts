import { describe, expect, it } from 'vitest';
import { filterHits, hitSeverity, isManuscript, type AuditHit } from './audit';

const hit = (severities: ('info' | 'warning' | 'error')[]): AuditHit => ({
  part: 'body',
  page: 1,
  line: 1,
  found: 'Joh. 3. 16',
  context: 'Joh. 3. 16',
  at: 0,
  len: 10,
  book: 43,
  ranges: [[43_003_016, 43_003_016]],
  label: 'Johannes 3,16',
  corrected: 'Joh. 3,16',
  flags: severities.map((severity) => ({ kind: 'format', severity, message: '' })),
});

describe('reference auditor helpers', () => {
  it('takes the highest severity of a hit', () => {
    expect(hitSeverity(hit([]))).toBeNull();
    expect(hitSeverity(hit(['info', 'warning']))).toBe('warning');
    expect(hitSeverity(hit(['warning', 'error', 'info']))).toBe('error');
  });

  it('filters hits by severity', () => {
    const hits = [hit([]), hit(['info']), hit(['warning']), hit(['error', 'info'])];
    expect(filterHits(hits, 'all')).toHaveLength(4);
    expect(filterHits(hits, 'flagged')).toHaveLength(3);
    expect(filterHits(hits, 'error')).toEqual([hits[3]]);
    expect(filterHits(hits, 'info')).toEqual([hits[1]]);
  });

  it('recognises manuscript files', () => {
    expect(isManuscript('/a/Übersetzung.DOCX')).toBe(true);
    expect(isManuscript('C:\\b\\main.tex')).toBe(true);
    expect(isManuscript('/a/x.pdf')).toBe(true);
    expect(isManuscript('/a/x.epub')).toBe(false);
    expect(isManuscript('/a/README')).toBe(false);
  });
});
