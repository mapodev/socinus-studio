// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => undefined }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => undefined, emit: async () => undefined }));
const started = vi.hoisted(() => [] as unknown[][]);
vi.mock('../../app/tasks/tasks', () => ({ startTask: (...a: unknown[]) => started.push(a) }));

const { TaskStarts } = await import('./TaskStarts');
const { useSettings } = await import('../../app/store');

beforeEach(() => {
  started.length = 0;
  useSettings.setState({ uiLang: 'en' });
});
afterEach(cleanup);

describe('Home › task starts', () => {
  it('offers the six tasks', () => {
    render(<TaskStarts />);
    expect(screen.getByRole('heading', { name: 'What would you like to do?' })).toBeTruthy();
    for (const name of ['Prepare a sermon', 'Study a passage', 'Research a doctrine or dispute', 'Read a Socinian work', 'Prepare a Bible study group', 'Plan a livestream']) {
      expect(screen.getByRole('button', { name: new RegExp(name) })).toBeTruthy();
    }
  });

  it('asks for a passage, refuses what is none and starts with the passage', () => {
    render(<TaskStarts />);
    fireEvent.click(screen.getByRole('button', { name: /Prepare a sermon/ }));
    const input = screen.getByRole('textbox', { name: 'Passage' });
    expect(input.getAttribute('placeholder')).toBe('e.g. John 1:1-14');
    fireEvent.change(input, { target: { value: 'grace' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(screen.getByRole('alert').textContent).toBe('Please enter a passage, e.g. Romans 8.');
    expect(started).toEqual([]);
    fireEvent.change(input, { target: { value: 'John 3:16' } });
    fireEvent.submit(input.closest('form')!);
    expect(started).toHaveLength(1);
    expect(started[0]![0]).toMatchObject({ id: 'sermon' });
    expect(started[0]!.slice(1)).toEqual(['John 3:16', { book: 43, chapter: 3, verse: 16 }]);
  });

  it('asks for a topic for a doctrine and nothing for a work; Cancel closes the form', () => {
    render(<TaskStarts />);
    fireEvent.click(screen.getByRole('button', { name: /Research a doctrine/ }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Topic' }), { target: { value: 'Trinity' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(started[0]!.slice(1)).toEqual(['Trinity', undefined]);
    fireEvent.click(screen.getByRole('button', { name: /Read a Socinian work/ }));
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText('The library opens; choose a work there.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
  });

  it('speaks German and Polish and reads passages the way they are written there', () => {
    useSettings.setState({ uiLang: 'de' });
    const { unmount } = render(<TaskStarts />);
    expect(screen.getByRole('heading', { name: 'Womit möchten Sie beginnen?' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Bibelstelle studieren/ }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Bibelstelle' }), { target: { value: 'Joh 1,14' } });
    fireEvent.click(screen.getByRole('button', { name: 'Starten' }));
    expect(started[0]!.slice(1)).toEqual(['Joh 1,14', { book: 43, chapter: 1, verse: 14 }]);
    unmount();
    useSettings.setState({ uiLang: 'pl' });
    render(<TaskStarts />);
    expect(screen.getByRole('heading', { name: 'Od czego chcesz zacząć?' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Zaplanuj transmisję/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Rozpocznij' }));
    expect(screen.getByRole('alert').textContent).toBe('Podaj fragment Biblii, np. Rz 8.');
    fireEvent.change(screen.getByRole('textbox', { name: 'Fragment Biblii' }), { target: { value: 'Ps 23' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rozpocznij' }));
    expect(started[1]!.slice(1)).toEqual(['Ps 23', { book: 19, chapter: 23 }]);
  });
});
