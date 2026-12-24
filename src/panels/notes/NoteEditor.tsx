/**
 * Editor of one note document (TipTap): headings, lists, bold/italic, quote, automatic passage
 * links and embedded passages. Saves automatically (debounced) through `userApi`.
 */
import { useCallback, useEffect, useEffectEvent, useId, useMemo, useRef, useState } from 'react';
import { EditorContent, useEditor, useEditorState, type Editor, type JSONContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Bold, BookOpenText, Heading1, Heading2, Italic, List, ListOrdered, PanelRight, Quote, Trash2, Waves } from 'lucide-react';
import { api, userApi, type Anchor, type DocJson, type VersionInfo } from '../../ipc/api';
import { VersionOptions } from '../../app/VersionOptions';
import { formatReference, parseQuery } from '../../core/bibleref';
import { useLinks, useSettings, type LinkGroup } from '../../app/store';
import { translate, useT } from '../../app/i18n';
import { anchorLabel, anchorPassage, changeDeletes, changeTouches, errorText, isBusyError, passageAnchor, useUserDataChanged } from '../../app/userData';
import { registerLocalUndo, sealUndo } from '../../app/undo';
import { isUntitled, TITLE_MAX } from '../../app/docTitle';
import { DossierEmbed, PassageAutolink, PassageLink, VerseEmbed } from './extensions';
import { versionOption } from '../../ipc/modules';
import { noteAutoTitle } from './noteExport';
import { ExportButtons, FolderSelect } from './DocTools';
import { CopyDocLinkButton } from '../../app/CopyLinkButton';
import type { DockviewPanelApi } from 'dockview-react';
import { createAutosave, createOwnEcho, flushOnHide } from '../../app/autosave';
import { registerUnsaved } from '../../app/unsaved';
import { Floating } from '../../app/floating';
import { WikiLink, WikiSuggest, type WikiQueryState } from './wikiLink';
import { openWikiLink, wikiAttrsOf } from './wikiOpen';
import { Backlinks, WikiSuggestPopup } from './WikiParts';
import { DossierBadges, dossierBadgesKey } from './dossierBadges';
import { DocCheckButton } from '../dossier/DocCheck';
import { noteRanges } from '../dossier/docCheckRanges';
import { openDossier } from '../../app/workspaceApi';
import { FIND_ROOT } from '../../app/find/registry';
import { openTextEchoes } from '../echoes/open';


/** Echoes in the library (FEATURES B21b) of the selection, or of the paragraph at the cursor. */
function echoNote(editor: Editor): void {
  const { from, to, empty, $from } = editor.state.selection;
  const text = empty ? $from.parent.textContent : editor.state.doc.textBetween(from, to, '\n');
  openTextEchoes(text, useSettings.getState().uiLang);
}

function splitTags(s: string): string[] {
  return s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
}

export function NoteEditor({
  id,
  group,
  onDeleted,
  onRedirect,
  panelApi,
}: {
  id: number;
  group: LinkGroup | null;
  onDeleted: () => void;
  /** A save became a conflict copy: the panel follows it (and passes its id as `id` next); also
   * back to the original when app undo removed the copy. */
  onRedirect?: (copyId: number) => void;
  panelApi?: DockviewPanelApi;
}) {
  const t = useT();
  /** The document shown: `id`, or after a conflict copy the copy. Every action acts on it. */
  const [shown, setShown] = useState(id);
  const onRedirectRef = useRef(onRedirect);
  onRedirectRef.current = onRedirect;
  const [title, setTitle] = useState('');
  const [tags, setTags] = useState('');
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const groupRef = useRef(group);
  groupRef.current = group;
  // Autosave (≤ 1 s of typing at risk, FEATURES 0.7): `saveRef` holds the save of the latest edit.
  const saveRef = useRef<() => Promise<void>>(async () => undefined);
  const autosave = useMemo(() => createAutosave(() => saveRef.current()), []);
  useEffect(() => flushOnHide(autosave), [autosave]);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  /** The document as last loaded or saved (JSON): a change event with other content reloads. */
  const knownDoc = useRef('');
  /** Own saves: their change events skip the refetch. */
  const echo = useMemo(() => createOwnEcho(), []);
  /** The open `[[` query (autocomplete) and the key handler of its popup. */
  const [suggest, setSuggest] = useState<WikiQueryState | null>(null);
  const suggestKeys = useRef<(e: KeyboardEvent) => boolean>(() => false);
  const [showBacklinks, setShowBacklinks] = useState(true);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ heading: { levels: [1, 2, 3] }, code: false, codeBlock: false, link: false }),
      PassageLink,
      PassageAutolink.configure({ lang: () => (useSettings.getState().uiLang === 'en' ? 'en' : 'de') }),
      VerseEmbed,
      DossierEmbed,
      WikiLink.configure({ lang: () => useSettings.getState().uiLang }),
      WikiSuggest.configure({ onChange: (s) => setSuggest(s), onKey: (e) => suggestKeys.current(e) }),
      DossierBadges.configure({
        lang: () => useSettings.getState().uiLang,
        label: (title) => translate(useSettings.getState().uiLang, 'dossier.badge', { t: title }),
        open: openDossier,
      }),
    ],
    editorProps: {
      attributes: { class: 'note-prose', spellcheck: 'true' },
      handleClick: (_view, _pos, event) => {
        const wiki = (event.target as HTMLElement | null)?.closest('a.wiki-link') as HTMLElement | null;
        if (wiki) {
          void openWikiLink(wikiAttrsOf(wiki), groupRef.current).catch((e: unknown) => setError(errorText(e, t)));
          event.preventDefault();
          return true;
        }
        const link = (event.target as HTMLElement | null)?.closest('a.passage-link') as HTMLElement | null;
        if (!link) return false;
        const canonFrom = Number(link.dataset.passageFrom);
        const canonTo = Number(link.dataset.passageTo);
        if (!canonFrom) return false;
        useLinks.getState().setPassage(groupRef.current ?? 'A', anchorPassage({ type: 'bible', canonFrom, canonTo }));
        event.preventDefault();
        return true;
      },
    },
    onUpdate: () => scheduleRef.current(),
  });

  const flush = useCallback(() => autosave.flush(), [autosave]);

  // Dossier badges carry titles in the interface language: redraw them when it changes.
  const uiLang = useSettings((s) => s.uiLang);
  useEffect(() => {
    if (editor && !editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(dossierBadgesKey, true));
  }, [editor, uiLang]);

  function schedule() {
    if (!editorReady.current) return;
    const ed = editorRef.current;
    if (!ed) return;
    setStatus('saving');
    saveRef.current = async () => {
      try {
        const doc = ed.getJSON() as DocJson;
        if (autoTitle.current) {
          const auto = noteAutoTitle(doc, (a) => anchorLabel(a, useSettings.getState().uiLang));
          if (auto && auto !== titleRef.current) {
            titleRef.current = auto;
            setTitle(auto);
          }
        }
        const target = targetOf(id);
        const base = baseRef.current.id === target ? baseRef.current.at : null;
        echo.start();
        const saved = await userApi.updateDocument(target, titleRef.current.trim() || t('notes.untitled'), doc, splitTags(tagsRef.current), base).then(
          (r) => (echo.done(true), r),
          (e: unknown) => {
            echo.done(false);
            throw e;
          },
        );
        const copy = saved.conflictCopy;
        if (copy) {
          // the document changed while this edit waited (e.g. on another device): the edit is a
          // conflict copy now and the editor goes on in it; the other text stays untouched
          redirect.current = { from: id, to: copy.id };
          baseRef.current = { id: copy.id, at: copy.updatedAt };
          knownDoc.current = JSON.stringify(copy.doc);
          saveFailed.current = false;
          setStatus('saved');
          setError(t(saved.restored ? 'notes.savedAsNew' : 'notes.savedAsCopy'));
          setShown(copy.id);
          setFolderId(copy.folderId);
          onRedirectRef.current?.(copy.id);
          return;
        }
        baseRef.current = { id: target, at: saved.updatedAt };
        knownDoc.current = JSON.stringify(saved.doc);
        saveFailed.current = false;
        setStatus('saved');
        setError(null);
      } catch (e) {
        // held by another process for a moment: written with the next try, nothing is lost
        if (isBusyError(e)) {
          setStatus('saving');
          autosave.touch();
          return;
        }
        saveFailed.current = true;
        autosave.failed();
        setStatus('error');
        setError(errorText(e, t));
      }
    };
    autosave.touch();
  }

  // The editor keeps its first callbacks; route updates to the current render (current `id`).
  const scheduleRef = useRef(schedule);
  scheduleRef.current = schedule;
  const editorRef = useRef<Editor | null>(null);
  editorRef.current = editor;
  const editorReady = useRef(false);
  // A save that failed (full disk, a title or tag over the limit) leaves the edit unsaved: closing
  // the panel or quitting asks first instead of dropping it (`unsaved.ts`). It stays so while the
  // next edits or retries are on their way, until a save succeeds.
  const saveFailed = useRef(false);
  const panelId = panelApi?.id;
  useEffect(
    () => registerUnsaved(() => (saveFailed.current ? { title: titleRef.current.trim() || t('notes.untitled'), panelId } : null)),
    [panelId, t],
  );
  /** The version the editor shows (`updatedAt`): saves are written on top of it. */
  const baseRef = useRef<{ id: number; at: number | null }>({ id, at: null });
  /** After a conflict copy, the editor of `from` edits the copy `to`. */
  const redirect = useRef<{ from: number; to: number } | null>(null);
  const targetOf = (doc: number) => (redirect.current?.from === doc ? redirect.current.to : doc);
  const titleRef = useRef(title);
  titleRef.current = title;
  const tagsRef = useRef(tags);
  tagsRef.current = tags;
  /** The title follows the content until the user writes one (L65). */
  const autoTitle = useRef(false);
  const [folderId, setFolderId] = useState<number | null>(null);

  // Load the document when the selection changes; save the previous one first.
  const loadFailed = useEffectEvent((e: unknown) => setError(errorText(e, t)));
  useEffect(() => {
    if (!editor) return;
    if (redirect.current?.to === id) {
      // the panel follows the conflict copy this editor already shows: keep the editor as it is
      // (pending edits of the original id still go to the copy through `redirect`)
      return () => void flush();
    }
    let alive = true;
    editorReady.current = false;
    redirect.current = null;
    setShown(id);
    setLoaded(false);
    userApi
      .getDocument(id)
      .then((d) => {
        if (!alive) return;
        setTitle(d.title);
        autoTitle.current = isUntitled(d.title, [translate('de', 'notes.untitled'), translate('en', 'notes.untitled'), translate('pl', 'notes.untitled')]);
        setFolderId(d.folderId);
        setTags(d.tags.join(', '));
        // Not in the typing history: ⌘Z in the editor never steps back into another state.
        editor.chain().setMeta('addToHistory', false).setContent(d.doc as JSONContent, { emitUpdate: false }).run();
        knownDoc.current = JSON.stringify(d.doc);
        baseRef.current = { id, at: d.updatedAt };
        editorReady.current = true;
        setLoaded(true);
        setStatus('idle');
        setError(null);
      })
      .catch((e: unknown) => alive && loadFailed(e));
    return () => {
      alive = false;
      void flush();
    };
  }, [id, editor, flush]);

  // While the editor has focus, ⌘Z / ⇧⌘Z undo its typing only (TipTap history); app undo is the
  // toolbar button or ⌘Z elsewhere.
  useEffect(() => {
    const el = bodyRef.current;
    if (!editor || !el) return;
    return registerLocalUndo(el, { undo: () => void editor.commands.undo(), redo: () => void editor.commands.redo() });
  }, [editor]);

  // App undo/redo or another window changed this document: show it, unless there are unsaved edits
  // (typing). A focused editor without pending edits reloads too, or its next save would write the
  // stale text over the undone state. Undoing its creation closes it; undoing the save that made
  // the conflict copy shown here goes back to the original.
  const refresh = (force: boolean) => {
    if (!editor || !editorReady.current || autosave.pending()) return;
    const target = targetOf(id);
    userApi
      .getDocument(target)
      .then((d) => {
        const json = JSON.stringify(d.doc);
        if (autosave.pending() || targetOf(id) !== target) return;
        baseRef.current = { id: target, at: d.updatedAt };
        if (json === knownDoc.current && !force) return;
        knownDoc.current = json;
        // Not in the typing history: ⌘Z in the editor never steps back into another state.
        editor.chain().setMeta('addToHistory', false).setContent(d.doc as JSONContent, { emitUpdate: false }).run();
        setTitle(d.title);
        setTags(d.tags.join(', '));
        setFolderId(d.folderId);
      })
      .catch((e: unknown) => {
        if (!String(e).includes('not found')) return;
        const back = redirect.current?.to === target ? redirect.current.from : null;
        if (back == null || (back !== id && !onRedirectRef.current)) {
          onDeleted();
          return;
        }
        redirect.current = null;
        setShown(back);
        setError(null);
        // the panel follows back (and passes `back` as `id`, which reloads); otherwise reload here
        if (back === id) refresh(true);
        else onRedirectRef.current?.(back);
      });
  };
  useUserDataChanged(['documents'], (area, change) => {
    // the echo of an own save needs no refetch (`area: all` comes from undo, sync or restore)
    if (area === 'documents' && echo.isEcho()) return;
    // a save in another editor names its document: no refetch of this one
    if (!changeTouches(change, id, targetOf(id))) return;
    // deleted elsewhere (another window, the AI): close it without asking for it again
    if (targetOf(id) === id && changeDeletes(change, id)) {
      onDeleted();
      return;
    }
    refresh(false);
  });

  /** Leaving the editor ends its undo entry: the next typing becomes a new one. */
  const onBlurEditor = (e: React.FocusEvent<HTMLDivElement>) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    void autosave.flush().then(sealUndo, sealUndo);
  };

  const active = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      h1: e?.isActive('heading', { level: 1 }) ?? false,
      h2: e?.isActive('heading', { level: 2 }) ?? false,
      bold: e?.isActive('bold') ?? false,
      italic: e?.isActive('italic') ?? false,
      bullet: e?.isActive('bulletList') ?? false,
      ordered: e?.isActive('orderedList') ?? false,
      quote: e?.isActive('blockquote') ?? false,
    }),
  });

  const remove = async () => {
    autosave.cancel();
    saveFailed.current = false;
    try {
      await userApi.deleteDocument(shown);
      onDeleted();
    } catch (e) {
      setError(errorText(e, t));
    }
  };

  const tool = (label: string, on: boolean | undefined, run: () => void, Icon: typeof Bold) => (
    <button type="button" className={`note-tool${on ? ' active' : ''}`} title={label} aria-label={label} aria-pressed={on} onMouseDown={(e) => e.preventDefault()} onClick={run}>
      <Icon size={16} />
    </button>
  );

  return (
    <div className="note-editor" onBlur={onBlurEditor}>
      <div className="note-meta">
        <input
          className="note-title"
          value={title}
          maxLength={TITLE_MAX}
          placeholder={t('notes.title')}
          aria-label={t('notes.title')}
          onChange={(e) => {
            setTitle(e.target.value);
            titleRef.current = e.target.value;
            autoTitle.current = e.target.value.trim() === '';
            schedule();
          }}
        />
        <input
          className="note-tags"
          value={tags}
          placeholder={t('notes.tags')}
          aria-label={t('notes.tags')}
          onChange={(e) => {
            setTags(e.target.value);
            tagsRef.current = e.target.value;
            schedule();
          }}
        />
      </div>
      <div className="note-toolbar" role="toolbar">
        {editor && (
          <>
            {tool(t('notes.h1'), active?.h1, () => editor.chain().focus().toggleHeading({ level: 1 }).run(), Heading1)}
            {tool(t('notes.h2'), active?.h2, () => editor.chain().focus().toggleHeading({ level: 2 }).run(), Heading2)}
            {tool(t('notes.bold'), active?.bold, () => editor.chain().focus().toggleBold().run(), Bold)}
            {tool(t('notes.italic'), active?.italic, () => editor.chain().focus().toggleItalic().run(), Italic)}
            {tool(t('notes.bullet'), active?.bullet, () => editor.chain().focus().toggleBulletList().run(), List)}
            {tool(t('notes.ordered'), active?.ordered, () => editor.chain().focus().toggleOrderedList().run(), ListOrdered)}
            {tool(t('notes.quote'), active?.quote, () => editor.chain().focus().toggleBlockquote().run(), Quote)}
            <EmbedButton editor={editor} group={group} icon={BookOpenText} />
            <DocCheckButton ranges={() => noteRanges(editor.getJSON() as DocJson)} />
            {tool(t('echoes.noteAction'), undefined, () => echoNote(editor), Waves)}
          </>
        )}
        <span className="note-status muted">{status === 'saving' ? t('notes.saving') : status === 'saved' ? t('notes.saved') : ''}</span>
        {loaded && <FolderSelect key={`f-${shown}`} documentId={shown} folderId={folderId} />}
        <ExportButtons documentId={shown} beforeExport={flush} panelApi={panelApi} onStatus={(m, isError) => (isError ? setError(m) : setExportStatus(m))} />
        <button
          type="button"
          className={`note-tool${showBacklinks ? ' active' : ''}`}
          title={t('backlinks.toggle')}
          aria-label={t('backlinks.toggle')}
          aria-pressed={showBacklinks}
          onClick={() => setShowBacklinks((v) => !v)}
        >
          <PanelRight size={16} />
        </button>
        <CopyDocLinkButton documentId={shown} />
        {confirmDelete ? (
          <button type="button" className="note-delete confirm" onClick={() => void remove()} onBlur={() => setConfirmDelete(false)}>
            {t('notes.deleteConfirm')}
          </button>
        ) : (
          <button type="button" className="note-tool" title={t('notes.delete')} aria-label={t('notes.delete')} onClick={() => setConfirmDelete(true)}>
            <Trash2 size={16} />
          </button>
        )}
      </div>
      {error && <p className="error note-error">{error}</p>}
      {exportStatus && <p className="muted small note-error">{exportStatus}</p>}
      <div className="note-body-row">
        <div className="note-body" ref={bodyRef} {...FIND_ROOT}>{loaded ? <EditorContent editor={editor} /> : <p className="muted">{t('notes.loading')}</p>}</div>
        {showBacklinks && <Backlinks documentId={shown} className="note-backlinks" />}
      </div>
      {editor && suggest && (
        <WikiSuggestPopup
          editor={editor}
          state={suggest}
          documentId={shown}
          keys={suggestKeys}
          onClose={() => {
            suggestKeys.current = () => false;
            setSuggest(null);
          }}
        />
      )}
    </div>
  );
}

/** Toolbar popover: parse a reference, pick an edition, insert the passage as an embed. */
function EmbedButton({ editor, group, icon: Icon }: { editor: Editor; group: LinkGroup | null; icon: typeof Bold }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const defaultVersion = useSettings((s) => s.defaultVersion);
  const passage = useLinks((s) => s.passage[group ?? 'A']);
  const [open, setOpen] = useState(false);
  const [ref, setRef] = useState('');
  const [version, setVersion] = useState(defaultVersion);
  const [versions, setVersions] = useState<VersionInfo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const lang = uiLang; // the field is parsed back (`parseQuery` reads the Polish forms too)
  const box = useRef<HTMLSpanElement>(null);
  const popId = useId();

  // Prefill from the passage shown when the popover opens; later navigation leaves the field alone.
  const prefill = useEffectEvent(() => {
    const a = passageAnchor(passage);
    if (a.type === 'bible') setRef(formatReference(a.canonFrom, a.canonTo, lang, 'short'));
    setError(null);
  });
  useEffect(() => {
    if (!open) return;
    api.listVersions().then(setVersions).catch(() => setVersions([]));
    prefill();
  }, [open]);

  const insert = async () => {
    const parsed = parseQuery(ref, lang);
    if (!parsed) {
      setError(t('notes.embedInvalid'));
      return;
    }
    const anchor: Anchor = { type: 'bible', version, canonFrom: parsed.canonFrom, canonTo: parsed.canonTo };
    try {
      const [q] = await userApi.resolveQuotes([anchor], defaultVersion);
      if (q?.error) {
        setError(q.error);
        return;
      }
      const text = q && !q.protected ? q.parts.map((p) => (q.parts.length > 1 && p.canonId != null ? `${p.canonId % 1000} ${p.text}` : p.text)).join(' ') : null;
      editor.chain().focus().insertVerseEmbed({ anchor, text }).run();
      setOpen(false);
    } catch (e) {
      setError(errorText(e, t));
    }
  };

  return (
    <span ref={box} className="embed-anchor">
      <button type="button" className={`note-tool${open ? ' active' : ''}`} title={t('notes.embed')} aria-label={t('notes.embed')} aria-expanded={open} aria-controls={open ? popId : undefined} onClick={() => setOpen((o) => !o)}>
        <Icon size={16} />
      </button>
      {open && (
        <Floating id={popId} anchor={box} className="embed-popover" role="dialog" aria-label={t('notes.embed')}>
          <input
            autoFocus
            value={ref}
            placeholder={t('notes.embedRef')}
            aria-label={t('notes.embedRef')}
            onChange={(e) => setRef(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void insert();
              if (e.key === 'Escape') setOpen(false);
            }}
          />
          <select value={version} onChange={(e) => setVersion(e.target.value)} aria-label={t('reader.version')}>
            <VersionOptions versions={versions.length ? versions : [{ code: version, title: version } as VersionInfo]} label={(v) => versionOption(v, t('modules.badge'))} />
          </select>
          <button type="button" className="primary" onClick={() => void insert()}>
            {t('notes.embedInsert')}
          </button>
          {error && <div className="error">{error}</div>}
        </Floating>
      )}
    </span>
  );
}
