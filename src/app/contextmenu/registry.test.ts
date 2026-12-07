import { describe, expect, it } from 'vitest';
import { contribute, createRegistry, defineGroup, hasSlot, provide, resolveMenu, runSlot, tidy } from './registry';
import type { CtxItem, MenuNode, Target, TargetKind } from './types';
import { nativeAccelerator, nativeText } from './native';

const verse: Target = { kind: 'verse', version: 'KJV', protected: false, book: 43, chapter: 3, canonIds: [43003016], verses: [{ verse: 16, canonIds: [43003016], text: 'For God so loved' }] };
const word: Target = {
  kind: 'word',
  version: 'KJV',
  protected: false,
  book: 43,
  chapter: 3,
  text: 'loved',
  canonId: 43003016,
  token: 4,
  words: [],
  verse: verse as Extract<Target, { kind: 'verse' }>,
};

function setup() {
  const reg = createRegistry();
  defineGroup('info', 0, undefined, reg);
  defineGroup('study', 100, { word: 10 }, reg);
  defineGroup('copy', 200, { verse: 20 }, reg);
  const item = (id: string, kinds: TargetKind[], group: string, order = 0, extra: Partial<CtxItem> = {}): CtxItem => ({ id, kinds, group, order, label: id, run: () => id, ...extra });
  return { reg, item };
}

const labels = (nodes: MenuNode[]) => nodes.map((n) => (n.type === 'separator' ? '—' : n.label));

describe('context menu registry', () => {
  it('orders by group (with per-kind overrides), then order, then registration; separators between groups', async () => {
    const { reg, item } = setup();
    contribute([item('copy.b', ['verse', 'word'], 'copy', 20), item('study.a', ['verse', 'word'], 'study'), item('copy.a', ['verse', 'word'], 'copy', 10), item('info', ['verse', 'word'], 'info')], reg);
    expect(labels(await resolveMenu(verse, 'en', reg))).toEqual(['info', '—', 'copy.a', 'copy.b', '—', 'study.a']);
    expect(labels(await resolveMenu(word, 'en', reg))).toEqual(['info', '—', 'study.a', '—', 'copy.a', 'copy.b']);
  });

  it('filters by kind and visibility; enabled and checked come from the predicates', async () => {
    const { reg, item } = setup();
    contribute(
      [
        item('only-word', ['word'], 'study'),
        item('hidden', ['verse'], 'study', 0, { visible: () => false }),
        item('off', ['verse'], 'study', 1, { enabled: () => false }),
        item('on', ['verse'], 'study', 2, { checked: (t) => t.kind === 'verse' }),
      ],
      reg,
    );
    const nodes = await resolveMenu(verse, 'en', reg);
    expect(labels(nodes)).toEqual(['off', 'on']);
    expect(nodes.map((n) => n.type === 'item' && [n.enabled, n.checked])).toEqual([
      [false, undefined],
      [true, true],
    ]);
  });

  it('an item without action or children is a disabled info line', async () => {
    const { reg, item } = setup();
    contribute(item('head', ['verse'], 'info', 0, { run: undefined, label: (t) => `${t.kind} header` }), reg);
    const [n] = await resolveMenu(verse, 'en', reg);
    expect(n).toMatchObject({ type: 'item', label: 'verse header', enabled: false });
  });

  it('nests items under their parent, adds dynamic children, and drops empty submenus', async () => {
    const { reg, item } = setup();
    contribute(
      [
        item('present', ['verse'], 'copy', 0, { run: undefined, children: () => [{ label: 'dyn 1', run: () => 1 }, 'separator', { label: 'dyn 2', run: () => 2 }] }),
        item('present.extra', ['verse'], 'copy', 0, { parent: 'present' }),
        item('empty', ['verse'], 'copy', 1, { run: undefined, children: async () => [] }),
      ],
      reg,
    );
    const nodes = await resolveMenu(verse, 'en', reg);
    expect(labels(nodes)).toEqual(['present']);
    const sub = nodes[0]!.type === 'item' ? nodes[0]!.children! : [];
    expect(labels(sub)).toEqual(['present.extra', '—', 'dyn 1', '—', 'dyn 2']);
    expect(nodes[0]).toMatchObject({ enabled: true });
  });

  it('a failing dynamic child list leaves the submenu out instead of breaking the menu', async () => {
    const { reg, item } = setup();
    contribute([item('lists', ['verse'], 'copy', 0, { run: undefined, children: () => Promise.reject(new Error('offline')) }), item('copy', ['verse'], 'copy', 1)], reg);
    expect(labels(await resolveMenu(verse, 'en', reg))).toEqual(['copy']);
  });

  it('contribute replaces an item with the same id and returns a remover', async () => {
    const { reg, item } = setup();
    contribute(item('x', ['verse'], 'copy', 0, { label: 'old' }), reg);
    const remove = contribute(item('x', ['verse'], 'copy', 0, { label: 'new' }), reg);
    expect(labels(await resolveMenu(verse, 'en', reg))).toEqual(['new']);
    remove();
    expect(await resolveMenu(verse, 'en', reg)).toEqual([]);
  });

  it('slots are hidden until a feature provides them', async () => {
    const { reg, item } = setup();
    contribute(item('verse.copyLink', ['verse'], 'copy', 0, { visible: () => hasSlot('verse.copyLink', reg), run: (t) => runSlot('verse.copyLink', t, reg) }), reg);
    expect(await resolveMenu(verse, 'en', reg)).toEqual([]);
    const seen: Target[] = [];
    const undo = provide<'verse'>('verse.copyLink', (t) => seen.push(t), reg);
    const nodes = await resolveMenu(verse, 'en', reg);
    expect(labels(nodes)).toEqual(['verse.copyLink']);
    if (nodes[0]?.type === 'item') nodes[0].run?.();
    expect(seen).toEqual([verse]);
    undo();
    expect(hasSlot('verse.copyLink', reg)).toBe(false);
  });

  it('labels are translated in the menu language', async () => {
    const { reg, item } = setup();
    contribute(item('copy', ['verse'], 'copy', 0, { label: 'ctx.verse.copyCited' }), reg);
    await import('./texts');
    expect(labels(await resolveMenu(verse, 'de', reg))).toEqual(['Mit Stellenangabe kopieren']);
    expect(labels(await resolveMenu(verse, 'pl', reg))).toEqual(['Kopiuj z odnośnikiem']);
  });

  it('tidy drops leading, trailing and doubled separators', () => {
    const sep: MenuNode = { type: 'separator' };
    const a: MenuNode = { type: 'item', id: 'a', label: 'a', enabled: true };
    expect(tidy([sep, a, sep, sep, a, sep])).toEqual([a, sep, a]);
  });
});

describe('native menu helpers', () => {
  it('converts shortcut hints to Tauri accelerators', () => {
    expect(nativeAccelerator('mod+shift+c')).toBe('CmdOrCtrl+Shift+C');
    expect(nativeAccelerator('mod+l')).toBe('CmdOrCtrl+L');
    expect(nativeAccelerator('alt+arrowleft')).toBe('Alt+Left');
    expect(nativeAccelerator(undefined)).toBeUndefined();
  });

  it('doubles ampersands so they are not read as mnemonics', () => {
    expect(nativeText('Copy & share')).toBe('Copy && share');
  });
});
