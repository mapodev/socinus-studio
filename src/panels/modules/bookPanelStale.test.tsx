// @vitest-environment happy-dom
/**
 * The book reader shows the section asked for last: an older request that answers later (quick
 * clicks in the table of contents, another book opened) never replaces it.
 */
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../../app/store';
import type { BookSection } from '../../ipc/modules';
import type { PanelProps } from '../registry';

const section = (id: number, title: string): BookSection => ({ id, title, page: null, body: '[]', prev: null, next: null, index: id - 1, count: 2 });
const delays: Record<number, number> = { 1: 150, 2: 0 };

vi.mock('../../ipc/modules', async (orig) => ({
  ...(await orig<typeof import('../../ipc/modules')>()),
  modulesApi: {
    list: () => Promise.resolve([{ id: 1, kind: 'book', enabled: true, title: 'Book', code: 'B', format: 'docx', stats: { refsLinked: true } }]),
    bookToc: () => Promise.resolve([]),
    bookSection: (_id: number, sectionId: number | null) =>
      new Promise((r) => setTimeout(() => r(section(sectionId ?? 1, sectionId === 2 ? 'Second' : 'First')), delays[sectionId ?? 1] ?? 0)),
  },
}));

const { BookPanel } = await import('./BookPanel');

const props = (params: Record<string, unknown>) => ({ params, api: { id: 'book', title: 'book', updateParameters: vi.fn(), isActive: true } }) as unknown as PanelProps;

beforeEach(() => useSettings.setState({ uiLang: 'en' }));
afterEach(cleanup);

describe('book reader', () => {
  it('keeps the section asked for last when an older answer arrives later', async () => {
    const view = render(<BookPanel {...props({ moduleId: 1, sectionId: 1, nav: 1 })} />);
    view.rerender(<BookPanel {...props({ moduleId: 1, sectionId: 2, nav: 2 })} />);
    await screen.findByText('Second');
    await act(async () => new Promise((r) => setTimeout(r, 250)));
    expect(screen.queryByText('First')).toBeNull();
    expect(screen.getByText('Second')).toBeTruthy();
  });
});
