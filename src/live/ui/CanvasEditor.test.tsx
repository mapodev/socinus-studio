// @vitest-environment happy-dom
/**
 * Canvas editor (1.0.0 package B): selection, drag, resize, crop, rotate, nudge, snapping guides,
 * per-format layouts, item menu, layer and scene lists, and the editor's own undo — the window's
 * ⌘Z/Ctrl+Z never reach the app timeline (they are always taken and prevented here).
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PLATFORM } from '../../app/platform';
import { useSettings } from '../../app/store';
import type { LiveSettings } from '../../ipc/api';
import { editedScene } from '../scene/edit';
import type { ItemLayout } from '../scene/model';
import { createLiveStore, LiveStoreContext, type LiveStore } from '../store';
import { setStudioMode } from '../studio';
import { CanvasEditor, EditorToolbar } from './CanvasEditor';
import { LayersPanel } from './LayersPanel';
import { ScenesPanel } from './ScenesPanel';

const settings = (): LiveSettings => ({
  config: { destinations: [], video: '720p30' },
  keys: [],
  presets: [],
  platform: { supported: true, reason: null, os: 'macos', version: '15.0' },
  movedKeys: [],
});

/** The overlay is 1280×720 on screen: preview pixels = canvas pixels of the 16:9 format. */
const rect = (w: number, h: number) => ({ x: 0, y: 0, left: 0, top: 0, width: w, height: h, right: w, bottom: h, toJSON: () => ({}) }) as DOMRect;

beforeEach(() => {
  useSettings.setState({ uiLang: 'en' });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('live-editor') ? rect(1280, 720) : rect(0, 0);
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** The default show with the verse layer as a 320×180 box at 320,180 (centre 480,270). */
function setup(): { store: LiveStore; overlay: HTMLElement } {
  const store = createLiveStore(settings());
  const show = store.getState().show;
  const box: ItemLayout = { x: 0.25, y: 0.25, w: 0.25, h: 0.25, rotation: 0, crop: { l: 0, t: 0, r: 0, b: 0 }, fit: 'stretch', hidden: false };
  store.setState({ show: { ...show, scenes: [{ ...show.scenes[0]!, items: [show.scenes[0]!.items[0]!, { ...show.scenes[0]!.items[1]!, layouts: { landscape: box } }] }] } });
  render(
    <LiveStoreContext value={store}>
      <EditorToolbar />
      <div className="live-canvas-wrap">
        <CanvasEditor />
      </div>
      <div className="live-dock">
        <ScenesPanel />
        <LayersPanel />
      </div>
    </LiveStoreContext>,
  );
  return { store, overlay: screen.getByRole('application') };
}

const verse = (store: LiveStore) => editedScene(store.getState().show).items.find((i) => i.id === 'item-verse')!;
const px = (store: LiveStore, format = 'landscape') => {
  const l = verse(store).layouts[format]!;
  const [w, h] = format === 'landscape' ? [1280, 720] : [720, 1280];
  return { x: +(l.x * w).toFixed(3), y: +(l.y * h).toFixed(3), w: +(l.w * w).toFixed(3), h: +(l.h * h).toFixed(3), rotation: +l.rotation.toFixed(3) };
};
const mod = PLATFORM === 'macos' ? { metaKey: true } : { ctrlKey: true };

function drag(el: HTMLElement, from: [number, number], to: [number, number], opts: { altKey?: boolean; shiftKey?: boolean; release?: boolean } = {}) {
  fireEvent.pointerDown(el, { clientX: from[0], clientY: from[1], button: 0, pointerId: 1, altKey: opts.altKey });
  fireEvent.pointerMove(el, { clientX: to[0], clientY: to[1], pointerId: 1, altKey: opts.altKey, shiftKey: opts.shiftKey });
  if (opts.release !== false) fireEvent.pointerUp(el, { clientX: to[0], clientY: to[1], pointerId: 1 });
}

describe('canvas editor overlay', () => {
  it('selects by click and moves by drag; undo/redo with the shortcut, never the app timeline', () => {
    const { store, overlay } = setup();
    fireEvent.pointerDown(overlay, { clientX: 400, clientY: 250, button: 0, pointerId: 1 });
    fireEvent.pointerUp(overlay, { clientX: 400, clientY: 250, pointerId: 1 });
    expect(store.getState().editor.selected).toBe('item-verse');
    // A click is no edit.
    expect(store.getState().editor.history.past).toHaveLength(0);
    drag(overlay, [400, 250], [500, 230]);
    expect(px(store)).toMatchObject({ x: 420, y: 160, w: 320, h: 180 });
    expect(store.getState().editor.history.past).toHaveLength(1);

    expect(fireEvent.keyDown(window, { key: 'z', ...mod })).toBe(false);
    expect(px(store)).toMatchObject({ x: 320, y: 180 });
    expect(fireEvent.keyDown(window, { key: 'z', shiftKey: true, ...mod })).toBe(false);
    expect(px(store)).toMatchObject({ x: 420, y: 160 });
  });

  it('selects the item under the pointer (the camera outside the verse box)', () => {
    const { store, overlay } = setup();
    fireEvent.pointerDown(overlay, { clientX: 100, clientY: 600, button: 0, pointerId: 1 });
    expect(store.getState().editor.selected).toBe('item-camera');
  });

  it('snaps to the centre line and shows the guide while dragging', () => {
    const { store, overlay } = setup();
    // Box centre 480 + 157 = 637 → snaps to 640.
    drag(overlay, [400, 250], [557, 250], { release: false });
    expect(px(store).x).toBe(480);
    expect(overlay.querySelector('.live-editor-guide.is-centre')).not.toBeNull();
    fireEvent.pointerUp(overlay, { clientX: 557, clientY: 250, pointerId: 1 });
    expect(overlay.querySelector('.live-editor-guide')).toBeNull();
    // Snapping off: exactly where dropped.
    act(() => store.setState((s) => ({ editor: { ...s.editor, snap: false } })));
    drag(overlay, [600, 250], [597, 250]);
    expect(px(store).x).toBe(477);
  });

  it('resizes with a corner (Shift keeps the aspect), crops with Alt and rotates with the round handle', () => {
    const { store, overlay } = setup();
    fireEvent.pointerDown(overlay, { clientX: 400, clientY: 250, button: 0, pointerId: 1 });
    fireEvent.pointerUp(overlay, { clientX: 400, clientY: 250, pointerId: 1 });
    act(() => store.setState((s) => ({ editor: { ...s.editor, snap: false } })));
    // se corner at 640,360, grabbed 2 px off.
    drag(overlay, [638, 358], [698, 398]);
    expect(px(store)).toMatchObject({ x: 320, y: 180, w: 380, h: 220 });
    drag(overlay, [700, 400], [840, 400], { shiftKey: true });
    expect(px(store).w).toBe(520);
    expect(px(store).h).toBeCloseTo(301.053, 2);

    // Alt on the e handle crops: the edge moves in, the scale stays.
    const right = 320 + 520;
    const midY = 180 + px(store).h / 2;
    drag(overlay, [right, midY], [right - 130, midY], { altKey: true });
    expect(px(store).w).toBe(390);
    expect(verse(store).layouts.landscape!.crop.r).toBeCloseTo(0.25, 9);

    // The round handle sits 26 px above the top edge's middle.
    const cx = 320 + 390 / 2;
    drag(overlay, [cx, 180 - 26], [cx + 300, 180 + px(store).h / 2]);
    expect(px(store).rotation).toBe(90);
    expect(store.getState().editor.history.past).toHaveLength(4);
  });

  it('nudges with the arrow keys (Shift ×10) as one undo step, cancels a drag with Escape', () => {
    const { store, overlay } = setup();
    fireEvent.pointerDown(overlay, { clientX: 400, clientY: 250, button: 0, pointerId: 1 });
    fireEvent.pointerUp(overlay, { clientX: 400, clientY: 250, pointerId: 1 });
    fireEvent.keyDown(overlay, { key: 'ArrowRight' });
    fireEvent.keyDown(overlay, { key: 'ArrowDown', shiftKey: true });
    expect(px(store)).toMatchObject({ x: 321, y: 190 });
    expect(store.getState().editor.history.past).toHaveLength(1);

    act(() => store.setState((s) => ({ editor: { ...s.editor, snap: false } })));
    drag(overlay, [400, 250], [450, 250], { release: false });
    expect(px(store).x).toBe(371);
    fireEvent.keyDown(overlay, { key: 'Escape' });
    expect(px(store).x).toBe(321);
    expect(store.getState().editor.history.past).toHaveLength(1);
    expect(store.getState().editor.history.future).toHaveLength(0);
    fireEvent.pointerUp(overlay, { clientX: 450, clientY: 250, pointerId: 1 });

    fireEvent.keyDown(overlay, { key: 'Delete' });
    expect(editedScene(store.getState().show).items.map((i) => i.id)).toEqual(['item-camera']);
    expect(store.getState().editor.selected).toBeNull();
  });

  it('edits the 9:16 layout on its own; a derived layout follows 16:9 until edited', () => {
    const { store, overlay } = setup();
    fireEvent.click(screen.getByRole('button', { name: /^9:16/ }));
    expect(store.getState().editor.formatId).toBe('portrait');
    // Derived 9:16 box: 180×101.25 centred at 270,480 → on screen (scale 0.5625, x offset 437.5) at 589.4,270.
    fireEvent.pointerDown(overlay, { clientX: 589, clientY: 270, button: 0, pointerId: 1 });
    fireEvent.pointerUp(overlay, { clientX: 589, clientY: 270, pointerId: 1 });
    expect(store.getState().editor.selected).toBe('item-verse');
    expect(screen.getByText('Follows 16:9')).toBeTruthy();
    act(() => store.setState((s) => ({ editor: { ...s.editor, snap: false } })));
    drag(overlay, [589, 270], [589 + 56.25, 270]);
    expect(px(store, 'portrait')).toMatchObject({ x: 280, w: 180 });
    expect(px(store)).toMatchObject({ x: 320, y: 180, w: 320, h: 180 });
    expect(screen.queryByText('Follows 16:9')).toBeNull();
    // Back on 16:9 nothing moved.
    fireEvent.click(screen.getByRole('button', { name: /^16:9/ }));
    expect(store.getState().editor.formatId).toBe('landscape');
  });

  it('runs transform actions from the item menu and the toolbar', () => {
    const { store, overlay } = setup();
    fireEvent.contextMenu(overlay, { clientX: 400, clientY: 250 });
    const menu = screen.getByRole('menu', { name: 'Layer Bible verse' });
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Transform' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rotate 90° clockwise' }));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(px(store).rotation).toBe(90);
    fireEvent.click(screen.getByRole('button', { name: 'Fill canvas' }));
    // Turned a quarter, the box swaps its sides to cover the canvas.
    expect(px(store)).toMatchObject({ x: 280, y: -280, w: 720, h: 1280 });
    expect(verse(store).layouts.landscape!.fit).toBe('fill');
    fireEvent.click(screen.getByRole('button', { name: 'Reset transform' }));
    expect(px(store)).toMatchObject({ x: 0, y: 0, w: 1280, h: 720, rotation: 0 });
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(px(store).rotation).toBe(90);
    // Locked: no transform from the toolbar.
    fireEvent.contextMenu(overlay, { clientX: 400, clientY: 250 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Lock' }));
    expect(verse(store).locked).toBe(true);
    expect((screen.getByRole('button', { name: 'Centre' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('lets a text field undo its own typing', () => {
    const { store } = setup();
    const exec = vi.fn(() => true);
    Object.defineProperty(document, 'execCommand', { configurable: true, value: exec });
    const field = document.createElement('input');
    document.body.appendChild(field);
    field.focus();
    const before = store.getState().show;
    expect(fireEvent.keyDown(field, { key: 'z', ...mod })).toBe(false);
    expect(exec).toHaveBeenCalledWith('undo');
    expect(store.getState().show).toBe(before);
    field.remove();
  });
});

describe('layers panel', () => {
  it('lists layers front first with eye, lock, rename, reorder and remove', () => {
    const { store } = setup();
    const list = screen.getByRole('list', { name: 'Layers' });
    const names = () => within(list).getAllByRole('button', { name: /^(Bible verse|Camera|Lower third)$/ }).map((b) => b.textContent);
    expect(names()).toEqual(['Bible verse', 'Camera']);

    fireEvent.click(within(list).getByRole('button', { name: 'Bible verse visible' }));
    expect(verse(store).visible).toBe(false);
    fireEvent.click(within(list).getByRole('button', { name: 'Bible verse locked' }));
    expect(verse(store).locked).toBe(true);

    fireEvent.doubleClick(within(list).getByRole('button', { name: 'Bible verse' }));
    const field = within(list).getByRole('textbox', { name: 'Layer name' });
    fireEvent.change(field, { target: { value: 'Lower third' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(verse(store).name).toBe('Lower third');

    fireEvent.keyDown(within(list).getByRole('button', { name: 'Lower third' }), { key: 'ArrowDown', altKey: true });
    expect(names()).toEqual(['Camera', 'Lower third']);
    expect(editedScene(store.getState().show).items.map((i) => i.id)).toEqual(['item-verse', 'item-camera']);

    fireEvent.click(within(list).getByRole('button', { name: 'Camera' }));
    expect(store.getState().editor.selected).toBe('item-camera');
    fireEvent.click(screen.getByRole('button', { name: 'Remove layer' }));
    expect(names()).toEqual(['Lower third']);
    // Five steps, all undoable.
    for (let i = 0; i < 5; i++) fireEvent.keyDown(window, { key: 'z', ...mod });
    expect(names()).toEqual(['Bible verse', 'Camera']);
    expect(verse(store)).toMatchObject({ visible: true, locked: false, name: '' });
  });

  it('keeps the add-source button disabled until the sources package provides it', async () => {
    setup();
    const add = screen.getByRole('button', { name: 'Add source (not available yet)' }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    const { provideAddSource } = await import('./LayersPanel');
    const opened: string[] = [];
    act(() => provideAddSource((sceneId) => opened.push(sceneId)));
    fireEvent.click(screen.getByRole('button', { name: 'Add source' }));
    expect(opened).toEqual(['scene-1']);
    act(() => provideAddSource(null));
  });
});

describe('scenes panel', () => {
  it('adds (and switches off air), duplicates, renames, reorders, switches and removes scenes', () => {
    const { store } = setup();
    const list = screen.getByRole('list', { name: 'Scenes' });
    const names = () => within(list).getAllByRole('button').map((b) => b.textContent);
    fireEvent.click(screen.getByRole('button', { name: 'Add scene' }));
    expect(names()).toEqual(['Scene 1', 'Scene 2']);
    const s2 = store.getState().show.scenes[1]!.id;
    expect(store.getState().show.programSceneId).toBe(s2);
    // The layers panel shows the new, empty scene.
    expect(screen.getByText('This scene has no layers yet.')).toBeTruthy();

    fireEvent.click(within(list).getByRole('button', { name: 'Scene 1' }));
    expect(store.getState().show.programSceneId).toBe('scene-1');
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate scene' }));
    expect(names()).toEqual(['Scene 1', 'Scene 1 (copy)', 'Scene 2']);
    const copy = store.getState().show.scenes[1]!.id;
    expect(store.getState().show.programSceneId).toBe(copy);

    fireEvent.keyDown(within(list).getByRole('button', { name: 'Scene 2' }), { key: 'F2' });
    const field = within(list).getByRole('textbox', { name: 'Scene name' });
    fireEvent.change(field, { target: { value: 'Outro' } });
    fireEvent.blur(field);
    expect(names()).toEqual(['Scene 1', 'Scene 1 (copy)', 'Outro']);

    fireEvent.keyDown(within(list).getByRole('button', { name: 'Outro' }), { key: 'ArrowUp', altKey: true });
    expect(names()).toEqual(['Scene 1', 'Outro', 'Scene 1 (copy)']);

    fireEvent.contextMenu(within(list).getByRole('button', { name: 'Scene 1' }), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove scene' }));
    expect(names()).toEqual(['Outro', 'Scene 1 (copy)']);
    expect(store.getState().show.programSceneId).toBe(copy);

    fireEvent.keyDown(window, { key: 'z', ...mod });
    expect(names()).toEqual(['Scene 1', 'Outro', 'Scene 1 (copy)']);
  });

  it('does not remove the scene on air while live, and adds without switching', () => {
    const { store } = setup();
    act(() => store.setState({ phase: 'live' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add scene' }));
    expect(store.getState().show.programSceneId).toBe('scene-1');
    expect((screen.getByRole('button', { name: 'Remove scene' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Live')).toBeTruthy();
  });

  it('studio mode: a click cues the scene in the preview and the editor edits it; the program stays (package I)', () => {
    const { store } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Add scene' }));
    const s2 = store.getState().show.programSceneId;
    fireEvent.click(within(screen.getByRole('list', { name: 'Scenes' })).getByRole('button', { name: 'Scene 1' }));
    act(() => setStudioMode(store, true));
    const list = screen.getByRole('list', { name: 'Scenes' });
    fireEvent.click(within(list).getByRole('button', { name: /^Scene 2/ }));
    expect(store.getState().show.programSceneId).toBe('scene-1');
    expect(editedScene(store.getState().show).id).toBe(s2);
    expect(screen.getByText('This scene has no layers yet.')).toBeTruthy();
    expect(within(list).getByRole('button', { name: /^Scene 1/ }).textContent).toContain('Program');
    expect(within(list).getByRole('button', { name: /^Scene 2/ }).textContent).toContain('Preview');
    // Adding in studio mode cues the new scene; the program is untouched.
    fireEvent.click(screen.getByRole('button', { name: 'Add scene' }));
    expect(store.getState().show.programSceneId).toBe('scene-1');
    expect(editedScene(store.getState().show).name).toBe('Scene 3');
  });
});
