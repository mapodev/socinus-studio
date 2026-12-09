import { beforeEach, describe, expect, it, vi } from 'vitest';

const versions = vi.fn();
const modules = vi.fn();

vi.mock('../../ipc/api', async (orig) => ({
  ...(await orig<typeof import('../../ipc/api')>()),
  inTauri: () => true,
  api: { listVersions: () => versions() },
}));
vi.mock('../../ipc/modules', () => ({ modulesApi: { list: () => modules() } }));

import { reportContext } from './report';

describe('reportContext', () => {
  beforeEach(() => {
    versions.mockReset();
    modules.mockReset();
  });

  it('counts every imported module, not only imported Bibles', async () => {
    // Two built-in editions and one imported Bible; the user also imported a dictionary and a book.
    versions.mockResolvedValue([{ code: 'KJV' }, { code: 'LUT1912' }, { code: 'U_1', module: true }]);
    modules.mockResolvedValue([{ id: 1, kind: 'bible' }, { id: 2, kind: 'dictionary' }, { id: 3, kind: 'book' }]);
    const ctx = await reportContext();
    expect(ctx.editions).toBe(2);
    expect(ctx.modules).toBe(3);
  });

  it('falls back to the imported Bibles when the module list fails', async () => {
    versions.mockResolvedValue([{ code: 'KJV' }, { code: 'U_1', module: true }]);
    modules.mockRejectedValue(new Error('modules unavailable'));
    const ctx = await reportContext();
    expect(ctx).toMatchObject({ editions: 1, modules: 1 });
  });
});
