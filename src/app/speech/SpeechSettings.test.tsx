// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

let voices: { name: string; lang: string; voiceURI: string; localService: boolean; default: boolean }[] = [];
const synthesis = { paused: false, getVoices: () => voices, speak: vi.fn(), cancel: vi.fn(), pause: vi.fn(), resume: vi.fn(), addEventListener: () => undefined, removeEventListener: () => undefined };
Object.defineProperty(window, 'speechSynthesis', { value: synthesis, configurable: true });
Object.assign(globalThis, { SpeechSynthesisUtterance: class { constructor(public text: string) {} } });

const { SpeechSettings } = await import('./SpeechSettings');
const { SPEECH_DEFAULTS, useSpeech } = await import('./store');
const { useSettings } = await import('../store');
const { claimSpeech } = await import('./engine');

beforeEach(() => {
  invoke.mockReset();
  invoke.mockResolvedValue(1);
  useSpeech.setState({ ...SPEECH_DEFAULTS });
  useSettings.setState({ uiLang: 'de' });
  voices = [
    { name: 'Anna', lang: 'de-DE', voiceURI: 'anna', localService: true, default: false },
    { name: 'Yannick', lang: 'de-AT', voiceURI: 'yannick', localService: true, default: false },
    { name: 'Katja (Natural)', lang: 'de-DE', voiceURI: 'katja', localService: false, default: true },
  ];
});
afterEach(cleanup);

describe('Settings › Reading › Read Aloud', () => {
  it('offers only local voices of the language and records a voice change for undo', async () => {
    render(<SpeechSettings />);
    await act(async () => undefined);
    const select = screen.getByRole('combobox', { name: /Stimme: Deutsch/ }) as HTMLSelectElement;
    const options = [...select.options].map((o) => o.textContent);
    expect(options).toEqual(['Automatisch (Anna)', 'Anna · de-DE', 'Yannick · de-AT']);
    fireEvent.change(select, { target: { value: 'yannick' } });
    expect(useSpeech.getState().voices).toEqual({ de: 'yannick' });
    expect(invoke).toHaveBeenLastCalledWith('undo_record_ui', { entry: expect.objectContaining({ type: 'speech.settings', labelKey: 'undo.speech.voice' }) });
  });

  it('switches continuation and headings', async () => {
    render(<SpeechSettings />);
    await act(async () => undefined);
    fireEvent.click(screen.getByRole('switch', { name: 'Überschriften vorlesen' }));
    expect(useSpeech.getState().headings).toBe(true);
    fireEvent.click(screen.getByRole('switch', { name: 'Mit dem nächsten Kapitel fortfahren' }));
    expect(useSpeech.getState().continueChapters).toBe(false);
  });

  it('"Test" stops whoever is reading aloud and speaks with the chosen local voice (no audio here)', async () => {
    const reader = { stop: vi.fn() };
    claimSpeech(reader);
    synthesis.paused = true;
    render(<SpeechSettings />);
    await act(async () => undefined);
    fireEvent.click(screen.getByRole('button', { name: 'Probe' }));
    expect(reader.stop).toHaveBeenCalled();
    expect(synthesis.resume).toHaveBeenCalled();
    const u = synthesis.speak.mock.calls.at(-1)![0] as { text: string; voice: { voiceURI: string } };
    expect(u.text).toMatch(/Im Anfang war das Wort/);
    expect(u.voice.voiceURI).toBe('anna');
  });

  it('follows changes made in another window', () => {
    const rehydrate = vi.spyOn(useSpeech.persist, 'rehydrate').mockResolvedValue(undefined);
    window.dispatchEvent(new StorageEvent('storage', { key: 'sozzini.speech' }));
    window.dispatchEvent(new StorageEvent('storage', { key: 'other' }));
    expect(rehydrate).toHaveBeenCalledTimes(1);
    rehydrate.mockRestore();
  });

  it('says so when the system has no local voice', async () => {
    voices = [{ name: 'Online', lang: 'de-DE', voiceURI: 'o', localService: false, default: true }];
    render(<SpeechSettings />);
    await act(async () => undefined);
    expect(screen.getByText(/keine Systemstimmen/)).toBeTruthy();
    expect(screen.queryByRole('combobox')).toBeNull();
  });
});
