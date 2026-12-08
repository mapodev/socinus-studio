// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { trapTarget, useDialogFocus } from './focusTrap';

afterEach(cleanup);

function Dialog({ onClose, modal = true }: { onClose: () => void; modal?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useDialogFocus(ref, true, { onClose, modal });
  return (
    <div ref={ref} role="dialog" aria-label="d">
      <button type="button">first</button>
      <input aria-label="middle" />
      <button type="button" disabled>
        off
      </button>
      <button type="button">last</button>
    </div>
  );
}

function Host({ onClose = () => undefined }: { onClose?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>
        opener
      </button>
      {open && (
        <Dialog
          onClose={() => {
            onClose();
            setOpen(false);
          }}
        />
      )}
    </div>
  );
}

describe('trapTarget', () => {
  const a = document.createElement('button');
  const b = document.createElement('button');
  const c = document.createElement('button');
  it('wraps at both ends and leaves the middle to the browser', () => {
    expect(trapTarget([a, b, c], c, 1)).toBe(a);
    expect(trapTarget([a, b, c], a, -1)).toBe(c);
    expect(trapTarget([a, b, c], b, 1)).toBeNull();
    expect(trapTarget([a, b, c], null, 1)).toBe(a);
    expect(trapTarget([a, b, c], null, -1)).toBe(c);
    expect(trapTarget([], a, 1)).toBeNull();
  });
});

describe('useDialogFocus', () => {
  it('moves focus in, traps Tab, closes on Esc and restores focus', () => {
    const onClose = vi.fn();
    render(<Host onClose={onClose} />);
    const opener = screen.getByText('opener');
    opener.focus();
    fireEvent.click(opener);
    const first = screen.getByText('first');
    const last = screen.getByText('last');
    expect(document.activeElement).toBe(first);

    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);

    fireEvent.keyDown(last, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it('lets Tab leave a non-modal popover', () => {
    render(<Dialog onClose={() => undefined} modal={false} />);
    const last = screen.getByText('last');
    last.focus();
    const ev = fireEvent.keyDown(last, { key: 'Tab' });
    expect(ev).toBe(true); // not prevented
    expect(document.activeElement).toBe(last);
  });
});
