import { describe, expect, it } from 'vitest';
import { retitlePanels } from './workspaceApi';
import { translate } from './i18n';

const mk = (id: string, component: string, title: string) => {
  const p = { id, title, api: { component, setTitle: (t: string) => { p.title = t; } } };
  return p;
};

describe('tab titles follow the UI language', () => {
  it('re-renders standard titles on language change and keeps custom ones', () => {
    const reader = mk('r', 'reader', translate('en', 'panel.reader'));
    const lex = mk('l', 'lexicon', translate('en', 'panel.lexicon'));
    const custom = mk('c', 'reader', 'My own title');
    retitlePanels({ panels: [reader, lex, custom] } as never, 'en', 'pl');
    expect(reader.title).toBe(translate('pl', 'panel.reader'));
    expect(lex.title).toBe(translate('pl', 'panel.lexicon'));
    expect(reader.title).not.toBe(translate('en', 'panel.reader'));
    expect(custom.title).toBe('My own title');
  });
});

describe('openWorkBeside', () => {
  it('opens a work panel of its own below the active one, then keeps using it', async () => {
    const { openWorkBeside, setDockApi } = await import('./workspaceApi');
    type P = { id: string; params: Record<string, unknown>; api: { component: string; updateParameters: (p: Record<string, unknown>) => void; setActive: () => void } };
    const panels: P[] = [];
    const mkPanel = (id: string, component: string, params: Record<string, unknown>): P => {
      const p: P = { id, params, api: { component, updateParameters: (q) => (p.params = q), setActive: () => undefined } };
      return p;
    };
    panels.push(mkPanel('source', 'work', { workId: 1 }));
    const added: { component: string; params: Record<string, unknown>; position: unknown }[] = [];
    setDockApi({
      panels,
      activePanel: panels[0],
      addPanel: (o: { id: string; component: string; params: Record<string, unknown>; position: unknown }) => {
        added.push(o);
        panels.push(mkPanel(o.id, o.component, o.params));
      },
    } as never);
    const id = openWorkBeside(null, 5, 50, 'B');
    expect(added).toHaveLength(1);
    expect(added[0]!.component).toBe('work');
    expect(added[0]!.params).toMatchObject({ workId: 5, blockId: 50, sectionId: null, group: 'B' });
    expect(added[0]!.position).toEqual({ referencePanel: 'source', direction: 'below' });
    expect(id).toBe(panels[1]!.id);
    // The same panel follows the next echo; the source panel is never replaced.
    expect(openWorkBeside(id, 6, 60)).toBe(id);
    expect(added).toHaveLength(1);
    expect(panels[1]!.params).toMatchObject({ workId: 6, blockId: 60 });
    expect(panels[0]!.params).toEqual({ workId: 1 });
    // A closed or foreign panel id: a new one.
    expect(openWorkBeside('source-gone', 7, 70)).not.toBe(id);
    expect(added).toHaveLength(2);
    setDockApi(null);
  });
});
