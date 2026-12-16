/**
 * Study pack dialogs (FEATURES N53): export chosen items as `.sstudy`, import a pack with a
 * preview (new / already here / identical / conflict) and per-item choices. Work quotes travel as
 * references only; Rust sanitizes on both sides (`commands/pack.rs`).
 */
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { BookMarked, FileText, ListChecks, Mic, Package, Presentation, StickyNote, Highlighter } from 'lucide-react';
import { inTauri, packApi, type PackApplied, type PackCatalog, type PackChoice, type PackEntry, type PackPreview, type PackSection } from '../../ipc/api';
import { useT } from '../i18n';
import { useSettings } from '../store';
import { anchorLabel, errorText } from '../userData';
import { bySection, choiceKey, choicesFor, defaultChoice, emptyPicked, selectionOf, selectionSize, statusCounts, type Picked } from './model';
import { usePack } from './store';
import './texts';
import './pack.css';
import '../../panels/reader/marks.css';
import '../../panels/reader/markTexts';
import '../../panels/notes/docTexts';

const SECTION_ICON: Record<PackSection, typeof FileText> = {
  document: FileText,
  collection: ListChecks,
  deck: Presentation,
  note: StickyNote,
  highlight: Highlighter,
};

function KindIcon({ kind }: { kind?: string }) {
  const Icon = kind === 'study' ? BookMarked : kind === 'sermon' ? Mic : FileText;
  return <Icon size={13} aria-hidden className="pk-kind" />;
}

function dateText(ms: number, lang: string): string {
  return ms > 0 ? new Date(ms).toLocaleDateString(lang, { year: 'numeric', month: 'short', day: 'numeric' }) : '';
}

// ---------------------------------------------------------------------------------------------
// Export

interface Row {
  id: string;
  label: string;
  detail?: string;
  kind?: string;
  color?: string;
}

function rowsOf(c: PackCatalog, s: PackSection, lang: 'de' | 'en' | 'pl', t: ReturnType<typeof useT>): Row[] {
  switch (s) {
    case 'document':
      return c.documents.map((d) => ({ id: String(d.id), label: d.title || t('pack.untitled'), detail: t(`doc.kind.${d.kind}`), kind: d.kind }));
    case 'collection':
      return c.collections.map((l) => ({ id: String(l.id), label: l.name, detail: t('pack.items', { n: l.itemCount }) }));
    case 'deck':
      return c.decks.map((d) => ({ id: d.id, label: d.title || t('pack.untitled'), detail: t('pack.slides', { n: d.slideCount }) }));
    case 'note':
      return c.notes.map((n) => ({ id: String(n.id), label: anchorLabel(n.anchor, lang), detail: n.text }));
    case 'highlight':
      return c.highlights.map((h) => ({ id: String(h.id), label: anchorLabel(h.anchor, lang), color: h.text }));
  }
}

function ExportSection({ section, rows, picked, onChange }: { section: PackSection; rows: Row[]; picked: ReadonlySet<string>; onChange: (next: Set<string>) => void }) {
  const t = useT();
  const [open, setOpen] = useState(section === 'document' || section === 'collection' || section === 'deck');
  const Icon = SECTION_ICON[section];
  const all = rows.length > 0 && rows.every((r) => picked.has(r.id));
  const some = !all && rows.some((r) => picked.has(r.id));
  return (
    <section className="pk-section">
      <div className="pk-section-head">
        <label className="pk-check">
          <input
            type="checkbox"
            checked={all}
            ref={(el) => {
              if (el) el.indeterminate = some;
            }}
            disabled={rows.length === 0}
            onChange={() => onChange(all ? new Set() : new Set(rows.map((r) => r.id)))}
          />
          <Icon size={14} aria-hidden />
          <span className="pk-section-title">{t(`pack.section.${section}`)}</span>
          <span className="muted">{rows.length === 0 ? t('pack.none') : t('pack.picked', { n: rows.filter((r) => picked.has(r.id)).length, total: rows.length })}</span>
        </label>
        {rows.length > 0 && (
          <button type="button" className="pk-link" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? t('pack.hide') : t('pack.show')}
          </button>
        )}
      </div>
      {open && rows.length > 0 && (
        <ul className="pk-list">
          {rows.map((r) => (
            <li key={r.id}>
              <label className="pk-check">
                <input
                  type="checkbox"
                  checked={picked.has(r.id)}
                  onChange={() => {
                    const next = new Set(picked);
                    if (next.has(r.id)) next.delete(r.id);
                    else next.add(r.id);
                    onChange(next);
                  }}
                />
                {r.kind && <KindIcon kind={r.kind} />}
                {r.color && <span className={`pk-swatch rd-swatch sw-${r.color}`} aria-label={t(`mark.${r.color}`)} />}
                <span className="pk-label">{r.label}</span>
                {r.detail && <span className="pk-detail muted">{r.detail}</span>}
              </label>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ExportView({ onClose }: { onClose: () => void }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [catalog, setCatalog] = useState<PackCatalog | null>(null);
  const [picked, setPicked] = useState<Picked>(emptyPicked);
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const tRef = useRef(t);
  tRef.current = t;

  // The catalogue is read once per open view; a language change only re-labels it.
  useEffect(() => {
    if (!inTauri()) return;
    let alive = true;
    packApi
      .catalog()
      .then((c) => {
        if (alive) setCatalog(c);
      })
      .catch((e: unknown) => {
        if (alive) setError(errorText(e, tRef.current));
      });
    return () => {
      alive = false;
    };
  }, []);

  const selection = catalog ? selectionOf(catalog, picked, title) : null;
  const size = selection ? selectionSize(selection) : 0;

  const save = async () => {
    if (!selection) return;
    setBusy(true);
    setError(null);
    try {
      const path = await packApi.exportPack(selection);
      if (path) setMessage(t('pack.savedTo', { path }));
    } catch (e) {
      setError(errorText(e, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <p className="small muted">{t('pack.exportIntro')}</p>
      <label className="pk-title">
        {t('pack.title')}
        <input value={title} maxLength={200} placeholder={t('pack.titlePlaceholder')} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <div className="pk-sections">
        {!catalog && !error && <p className="muted small">{t('pack.loading')}</p>}
        {catalog &&
          (['document', 'collection', 'deck', 'note', 'highlight'] as const).map((s) => (
            <ExportSection key={s} section={s} rows={rowsOf(catalog, s, lang, t)} picked={picked[s]} onChange={(next) => setPicked({ ...picked, [s]: next })} />
          ))}
      </div>
      <p className="small muted">{t('pack.protectedHint')}</p>
      {message && <p className="pk-success small">{message}</p>}
      {error && <p className="error small">{error}</p>}
      <div className="backup-actions end">
        <button type="button" onClick={onClose}>
          {t('pack.close')}
        </button>
        <button type="button" className="primary pk-primary" disabled={busy || size === 0} onClick={() => void save()}>
          {t('pack.save', { n: size })}
        </button>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Import

function entryLabel(e: PackEntry, lang: 'de' | 'en' | 'pl', t: ReturnType<typeof useT>): string {
  if (e.section === 'note' || e.section === 'highlight') return e.anchor ? anchorLabel(e.anchor, lang) : '';
  return e.title || t('pack.untitled');
}

function entryDetail(e: PackEntry, t: ReturnType<typeof useT>): string {
  switch (e.section) {
    case 'document':
      return e.kind ? t(`doc.kind.${e.kind}`) : '';
    case 'collection':
      return t('pack.items', { n: e.count ?? 0 });
    case 'deck':
      return t('pack.slides', { n: e.count ?? 0 });
    case 'note':
      return e.title;
    case 'highlight':
      return '';
  }
}

function ImportEntry({ e, choice, onChoice }: { e: PackEntry; choice: PackChoice; onChoice: (c: PackChoice) => void }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const color = e.section === 'highlight' ? e.kind?.split(':')[0] : undefined;
  return (
    <li className={`pk-entry st-${e.status}`}>
      <div className="pk-entry-main">
        {e.status === 'new' ? (
          <input type="checkbox" aria-label={t('pack.include')} checked={choice !== 'skip'} onChange={() => onChoice(choice === 'skip' ? 'add' : 'skip')} />
        ) : (
          <span className="pk-spacer" />
        )}
        {e.section === 'document' && <KindIcon kind={e.kind} />}
        {color && <span className={`pk-swatch rd-swatch sw-${color}`} aria-label={t(`mark.${color}`)} />}
        <span className="pk-label">{entryLabel(e, lang, t)}</span>
        <span className="pk-detail muted">{entryDetail(e, t)}</span>
        <span className={`pk-status st-${e.status}`}>{t(`pack.status.${e.status}`)}</span>
      </div>
      {e.status === 'conflict' && (
        <div className="pk-conflict">
          <div className="pk-sides">
            <span>
              <strong>{t('pack.mine')}</strong> {e.localTitle || '—'} <span className="muted">{dateText(e.localUpdatedAt ?? 0, lang)}</span>
            </span>
            <span>
              <strong>{t('pack.theirs')}</strong> {e.section === 'note' ? e.title : entryLabel(e, lang, t)} <span className="muted">{dateText(e.updatedAt, lang)}</span>
            </span>
          </div>
          <div className="pk-choices" role="radiogroup" aria-label={t('pack.resolve')}>
            {(['mine', 'theirs', 'both'] as const).map((c) => (
              <label key={c}>
                <input type="radio" name={choiceKey(e)} checked={choice === c} onChange={() => onChoice(c)} /> {t(`pack.choice.${c}`)}
              </label>
            ))}
          </div>
        </div>
      )}
    </li>
  );
}

function ImportView({ path, nonce, onClose }: { path: string | null; nonce: number; onClose: () => void }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [preview, setPreview] = useState<PackPreview | null>(null);
  const [picked, setPicked] = useState<Record<string, PackChoice>>({});
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<PackApplied | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = (p: string | null) => {
    if (!inTauri()) return;
    setBusy(true);
    setError(null);
    setDone(null);
    setPicked({});
    packApi
      .preview(p)
      .catch((e: unknown) => {
        // Not (or no longer) approved in Rust (ADR 0009): the dialog opens at the pack.
        if (p && String(e).includes('[pack-unapproved]')) return packApi.preview(null, p);
        throw e;
      })
      .then((pv) => {
        if (pv) setPreview(pv);
        else if (!preview) onClose();
      })
      .catch((e: unknown) => setError(errorText(e, t)))
      .finally(() => setBusy(false));
  };
  // Loads again only for a new pack or a new request (`nonce`), not when the language changes.
  const loadRequested = useEffectEvent((p: string | null) => load(p));
  useEffect(() => loadRequested(path), [path, nonce]);

  const entries = useMemo(() => preview?.entries ?? [], [preview]);
  const groups = useMemo(() => bySection(entries), [entries]);
  const counts = statusCounts(entries);
  const choices = choicesFor(entries, picked);
  const willChange = entries.filter((e) => {
    const c = choices[choiceKey(e)];
    return (e.status === 'new' && c !== 'skip') || (e.status === 'conflict' && (c === 'theirs' || c === 'both')) || e.status === 'duplicate';
  }).length;

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      setDone(await packApi.importPack(choices));
      setPreview(null);
    } catch (e) {
      setError(errorText(e, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="backup-actions">
        <button type="button" disabled={busy} onClick={() => load(null)}>
          {t('pack.choose')}
        </button>
        {preview && <span className="backup-file">{preview.name}</span>}
      </div>
      {preview && (
        <>
          <p className="pk-meta small">
            {preview.title && <strong>{preview.title}</strong>} <span className="muted">{[preview.generator, dateText(preview.createdAt, lang)].filter(Boolean).join(' · ')}</span>
          </p>
          <p className="small">{t('pack.summary', { ...counts })}</p>
          <div className="pk-sections">
            {groups.map(([section, list]) => {
              const Icon = SECTION_ICON[section];
              return (
                <section key={section} className="pk-section">
                  <div className="pk-section-head">
                    <span className="pk-check">
                      <Icon size={14} aria-hidden />
                      <span className="pk-section-title">{t(`pack.section.${section}`)}</span>
                      <span className="muted">{list.length}</span>
                    </span>
                  </div>
                  <ul className="pk-list">
                    {list.map((e) => (
                      <ImportEntry key={choiceKey(e)} e={e} choice={choices[choiceKey(e)] ?? defaultChoice(e)} onChoice={(c) => setPicked({ ...picked, [choiceKey(e)]: c })} />
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>
          <p className="small muted">{t('pack.protectedImport')}</p>
        </>
      )}
      {done && <p className="pk-success small">{t('pack.done', { ...done })}</p>}
      {error && <p className="error small">{error}</p>}
      <div className="backup-actions end">
        <button type="button" onClick={onClose}>
          {t('pack.close')}
        </button>
        {preview && (
          <button type="button" className="primary pk-primary" disabled={busy || willChange === 0} onClick={() => void run()}>
            {t('pack.import', { n: willChange })}
          </button>
        )}
      </div>
    </>
  );
}

/** The open study pack dialog, if any (mounted once in `MenuDialogs`). */
export function PackDialog() {
  const t = useT();
  const { mode, path, nonce, close } = usePack();
  if (!mode) return null;
  const onClose = () => {
    if (mode === 'import' && inTauri()) void packApi.cancel().catch(() => undefined);
    close();
  };
  const title = t(mode === 'export' ? 'pack.exportTitle' : 'pack.importTitle');
  return (
    <div className="backup-backdrop" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="backup-dialog pk-dialog" role="dialog" aria-modal="true" aria-label={title} onKeyDown={(e) => e.key === 'Escape' && onClose()}>
        <h2>
          <Package size={18} aria-hidden /> {title}
        </h2>
        {mode === 'export' ? <ExportView onClose={onClose} /> : <ImportView path={path} nonce={nonce} onClose={onClose} />}
      </div>
    </div>
  );
}

