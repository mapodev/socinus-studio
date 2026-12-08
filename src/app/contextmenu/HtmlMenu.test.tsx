// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { closeHtmlMenu, popupHtml } from './HtmlMenu';
import type { MenuNode } from './types';

const item = (id: string, extra: Partial<Extract<MenuNode, { type: 'item' }>> = {}): MenuNode => ({ type: 'item', id, label: id, enabled: true, run: () => undefined, ...extra });

afterEach(() => {
  act(() => closeHtmlMenu());
  cleanup();
});

function open(nodes: MenuNode[]) {
  const onRun = vi.fn();
  act(() => popupHtml(nodes, onRun, { x: 10, y: 10 }));
  return onRun;
}

const focused = () => document.activeElement?.textContent;

describe('HTML context menu', () => {
  it('focuses the first enabled entry, skips info lines with the arrows and runs with Enter', () => {
    const onRun = open([item('Header', { enabled: false, run: undefined }), { type: 'separator' }, item('Copy'), item('Share')]);
    expect(focused()).toBe('Copy');
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(focused()).toBe('Share');
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(focused()).toBe('Copy');
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
    expect(onRun).toHaveBeenCalledWith(expect.objectContaining({ id: 'Copy' }));
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('opens a submenu with → and closes it with ←', () => {
    const onRun = open([item('Copy'), item('Present', { run: undefined, children: [item('Range'), item('Compare')] })]);
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(screen.getAllByRole('menu')).toHaveLength(2);
    expect(focused()).toBe('Range');
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
    expect(screen.getAllByRole('menu')).toHaveLength(1);
    expect(focused()).toBe('Present');
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    fireEvent.keyDown(document.activeElement!, { key: ' ' });
    expect(onRun).toHaveBeenCalledWith(expect.objectContaining({ id: 'Compare' }));
  });

  it('jumps by initial letter, shows checks and closes with Escape', () => {
    open([item('Copy'), item('Parallel', { checked: true }), item('Present')]);
    fireEvent.keyDown(document.activeElement!, { key: 'p' });
    expect(focused()).toBe('Parallel');
    expect(document.activeElement?.getAttribute('aria-checked')).toBe('true');
    fireEvent.keyDown(document.activeElement!, { key: 'p' });
    expect(focused()).toBe('Present');
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
