// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { DataVersions, loadDataVersions } from './DataVersions';
import history from '../panels/persons/history.json';
import dossiers from '../../src-tauri/data/dossiers.json';

afterEach(cleanup);

describe('data versions in About', () => {
  it('names the source of every bundled study dataset', async () => {
    const rows = await loadDataVersions();
    expect(rows.map((r) => r.key)).toEqual(['persons', 'plans', 'topics', 'dossiers', 'witnesses']);
    for (const r of rows.filter((r) => r.key !== 'witnesses')) expect(r.source).toMatch(/^socinus-bible@[0-9a-f]{7,} apps\/mobile\/src\//);
    expect(rows.at(-1)?.counts).toEqual({ passages: 29, sources: 59 });
  });

  it('lists them in the About page', async () => {
    render(<DataVersions />);
    expect(await screen.findByText(history.source)).toBeTruthy();
    expect(screen.getByText(dossiers.source)).toBeTruthy();
  });
});
