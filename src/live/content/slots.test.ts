/** Slots of studio content (package S3): found or made in the scene on air, re-laid on a new placement. */
import { describe, expect, it } from 'vitest';
import { videoSettings } from '../encode';
import { defaultShow, MAX_ITEMS, type LiveShow } from '../scene/model';
import { applyStyleToAll, ensureSlot, slotLayout, switchCardPlacement } from './slots';

const base = () => defaultShow(videoSettings('720p30'), videoSettings('720p30', 'portrait'));
let n = 0;
const req = (show: LiveShow, placement: 'lowerThird' | 'side' | 'full' = 'lowerThird') => ({ placement, sceneId: show.programSceneId, style: 'carmine' as const, name: '', destinations: [], newId: () => `id-${++n}` });

describe('slots', () => {
  it('makes a slot once, then finds it; shows a hidden one again', () => {
    const show = base();
    const first = ensureSlot(show, req(show))!;
    expect(first.show).not.toBe(show);
    const source = first.show.sources.find((s) => s.id === first.sourceId);
    expect(source).toMatchObject({ kind: 'card', placement: 'lowerThird', style: 'carmine' });
    const again = ensureSlot(first.show, req(first.show))!;
    expect(again.show).toBe(first.show);
    expect(again.sourceId).toBe(first.sourceId);
    const hidden: LiveShow = { ...first.show, scenes: first.show.scenes.map((s) => ({ ...s, items: s.items.map((i) => (i.sourceId === first.sourceId ? { ...i, visible: false } : i)) })) };
    const shown = ensureSlot(hidden, req(hidden))!;
    expect(shown.sourceId).toBe(first.sourceId);
    expect(shown.show.scenes[0]!.items.find((i) => i.sourceId === first.sourceId)!.visible).toBe(true);
    // Another placement is another slot.
    expect(ensureSlot(first.show, req(first.show, 'full'))!.sourceId).not.toBe(first.sourceId);
  });

  it('says no in a full scene', () => {
    const show = base();
    const full: LiveShow = { ...show, scenes: show.scenes.map((s) => ({ ...s, items: Array.from({ length: MAX_ITEMS }, (_, i) => ({ ...s.items[0]!, id: `i${i}` })) })) };
    expect(ensureSlot(full, req(full))).toBeNull();
  });

  it('lays out side slots on the right in 16:9 and low in 9:16', () => {
    const [landscape, portrait] = base().formats;
    const side = slotLayout('side', landscape!);
    expect(side.x + side.w).toBeCloseTo(1 - 0.05 * (720 / 1280));
    expect(side.w).toBeCloseTo(0.4);
    const tall = slotLayout('side', portrait!);
    expect(tall.y + tall.h).toBeCloseTo(1 - 500 / 1920);
    expect(slotLayout('full', portrait!)).toMatchObject({ x: 0, y: 0, w: 1, h: 1 });
  });

  it('re-lays a card source on a new placement and applies one colourway to every layer', () => {
    const show = base();
    const slot = ensureSlot(show, req(show))!;
    const moved = switchCardPlacement(slot.show, slot.sourceId, 'full');
    const item = moved.scenes[0]!.items.find((i) => i.sourceId === slot.sourceId)!;
    expect(item.layouts.landscape).toMatchObject({ x: 0, y: 0, w: 1, h: 1 });
    expect(moved.sources.find((s) => s.id === slot.sourceId)).toMatchObject({ placement: 'full' });
    const styled = applyStyleToAll(moved, 'paper');
    expect(styled.sources.filter((s) => s.kind === 'card' || s.kind === 'verse').every((s) => 'style' in s && s.style === 'paper')).toBe(true);
    expect(applyStyleToAll(styled, 'paper')).toBe(styled);
  });
});
