// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => undefined }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => undefined, emit: async () => undefined }));

const { TaskChecklist } = await import('./TaskChecklist');
const { useSettings } = await import('../store');
const { useSession } = await import('../sessions/sessions');
const { useFocusMode } = await import('../appearance/focusMode');
const { newTask, taskDef } = await import('./model');

const sermon = (done: string[] = ['passage']) => ({ ...newTask(taskDef('sermon')!, 'Joh 3', { book: 43, chapter: 3 }, 1), done });

beforeEach(() => {
  useSettings.setState({ uiLang: 'en' });
  useSession.setState({ meta: { parts: [], task: sermon() } });
  useFocusMode.setState({ active: false });
});
afterEach(cleanup);

describe('task checklist', () => {
  it('shows nothing without a task', () => {
    useSession.setState({ meta: { parts: [] } });
    const { container } = render(<TaskChecklist />);
    expect(container.innerHTML).toBe('');
  });

  it('lists the steps with what is done, and ticks and unticks by hand (English)', () => {
    render(<TaskChecklist />);
    expect(screen.getByRole('complementary', { name: 'Next steps: Prepare a sermon' })).toBeTruthy();
    expect(screen.getByText('1 of 4')).toBeTruthy();
    const passage = screen.getByRole('checkbox', { name: 'Sermon text opened' }) as HTMLInputElement;
    const outline = screen.getByRole('checkbox', { name: 'Outline started' }) as HTMLInputElement;
    expect(passage.checked).toBe(true);
    expect(outline.checked).toBe(false);
    fireEvent.click(outline);
    expect((screen.getByRole('checkbox', { name: 'Outline started' }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText('2 of 4')).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Sermon text opened' }));
    expect(useSession.getState().meta.task).toMatchObject({ done: ['outline'], off: ['passage'] });
  });

  it('says when everything is done', () => {
    useSession.setState({ meta: { parts: [], task: sermon(['passage', 'crossrefs', 'word', 'outline']) } });
    render(<TaskChecklist />);
    expect(screen.getByText('All done.')).toBeTruthy();
  });

  it('folds to its title line and closes for good', () => {
    render(<TaskChecklist />);
    fireEvent.click(screen.getByRole('button', { name: 'Fold checklist' }));
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(useSession.getState().meta.task).toMatchObject({ collapsed: true });
    fireEvent.click(screen.getByRole('button', { name: 'Unfold checklist' }));
    expect(screen.getAllByRole('checkbox')).toHaveLength(4);
    fireEvent.click(screen.getByRole('button', { name: 'Close checklist' }));
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(useSession.getState().meta.task).toBeUndefined();
  });

  it('stays out of focus mode', () => {
    render(<TaskChecklist />);
    act(() => useFocusMode.setState({ active: true }));
    expect(screen.queryByRole('complementary')).toBeNull();
  });

  it('speaks German and Polish', () => {
    useSettings.setState({ uiLang: 'de' });
    const { unmount } = render(<TaskChecklist />);
    expect(screen.getByRole('complementary', { name: 'Nächste Schritte: Predigt vorbereiten' })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Gliederung begonnen' })).toBeTruthy();
    expect(screen.getByText('1 von 4')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Checkliste schließen' })).toBeTruthy();
    unmount();
    useSettings.setState({ uiLang: 'pl' });
    render(<TaskChecklist />);
    expect(screen.getByRole('complementary', { name: 'Następne kroki: Przygotuj kazanie' })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Konspekt rozpoczęty' })).toBeTruthy();
    expect(screen.getByText('1 z 4')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Zamknij listę' })).toBeTruthy();
  });
});
