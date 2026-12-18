// @vitest-environment happy-dom
/** "Linked from" says when the link index is still being built (after a large restore) and follows up. */
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { translate } from '../../app/i18n';
import { timingScale } from '../../testing/budget';
import { useSettings } from '../../app/store';
import type { LinkedDoc } from '../../ipc/notelinks';

const doc: LinkedDoc = { id: 3, kind: 'note', title: 'Linking note', context: 'see [[Target]]', canonFrom: 0, canonTo: 0, updatedAt: 1 };
const backlinks = vi.hoisted(() => vi.fn());
vi.mock('../../ipc/notelinks', async (orig) => ({ ...(await orig<typeof import('../../ipc/notelinks')>()), linkIndexApi: { backlinks } }));

const { Backlinks, affectsBacklinks } = await import('./WikiParts');

beforeEach(() => useSettings.setState({ uiLang: 'en' }));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Backlinks', () => {
  it('shows a hint while the index is incomplete and asks again', async () => {
    backlinks.mockResolvedValueOnce({ docs: [], complete: false }).mockResolvedValue({ docs: [doc], complete: true });
    render(<Backlinks documentId={1} />);
    await screen.findByText(translate('en', 'backlinks.incomplete'));
    expect(screen.queryByText(translate('en', 'backlinks.none'), { exact: false })).toBeNull();
    await waitFor(() => expect(screen.getByText('Linking note')).toBeTruthy(), { timeout: 4000 * timingScale() });
    expect(screen.queryByText(translate('en', 'backlinks.incomplete'))).toBeNull();
  });
});

describe('which changes reload the backlinks', () => {
  it('skips typing in the document itself, nothing else', () => {
    expect(affectsBacklinks({ area: 'documents', ids: [1], edit: true }, 1)).toBe(false);
    expect(affectsBacklinks({ area: 'documents', ids: [2], edit: true }, 1)).toBe(true); // may link here now
    expect(affectsBacklinks({ area: 'documents', ids: [1] }, 1)).toBe(true);
    expect(affectsBacklinks({ area: 'documents' }, 1)).toBe(true);
    expect(affectsBacklinks({ area: 'all' }, 1)).toBe(true);
    // deleted: nothing to ask for (the request could only fail); another one deleted may have linked here
    expect(affectsBacklinks({ area: 'documents', ids: [1], deleted: [1] }, 1)).toBe(false);
    expect(affectsBacklinks({ area: 'documents', ids: [2], deleted: [2] }, 1)).toBe(true);
  });
});
