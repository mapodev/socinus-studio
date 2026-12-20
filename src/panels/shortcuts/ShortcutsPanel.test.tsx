// @vitest-environment happy-dom
/** The shortcuts overview panel: menus grouped, filtered by typing, the conflict check and the print buttons. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { installMenuActions } from '../../app/menu/menuActions';
import { useSettings } from '../../app/store';
import type { PanelProps } from '../registry';
import { ShortcutsPanel } from './ShortcutsPanel';

beforeAll(() => {
  installMenuActions();
  useSettings.setState({ uiLang: 'de' });
});

afterEach(cleanup);

describe('shortcuts panel', () => {
  it('lists the shortcuts by menu, reports no conflicts and offers print and PDF', () => {
    const { container } = render(<ShortcutsPanel {...({} as PanelProps)} />);
    expect(screen.getByText(/Keine Konflikte/)).toBeTruthy();
    expect(container.querySelector('[data-conflicts="0"]')).not.toBeNull();
    expect(screen.getByRole('button', { name: /Drucken/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Als PDF sichern/ })).toBeTruthy();
    expect([...container.querySelectorAll('h3')].map((h) => h.textContent)).toContain('Datei');
    expect(container.querySelector('.sc-clash')).toBeNull();
  });

  it('filters by typing', () => {
    const { container } = render(<ShortcutsPanel {...({} as PanelProps)} />);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Neue Notiz' } });
    const rows = [...container.querySelectorAll('.sc-row')].map((r) => r.textContent ?? '');
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.includes('Notiz'))).toBe(true);
  });
});
