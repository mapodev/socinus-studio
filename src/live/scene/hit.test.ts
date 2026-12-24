import { describe, expect, it } from 'vitest';
import { videoSettings } from '../encode';
import { handlePoints, hitHandle, hitItem, sceneBoxes } from './hit';
import { defaultShow, type ItemLayout, type Scene } from './model';
import { fullCanvas } from './transform';

const show = defaultShow(videoSettings('1080p30'), videoSettings('1080p30', 'portrait'));
const [landscape, portrait] = show.formats as [(typeof show.formats)[0], (typeof show.formats)[0]];
const layout = (x: number, y: number, w: number, h: number, rotation = 0): ItemLayout => ({ ...fullCanvas('fit'), x, y, w, h, rotation, hidden: false });

const scene: Scene = {
  id: 's',
  name: '',
  items: [
    { id: 'bg', sourceId: 'camera-1', name: '', visible: true, locked: false, opacity: 1, layouts: { landscape: layout(0, 0, 1, 1) } },
    { id: 'box', sourceId: 'verse-1', name: '', visible: true, locked: false, opacity: 1, layouts: { landscape: layout(0.25, 0.25, 0.5, 0.5) } },
    { id: 'locked', sourceId: 'verse-1', name: '', visible: true, locked: true, opacity: 1, layouts: { landscape: layout(0, 0, 0.1, 0.1) } },
    { id: 'hidden', sourceId: 'verse-1', name: '', visible: false, locked: false, opacity: 1, layouts: { landscape: layout(0.9, 0.9, 0.1, 0.1) } },
  ],
};

describe('hitItem', () => {
  it('finds the topmost visible, unlocked item', () => {
    expect(hitItem(scene, landscape, show.formats, { x: 960, y: 540 })?.id).toBe('box');
    expect(hitItem(scene, landscape, show.formats, { x: 100, y: 900 })?.id).toBe('bg');
    // Over the locked and the hidden item the full-frame item below is hit.
    expect(hitItem(scene, landscape, show.formats, { x: 10, y: 10 })?.id).toBe('bg');
    expect(hitItem(scene, landscape, show.formats, { x: 1900, y: 1070 })?.id).toBe('bg');
  });

  it('respects rotation and per-format hiding', () => {
    const turned: Scene = { ...scene, items: [{ ...scene.items[1]!, layouts: { landscape: layout(0.25, 0.25, 0.5, 0.5, 45) } }] };
    // Top-left corner of the unrotated box is outside once it is turned.
    expect(hitItem(turned, landscape, show.formats, { x: 490, y: 280 })).toBeNull();
    expect(hitItem(turned, landscape, show.formats, { x: 960, y: 540 })?.id).toBe('box');
    const hiddenHere: Scene = { ...scene, items: [{ ...scene.items[1]!, layouts: { landscape: layout(0.25, 0.25, 0.5, 0.5), portrait: { ...layout(0, 0, 1, 1), hidden: true } } }] };
    expect(hitItem(hiddenHere, portrait, show.formats, { x: 540, y: 960 })).toBeNull();
  });

  it('lists the boxes of a derived layout in the other format', () => {
    const boxes = sceneBoxes(scene, portrait, show.formats);
    expect(boxes[0]!.rect).toEqual({ x: 0, y: 0, w: 1080, h: 1920 });
    expect(boxes.map((b) => b.drawn)).toEqual([true, true, true, false]);
  });
});

describe('handles', () => {
  const r = { x: 100, y: 100, w: 200, h: 100 };

  it('places eight resize handles and the rotation handle', () => {
    const p = handlePoints(r, 0, 30);
    expect(p.nw).toEqual({ x: 100, y: 100 });
    expect(p.e).toEqual({ x: 300, y: 150 });
    expect(p.s).toEqual({ x: 200, y: 200 });
    expect(p.rotate).toEqual({ x: 200, y: 70 });
  });

  it('finds the nearest handle within the radius', () => {
    expect(hitHandle(r, 0, { x: 103, y: 98 }, 6, 30)).toBe('nw');
    expect(hitHandle(r, 0, { x: 200, y: 72 }, 6, 30)).toBe('rotate');
    expect(hitHandle(r, 0, { x: 200, y: 150 }, 6, 30)).toBeNull();
  });

  it('turns the handles with the box', () => {
    // Turned by 180°, the top-left handle sits at the bottom-right corner.
    const p = handlePoints(r, 180, 30);
    expect(p.nw.x).toBeCloseTo(300, 6);
    expect(p.nw.y).toBeCloseTo(200, 6);
    expect(hitHandle(r, 180, { x: 299, y: 199 }, 6, 30)).toBe('nw');
  });
});
