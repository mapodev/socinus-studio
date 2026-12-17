// @vitest-environment happy-dom
/** `useT` keeps its identity while the language stays, so effects keyed on `t` run once. */
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { useT } from './i18n';
import { useSettings } from './store';

afterEach(() => {
  cleanup();
  act(() => useSettings.getState().setUiLang('de'));
});

describe('useT', () => {
  it('returns the same function across re-renders in one language', () => {
    act(() => useSettings.getState().setUiLang('de'));
    const { result, rerender } = renderHook(() => useT());
    const first = result.current;
    rerender();
    rerender();
    expect(result.current).toBe(first);
  });

  it('returns a new function when the language changes', () => {
    act(() => useSettings.getState().setUiLang('de'));
    const { result } = renderHook(() => useT());
    const de = result.current;
    act(() => useSettings.getState().setUiLang('en'));
    expect(result.current).not.toBe(de);
    expect(result.current('app.name')).toBe('Socinus Studio');
  });

  it('does not loop an effect that sets state and depends on t', async () => {
    let runs = 0;
    function Probe() {
      const t = useT();
      const [, setList] = useState<string[]>([]);
      useEffect(() => {
        runs++;
        if (runs > 50) return;
        void Promise.resolve([t('app.name')]).then(setList);
      }, [t]);
      return null;
    }
    render(<Probe />);
    for (let i = 0; i < 20; i++) await act(async () => undefined);
    expect(runs).toBe(1);
  });
});
