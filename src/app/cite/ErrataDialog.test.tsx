// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('../../ipc/api', async (original) => ({
  ...(await original<typeof import('../../ipc/api')>()),
  citeApi: { errataContext: () => new Promise(() => undefined) },
}));

const { ErrataDialog } = await import('./ErrataDialog');

afterEach(cleanup);

it('the errata dialog covers the window, not the dock panel it was opened from', async () => {
  render(<ErrataDialog workId={1} blockId={2} onClose={() => undefined} onMessage={() => undefined} />);
  await act(async () => undefined);
  expect(screen.getByRole('dialog').closest('.errata-backdrop')!.parentElement).toBe(document.body);
});
