// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanonRange } from '../../app/docTitle';
import type { DossierCheck } from '../../ipc/api';

const calls: { ranges: CanonRange[]; uiLang: string }[] = [];
let answer: DossierCheck | Error;
const openDossier = vi.fn();

const RESULT: DossierCheck = {
  checked: 12,
  disputed: 3,
  truncated: false,
  dossiersMissing: false,
  termsPaused: null,
  entries: [
    {
      canonFrom: 43_001_001,
      canonTo: 43_001_001,
      dossiers: [{ id: 'joh-1-1', label: 'John 1:1', title: 'Was the Word the one God?' }],
      moreDossiers: 0,
      terms: [{ testament: 'NT', strong: 3056, lemma: 'λόγος', translit: 'logos', gloss: { text: 'word', lang: 'en', fallback: false } }],
      differences: null,
    },
    {
      canonFrom: 54_003_016,
      canonTo: 54_003_016,
      dossiers: [{ id: '1tim-3-16', label: '1 Tim 3:16', title: 'Was God manifest in the flesh?' }],
      moreDossiers: 2,
      terms: [],
      differences: { verses: 1, tr: 0, na: 0, diff: 1, major: true },
    },
    {
      canonFrom: 43_020_028,
      canonTo: 43_020_028,
      dossiers: [{ id: 'joh-20-28', label: 'John 20:28', title: 'Did Thomas call Jesus his God?' }],
      moreDossiers: 0,
      terms: [],
      differences: null,
    },
  ],
};

vi.mock('../../ipc/api', async (orig) => {
  const real = await orig<typeof import('../../ipc/api')>();
  return {
    ...real,
    dossierApi: {
      ...real.dossierApi,
      check: (ranges: CanonRange[], uiLang: string) => {
        calls.push({ ranges, uiLang });
        return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
      },
    },
  };
});
vi.mock('../../app/workspaceApi', () => ({ openDossier: (id: string) => openDossier(id), openPanel: vi.fn(), openDocument: vi.fn(), openEntity: vi.fn() }));

const { DocCheckButton, DocCheckResult, DossierBadges } = await import('./DocCheck');
const { useSettings } = await import('../../app/store');

const RANGES = [
  { canonFrom: 43_001_001, canonTo: 43_001_001 },
  { canonFrom: 43_003_016, canonTo: 43_003_016 },
];

beforeEach(() => {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  calls.length = 0;
  openDossier.mockReset();
  answer = RESULT;
  useSettings.setState({ uiLang: 'en' });
});
afterEach(() => {
  cleanup();
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

// The popover stays `visibility: hidden` until laid out (no layout in happy-dom): elements inside it
// have no accessible name there, so the tests find them by selector.
async function runCheck(ranges: CanonRange[] = RANGES) {
  render(<DocCheckButton ranges={() => ranges} />);
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Check against dossiers' })));
}

describe('Check against dossiers', () => {
  it('sends the cited passages and lists the disputed ones with the summary', async () => {
    await runCheck();
    expect(calls).toEqual([{ ranges: RANGES, uiLang: 'en' }]);
    expect(screen.getByText('3 of 12 cited passages are disputed.')).toBeTruthy();
    const entries = document.querySelectorAll('.dc-entry');
    expect(entries).toHaveLength(3);
    expect(entries[0]!.querySelector('.dc-ref')!.textContent).toMatch(/1:1/);
    expect(entries[0]!.textContent).toContain('λόγος (logos, G3056) – word');
    // Edition differences with the translation flag; more dossiers counted.
    expect(entries[1]!.textContent).toContain('Greek editions differ – only TR: 0, only NA: 0, read differently: 1');
    expect(entries[1]!.textContent).toContain('affects the translation');
    expect(entries[1]!.textContent).toContain('+2 more');
    expect(entries[2]!.querySelector('.dc-diff')).toBeNull();
  });

  it('opens a dossier from the list', async () => {
    await runCheck();
    fireEvent.click([...document.querySelectorAll<HTMLButtonElement>('.dc-dossier')].find((b) => b.textContent?.includes('Did Thomas call Jesus his God?'))!);
    expect(openDossier).toHaveBeenCalledWith('joh-20-28');
  });

  it('shows the readings of a key passage', async () => {
    await runCheck();
    // 1 Tim 3:16 is a key passage of the witness view: its readings and the editions printing them.
    const readings = await screen.findAllByText('Readings');
    expect(readings.length).toBeGreaterThan(0);
    const box = document.querySelectorAll('.dc-entry')[1]!.querySelector('.dc-readings')!;
    expect(box.querySelectorAll('li').length).toBeGreaterThanOrEqual(2);
  });

  it('asks nothing for a document without passages', async () => {
    await runCheck([]);
    expect(calls).toHaveLength(0);
    expect(screen.getByText('The document cites no Bible passage.')).toBeTruthy();
  });

  it('says so when no cited passage is disputed', async () => {
    answer = { checked: 4, disputed: 0, entries: [], truncated: false, dossiersMissing: false, termsPaused: null };
    await runCheck();
    expect(screen.getByText('0 of 4 cited passages are disputed.')).toBeTruthy();
    expect(screen.getByText('None of the cited passages has a dispute dossier.')).toBeTruthy();
  });

  it('shows an error and notes truncation and a missing package', async () => {
    answer = new Error('boom');
    await runCheck();
    expect(document.querySelector('.dc-popover .error')).toBeTruthy();
    cleanup();
    answer = { ...RESULT, checked: 200, truncated: true, dossiersMissing: true };
    await runCheck();
    expect(screen.getByText('Only the first 200 distinct passages were checked.')).toBeTruthy();
    expect(screen.getByText(/key terms are not shown/)).toBeTruthy();
  });

  it('says why the key terms are left out when the dossier read pot is used up', async () => {
    answer = { ...RESULT, entries: RESULT.entries.map((e) => ({ ...e, terms: [] })), termsPaused: '[read-pause:12] wait' };
    await runCheck();
    const note = document.querySelector('.dc-terms-paused')!;
    expect(note.textContent).toContain('Key terms count like opening a dossier');
    expect(note.textContent).toMatch(/12/);
    expect(document.querySelectorAll('.dc-entry')).toHaveLength(3);
    expect(document.querySelector('.dc-terms')).toBeNull();
    cleanup();
    answer = RESULT;
    await runCheck();
    expect(document.querySelector('.dc-terms-paused')).toBeNull();
  });

  it('closes with the close button and Escape', async () => {
    await runCheck();
    fireEvent.click(document.querySelector<HTMLButtonElement>('.dc-popover-head button[aria-label="Close"]')!);
    expect(document.querySelector('.dc-popover')).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Check against dossiers' })));
    fireEvent.keyDown(document.querySelector('.dc-popover')!, { key: 'Escape' });
    expect(document.querySelector('.dc-popover')).toBeNull();
  });
});

describe('summary line in three languages', () => {
  const cases: [string, Partial<DossierCheck>, string][] = [
    ['de', { checked: 12 }, '3 von 12 zitierten Stellen sind umstritten.'],
    ['en', { checked: 12 }, '3 of 12 cited passages are disputed.'],
    ['pl', { checked: 12 }, '3 z 12 cytowanych fragmentów są sporne.'],
    ['de', { checked: 5, entries: RESULT.entries.slice(0, 1) }, '1 von 5 zitierten Stellen ist umstritten.'],
    ['en', { checked: 5, entries: RESULT.entries.slice(0, 1) }, '1 of 5 cited passages is disputed.'],
    ['pl', { checked: 5, entries: RESULT.entries.slice(0, 1) }, '1 z 5 cytowanych fragmentów jest sporny.'],
    ['pl', { checked: 9, entries: [...RESULT.entries, ...RESULT.entries.slice(0, 2)].map((e, i) => ({ ...e, canonFrom: e.canonFrom + i })) }, '5 z 9 cytowanych fragmentów jest spornych.'],
  ];
  it.each(cases)('%s: %s', (lang, patch, text) => {
    useSettings.setState({ uiLang: lang as 'de' | 'en' | 'pl' });
    render(<DocCheckResult result={{ ...RESULT, ...patch }} />);
    expect(screen.getByText(text)).toBeTruthy();
  });

  it('labels the button and empty states in German and Polish', async () => {
    useSettings.setState({ uiLang: 'de' });
    render(<DocCheckButton ranges={() => []} />);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Mit Dossiers prüfen' })));
    expect(screen.getByText('Das Dokument zitiert keine Bibelstelle.')).toBeTruthy();
    cleanup();
    useSettings.setState({ uiLang: 'pl' });
    render(<DocCheckButton ranges={() => []} />);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Sprawdź z dossier' })));
    expect(screen.getByText('Dokument nie cytuje żadnego fragmentu Biblii.')).toBeTruthy();
  });
});

describe('DossierBadges on passage chips', () => {
  it('shows a badge with the dossier title for a disputed passage', () => {
    render(<DossierBadges range={{ canonFrom: 43_001_001, canonTo: 43_001_001 }} />);
    const b = screen.getByRole('button', { name: 'Dispute dossier: Was the Word the one God?' });
    expect(b.textContent).toBe('');
    fireEvent.click(b);
    expect(openDossier).toHaveBeenCalledWith('joh-1-1');
  });

  it('shows nothing for a passage without a dossier', () => {
    const { container } = render(<DossierBadges range={{ canonFrom: 43_003_016, canonTo: 43_003_016 }} />);
    expect(container.innerHTML).toBe('');
  });

  it('follows the interface language and caps a chapter at three badges', () => {
    useSettings.setState({ uiLang: 'de' });
    render(<DossierBadges range={{ canonFrom: 43_020_028, canonTo: 43_020_028 }} />);
    expect(screen.getByRole('button', { name: 'Streitstelle: Nannte Thomas Jesus seinen Gott?' })).toBeTruthy();
    cleanup();
    useSettings.setState({ uiLang: 'pl' });
    render(<DossierBadges range={{ canonFrom: 43_001_000, canonTo: 43_001_999 }} />);
    const all = screen.getAllByRole('button');
    expect(all).toHaveLength(3);
    expect(all[0]!.getAttribute('aria-label')).toBe('Miejsce sporne: Czy Słowo było jedynym Bogiem?');
  });

  it('a click on a badge inside a chip does not reach the chip', () => {
    const chip = vi.fn();
    render(
      <span onClick={chip}>
        Joh 1,1 <DossierBadges range={{ canonFrom: 43_001_001, canonTo: 43_001_001 }} />
      </span>,
    );
    fireEvent.click(screen.getByRole('button'));
    expect(chip).not.toHaveBeenCalled();
    expect(openDossier).toHaveBeenCalledWith('joh-1-1');
  });
});
