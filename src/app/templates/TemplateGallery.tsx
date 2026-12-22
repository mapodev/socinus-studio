/**
 * The template gallery (PLAN-1.0.0 §4.2, PT2): every built-in workspace template and the user's own,
 * each with a preview of its arrangement. A card selects, a double click or Return applies; the large
 * preview names the panels and offers Apply (undoable), the Live template's "Open Live Studio", and
 * for the user's templates Rename, Export… and Delete. "Save current workspace…" and "Import…" add
 * templates. Mounted once in `MenuDialogs`; opened from Window › Workspace Templates…, ⌘K, the start
 * page and the first-steps strip.
 */
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { Check, Columns3, Download, GraduationCap, LayoutTemplate, Library, Link2, Mic, Microscope, Pencil, Plus, Radio, ChartColumn, Trash2, Upload, X, type LucideProps } from 'lucide-react';
import type { ComponentType } from 'react';
import { actionDef, formatKeys, runAction } from '../actions';
import { useDialogFocus } from '../focusTrap';
import { useT } from '../i18n';
import { useMenuData } from '../menu/dynamic';
import { useUi } from '../ui';
import { undoEntry } from '../undo';
import { errorTextNow } from '../userData';
import { applyTemplate, applyUserTemplate } from './apply';
import { TEMPLATES, type BuiltinTemplate } from './builtins';
import { cleanName, TemplateFileProblem, templateErrorKey } from './file';
import { fromSerialized, templatePanels, type TemplateNode } from './model';
import { useTemplateGallery, type TemplateKey } from './store';
import { panelIcon, Thumbnail } from './Thumbnail';
import { deleteTemplate, exportTemplate, importTemplate, renameTemplate, saveCurrentAsTemplate, suggestedName, userTemplates } from './user';
import './texts';
import './templates.css';

const ICONS: Record<string, ComponentType<LucideProps>> = { GraduationCap, Columns3, Microscope, ChartColumn, Library, Mic, Radio };

interface Entry {
  key: TemplateKey;
  title: string;
  text: string;
  tree: TemplateNode;
  builtin: BuiltinTemplate | null;
  keys?: string;
}

type Naming = { mode: 'save'; value: string } | { mode: 'rename'; from: string; value: string };

const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;

function notify(text: string, error = false, action?: { label: string; run: () => void }): void {
  useUi.getState().showNotice({ text, error, ...(action ? { action } : {}) });
}

/** Moves focus between the cards with the arrow keys (by position: rows and columns of both sections). */
function moveFocus(e: KeyboardEvent<HTMLElement>, root: HTMLElement | null): void {
  if (!root || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
  const cards = [...root.querySelectorAll<HTMLElement>('.tpl-card')];
  const at = cards.indexOf(document.activeElement as HTMLElement);
  if (at < 0 || cards.length === 0) return;
  e.preventDefault();
  let next = at;
  if (e.key === 'ArrowLeft') next = Math.max(0, at - 1);
  else if (e.key === 'ArrowRight') next = Math.min(cards.length - 1, at + 1);
  else if (e.key === 'Home') next = 0;
  else if (e.key === 'End') next = cards.length - 1;
  else {
    const r = cards[at]!.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const down = e.key === 'ArrowDown';
    const rows = cards.map((c) => c.getBoundingClientRect()).map((b, i) => ({ i, b })).filter(({ b }) => (down ? b.top > r.top + 4 : b.top < r.top - 4));
    if (rows.length > 0) {
      const rowTop = down ? Math.min(...rows.map(({ b }) => b.top)) : Math.max(...rows.map(({ b }) => b.top));
      const row = rows.filter(({ b }) => Math.abs(b.top - rowTop) < 4);
      next = row.reduce((best, c) => (Math.abs(c.b.left + c.b.width / 2 - cx) < Math.abs(best.b.left + best.b.width / 2 - cx) ? c : best)).i;
    }
  }
  cards[next]!.focus();
}

function Card({ entry, index, selected, onSelect, onApply }: { entry: Entry; index: number; selected: boolean; onSelect: () => void; onApply: () => void }) {
  const Icon = entry.builtin ? (ICONS[entry.builtin.icon] ?? LayoutTemplate) : LayoutTemplate;
  return (
    <button
      type="button"
      className={`tpl-card${selected ? ' selected' : ''}`}
      style={{ '--i': index } as CSSProperties}
      aria-pressed={selected}
      data-template={entry.key}
      onClick={onSelect}
      onFocus={onSelect}
      onDoubleClick={onApply}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          onApply();
        }
      }}
    >
      <span className="tpl-card-art">
        <Thumbnail tree={entry.tree} label={entry.title} />
      </span>
      <span className="tpl-card-text">
        <span className="tpl-card-title">
          <Icon size={13} aria-hidden />
          <span>{entry.title}</span>
          {entry.keys && <kbd>{formatKeys(entry.keys)}</kbd>}
        </span>
        <span className="tpl-card-sub">{entry.text}</span>
      </span>
    </button>
  );
}

export function TemplateGallery() {
  const t = useT();
  const { open, selected, close, select } = useTemplateGallery();
  // The user's templates change with undo, other windows and the menus: read again on each bump.
  const tick = useMenuData((s) => s.tick);
  const [closing, setClosing] = useState(false);
  const [naming, setNaming] = useState<Naming | null>(null);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const nameHintId = useId();
  useDialogFocus(ref, open);

  useEffect(() => {
    if (open) {
      setClosing(false);
      setNaming(null);
    }
  }, [open]);

  const builtins: Entry[] = useMemo(
    () => TEMPLATES.map((b, i) => ({ key: `b:${b.id}` as TemplateKey, title: t(b.titleKey), text: t(b.textKey), tree: b.tree, builtin: b, keys: i < 9 ? `mod+${i + 1}` : undefined })),
    [t],
  );
  const mine: Entry[] = useMemo(() => {
    void tick;
    return userTemplates().flatMap((l) => {
      const tree = fromSerialized(l.json);
      if (!tree) return [];
      const n = templatePanels(tree).length;
      return [{ key: `u:${l.name}` as TemplateKey, title: l.name, text: t('templates.panelCount', { n }), tree, builtin: null }];
    });
  }, [t, tick]);

  const all = useMemo(() => [...builtins, ...mine], [builtins, mine]);
  const current = all.find((e) => e.key === selected) ?? builtins[0]!;

  // A new naming form starts with its proposal selected, ready to type over.
  const namingMode = naming?.mode;
  useEffect(() => {
    if (namingMode) nameInput.current?.select();
  }, [namingMode]);

  if (!open) return null;

  const finish = () => {
    if (closing) return;
    if (reducedMotion()) {
      close();
      return;
    }
    setClosing(true);
    // Hidden windows may hold animations at their first frame: close anyway.
    window.setTimeout(close, 240);
  };

  const apply = (e: Entry) => {
    if (e.builtin) applyTemplate(e.builtin.id);
    else applyUserTemplate(e.title);
    finish();
  };

  const names = mine.map((m) => m.title);
  // The name as it will be saved (spaces merged, control characters gone): "A  B" is taken by "A B".
  const value = naming ? (cleanName(naming.value) ?? '') : '';
  const taken = naming ? names.includes(value) && !(naming.mode === 'rename' && naming.from === value) : false;

  const submitName = () => {
    if (!naming || value === '') return;
    if (naming.mode === 'save') {
      const name = saveCurrentAsTemplate(value);
      if (!name) {
        notify(t('templates.saveFailed'), true);
        return;
      }
      select(`u:${name}`);
      notify(t('templates.saved', { name }));
    } else {
      if (taken) return;
      const name = renameTemplate(naming.from, value);
      if (!name) {
        notify(t('templates.renameFailed'), true);
        return;
      }
      select(`u:${name}`);
      notify(t('templates.renamed', { name }));
    }
    setNaming(null);
  };

  const fileError = (e: unknown) => {
    const key = templateErrorKey(e);
    notify(key ? t(key, { panel: e instanceof TemplateFileProblem ? (e.detail ?? '') : '' }) : errorTextNow(e), true);
  };

  const doImport = async () => {
    setBusy(true);
    try {
      const name = await importTemplate();
      if (name) {
        select(`u:${name}`);
        notify(t('templates.imported', { name }));
      }
    } catch (e) {
      fileError(e);
    } finally {
      setBusy(false);
    }
  };

  const doExport = async (name: string) => {
    setBusy(true);
    try {
      const path = await exportTemplate(name);
      if (path) notify(t('templates.exported', { path }));
    } catch (e) {
      fileError(e);
    } finally {
      setBusy(false);
    }
  };

  const doDelete = async (name: string) => {
    const i = mine.findIndex((m) => m.title === name);
    const recorded = deleteTemplate(name);
    const next = mine[i + 1] ?? mine[i - 1];
    select(next ? next.key : 'b:study');
    // "Undo" undoes exactly this deletion (not whatever ⌘Z would undo now); without an entry there is none.
    const entry = await recorded;
    notify(t('templates.deleted', { name }), false, entry != null ? { label: t('templates.undo'), run: () => void undoEntry(entry) } : undefined);
  };

  const panels = templatePanels(current.tree);
  const kinds = [...new Set(panels.map((p) => p.component))];
  const linked = panels.some((p) => p.params?.group === 'A');
  const extra = current.builtin?.extra && actionDef(current.builtin.extra.action) ? current.builtin.extra : null;

  return (
    <div className={`tpl-backdrop${closing ? ' is-closing' : ''}`} role="presentation" onMouseDown={(e) => e.target === e.currentTarget && finish()}>
      <div
        ref={ref}
        className="tpl-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            if (naming) setNaming(null);
            else finish();
          }
        }}
      >
        <header className="tpl-head">
          <span className="tpl-head-icon" aria-hidden>
            <LayoutTemplate size={18} />
          </span>
          <div className="tpl-head-text">
            <h2 id={titleId}>{t('templates.title')}</h2>
            <p>{t('templates.intro', { undo: formatKeys('mod+z') })}</p>
          </div>
          <button type="button" className="icon-btn tpl-close" aria-label={t('app.close')} title={t('app.close')} onClick={finish}>
            <X size={16} />
          </button>
        </header>
        <div className="tpl-body">
          <div className="tpl-list" onKeyDown={(e) => moveFocus(e, ref.current)}>
            <section aria-labelledby={`${titleId}-b`}>
              <h3 id={`${titleId}-b`} className="tpl-section">
                {t('templates.builtin')}
              </h3>
              <div className="tpl-grid">
                {builtins.map((e, i) => (
                  <Card key={e.key} entry={e} index={i} selected={current.key === e.key} onSelect={() => select(e.key)} onApply={() => apply(e)} />
                ))}
              </div>
            </section>
            <section aria-labelledby={`${titleId}-u`}>
              <div className="tpl-section-row">
                <h3 id={`${titleId}-u`} className="tpl-section">
                  {t('templates.mine')}
                </h3>
                <span className="tpl-tools">
                  <button type="button" className="tpl-tool" onClick={() => setNaming({ mode: 'save', value: suggestedName() })} disabled={busy}>
                    <Plus size={13} aria-hidden /> {t('templates.saveCurrent')}
                  </button>
                  <button type="button" className="tpl-tool" onClick={() => void doImport()} disabled={busy}>
                    <Upload size={13} aria-hidden /> {t('templates.import')}
                  </button>
                </span>
              </div>
              {mine.length === 0 ? (
                <p className="tpl-empty">{t('templates.mineEmpty')}</p>
              ) : (
                <div className="tpl-grid">
                  {mine.map((e, i) => (
                    <Card key={e.key} entry={e} index={builtins.length + i} selected={current.key === e.key} onSelect={() => select(e.key)} onApply={() => apply(e)} />
                  ))}
                </div>
              )}
            </section>
          </div>
          <aside className="tpl-side">
            <div key={current.key} className="tpl-preview">
              <Thumbnail tree={current.tree} detail label={current.title} />
            </div>
            <div key={`${current.key}-text`} className="tpl-about">
              <h3 className="tpl-about-title">
                {current.title}
                {current.keys && <kbd>{formatKeys(current.keys)}</kbd>}
              </h3>
              {current.builtin && <p className="tpl-about-text">{current.text}</p>}
              <p className="tpl-about-label">{t('templates.panels')}</p>
              <ul className="tpl-chips">
                {kinds.map((k) => {
                  const Icon = panelIcon(k);
                  return (
                    <li key={k} className="tpl-chip">
                      <Icon size={12} aria-hidden /> {t(`panel.${k}`)}
                    </li>
                  );
                })}
              </ul>
              {linked && (
                <p className="tpl-linked">
                  <Link2 size={12} aria-hidden /> {t('templates.linked')}
                </p>
              )}
            </div>
            {naming ? (
              <form
                className="tpl-name-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  submitName();
                }}
              >
                <label>
                  {t('templates.name')}
                  <input
                    ref={nameInput}
                    autoFocus
                    value={naming.value}
                    maxLength={80}
                    spellCheck={false}
                    aria-describedby={taken ? nameHintId : undefined}
                    aria-invalid={naming.mode === 'rename' && taken ? true : undefined}
                    onChange={(e) => setNaming({ ...naming, value: e.target.value })}
                  />
                </label>
                {taken && (
                  <p id={nameHintId} className={`tpl-name-hint${naming.mode === 'rename' ? ' error' : ''}`}>
                    {naming.mode === 'save' ? t('templates.exists') : t('templates.nameTaken')}
                  </p>
                )}
                <span className="tpl-actions">
                  <button type="submit" className="primary" disabled={value === '' || (naming.mode === 'rename' && taken)}>
                    <Check size={14} aria-hidden /> {naming.mode === 'save' && taken ? t('templates.replace') : t('templates.save')}
                  </button>
                  <button type="button" onClick={() => setNaming(null)}>
                    {t('templates.cancel')}
                  </button>
                </span>
              </form>
            ) : (
              <div className="tpl-actions">
                <button type="button" className="primary tpl-apply" onClick={() => apply(current)}>
                  <Check size={14} aria-hidden /> {t('templates.apply')}
                </button>
                {extra && (
                  <button type="button" className="tpl-extra" onClick={() => runAction(extra.action)}>
                    <Radio size={14} aria-hidden /> {t(extra.labelKey)}
                  </button>
                )}
                {!current.builtin && (
                  <span className="tpl-own">
                    <button type="button" onClick={() => setNaming({ mode: 'rename', from: current.title, value: current.title })} disabled={busy}>
                      <Pencil size={13} aria-hidden /> {t('templates.rename')}
                    </button>
                    <button type="button" onClick={() => void doExport(current.title)} disabled={busy}>
                      <Download size={13} aria-hidden /> {t('templates.export')}
                    </button>
                    <button type="button" className="danger" onClick={() => void doDelete(current.title)} disabled={busy}>
                      <Trash2 size={13} aria-hidden /> {t('templates.delete')}
                    </button>
                  </span>
                )}
              </div>
            )}
            <p className="tpl-key-hint">{t('templates.keyHint')}</p>
          </aside>
        </div>
      </div>
    </div>
  );
}
