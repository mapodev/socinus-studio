// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Anchor, VersionInfo } from '../../ipc/api';

const ed = (code: string, lang: string, extra: Partial<VersionInfo> = {}): VersionInfo => ({
  code,
  lang,
  title: code,
  license: '',
  attribution: '',
  protected: false,
  testaments: ['OT', 'NT'],
  module: false,
  short: code,
  ...extra,
});

const ipc = vi.hoisted(() => ({
  passageText: vi.fn(),
  exportQuotes: vi.fn(),
  clipboardWrite: vi.fn(),
}));

vi.mock('../../ipc/api', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../../ipc/api')>();
  return {
    ...orig,
    inTauri: () => true,
    api: {
      ...orig.api,
      listVersions: async () => [ed('LUT1912', 'de'), ed('KJV', 'en'), ed('RNT1630', 'de', { protected: true })],
      passageText: ipc.passageText,
      slidesHeadings: async () => [],
    },
    userApi: { ...orig.userApi, exportQuotes: ipc.exportQuotes },
    citeApi: { ...orig.citeApi, clipboardWrite: ipc.clipboardWrite },
  };
});

const { CopyVersesDialog } = await import('./CopyVersesDialog');
const { openCopyVerses, useCopyVerses } = await import('./store');
const { useCopyVersesPrefs } = await import('./templates');
const { clearGrantedCache } = await import('./load');
const { useSettings } = await import('../store');
const { useCiteSettings } = await import('../cite/settings');

beforeEach(() => {
  ipc.passageText.mockImplementation(async (versions: string[], from: number, to: number) =>
    versions.map((version) => ({
      version,
      verses: Array.from({ length: to - from + 1 }, (_, i) => ({ canonId: from + i, book: Math.floor(from / 1e6), chapter: Math.floor(from / 1000) % 1000, verse: (from + i) % 1000, text: `${version}-${(from + i) % 1000}` })),
    })),
  );
  // The guard grants 12 verses per chapter (RNT_VERSE_LIMIT).
  ipc.exportQuotes.mockImplementation(async (anchors: Anchor[]) => anchors.map((a, i) => ({ text: i < 12 ? `rnt-${a.type === 'bible' ? a.canonFrom % 1000 : 0}` : null, citation: 'RNT', protected: true, truncated: false })));
  ipc.clipboardWrite.mockResolvedValue(['plain', 'html', 'rtf']);
  useSettings.setState({ uiLang: 'de' });
  useCiteSettings.setState({ style: 'sbl', citeLang: 'auto' });
  useCopyVersesPrefs.setState({ editions: [], passage: '', templates: [] });
  clearGrantedCache();
});

afterEach(() => {
  cleanup();
  act(() => useCopyVerses.getState().close());
  vi.clearAllMocks();
});

describe('CopyVersesDialog', () => {
  it('copies two passages in two editions with superscript numbers and SBL citations', async () => {
    render(<CopyVersesDialog />);
    act(() => openCopyVerses({ passage: 'Röm 8,28-30; Joh 3,16', edition: 'LUT1912' }));
    act(() => {
      useCopyVersesPrefs.getState().setEditions(['LUT1912', 'KJV']);
      useCopyVersesPrefs.getState().setOptions({ layout: 'superscript', refForm: 'style', refPos: 'after' });
    });
    await waitFor(() => expect(screen.getByRole('dialog').querySelector('.cv-preview sup')).not.toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Kopieren' }));
    await waitFor(() => expect(ipc.clipboardWrite).toHaveBeenCalledTimes(1));
    const data = ipc.clipboardWrite.mock.calls[0]![0] as { plain: string; html: string; rtf: string };
    expect(data.html).toContain('<sup>28</sup>');
    expect(data.rtf).toContain('{\\super 28}');
    expect(data.plain).toContain('(Röm 8,28–30 LUT)');
    expect(data.plain).toContain('(Romans 8:28–30 KJV)');
    expect(ipc.exportQuotes).not.toHaveBeenCalled();
    expect(await screen.findByRole('status')).toHaveProperty('textContent', 'Kopiert (plain, html, rtf)');
  });

  it('copies the Racovian NT through the guard and shows the cut', async () => {
    render(<CopyVersesDialog />);
    act(() => openCopyVerses({ passage: 'Joh 1,1-20', edition: 'RNT1630' }));
    // The preview does not ask the guard.
    await screen.findByText(/beim Kopieren nach der Ausgaberegel/);
    expect(ipc.exportQuotes).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Kopieren' }));
    await waitFor(() => expect(ipc.clipboardWrite).toHaveBeenCalledTimes(1));
    expect(ipc.exportQuotes).toHaveBeenCalledTimes(1);
    expect(ipc.passageText).not.toHaveBeenCalled();
    const data = ipc.clipboardWrite.mock.calls[0]![0] as { plain: string };
    expect(data.plain).toContain('rnt-12');
    expect(data.plain).not.toContain('rnt-13');
    expect((await screen.findByRole('status')).textContent).toContain('Gekürzt nach der Ausgaberegel.');
    // The granted text in the preview can be neither selected nor copied …
    const preview = screen.getByRole('dialog').querySelector('.cv-preview')!;
    await waitFor(() => expect(preview.textContent).toContain('rnt-12'));
    expect(preview.classList.contains('protected')).toBe(true);
    expect(fireEvent.copy(preview)).toBe(false);
    expect(fireEvent.contextMenu(preview)).toBe(false);
    // … and is forgotten when the dialog closes.
    fireEvent.click(screen.getAllByRole('button', { name: 'Schließen' })[0]!);
    act(() => openCopyVerses({ passage: 'Joh 1,1-20', edition: 'RNT1630' }));
    await screen.findByText(/beim Kopieren nach der Ausgaberegel/);
    expect(screen.getByRole('dialog').querySelector('.cv-preview')!.textContent).not.toContain('rnt-12');
    expect(ipc.exportQuotes).toHaveBeenCalledTimes(1);
  });

  it('shows a guard pause instead of copying', async () => {
    ipc.exportQuotes.mockRejectedValue('guard:exportPause:7');
    render(<CopyVersesDialog />);
    act(() => openCopyVerses({ passage: 'Joh 1,1', edition: 'RNT1630' }));
    await screen.findByText(/beim Kopieren nach der Ausgaberegel/);
    fireEvent.click(screen.getByRole('button', { name: 'Kopieren' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBeTruthy();
    expect(ipc.clipboardWrite).not.toHaveBeenCalled();
  });

  it('blocks copies over the limit of free editions', async () => {
    render(<CopyVersesDialog />);
    act(() => openCopyVerses({ passage: 'Gen 1-11', edition: 'LUT1912' }));
    await screen.findByText(/Zu viele Verse/);
    expect((screen.getByRole('button', { name: 'Kopieren' }) as HTMLButtonElement).disabled).toBe(true);
    expect(ipc.passageText).not.toHaveBeenCalled();
  });

  it('saves and applies a named template', async () => {
    render(<CopyVersesDialog />);
    act(() => openCopyVerses({ passage: 'Joh 3,16' }));
    act(() => useCopyVersesPrefs.getState().setOptions({ layout: 'lines', refPos: 'before' }));
    fireEvent.click(screen.getByRole('button', { name: 'Als Vorlage speichern …' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Name der Vorlage' }), { target: { value: 'Predigt' } });
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    expect(useCopyVersesPrefs.getState().templates).toEqual([{ name: 'Predigt', options: expect.objectContaining({ layout: 'lines', refPos: 'before' }) }]);
    act(() => useCopyVersesPrefs.getState().setOptions({ layout: 'running' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Vorlagen' }), { target: { value: 'Predigt' } });
    expect(useCopyVersesPrefs.getState().options.layout).toBe('lines');
  });
});
