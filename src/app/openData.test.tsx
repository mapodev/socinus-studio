// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// QA 0.4.0 R2b-N5: panels that asked while the open data was being checked load again afterwards.
const events = vi.hoisted(() => ({ fire: null as null | ((available: boolean) => void) }));
vi.mock('../ipc/api', async (orig) => ({
  ...(await orig<typeof import('../ipc/api')>()),
  onOpenDataChanged: (cb: (available: boolean) => void) => {
    events.fire = cb;
    return Promise.resolve(() => undefined);
  },
}));

const { withBoundary } = await import('./log/PanelBoundary');

afterEach(cleanup);

let loads = 0;
function LexiconLike() {
  const [text, setText] = useState('loading');
  useEffect(() => {
    loads += 1;
    setText(`load ${loads}`);
  }, []);
  return <p>{text}</p>;
}

describe('open data check', () => {
  it('mounts open-data panels again when the check is done, others stay', async () => {
    const Reloading = withBoundary(LexiconLike, true);
    const Plain = withBoundary(() => <p>{`plain ${loads}`}</p>);
    render(
      <>
        <Reloading />
        <Plain />
      </>,
    );
    await act(async () => {});
    expect(screen.getByText('load 1')).toBeTruthy();
    expect(events.fire).not.toBeNull();
    await act(async () => events.fire!(true));
    expect(screen.getByText('load 2')).toBeTruthy();
    expect(screen.getByText('plain 0')).toBeTruthy();
  });
});
