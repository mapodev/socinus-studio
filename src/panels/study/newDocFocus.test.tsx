// @vitest-environment happy-dom
/**
 * The "new sermon" / "new Bible study" form focuses its passage field only in the panel in front.
 * A task layout (FEATURES L05) opens these panels next to the reader and puts the reader in front;
 * an unconditional autofocus pulled the focus, and with it the front panel, to the new form.
 */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { translate } from '../../app/i18n';
import { useSettings } from '../../app/store';
import type { PanelProps } from '../registry';

const user = vi.hoisted(() => ({
  listDocuments: vi.fn(() => Promise.resolve([])),
  listFolders: vi.fn(() => Promise.resolve([])),
}));

vi.mock('../../ipc/api', async (orig) => ({
  ...(await orig<typeof import('../../ipc/api')>()),
  userApi: user,
  inTauri: () => true,
  listenUserDataChanged: () => Promise.resolve(() => undefined),
}));

const { StudyPanel } = await import('./StudyPanel');
const { SermonPanel } = await import('../sermon/SermonPanel');

const props = (isActive: boolean) =>
  ({ params: { documentId: null }, api: { id: 'p', title: 'p', updateParameters: vi.fn(), isActive, onDidActiveChange: () => ({ dispose: () => undefined }) } }) as unknown as PanelProps;

beforeEach(() => useSettings.setState({ uiLang: 'en' }));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe.each([
  ['Bible study', StudyPanel, 'study.passageHint'],
  ['sermon', SermonPanel, 'sermon.passageHint'],
] as const)('new %s form', (_, Panel, hint) => {
  it('focuses the passage field in the panel in front', () => {
    render(<Panel {...props(true)} />);
    expect(document.activeElement).toBe(screen.getByPlaceholderText(translate('en', hint)));
  });

  it('leaves the focus alone in a panel behind (a task layout puts the reader in front)', () => {
    render(<Panel {...props(false)} />);
    expect(document.activeElement).not.toBe(screen.getByPlaceholderText(translate('en', hint)));
  });
});
