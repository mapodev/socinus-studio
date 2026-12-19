// @vitest-environment happy-dom
/** The size line of a module card counts in the right number ("1 verse", not "1 verses"). */
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useSettings } from '../../app/store';
import type { ModuleStats } from '../../ipc/modules';
import { StatsLine } from './ModulesPanel';

afterEach(() => {
  cleanup();
  useSettings.setState({ uiLang: 'de' });
});

const stats = (books: number, verses: number) => ({ books, chapters: 1, verses, entries: 0, pages: 0 }) as unknown as ModuleStats;

describe('StatsLine', () => {
  it('names one verse and one book in the singular, more in the plural', () => {
    useSettings.setState({ uiLang: 'en' });
    const one = render(<StatsLine kind="bible" stats={stats(1, 1)} />);
    expect(one.container.textContent).toContain('1 book · 1 verse');
    expect(one.container.textContent).not.toContain('1 verses');
    cleanup();
    const many = render(<StatsLine kind="bible" stats={stats(2, 4)} />);
    expect(many.container.textContent).toContain('2 books · 4 verses');
  });
});
