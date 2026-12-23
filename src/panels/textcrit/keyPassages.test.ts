import { describe, expect, it } from 'vitest';
import { CURATED_VARIANTS } from './variants';
import { KEY_PASSAGES, editionLabel, keyPassageFor, keyPassageStats, keyPassagesInChapter, numberedSources, printRows, raisedParts } from './keyPassages';

describe('key passages of the witness view', () => {
  it('has the 29 passages, unique, in canon order, with titles in all UI languages', () => {
    expect(KEY_PASSAGES).toHaveLength(29);
    expect(new Set(KEY_PASSAGES.map((p) => p.osis)).size).toBe(29);
    const froms = KEY_PASSAGES.map((p) => p.from);
    expect(froms).toEqual([...froms].sort((a, b) => a - b));
    expect(new Set(froms).size).toBe(froms.length);
    for (const p of KEY_PASSAGES) {
      expect(p.to).toBeGreaterThanOrEqual(p.from);
      for (const l of ['de', 'en', 'pl'] as const) expect(p.title[l].length).toBeGreaterThan(5);
    }
  });

  it('raises what the sources write after a caret, and leaves no caret in a siglum', () => {
    const shown = (s: string) => raisedParts(s).map((p) => (p.raised ? `<${p.text}>` : p.text)).join('');
    expect(shown('06 (D^p)')).toBe('06 (D<p>)');
    expect(shown('it^b*,e,ff2 syr^s,c; Ambrose')).toBe('it<b*,e,ff2> syr<s,c>; Ambrose');
    expect(shown('Χριστοῦ (syr^pal), υἱοῦ')).toBe('Χριστοῦ (syr<pal>), υἱοῦ');
    expect(shown('01 (א)')).toBe('01 (א)');
    const lines = KEY_PASSAGES.flatMap((p) => [p.notes ?? '', ...p.readings.flatMap((r) => [r.witnesses_cited ?? '', ...r.witnesses_early.map((w) => w.siglum)])]);
    expect(lines.filter((l) => shown(l).includes('^'))).toEqual([]);
  });

  it('covers the six curated variants with their trilingual notes', () => {
    for (const v of CURATED_VARIANTS) expect(keyPassageFor(v.from), v.id).toBeDefined();
  });

  it('finds passages by verse and by chapter', () => {
    expect(keyPassageFor(62005008)?.osis).toBe('1John.5.7-1John.5.8');
    expect(keyPassageFor(62005009)).toBeUndefined();
    expect(keyPassagesInChapter(62, 5).map((p) => p.osis)).toEqual(['1John.5.7-1John.5.8', '1John.5.20']);
    expect(keyPassagesInChapter(43, 2)).toEqual([]);
  });

  it('every claim cites a source the passage lists, and every source resolves', () => {
    for (const p of KEY_PASSAGES) {
      const { order, index } = numberedSources(p);
      expect(order.length, p.osis).toBe(new Set(p.sources).size);
      const claims = [...p.readings.map((r) => r.source_ids), ...p.print_history.map((e) => e.source_ids), ...p.early_critics.map((c) => c.source_ids)];
      for (const ids of claims) for (const id of ids) expect(index.get(id), `${p.osis} ${id}`).toBeGreaterThan(0);
      for (const s of order) expect(s.url).toMatch(/^https:\/\//);
    }
  });

  it('numbers sources in order of first use', () => {
    const p = keyPassageFor(43003013)!;
    const { order, index } = numberedSources(p);
    expect(index.get(p.readings[0]?.source_ids[0] ?? '')).toBe(1);
    expect(order.map((s, i) => index.get(s.id) === i + 1).every(Boolean)).toBe(true);
  });

  it('keeps unchecked editions apart: Beza 1598 and Elzevir 1633 are never given a reading', () => {
    for (const p of KEY_PASSAGES) {
      const { checked, unchecked } = printRows(p);
      expect(checked.length + unchecked.length).toBe(p.print_history.length);
      for (const e of p.print_history.filter((x) => /Beza 1598|Elzevir 1633/.test(x.edition))) expect(e.reading_id, `${p.osis} ${e.edition}`).toBeNull();
      for (const e of checked)
        expect(
          p.readings.some((r) => r.id === e.reading_id),
          `${p.osis} ${e.edition}`,
        ).toBe(true);
    }
  });

  it('counts the unverified points (shown with a badge, never as facts)', () => {
    const s = keyPassageStats();
    expect(s.passages).toBe(29);
    expect(s.withUnverified).toBe(23);
    expect(s.unverified).toBeGreaterThanOrEqual(23);
    // Claims "from memory" exist only in the unverified list, not among the witnesses.
    const jn313 = keyPassageFor(43003013)!;
    expect(jn313.uncertain.join(' ')).toMatch(/P66/);
    expect(jn313.readings.flatMap((r) => r.witnesses_early.map((w) => w.siglum)).join(' ')).not.toMatch(/P66|P75/);
  });

  it('labels editions readably and leaves unknown codes as they are', () => {
    expect(editionLabel('TR-Scrivener1894')).toBe('Scrivener 1894 (TR)');
    expect(editionLabel('NA28')).toBe('NA28');
  });

  it('links passages to their dossiers', () => {
    expect(keyPassageFor(54003016)!.dossiers.map((d) => d.id)).toEqual(['1tim-3-16']);
    expect(keyPassageFor(41001001)!.dossiers).toEqual([]);
  });
});
