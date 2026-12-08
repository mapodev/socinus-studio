// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MenuBar } from './MenuBar';
import type { RItem, RMenu } from './state';

const item = (id: string, label: string, extra: Partial<RItem> = {}): RItem => ({ kind: 'item', id, label, action: id, enabled: true, ...extra });

const MENUS: RMenu[] = [
  {
    id: 'file',
    label: 'File',
    mnemonic: 'f',
    items: [
      item('new-note', 'New Note', { keys: 'mod+n' }),
      { kind: 'sep' },
      { kind: 'submenu', id: 'export', label: 'Export', enabled: true, items: [item('pdf', 'PDF'), item('md', 'Markdown')] },
      item('print', 'Print', { enabled: false }),
    ],
  },
  {
    id: 'view',
    label: 'View',
    mnemonic: 'v',
    items: [item('vpl', 'One Verse per Line', { checked: true }), item('dark', 'Dark', { checked: false, radio: true }), item('zoom', 'Zoom In', { keys: 'mod+=' })],
  },
];

function setup() {
  const onRun = vi.fn<(i: RItem) => void>();
  const onOpen = vi.fn();
  const view = render(
    <div>
      <input aria-label="field" />
      <MenuBar menus={MENUS} onRun={onRun} onOpen={onOpen} folded={false} />
    </div>,
  );
  const field = screen.getByLabelText('field');
  field.focus();
  return { ...view, onRun, onOpen, field, bar: screen.getByRole('menubar') };
}

function alt() {
  fireEvent.keyDown(window, { key: 'Alt', code: 'AltLeft', altKey: true });
  fireEvent.keyUp(window, { key: 'Alt', code: 'AltLeft' });
}

/** Top-level title (its text may carry the underlined mnemonic). */
const top = (i: number) => document.getElementById(`mb-top-${i}`)!;

afterEach(cleanup);

describe('in-app menu bar', () => {
  it('shows the menu titles of the model', () => {
    setup();
    expect(screen.getAllByRole('menuitem').map((b) => b.textContent)).toEqual(['File', 'View']);
  });

  it('Alt focuses the bar, arrows open a menu, Enter runs an entry and gives the focus back', () => {
    const { bar, onRun, onOpen, field } = setup();
    act(() => alt());
    expect(document.activeElement).toBe(bar);
    expect(bar.getAttribute('aria-activedescendant')).toBe('mb-top-0');
    // The mnemonic letter is underlined while the bar is active.
    expect(bar.querySelector('u')?.textContent).toBe('F');
    fireEvent.keyDown(bar, { key: 'ArrowDown' });
    expect(onOpen).toHaveBeenCalledTimes(1);
    const menu = screen.getByRole('menu');
    expect(menu.textContent).toContain('New Note');
    expect(screen.getByText('Ctrl+N')).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: /Print/ }).getAttribute('aria-disabled')).toBe('true');
    fireEvent.keyDown(bar, { key: 'Enter' });
    expect(onRun).toHaveBeenCalledWith(expect.objectContaining({ id: 'new-note' }));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(field);
  });

  it('Alt+letter opens a menu by its mnemonic, Right enters a submenu', () => {
    const { bar, onRun } = setup();
    act(() => {
      fireEvent.keyDown(window, { key: 'f', code: 'KeyF', altKey: true });
    });
    expect(top(0).getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(bar, { key: 'ArrowDown' });
    fireEvent.keyDown(bar, { key: 'ArrowRight' });
    expect(screen.getAllByRole('menu')).toHaveLength(2);
    fireEvent.keyDown(bar, { key: 'ArrowDown' });
    fireEvent.keyDown(bar, { key: ' ' });
    expect(onRun).toHaveBeenCalledWith(expect.objectContaining({ id: 'md' }));
  });

  it('Right on a plain entry moves to the next menu, with checkmarks and radio state', () => {
    const { bar } = setup();
    act(() => alt());
    fireEvent.keyDown(bar, { key: 'Enter' });
    fireEvent.keyDown(bar, { key: 'ArrowRight' });
    expect(top(1).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('menuitemcheckbox').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('menuitemradio').getAttribute('aria-checked')).toBe('false');
  });

  it('Escape steps back to the bar and then closes it', () => {
    const { bar, field } = setup();
    act(() => alt());
    fireEvent.keyDown(bar, { key: 'ArrowDown' });
    fireEvent.keyDown(bar, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(bar.getAttribute('aria-activedescendant')).toBe('mb-top-0');
    fireEvent.keyDown(bar, { key: 'Escape' });
    expect(bar.getAttribute('aria-activedescendant')).toBeNull();
    expect(document.activeElement).toBe(field);
  });

  it('opens on click and runs an entry on click; disabled entries do nothing', () => {
    const { onRun } = setup();
    fireEvent.click(screen.getByRole('menuitem', { name: 'View' }));
    fireEvent.click(screen.getByText('Zoom In'));
    expect(onRun).toHaveBeenCalledWith(expect.objectContaining({ id: 'zoom' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'File' }));
    fireEvent.click(screen.getByText('Print'));
    expect(onRun).toHaveBeenCalledTimes(1);
  });

  it('Alt with another key (Alt+Left) does not open the bar', () => {
    const { bar } = setup();
    act(() => {
      fireEvent.keyDown(window, { key: 'Alt', code: 'AltLeft', altKey: true });
      fireEvent.keyDown(window, { key: 'ArrowLeft', code: 'ArrowLeft', altKey: true });
      fireEvent.keyUp(window, { key: 'Alt', code: 'AltLeft' });
    });
    expect(document.activeElement).not.toBe(bar);
  });

  it('folds into one menu button that holds every menu as a submenu', () => {
    const onRun = vi.fn();
    render(<MenuBar menus={MENUS} onRun={onRun} folded />);
    const tops = screen.getAllByRole('menuitem');
    expect(tops).toHaveLength(1);
    fireEvent.click(tops[0]!);
    expect(screen.getByRole('menu').textContent).toContain('File');
    expect(screen.getByRole('menu').textContent).toContain('View');
  });
});
