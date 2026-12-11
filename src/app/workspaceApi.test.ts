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
