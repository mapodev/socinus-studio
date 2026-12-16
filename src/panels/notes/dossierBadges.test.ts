// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { PassageAutolink, PassageLink } from './extensions';
import { WikiLink } from './wikiLink';
import { badgeSpots, DossierBadges, dossierBadgesKey } from './dossierBadges';
import { translate, type UiLang } from '../../app/i18n';
import '../dossier/texts';

describe('dossier badges in the note editor', () => {
  let editor: Editor | null = null;
  afterEach(() => {
    editor?.destroy();
    editor = null;
  });

  const make = (content: string, lang: { current: UiLang } = { current: 'en' }, open = vi.fn()) => {
    const el = document.createElement('div');
    document.body.appendChild(el);
    editor = new Editor({
      element: el,
      extensions: [
        StarterKit.configure({ link: false }),
        PassageLink,
        PassageAutolink.configure({ lang: () => 'de' }),
        WikiLink.configure({ lang: () => 'de' }),
        DossierBadges.configure({ lang: () => lang.current, label: (t) => translate(lang.current, 'dossier.badge', { t }), open }),
      ],
      content,
    });
    // Autolinks are made by a transaction after a change.
    editor.commands.insertContentAt(editor.state.doc.content.size - 1, ' ');
    return { ed: editor, open };
  };
  const badges = (ed: Editor) => [...ed.view.dom.querySelectorAll<HTMLButtonElement>('button.dossier-badge')];

  it('marks a disputed passage link and leaves others alone', () => {
    const { ed } = make('<p>Siehe Joh 1,1 und Joh 3,16.</p>');
    const b = badges(ed);
    expect(b).toHaveLength(1);
    expect(b[0]!.dataset.dossierId).toBe('joh-1-1');
    expect(b[0]!.title).toBe('Dispute dossier: Was the Word the one God?');
    // Right after the link "Joh 1,1".
    expect(b[0]!.parentElement?.previousSibling?.textContent).toBe('Joh 1,1');
  });

  it('shows the title only, never dossier text', () => {
    const { ed } = make('<p>Joh 20,28</p>');
    const wrap = ed.view.dom.querySelector('.dossier-badges')!;
    expect(wrap.textContent).toBe('');
    expect(wrap.querySelector('button')!.getAttribute('aria-label')).toBe('Dispute dossier: Did Thomas call Jesus his God?');
  });

  it('opens the dossier on click', () => {
    const { ed, open } = make('<p>Joh 1,18</p>');
    badges(ed)[0]!.click();
    expect(open).toHaveBeenCalledWith('joh-1-18');
  });

  it('is a decoration: the document and its HTML stay without badges', () => {
    const { ed } = make('<p>Joh 1,1</p>');
    expect(badges(ed)).toHaveLength(1);
    expect(JSON.stringify(ed.getJSON())).not.toContain('dossier');
    expect(ed.getHTML()).not.toContain('dossier-badge');
  });

  it('follows edits and the interface language', () => {
    const lang = { current: 'de' as UiLang };
    const { ed } = make('<p>Joh 3,16</p>', lang);
    expect(badges(ed)).toHaveLength(0);
    ed.commands.insertContentAt(ed.state.doc.content.size - 1, 'und Joh 1,14');
    expect(badges(ed).map((b) => b.title)).toEqual(['Streitstelle: Wurde ein göttliches Wesen Mensch?']);
    lang.current = 'pl';
    ed.view.dispatch(ed.state.tr.setMeta(dossierBadgesKey, true));
    expect(badges(ed).map((b) => b.title)).toEqual(['Miejsce sporne: Czy istota boska stała się człowiekiem?']);
  });

  it('marks passage wiki links and caps a chapter link at three badges', () => {
    const { ed } = make('<p>x</p>');
    ed.commands.insertContent([{ type: 'wikiLink', attrs: { target: 'ref', from: 43_020_028, to: 43_020_028, label: 'Joh 20,28' } }]);
    expect(badges(ed).map((b) => b.dataset.dossierId)).toEqual(['joh-20-28']);
    const spots = badgeSpots(ed.state.doc, 'en');
    expect(spots).toHaveLength(1);
    const chapter = make('<p>Joh 1</p>');
    expect(badges(chapter.ed).length).toBeLessThanOrEqual(3);
  });
});
