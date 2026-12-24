// @vitest-environment happy-dom
/**
 * The reading plans panel's failures: ending the progress of a deleted own plan that fails says so,
 * and an own-plan list that cannot be read is said instead of leaving the panel waiting.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PanelProps } from '../registry';

const user = vi.hoisted(() => ({ plans: vi.fn(), planRemove: vi.fn() }));
const own = vi.hoisted(() => ({ customList: vi.fn(), appList: vi.fn(), customDelete: vi.fn() }));
vi.mock('../../ipc/api', async (orig) => {
  const real = await orig<typeof import('../../ipc/api')>();
  return { ...real, inTauri: () => true, userApi: { ...real.userApi, ...user }, listenUserDataChanged: () => Promise.resolve(() => undefined) };
});
vi.mock('../../ipc/plans', async (orig) => {
  const real = await orig<typeof import('../../ipc/plans')>();
  return { ...real, plansApi: { ...real.plansApi, ...own } };
});

const { PlansPanel } = await import('./PlansPanel');
const { useUi } = await import('../../app/ui');
const { useSettings } = await import('../../app/store');

const props = () => ({ params: {}, api: { id: 'plans', title: 'Plans', updateParameters: vi.fn(), isVisible: true, onDidVisibilityChange: () => ({ dispose() {} }) } }) as unknown as PanelProps;

beforeEach(() => {
  for (const f of [...Object.values(user), ...Object.values(own)]) f.mockReset();
  user.plans.mockResolvedValue([{ planId: 'u-gone', startDay: 1, active: true, completed: [] }]);
  own.customList.mockResolvedValue([]);
  own.appList.mockResolvedValue([]);
  useUi.setState({ notice: null } as never);
  useSettings.setState({ uiLang: 'en' });
});
afterEach(cleanup);

describe('plans panel failures', () => {
  it('says when ending the progress of a deleted plan fails', async () => {
    own.customDelete.mockRejectedValue(new Error('gone'));
    user.planRemove.mockRejectedValue(new Error('database is locked'));
    render(<PlansPanel {...props()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'End plan' }));
    await waitFor(() => expect(useUi.getState().notice).toMatchObject({ error: true }));
    expect(user.planRemove).toHaveBeenCalledWith('u-gone');
  });

  it('says when the own plans cannot be read, and offers no orphan for removal meanwhile', async () => {
    own.appList.mockRejectedValue(new Error('sync store unavailable'));
    const { container } = render(<PlansPanel {...props()} />);
    await waitFor(() => expect(container.querySelector('.plans-page > .error')).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'End plan' })).toBeNull();
  });
});
