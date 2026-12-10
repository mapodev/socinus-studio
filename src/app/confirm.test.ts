// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
Object.assign(window, { __TAURI_INTERNALS__: {} });

const { CONFIRM_PART_MAX, confirmPart, confirmStep } = await import('./confirm');
const { useSettings } = await import('./store');

beforeEach(() => invoke.mockReset());

describe('confirmStep', () => {
  it('asks natively with translated buttons and waits for the answer', async () => {
    useSettings.setState({ uiLang: 'pl' });
    invoke.mockResolvedValue(false);
    await expect(confirmStep('Usunąć?')).resolves.toBe(false);
    expect(invoke).toHaveBeenCalledWith('confirm_dialog', { message: 'Usunąć?', ok: 'OK', cancel: 'Anuluj' });
    invoke.mockResolvedValue(true);
    await expect(confirmStep('Usunąć?')).resolves.toBe(true);
  });

  it('does not go ahead when the dialog fails', async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'confirm_dialog') throw new Error('not allowed');
    });
    await expect(confirmStep('Delete?')).resolves.toBe(false);
  });
});

describe('confirmPart', () => {
  it('makes third-party text one short line', () => {
    expect(confirmPart('  Luther\n\n1912\t(rev.)  ')).toBe('Luther 1912 (rev.)');
    const long = confirmPart('Ż'.repeat(500));
    expect([...long]).toHaveLength(CONFIRM_PART_MAX);
    expect(long.endsWith('…')).toBe(true);
    expect(confirmPart('x'.repeat(CONFIRM_PART_MAX))).toBe('x'.repeat(CONFIRM_PART_MAX));
  });
});
