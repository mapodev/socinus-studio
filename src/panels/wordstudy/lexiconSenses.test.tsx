// @vitest-environment happy-dom
/** The numbered lexicon senses ask for all their counts in one request, not one per sense. */
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../../app/store';
import type { LexiconSense } from './chartModel';

const wordSenseCounts = vi.fn();
const wordConcordance = vi.fn();
vi.mock('../../ipc/api', async (orig) => {
  const real = await orig<{ api: object }>();
  return { ...real, api: { ...real.api, wordSenseCounts: (...a: unknown[]) => wordSenseCounts(...a), wordConcordance: (...a: unknown[]) => wordConcordance(...a) } };
});
const senses: LexiconSense[] = [
  { num: '1', heading: 'love of God', ranges: [[43_003_016, 43_003_016]] },
  { num: '2', heading: 'love feast', ranges: [] },
  { num: '3', heading: 'love of neighbour', ranges: [[45_013_008, 45_013_010], [48_005_014, 48_005_014]] },
];
vi.mock('./chartModel', async (orig) => ({ ...(await orig<object>()), lexiconSenses: () => senses }));

const { LexiconSenses } = await import('./WordCharts');

afterEach(cleanup);

describe('LexiconSenses', () => {
  it('counts every cited sense in one request', async () => {
    useSettings.getState().setUiLang('en');
    wordSenseCounts.mockResolvedValue([12, 4]);
    render(<LexiconSenses testament="NT" strong={26} def="<p>1. x</p>" selected={null} onSelect={() => undefined} />);
    await act(async () => undefined);
    expect(wordConcordance).not.toHaveBeenCalled();
    expect(wordSenseCounts.mock.calls).toEqual([['NT', 26, [senses[0]!.ranges, senses[2]!.ranges]]]);
    const counts = screen.getAllByRole('button').map((b) => b.textContent);
    expect(counts.some((c) => c?.includes('12'))).toBe(true);
    expect(counts.some((c) => c?.includes('4'))).toBe(true);
  });
});
