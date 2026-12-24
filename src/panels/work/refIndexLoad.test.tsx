// @vitest-environment happy-dom
/**
 * The scripture index of a work: a failed load of one work does not stick to the next one, and an
 * older answer arriving late never shows another work's index.
 */
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../../app/store';
import { translate } from '../../app/i18n';

const answers = vi.hoisted(() => new Map<number, { delay: number; fail?: boolean; n: number }>());

vi.mock('../../ipc/api', async (orig) => ({
  ...(await orig<typeof import('../../ipc/api')>()),
  api: {
    getWorkRefIndex: (workId: number) => {
      const a = answers.get(workId)!;
      const entries = Array.from({ length: a.n }, (_, i) => ({ canonFrom: 43_003_016 + i, canonTo: 43_003_016 + i, locations: [{ sectionId: 1, blockId: 1 }] }));
      return new Promise((resolve, reject) => setTimeout(() => (a.fail ? reject(new Error('index not available')) : resolve(entries)), a.delay));
    },
  },
}));

const { RefIndex } = await import('./RefIndex');

const summary = (n: number) => translate('en', 'work.refs.summary', { n, b: 1 });

beforeEach(() => useSettings.setState({ uiLang: 'en' }));
afterEach(() => {
  cleanup();
  answers.clear();
});

describe('work scripture index', () => {
  it('clears the error of the previous work', async () => {
    answers.set(1, { delay: 0, fail: true, n: 0 });
    answers.set(2, { delay: 0, n: 2 });
    const view = render(<RefIndex workId={1} onJump={() => undefined} />);
    await screen.findByText(/index not available/);
    view.rerender(<RefIndex workId={2} onJump={() => undefined} />);
    await screen.findByText(summary(2));
    expect(screen.queryByText(/index not available/)).toBeNull();
  });

  it('keeps the index of the work shown when an older answer arrives later', async () => {
    answers.set(1, { delay: 150, n: 5 });
    answers.set(2, { delay: 0, n: 2 });
    const view = render(<RefIndex workId={1} onJump={() => undefined} />);
    view.rerender(<RefIndex workId={2} onJump={() => undefined} />);
    await screen.findByText(summary(2));
    await act(async () => new Promise((r) => setTimeout(r, 250)));
    expect(screen.queryByText(summary(5))).toBeNull();
    expect(screen.getByText(summary(2))).toBeTruthy();
  });
});
