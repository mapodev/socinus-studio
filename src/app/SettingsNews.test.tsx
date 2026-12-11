// @vitest-environment happy-dom
/** QA 0.4.0 round 4 (deferred): the English change log under "Neuigkeiten" gets a note in the UI language. */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useSettings } from './store';
import { News } from './SettingsDialog';

afterEach(() => cleanup());

describe('What’s new', () => {
  it('explains in German and Polish that the list is English and marks it as English', () => {
    useSettings.setState({ uiLang: 'de' });
    const { container } = render(<News />);
    expect(screen.getByRole('note').textContent).toMatch(/nur auf Englisch/);
    expect(container.querySelector('[lang="en"]')?.textContent).toMatch(/Changelog/);
    cleanup();
    useSettings.setState({ uiLang: 'pl' });
    render(<News />);
    expect(screen.getByRole('note').textContent).toMatch(/tylko po angielsku/);
  });

  it('shows no note in English', () => {
    useSettings.setState({ uiLang: 'en' });
    render(<News />);
    expect(screen.queryByRole('note')).toBeNull();
  });
});
