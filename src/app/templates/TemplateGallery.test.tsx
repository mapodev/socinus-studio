// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { DockviewApi, SerializedDockview } from 'dockview-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
const applied = vi.hoisted(() => ({ builtin: [] as string[], user: [] as string[] }));
vi.mock('./apply', () => ({
  applyTemplate: (id: string) => applied.builtin.push(id),
  applyUserTemplate: (name: string) => applied.user.push(name),
}));

const { setDockApi } = await import('../workspaceApi');
await import('../undo/handlers/layout');
const { listSaved } = await import('../layouts');
const { useUi } = await import('../ui');
const { useSettings } = await import('../store');
const { registerAction } = await import('../actions');
const { useTemplateGallery, openTemplateGallery } = await import('./store');
const { TemplateGallery } = await import('./TemplateGallery');

/** A dock that only answers what saving a template asks: its panels and its layout. */
const json: SerializedDockview = {
  grid: {
    root: { type: 'branch', size: 600, data: [{ type: 'leaf', size: 900, data: { views: ['reader-1'], activeView: 'reader-1', id: '1' } }] },
    width: 900,
    height: 600,
    orientation: 'HORIZONTAL' as SerializedDockview['grid']['orientation'],
  },
  panels: { 'reader-1': { id: 'reader-1', contentComponent: 'reader', title: 'Bibel', params: { group: 'A', version: 'KJV' } } },
};
const dock = { panels: [{ id: 'reader-1' }], toJSON: () => json } as unknown as DockviewApi;

const cards = () => [...document.querySelectorAll<HTMLButtonElement>('.tpl-card')];
const card = (key: string) => document.querySelector<HTMLButtonElement>(`.tpl-card[data-template="${key}"]`)!;
const button = (name: string | RegExp) => screen.getByRole('button', { name });

beforeEach(() => {
  localStorage.clear();
  invoke.mockReset();
  invoke.mockResolvedValue(undefined);
  Object.assign(window, { __TAURI_INTERNALS__: {} });
  useSettings.setState({ uiLang: 'en' });
  useUi.setState({ notice: null });
  applied.builtin.length = 0;
  applied.user.length = 0;
  setDockApi(dock);
  // Reduced motion: the dialog closes at once (no exit animation to wait for).
  window.matchMedia = ((q: string) => ({ matches: q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
});

afterEach(() => {
  cleanup();
  act(() => useTemplateGallery.getState().close());
});

function show(selected?: Parameters<typeof openTemplateGallery>[0]) {
  act(() => openTemplateGallery(selected));
  return render(<TemplateGallery />);
}

describe('template gallery', () => {
  it('shows the seven built-in templates, each with a preview of its arrangement', () => {
    show();
    expect(screen.getByRole('dialog', { name: 'Workspace templates' })).toBeTruthy();
    expect(cards().map((c) => c.dataset.template)).toEqual(['b:study', 'b:parallel', 'b:exegesis', 'b:wordstudy', 'b:works', 'b:sermon', 'b:live']);
    for (const c of cards()) {
      const svg = c.querySelector('svg.tpl-thumb')!;
      expect(svg.getAttribute('role')).toBe('img');
      expect(svg.querySelectorAll('.tpl-group').length).toBeGreaterThan(0);
    }
    // Parallel previews one group whose reader shows three panes with their editions.
    act(() => fireEvent.click(card('b:parallel')));
    const detail = document.querySelector('.tpl-preview svg')!;
    expect(detail.querySelectorAll('.tpl-group')).toHaveLength(1);
    expect([...detail.querySelectorAll('.tpl-pane-label')].map((l) => l.textContent)).toEqual(['LUT1912', 'RNT1630', 'KJV']);
    // Sermon preparation: five groups' worth of panels, linked in group A.
    act(() => fireEvent.click(card('b:sermon')));
    expect(document.querySelector('.tpl-about-title')!.textContent).toContain('Sermon preparation');
    expect([...document.querySelectorAll('.tpl-chip')].map((c) => c.textContent!.trim())).toHaveLength(5);
    expect(document.querySelector('.tpl-linked')).toBeTruthy();
    expect(screen.getByText('My templates')).toBeTruthy();
    expect(document.querySelector('.tpl-empty')).toBeTruthy();
  });

  it('applies the selected template (Apply, Return or a double click) and closes', () => {
    show('b:sermon');
    act(() => fireEvent.click(button(/^Apply/)));
    expect(applied.builtin).toEqual(['sermon']);
    expect(useTemplateGallery.getState().open).toBe(false);
    cleanup();
    show();
    act(() => fireEvent.keyDown(card('b:works'), { key: 'Enter' }));
    expect(applied.builtin).toEqual(['sermon', 'works']);
    cleanup();
    show();
    act(() => fireEvent.doubleClick(card('b:exegesis')));
    expect(applied.builtin).toEqual(['sermon', 'works', 'exegesis']);
  });

  it('Live offers "Open Live Studio", which runs the live-studio action', () => {
    const run = vi.fn();
    registerAction('live-studio', { labelKey: 'action.liveStudio', run });
    show('b:live');
    act(() => fireEvent.click(button(/Open Live Studio/)));
    expect(run).toHaveBeenCalledTimes(1);
    expect(applied.builtin).toEqual([]);
  });

  it('saves the current workspace, renames it, and deletes it with Undo offered', async () => {
    invoke.mockImplementation((cmd: string) => Promise.resolve(cmd === 'undo_record_ui' ? 41 : undefined));
    show();
    act(() => fireEvent.click(button(/Save current workspace/)));
    const input = screen.getByRole('textbox', { name: 'Template name' }) as HTMLInputElement;
    expect(input.value).toBe('My workspace 1');
    act(() => fireEvent.change(input, { target: { value: 'Romans' } }));
    act(() => fireEvent.submit(input.form!));
    expect(listSaved().map((l) => l.name)).toEqual(['Romans']);
    expect(card('u:Romans')).toBeTruthy();
    expect(card('u:Romans').getAttribute('aria-pressed')).toBe('true');
    expect(useUi.getState().notice?.text).toContain('Romans');

    // Saving under a taken name says it replaces.
    act(() => fireEvent.click(button(/Save current workspace/)));
    act(() => fireEvent.change(screen.getByRole('textbox', { name: 'Template name' }), { target: { value: 'Romans' } }));
    expect(document.querySelector('.tpl-name-hint')!.textContent).toMatch(/replace/i);
    expect(button(/^Replace/)).toBeTruthy();
    act(() => fireEvent.click(button(/^Cancel/)));

    act(() => fireEvent.click(button(/^Rename/)));
    act(() => fireEvent.change(screen.getByRole('textbox', { name: 'Template name' }), { target: { value: 'Romans study' } }));
    act(() => fireEvent.submit(screen.getByRole('textbox', { name: 'Template name' }).closest('form')!));
    expect(listSaved().map((l) => l.name)).toEqual(['Romans study']);
    expect(card('u:Romans study').getAttribute('aria-pressed')).toBe('true');

    await act(async () => fireEvent.click(button(/^Delete/)));
    expect(listSaved()).toEqual([]);
    const notice = useUi.getState().notice!;
    expect(notice.text).toContain('Romans study');
    expect(notice.action?.label).toBe('Undo');
    expect(card('b:study').getAttribute('aria-pressed')).toBe('true');

    // "Undo" undoes exactly the recorded deletion, not whatever ⌘Z would undo now.
    invoke.mockClear();
    await act(async () => notice.action!.run());
    expect(invoke).toHaveBeenCalledWith('undo_entry', expect.objectContaining({ id: 41 }));
    expect(invoke.mock.calls.some(([cmd]) => cmd === 'undo_step')).toBe(false);
  });

  it('offers no Undo for a deletion that was not recorded', async () => {
    localStorage.setItem('sozzini.layouts', JSON.stringify([{ name: 'Galatians', json }]));
    invoke.mockImplementation((cmd: string) => (cmd === 'undo_record_ui' ? Promise.reject(new Error('busy')) : Promise.resolve(undefined)));
    show('u:Galatians');
    await act(async () => fireEvent.click(button(/^Delete/)));
    expect(listSaved()).toEqual([]);
    expect(useUi.getState().notice?.text).toContain('Galatians');
    expect(useUi.getState().notice?.action).toBeUndefined();
  });

  it('treats a name that differs only in spaces as taken, and says so when saving fails', () => {
    localStorage.setItem('sozzini.layouts', JSON.stringify([{ name: 'Romans study', json }, { name: 'Acts', json }]));
    show('u:Acts');
    act(() => fireEvent.click(button(/^Rename/)));
    act(() => fireEvent.change(screen.getByRole('textbox', { name: 'Template name' }), { target: { value: '  Romans   study ' } }));
    expect(document.querySelector('.tpl-name-hint')!.textContent).toMatch(/another template/i);
    act(() => fireEvent.submit(screen.getByRole('textbox', { name: 'Template name' }).closest('form')!));
    expect(listSaved().map((l) => l.name)).toEqual(['Romans study', 'Acts']);
    act(() => fireEvent.click(button(/^Cancel/)));

    // Nothing open to save: the form says why instead of closing silently.
    setDockApi({ panels: [], toJSON: () => json } as unknown as DockviewApi);
    act(() => fireEvent.click(button(/Save current workspace/)));
    act(() => fireEvent.submit(screen.getByRole('textbox', { name: 'Template name' }).closest('form')!));
    expect(useUi.getState().notice).toMatchObject({ error: true });
    expect(useUi.getState().notice?.text).toMatch(/could not be saved/);
    expect(listSaved().map((l) => l.name)).toEqual(['Romans study', 'Acts']);
  });

  it('applies one of my templates by name', () => {
    localStorage.setItem('sozzini.layouts', JSON.stringify([{ name: 'Galatians', json }]));
    show('u:Galatians');
    expect(document.querySelector('.tpl-card-sub')).toBeTruthy();
    expect(card('u:Galatians').textContent).toContain('1 panel');
    act(() => fireEvent.click(button(/^Apply/)));
    expect(applied.user).toEqual(['Galatians']);
  });

  it('imports a file and selects it; a refused file says why', async () => {
    const good = JSON.stringify({ format: 'socinus-studio-template', version: 1, name: 'Shared', layout: { kind: 'group', panels: [{ component: 'reader' }] } });
    invoke.mockImplementation(async (cmd: string) => (cmd === 'template_pick' ? { path: '/x/shared.json', text: good } : undefined));
    show();
    await act(async () => {
      fireEvent.click(button(/^Import/));
    });
    expect(listSaved().map((l) => l.name)).toEqual(['Shared']);
    expect(card('u:Shared').getAttribute('aria-pressed')).toBe('true');

    const bad = JSON.stringify({ format: 'socinus-studio-template', version: 1, name: 'Bad', layout: { kind: 'group', panels: [{ component: 'evil' }] } });
    invoke.mockImplementation(async (cmd: string) => (cmd === 'template_pick' ? { path: '/x/bad.json', text: bad } : undefined));
    await act(async () => {
      fireEvent.click(button(/^Import/));
    });
    expect(useUi.getState().notice).toMatchObject({ error: true });
    expect(useUi.getState().notice!.text).toContain('evil');
    expect(listSaved().map((l) => l.name)).toEqual(['Shared']);
  });

  it('Escape closes', () => {
    show();
    act(() => fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' }));
    expect(useTemplateGallery.getState().open).toBe(false);
  });
});
