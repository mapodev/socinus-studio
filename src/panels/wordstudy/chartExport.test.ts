import { describe, expect, it } from 'vitest';
import { chartSvg, escapeXml } from './chartExport';
import { foldSlices } from './chartModel';

const colors = {
  background: '#fff',
  text: '#111',
  secondary: '#666',
  separator: '#eee',
  series: ['#1', '#2', '#3', '#4', '#5', '#6', '#7', '#8', '#9'],
  font: 'Inter, "Helvetica Neue"',
};

describe('chartSvg', () => {
  it('draws one path and one legend row per slice, aggregates only', () => {
    const slices = foldSlices(
      [
        { key: 'God', n: 1319, label: 'Gott' },
        { key: 'gods', n: 8, label: 'Götter' },
        { key: 'god', n: 6, label: 'Gott <pagan> & "co"' },
      ],
      { otherLabel: 'Übrige' },
    );
    const { svg, width, height } = chartSvg({ title: 'θεός (G2316) – Bedeutung', subtitle: 'x', slices, totalLabel: 'Vorkommen', locale: 'de', colors });
    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg.trimEnd().endsWith('</svg>')).toBe(true);
    // 8 and 6 of 1,333 are under 2 %: they fold into one "Other" slice.
    expect(svg.match(/<path /g)).toHaveLength(2);
    expect(svg).toContain('1.333');
    expect(svg).toContain('Übrige');
    const expanded = foldSlices(
      [
        { key: 'a', n: 10, label: 'Gott <pagan> & "co"' },
        { key: 'b', n: 10, label: 'b' },
      ],
      { otherLabel: 'O' },
    );
    expect(chartSvg({ title: 't', subtitle: 's', slices: expanded, totalLabel: 'n', locale: 'en', colors }).svg).toContain('Gott &lt;pagan&gt; &amp; &quot;co&quot;');
    expect(svg).toContain('font-family="Inter, &quot;Helvetica Neue&quot;"');
    expect(width).toBe(680);
    expect(height).toBeGreaterThan(300);
  });

  it('escapes XML', () => {
    expect(escapeXml(`<a href='x'>&</a>`)).toBe('&lt;a href=&apos;x&apos;&gt;&amp;&lt;/a&gt;');
  });
});
