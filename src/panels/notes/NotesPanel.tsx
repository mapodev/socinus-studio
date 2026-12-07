/**
 * Notes panel: list of note documents (search, tag filter) and the editor of the chosen one.
 * Search also finds notes attached to passages; clicking one moves the link group there.
 * Backup and restore of all user data live in the header.
 */
import { useEffect, useState } from 'react';
import { Download, FilePlus2, Search, Upload } from 'lucide-react';
import { userApi, type SearchHit } from '../../ipc/api';
import { useLinks, useSettings } from '../../app/store';
import { useT } from '../../app/i18n';
import { anchorLabel, anchorPassage, errorText, useUserData } from '../../app/userData';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { NoteEditor } from './NoteEditor';
import { BackupDialog } from './BackupDialog';
import './texts';
import './notes.css';

export function NotesPanel(props: PanelProps) {
  const t = useT();
  const [group] = usePanelGroup(props);
  const uiLang = useSettings((s) => s.uiLang);
  const setPassage = useLinks((s) => s.setPassage);
  const [selected, setSelected] = useState<number | null>((props.params.documentId as number | undefined) ?? null);
  const [query, setQuery] = useState('');
  const [tag, setTag] = useState<string | null>(null);
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [dialog, setDialog] = useState<'export' | 'import' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const docs = useUserData(() => userApi.listDocuments(tag), ['documents', 'tags'], [tag]);
  const tags = useUserData(() => userApi.listTags(), ['documents', 'notes', 'tags'], []);

  // Follow a document opened from outside (new note from the menu or the one box).
  const paramDoc = (props.params.documentId as number | null | undefined) ?? null;
  useEffect(() => {
    if (paramDoc !== null) setSelected(paramDoc);
  }, [paramDoc]);

  // Remember the open document in the panel parameters (restored with the layout).
  useEffect(() => {
    if ((props.params.documentId ?? null) !== selected) props.api.updateParameters({ ...props.params, documentId: selected });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setHits(null);
      return;
    }
    let alive = true;
    const id = window.setTimeout(() => {
      userApi
        .searchNotes(q)
        .then((h) => alive && setHits(h))
        .catch((e: unknown) => alive && setError(errorText(e, t)));
    }, 200);
    return () => {
      alive = false;
      window.clearTimeout(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  const create = async () => {
    try {
      const d = await userApi.createDocument(t('notes.untitled'), { type: 'doc', content: [{ type: 'paragraph' }] }, tag ? [tag] : []);
      setQuery('');
      setSelected(d.id);
    } catch (e) {
      setError(errorText(e, t));
    }
  };

  const openHit = (h: SearchHit) => {
    if (h.kind === 'document') {
      setSelected(h.id);
    } else if (h.anchor?.type === 'bible') {
      setPassage(group ?? 'A', anchorPassage(h.anchor));
    }
  };

  const listError = docs.error ? errorText(docs.error, t) : null;

  return (
    <div className="panel notes-panel">
      <PanelHeader props={props}>
        <span className="panel-title">{t('panel.notes')}</span>
        <span className="notes-header-actions">
          <button type="button" className="icon-btn" title={t('backup.export')} aria-label={t('backup.export')} onClick={() => setDialog('export')}>
            <Download size={16} />
          </button>
          <button type="button" className="icon-btn" title={t('backup.import')} aria-label={t('backup.import')} onClick={() => setDialog('import')}>
            <Upload size={16} />
          </button>
        </span>
      </PanelHeader>
      <div className="notes-layout">
        <aside className="notes-side">
          <div className="notes-search">
            <Search size={14} aria-hidden />
            <input value={query} placeholder={t('notes.search')} aria-label={t('notes.search')} onChange={(e) => setQuery(e.target.value)} />
          </div>
          <button type="button" className="notes-new" onClick={() => void create()}>
            <FilePlus2 size={15} /> {t('notes.new')}
          </button>
          {!hits && (tags.data?.length ?? 0) > 0 && (
            <div className="notes-tags">
              <button type="button" className={`tag-chip${tag === null ? ' active' : ''}`} onClick={() => setTag(null)}>
                {t('notes.allTags')}
              </button>
              {tags.data?.map((tg) => (
                <button key={tg.id} type="button" className={`tag-chip${tag === tg.name ? ' active' : ''}`} onClick={() => setTag(tag === tg.name ? null : tg.name)}>
                  {tg.name} <span className="muted">{tg.count}</span>
                </button>
              ))}
            </div>
          )}
          {(error || listError) && <p className="error small">{error ?? listError}</p>}
          <ul className="notes-list">
            {hits
              ? hits.map((h) => (
                  <li key={`${h.kind}-${h.id}`}>
                    <button type="button" className={`notes-item${h.kind === 'document' && h.id === selected ? ' active' : ''}`} onClick={() => openHit(h)}>
                      <span className="notes-item-title">{h.kind === 'document' ? h.title || t('notes.untitled') : h.anchor ? anchorLabel(h.anchor, uiLang) : t('notes.passageNote')}</span>
                      {h.kind === 'note' && <span className="notes-item-kind">{t('notes.passageNote')}</span>}
                      <span className="notes-item-snippet">{h.snippet}</span>
                    </button>
                  </li>
                ))
              : docs.data?.map((d) => (
                  <li key={d.id}>
                    <button type="button" className={`notes-item${d.id === selected ? ' active' : ''}`} onClick={() => setSelected(d.id)}>
                      <span className="notes-item-title">{d.title || t('notes.untitled')}</span>
                      {d.snippet && <span className="notes-item-snippet">{d.snippet}</span>}
                      {d.tags.length > 0 && <span className="notes-item-tags">{d.tags.join(' · ')}</span>}
                    </button>
                  </li>
                ))}
          </ul>
          {hits && hits.length === 0 && <p className="muted small">{t('notes.noHits')}</p>}
          {!hits && docs.data && docs.data.length === 0 && !tag && <p className="muted small">{t('notes.empty')}</p>}
        </aside>
        <section className="notes-main">
          {selected != null ? (
            <NoteEditor key={selected} id={selected} group={group} onDeleted={() => setSelected(null)} />
          ) : (
            <p className="muted notes-placeholder">{t('notes.select')}</p>
          )}
        </section>
      </div>
      {dialog && <BackupDialog mode={dialog} onClose={() => setDialog(null)} />}
    </div>
  );
}
