// @vitest-environment happy-dom
/**
 * The sheets of the docks: outside the dock (dockview cuts fixed elements at a dock's edges), focus
 * in, kept and given back, Esc and a press outside. Whether they are really visible is checked in
 * the app (`scripts/release/flows/livestudio.mjs`): the test DOM has no layout.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Sheet } from './Sheet';

afterEach(cleanup);

const saved = vi.fn();

function Dock() {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  return (
    <div data-testid="dock">
      <button ref={opener} type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        Toggle
      </button>
      <button type="button">Other</button>
      {open ? (
        <Sheet className="x" label="Settings" opener={opener} onClose={() => setOpen(false)}>
          <button type="button">Close</button>
          <input aria-label="Name" defaultValue="" onBlur={(e) => saved(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && e.currentTarget.dataset.own && e.stopPropagation()} />
        </Sheet>
      ) : null}
    </div>
  );
}

async function open() {
  render(<Dock />);
  const toggle = screen.getByRole('button', { name: 'Toggle' });
  toggle.focus();
  await act(async () => void fireEvent.click(toggle));
  return { toggle, sheet: screen.getByRole('dialog', { name: 'Settings' }) };
}

describe('Sheet', () => {
  it('renders outside the dock, takes the focus and keeps Tab inside', async () => {
    const { sheet } = await open();
    expect(screen.getByTestId('dock').contains(sheet)).toBe(false);
    expect(sheet.parentElement).toBe(document.body);
    expect(document.activeElement).toBe(sheet);
    // Not modal: the Live Studio's hotkeys rest only under `aria-modal`.
    expect(sheet.getAttribute('aria-modal')).toBeNull();
    const close = screen.getByRole('button', { name: 'Close' });
    const name = screen.getByRole('textbox', { name: 'Name' });
    name.focus();
    fireEvent.keyDown(name, { key: 'Tab' });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(name);
  });

  it('Esc closes it, is used up, and the focus goes back to the button', async () => {
    const { toggle, sheet } = await open();
    let free = true;
    await act(async () => void (free = fireEvent.keyDown(sheet, { key: 'Escape' })));
    expect(free).toBe(false); // default prevented: nothing else acts on it
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(toggle);
  });

  it('leaves Esc to a field that uses it', async () => {
    await open();
    const name = screen.getByRole('textbox', { name: 'Name' });
    name.dataset.own = '1';
    await act(async () => void fireEvent.keyDown(name, { key: 'Escape' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('a press outside closes it after the field with the focus has saved', async () => {
    await open();
    const name = screen.getByRole('textbox', { name: 'Name' });
    await act(async () => void fireEvent.pointerDown(name));
    expect(screen.getByRole('dialog')).toBeTruthy();
    saved.mockClear();
    name.focus();
    fireEvent.change(name, { target: { value: 'Pulpit' } });
    await act(async () => void fireEvent.pointerDown(screen.getByRole('button', { name: 'Other' })));
    expect(saved).toHaveBeenCalledWith('Pulpit');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('its own button closes it (the press is not taken as outside and the click as a new opening)', async () => {
    const { toggle } = await open();
    await act(async () => void fireEvent.pointerDown(toggle));
    await act(async () => void fireEvent.click(toggle));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
