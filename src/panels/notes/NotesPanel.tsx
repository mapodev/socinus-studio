/**
 * Notes panel: list of note documents (search, tag filter) and the editor of the chosen one.
 * Search also finds notes attached to passages; clicking one moves the link group there.
 * Folders (notebooks, L69) group documents; studies and sermons open in their own editors.
 * Backup and restore of all user data live in the header.
 */
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { BookMarked, Download, FilePlus2, Folder as FolderIcon, FolderPlus, Mic, Pencil, Search, Trash2, Upload } from 'lucide-react';
import { inTauri, syncApi, userApi, type DocumentKind, type SearchHit } from '../../ipc/api';
import { useLinks, useSettings } from '../../app/store';
import { useT } from '../../app/i18n';
import { LIST_DELAY_MS, anchorLabel, anchorPassage, errorText, isDocumentEdit, useUserData } from '../../app/userData';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import { usePanelVisible } from '../usePanelVisible';
import type { PanelProps } from '../registry';
import { NoteEditor } from './NoteEditor';
import { BackupDialog } from './BackupDialog';
import { MeasuredList } from '../../app/virtual/MeasuredList';
import { openDocument, openPanel } from '../../app/workspaceApi';
import { afterDiscard, unsavedWork } from '../../app/unsaved';
import './docTexts';
import './texts';
import './notes.css';

export function NotesPanel(props: PanelProps) {
  const t = useT();
  const [group] = usePanelGroup(props);
  const uiLang = useSettings((s) => s.uiLang);
  const setPassage = useLinks((s) => s.setPassage);
  const [selected, setSelected] = useState<number | null>((props.params.documentId as number | undefined) ?? null);
  // Another note: an editor holding unsaved changes asks first (`unsaved.ts`). A note opened from
  // outside that the user turns down leaves the panel parameters as they were.
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const choose = (next: number | null, keep?: () => void) => {
    if (next !== selectedRef.current) afterDiscard(unsavedWork(props.api.id), 'leave', () => setSelected(next), keep);
  };
  const [query, setQuery] = useState('');
  const [tag, setTag] = useState<string | null>(null);
  /** null = all documents, 0 = outside every folder, else a folder id. */
  const [folder, setFolder] = useState<number | null>(null);
  const [folderEdit, setFolderEdit] = useState<{ id: number | null; name: string } | null>(null);
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [dialog, setDialog] = useState<'export' | 'import' | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Lists follow changes coalesced (autosave writes every < 1 s while typing) and only while shown.
  const visible = usePanelVisible(props.api);
  const listOpts = { delayMs: LIST_DELAY_MS, visible };
  const docs = useUserData(() => userApi.listDocuments({ tag, folderId: folder }), ['documents', 'tags'], [tag, folder], listOpts);
  const folders = useUserData(() => userApi.listFolders(), ['documents'], [], { ...listOpts, ignore: isDocumentEdit });
  const tags = useUserData(() => userApi.listTags(), ['documents', 'notes', 'tags'], [], listOpts);
  // conflict copies of the sync (§5.5) stay normal entries, marked until kept or deleted
  const conflicts = useUserData(
    () => (inTauri() ? syncApi.conflicts(200, false).then((l) => new Set(l.map((c) => `${c.entity}:${c.id}`))) : Promise.resolve(new Set<string>())),
    ['documents', 'notes'],
    [],
    // an edit of a document's text never makes or clears a conflict copy
    { ...listOpts, ignore: isDocumentEdit },
  );
  const conflictMark = (entity: string, id: number) =>
    conflicts.data?.has(`${entity}:${id}`) ? <span className="notes-item-conflict" title={t('notes.syncConflictHint')}>{t('notes.syncConflict')}</span> : null;

  // Follow a document opened from outside (new note from the menu or the one box).
  const paramDoc = (props.params.documentId as number | null | undefined) ?? null;
  const followParams = useEffectEvent(() => {
    if (paramDoc !== null) choose(paramDoc, () => props.api.updateParameters({ ...props.params, documentId: selectedRef.current }));
  });
  useEffect(() => followParams(), [paramDoc]);

  // Remember the open document in the panel parameters (restored with the layout).
  const rememberSelected = useEffectEvent((documentId: number | null) => {
    if ((props.params.documentId ?? null) !== documentId) props.api.updateParameters({ ...props.params, documentId });
  });
  useEffect(() => rememberSelected(selected), [selected]);

  // After a conflict copy the panel shows the copy (list, layout) while the editor keeps its state:
  // it stays keyed by the document it was opened with.
  const copyOf = useRef(new Map<number, number>());
  const editorKey = selected == null ? null : (copyOf.current.get(selected) ?? selected);
  const followCopy = (copy: number) => {
    if (selected != null) copyOf.current.set(copy, copyOf.current.get(selected) ?? selected);
    setSelected(copy);
  };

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
  }, [query, t]);

  const create = async () => {
    try {
      const d = await userApi.createDocument(t('notes.untitled'), { type: 'doc', content: [{ type: 'paragraph' }] }, tag ? [tag] : [], 'note', folder || null);
      setQuery('');
      setSelected(d.id);
    } catch (e) {
      setError(errorText(e, t));
    }
  };

  /** Notes open here; studies and sermons in their own editors. */
  const openDoc = (id: number, kind: DocumentKind) => {
    if (kind === 'note') choose(id);
    else openDocument(id, kind);
  };

  /** Enter and the blur that follows (also when the input goes away) both save: an edit is saved once. */
  const savedEdit = useRef<typeof folderEdit>(null);
  const saveFolder = async () => {
    if (!folderEdit || savedEdit.current === folderEdit) return;
    const name = folderEdit.name.trim();
    if (!name) return setFolderEdit(null);
    savedEdit.current = folderEdit;
    try {
      const f = folderEdit.id == null ? await userApi.createFolder(name) : await userApi.renameFolder(folderEdit.id, name);
      setFolder(f.id);
      setFolderEdit(null);
    } catch (e) {
      savedEdit.current = null;
      setError(errorText(e, t));
    }
  };

  const removeFolder = async (id: number) => {
    try {
      await userApi.deleteFolder(id);
      setFolder(null);
    } catch (e) {
      setError(errorText(e, t));
    }
  };

  const openHit = (h: SearchHit) => {
    if (h.kind === 'document') {
      userApi
        .getDocument(h.id)
        .then((d) => openDoc(d.id, d.kind))
        .catch((e: unknown) => setError(errorText(e, t)));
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
          <div className="notes-new-row">
            <button type="button" className="notes-new" onClick={() => afterDiscard(unsavedWork(props.api.id), 'leave', () => void create())}>
              <FilePlus2 size={15} /> {t('doc.newNote')}
            </button>
            <button type="button" className="notes-new" title={t('doc.newStudy')} onClick={() => openPanel('study', { documentId: null, nav: Date.now() }, { reuse: true })}>
              <BookMarked size={15} /> {t('doc.newStudy')}
            </button>
            <button type="button" className="notes-new" title={t('doc.newSermon')} onClick={() => openPanel('sermon', { documentId: null, nav: Date.now() }, { reuse: true })}>
              <Mic size={15} /> {t('doc.newSermon')}
            </button>
          </div>
          {!hits && (
            <nav className="notes-folders" aria-label={t('doc.folders')}>
              <div className="notes-folders-head">
                <span>{t('doc.folders')}</span>
                <button type="button" className="icon-btn" title={t('doc.newFolder')} aria-label={t('doc.newFolder')} onClick={() => setFolderEdit({ id: null, name: '' })}>
                  <FolderPlus size={14} />
                </button>
              </div>
              <button type="button" className={`notes-folder${folder === null ? ' active' : ''}`} onClick={() => setFolder(null)}>
                {t('doc.allDocs')}
              </button>
              {folders.data?.map((f) =>
                folderEdit?.id === f.id ? null : (
                  <span key={f.id} className={`notes-folder-row${folder === f.id ? ' active' : ''}`}>
                    <button type="button" className={`notes-folder${folder === f.id ? ' active' : ''}`} onClick={() => setFolder(f.id)}>
                      <FolderIcon size={13} aria-hidden /> {f.name} <span className="muted">{f.documentCount}</span>
                    </button>
                    {folder === f.id && (
                      <>
                        <button type="button" className="icon-btn" title={t('doc.renameFolder')} aria-label={t('doc.renameFolder')} onClick={() => setFolderEdit({ id: f.id, name: f.name })}>
                          <Pencil size={13} />
                        </button>
                        <button type="button" className="icon-btn" title={t('doc.deleteFolder')} aria-label={t('doc.deleteFolder')} onClick={() => void removeFolder(f.id)}>
                          <Trash2 size={13} />
                        </button>
                      </>
                    )}
                  </span>
                ),
              )}
              {(folders.data?.length ?? 0) > 0 && (
                <button type="button" className={`notes-folder${folder === 0 ? ' active' : ''}`} onClick={() => setFolder(0)}>
                  {t('doc.unfiled')}
                </button>
              )}
              {folderEdit && (
                <input
                  className="notes-folder-input"
                  autoFocus
                  value={folderEdit.name}
                  placeholder={t('doc.folderName')}
                  aria-label={t('doc.folderName')}
                  onChange={(e) => setFolderEdit({ ...folderEdit, name: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void saveFolder();
                    if (e.key === 'Escape') setFolderEdit(null);
                  }}
                  onBlur={() => void saveFolder()}
                />
              )}
            </nav>
          )}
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
          {hits ? (
            <MeasuredList
              as="ul"
              className="notes-list"
              scroll="parent"
              count={hits.length}
              estimate={58}
              resetKey={hits}
              itemKey={(i) => `${hits[i]!.kind}-${hits[i]!.id}`}
              render={(i) => {
                const h = hits[i]!;
                return (
                  <button type="button" className={`notes-item${h.kind === 'document' && h.id === selected ? ' active' : ''}`} onClick={() => openHit(h)}>
                    <span className="notes-item-title">{h.kind === 'document' ? h.title || t('notes.untitled') : h.anchor ? anchorLabel(h.anchor, uiLang) : t('notes.passageNote')}</span>
                    {h.kind === 'note' && <span className="notes-item-kind">{t('notes.passageNote')}</span>}
                    {conflictMark(h.kind, h.id)}
                    <span className="notes-item-snippet">{h.snippet}</span>
                  </button>
                );
              }}
            />
          ) : (
            <MeasuredList
              as="ul"
              className="notes-list"
              scroll="parent"
              count={docs.data?.length ?? 0}
              estimate={58}
              itemKey={(i) => docs.data![i]!.id}
              render={(i) => {
                const d = docs.data![i]!;
                return (
                  <button type="button" className={`notes-item${d.id === selected ? ' active' : ''}`} onClick={() => openDoc(d.id, d.kind)}>
                    <span className="notes-item-title">{d.title || t('notes.untitled')}</span>
                    {d.kind !== 'note' && <span className="notes-item-kind">{t(`doc.kind.${d.kind}`)}</span>}
                    {conflictMark('document', d.id)}
                    {d.snippet && <span className="notes-item-snippet">{d.snippet}</span>}
                    {d.tags.length > 0 && <span className="notes-item-tags">{d.tags.join(' · ')}</span>}
                  </button>
                );
              }}
            />
          )}
          {hits && hits.length === 0 && <p className="muted small">{t('notes.noHits')}</p>}
          {!hits && docs.data && docs.data.length === 0 && !tag && folder === null && <p className="muted small">{t('notes.empty')}</p>}
        </aside>
        <section className="notes-main">
          {selected != null ? (
            <NoteEditor key={editorKey} id={selected} group={group} onDeleted={() => setSelected(null)} onRedirect={followCopy} panelApi={props.api} />
          ) : (
            <p className="muted notes-placeholder">{t('notes.select')}</p>
          )}
        </section>
      </div>
      {dialog && <BackupDialog mode={dialog} onClose={() => setDialog(null)} />}
    </div>
  );
}
