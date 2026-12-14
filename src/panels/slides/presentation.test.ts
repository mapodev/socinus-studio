// @vitest-environment happy-dom
/** App audit (output): a presentation that cannot start says why instead of failing silently. */
import { afterEach, describe, expect, it, vi } from 'vitest';

const ipc = vi.hoisted(() => ({ slidesPresentOpen: vi.fn() }));
vi.mock('../../ipc/api', async (orig) => {
  const real = await orig<typeof import('../../ipc/api')>();
  return { ...real, inTauri: () => true, api: { ...real.api, ...ipc } };
});

const { presentOrNotify } = await import('./presentation');
const { useUi } = await import('../../app/ui');
const { useSettings } = await import('../../app/store');
const { useSlides } = await import('./store');

afterEach(() => vi.clearAllMocks());

describe('presentOrNotify', () => {
  it('shows a notice when the presentation window cannot open', async () => {
    useSettings.setState({ uiLang: 'en' });
    ipc.slidesPresentOpen.mockRejectedValue('kein Bildschirm gefunden');
    await presentOrNotify();
    expect(useUi.getState().notice).toMatchObject({ error: true, text: 'The presentation could not start: kein Bildschirm gefunden' });
    expect(useSlides.getState().presenting).toBe(false);
  });
});
