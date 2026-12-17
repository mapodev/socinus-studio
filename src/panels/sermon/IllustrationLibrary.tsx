/**
 * Illustration library of the sermon editor (FEATURES L64, sermon editor depth): own
 * illustrations, stories and quotes with an optional source line, tags and passages. Search by
 * text, tag or passage; "Insert" puts one into the sermon as an illustration line that remembers
 * where it came from; "Used" lists the sermons that used it and, from the preaching log, when and
 * where they were held. Every change is one undo step (Rust); the library stays on this device and
 * travels in backups.
 */
import { useEffect, useState } from 'react';
import { BookMarked, Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import { useT, type UiLang } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { errorText, useUserData } from '../../app/userData';
import { rangeLabel, refLangOf } from '../../app/docTitle';
import { parseQuery, parseTypedReferences } from '../../core/bibleref';
import {
  illustrationApi,
  inTauri,
  ILLUSTRATION_MAX_PASSAGES,
  ILLUSTRATION_MAX_TAGS,
  type CanonSpan,
  type Illustration,
  type IllustrationInput,
  type IllustrationKind,
  type IllustrationUse,
} from '../../ipc/api';
import { dateLabel } from '../preachinglog/chapters';
import { parseChips } from './model';
import './texts';

const KINDS: readonly IllustrationKind[] = ['illustration', 'story', 'quote'];

type T = ReturnType<typeof useT>;

/** Passages typed in a field ("Röm 8,28; Joh 3,16"), or the part that was not understood. */
export function parsePassageField(text: string, lang: UiLang): { spans: CanonSpan[]; bad: string | null } {
  const parts = text.split(/[;\n]/).map((p) => p.trim()).filter(Boolean);
  const spans: CanonSpan[] = [];
  for (const p of parts) {
    const chips = parseChips(p, lang);
    if (chips.length === 0) return { spans, bad: p };
    for (const c of chips) if (!spans.some(([a, b]) => a === c.canonFrom && b === c.canonTo)) spans.push([c.canonFrom, c.canonTo]);
  }
  return { spans: spans.slice(0, ILLUSTRATION_MAX_PASSAGES), bad: null };
}

/** Tags typed as "Leid, Hoffnung": trimmed, without duplicates. */
export function parseTags(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(',')) {
    const tag = raw.trim().slice(0, 40);
    if (tag && !out.some((o) => o.toLowerCase() === tag.toLowerCase())) out.push(tag);
  }
  return out.slice(0, ILLUSTRATION_MAX_TAGS);
}

const spanLabel = ([a, b]: CanonSpan, lang: UiLang) => rangeLabel({ canonFrom: a, canonTo: b }, lang);

/** "in „Advent“ (3.11.2026 in Raków)" per sermon, joined. */
export function usesLine(uses: readonly IllustrationUse[], lang: UiLang, t: T): string {
  return uses
    .map((u) => {
      const held = u.held.map((h) => (h.place ? t('sermon.libHeld', { date: dateLabel(h.heldAt, lang), place: h.place }) : t('sermon.libHeldNoPlace', { date: dateLabel(h.heldAt, lang) })));
      return `${t('sermon.libUsedIn', { title: u.title })}${held.length ? ` (${held.join(', ')})` : ''}`;
    })
    .join('; ');
}

function IllustrationForm({ initial, onDone }: { initial: Illustration | null; onDone: (saved: Illustration | null) => void }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [kind, setKind] = useState<IllustrationKind>(initial?.kind ?? 'illustration');
  const [title, setTitle] = useState(initial?.title ?? '');
  const [body, setBody] = useState(initial?.body ?? '');
  const [source, setSource] = useState(initial?.source ?? '');
  const [tags, setTags] = useState(initial?.tags.join(', ') ?? '');
  const [passages, setPassages] = useState(initial?.passages.map((p) => spanLabel(p, uiLang)).join('; ') ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const parsed = parsePassageField(passages, uiLang);
    if (parsed.bad) {
      setError(t('sermon.libBadPassage', { q: parsed.bad }));
      return;
    }
    const input: IllustrationInput = { kind, title: title.trim(), body, source, tags: parseTags(tags), passages: parsed.spans };
    setBusy(true);
    try {
      const saved = initial ? await illustrationApi.update(initial.id, input) : await illustrationApi.create(input);
      onDone(saved);
    } catch (e) {
      setError(errorText(e, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="sermon-lib-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="sermon-lib-row">
        <label>
          <span>{t('sermon.libKind')}</span>
          <select value={kind} onChange={(e) => setKind(e.target.value as IllustrationKind)}>
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {t(`sermon.libKind.${k}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="grow">
          <span>{t('sermon.libFieldTitle')}</span>
          <input value={title} maxLength={200} required onChange={(e) => setTitle(e.target.value)} autoFocus />
        </label>
      </div>
      <label>
        <span>{t('sermon.libFieldBody')}</span>
        <textarea rows={4} value={body} maxLength={20000} onChange={(e) => setBody(e.target.value)} />
      </label>
      <label>
        <span>{t('sermon.libFieldSource')}</span>
        <input value={source} maxLength={300} placeholder={t('sermon.libSourceHint')} onChange={(e) => setSource(e.target.value)} />
      </label>
      <div className="sermon-lib-row">
        <label className="grow">
          <span>{t('sermon.libFieldTags')}</span>
          <input value={tags} onChange={(e) => setTags(e.target.value)} />
        </label>
        <label className="grow">
          <span>{t('sermon.libFieldPassages')}</span>
          <input value={passages} placeholder={t('sermon.passageHint')} onChange={(e) => setPassages(e.target.value)} />
        </label>
      </div>
      {error && <p className="error small">{error}</p>}
      <div className="sermon-lib-actions">
        <button type="submit" className="sermon-action" disabled={busy || !title.trim()}>
          {t('sermon.libSave')}
        </button>
        <button type="button" className="study-add" onClick={() => onDone(null)}>
          {t('sermon.libCancel')}
        </button>
      </div>
    </form>
  );
}

/** Where an illustration was used; `also`: under a sermon line, only the other sermons ("Used before: …"). */
export function Uses({ uid, exclude, also = false }: { uid: string; exclude: number | null; also?: boolean }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [uses, setUses] = useState<IllustrationUse[] | null>(null);
  useEffect(() => {
    let alive = true;
    illustrationApi
      .uses(uid, exclude)
      .then((u) => alive && setUses(u))
      .catch(() => alive && setUses([]));
    return () => {
      alive = false;
    };
  }, [uid, exclude]);
  if (!uses || (also && uses.length === 0)) return null;
  const line = usesLine(uses, uiLang, t);
  return <p className="sermon-lib-uses muted small">{uses.length === 0 ? t('sermon.libUnused') : also ? t('sermon.libAlsoUsed', { list: line }) : line}</p>;
}

function Entry({ it, onInsert, onEdit }: { it: Illustration; onInsert: (it: Illustration) => void; onEdit: (it: Illustration) => void }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [showUses, setShowUses] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <li className="sermon-lib-entry" data-uid={it.uid}>
      <div className="sermon-lib-head">
        <span className="sermon-lib-kind">{t(`sermon.libKind.${it.kind}`)}</span>
        <strong className="sermon-lib-title">{it.title}</strong>
      </div>
      {it.body && <p className="sermon-lib-body">{it.body}</p>}
      {it.source && <p className="sermon-lib-source muted small">{it.source}</p>}
      {(it.tags.length > 0 || it.passages.length > 0) && (
        <p className="sermon-lib-meta small">
          {it.tags.map((tag) => (
            <span key={tag} className="sermon-lib-tag">
              {tag}
            </span>
          ))}
          {it.passages.map((p) => (
            <span key={p.join('-')} className="sermon-lib-ref">
              {spanLabel(p, uiLang)}
            </span>
          ))}
        </p>
      )}
      <div className="sermon-lib-actions">
        <button type="button" className="sermon-action" onClick={() => onInsert(it)}>
          <Plus size={13} /> {t('sermon.libInsert')}
        </button>
        <button type="button" className="study-add" aria-expanded={showUses} onClick={() => setShowUses((v) => !v)}>
          {t('sermon.libUses')}
        </button>
        <button type="button" className="icon-btn" title={t('sermon.libEdit')} aria-label={t('sermon.libEdit')} onClick={() => onEdit(it)}>
          <Pencil size={13} />
        </button>
        {confirm ? (
          <button
            type="button"
            className="note-delete confirm"
            onBlur={() => setConfirm(false)}
            onClick={() => {
              illustrationApi.delete(it.id).catch((e: unknown) => setError(errorText(e, t)));
              setConfirm(false);
            }}
          >
            {t('sermon.libDeleteConfirm')}
          </button>
        ) : (
          <button type="button" className="icon-btn" title={t('sermon.libDelete')} aria-label={t('sermon.libDelete')} onClick={() => setConfirm(true)}>
            <Trash2 size={13} />
          </button>
        )}
      </div>
      {showUses && <Uses uid={it.uid} exclude={null} />}
      {error && <p className="error small">{error}</p>}
    </li>
  );
}

export function IllustrationLibrary({ onInsert, onClose }: { onInsert: (it: Illustration) => void; onClose: () => void }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [text, setText] = useState('');
  const [tag, setTag] = useState('');
  const [passage, setPassage] = useState('');
  const [query, setQuery] = useState<{ text: string; tag: string; ranges: CanonSpan[] }>({ text: '', tag: '', ranges: [] });
  const [badPassage, setBadPassage] = useState(false);
  const [editing, setEditing] = useState<Illustration | 'new' | null>(null);
  const tauri = inTauri();
  const page = useUserData(
    () => (tauri ? illustrationApi.search({ text: query.text, tag: query.tag || null, ranges: query.ranges }) : Promise.resolve({ items: [], total: 0 })),
    ['illustrations', 'documents'],
    [query.text, query.tag, query.ranges.join(',')],
  );
  const tags = useUserData(() => (tauri ? illustrationApi.tags(50) : Promise.resolve([])), ['illustrations'], []);

  const submit = () => {
    let ranges: CanonSpan[] = [];
    if (passage.trim()) {
      // Book names of the other languages too ("Rz 8" in a German UI), like the passage fields.
      const ref = parseQuery(passage, refLangOf(uiLang)) ?? parseTypedReferences(passage, uiLang)[0] ?? null;
      if (!ref) {
        setBadPassage(true);
        return;
      }
      ranges = [[ref.canonFrom, ref.canonTo % 1000 === 0 ? ref.canonTo + 999 : ref.canonTo]];
    }
    setBadPassage(false);
    setQuery({ text: text.trim(), tag, ranges });
  };

  const items = page.data?.items ?? [];
  const total = page.data?.total ?? 0;
  const filtered = query.text !== '' || query.tag !== '' || query.ranges.length > 0;

  return (
    <section className="sermon-library" aria-label={t('sermon.libraryTitle')}>
      <header className="sermon-pane-head">
        <h3>
          <BookMarked size={14} aria-hidden /> {t('sermon.libraryTitle')}
        </h3>
        <button type="button" className="study-add" onClick={() => setEditing('new')} disabled={editing != null}>
          <Plus size={13} /> {t('sermon.libNew')}
        </button>
        <button type="button" className="icon-btn" title={t('sermon.libCancel')} aria-label={t('sermon.libCancel')} onClick={onClose}>
          <X size={13} />
        </button>
      </header>
      <p className="muted small sermon-lib-local">{t('sermon.libraryLocal')}</p>
      {editing === 'new' && <IllustrationForm initial={null} onDone={() => setEditing(null)} />}
      <form
        className="sermon-lib-search"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <input value={text} placeholder={t('sermon.libSearch')} aria-label={t('sermon.libSearch')} onChange={(e) => setText(e.target.value)} />
        <select value={tag} aria-label={t('sermon.libAllTags')} onChange={(e) => setTag(e.target.value)}>
          <option value="">{t('sermon.libAllTags')}</option>
          {(tags.data ?? []).map((x) => (
            <option key={x.tag} value={x.tag}>
              {x.tag} ({x.count})
            </option>
          ))}
        </select>
        <input className="sermon-lib-passage" value={passage} placeholder={t('sermon.libPassage')} aria-label={t('sermon.libPassage')} onChange={(e) => setPassage(e.target.value)} />
        <button type="submit" className="icon-btn" title={t('sermon.libSearch')} aria-label={t('sermon.libSearch')}>
          <Search size={14} />
        </button>
      </form>
      {badPassage && <p className="error small">{t('sermon.badPassage')}</p>}
      {page.error != null && <p className="error small">{errorText(page.error, t)}</p>}
      {page.data && items.length === 0 && <p className="muted small">{filtered ? t('sermon.libNoHits') : t('sermon.libEmpty')}</p>}
      {total > items.length && <p className="muted small">{t('sermon.libCount', { shown: items.length, total })}</p>}
      <ul className="sermon-lib-list">
        {items.map((it) =>
          editing !== 'new' && editing?.id === it.id ? (
            <li key={it.id} className="sermon-lib-entry">
              <IllustrationForm initial={it} onDone={() => setEditing(null)} />
            </li>
          ) : (
            <Entry key={it.id} it={it} onInsert={onInsert} onEdit={setEditing} />
          ),
        )}
      </ul>
    </section>
  );
}
