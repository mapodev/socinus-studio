/**
 * "Grammar filters" button of the reader header and its dialog: the panel's filters (show/hide,
 * remove) and three ways to add one — a preset of the chapter's testament, an own query in the
 * grammar search's text form (`[aor ptc]`, `[G2316 dat]`, `[article] +0 agree [θεός]`), or a saved
 * grammar search. At most four filters (`MAX_FILTERS`). The dialog is fixed to the window (the
 * header never clips it); Esc or a click outside closes it.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { ListFilter, X } from 'lucide-react';
import { inTauri } from '../../../ipc/api';
import type { GrammarTestament } from '../../../ipc/grammar';
import { searchesApi, type SavedSearch } from '../../../ipc/searches';
import { useT } from '../../../app/i18n';
import { parseGrammarText } from '../../search/grammar/model';
import { loadFacets, useFacets, vocabOf } from '../../search/grammar/facets';
import { addFilter, filterLabel, GF_PRESET_IDS, GF_PRESETS, MAX_FILTERS, presetFilter, removeFilter, toggleFilter, type AddResult, type GrammarFilter } from './model';
import './texts';
import './filters.css';

interface Props {
  testament: GrammarTestament;
  filters: GrammarFilter[];
  save: (list: GrammarFilter[]) => void;
}

type Msg = { text: string; error: boolean } | null;

export function GrammarFilterMenu({ testament, filters, save }: Props) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const [text, setText] = useState('');
  const [msg, setMsg] = useState<Msg>(null);
  const [saved, setSaved] = useState<SavedSearch[] | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const ownId = useId();
  const facets = useFacets(testament);
  const active = filters.some((f) => f.on);

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      if (!btn.current) return;
      const r = btn.current.getBoundingClientRect();
      setPos({ top: r.bottom + 4, left: Math.max(8, Math.min(r.left, window.innerWidth - 372)) });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open]);

  const placed = pos != null;
  useEffect(() => {
    if (!open) return;
    box.current?.querySelector<HTMLElement>('input, button')?.focus();
    const onDown = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open, placed]);

  // Saved grammar searches, read when the dialog opens.
  useEffect(() => {
    if (!open || !inTauri()) return;
    let live = true;
    searchesApi
      .list()
      .then((l) => live && setSaved(l.filter((s) => s.kind === 'grammar' && s.filters.grammar)))
      .catch(() => live && setSaved([]));
    return () => {
      live = false;
    };
  }, [open]);

  const close = () => {
    setOpen(false);
    setMsg(null);
    btn.current?.focus();
  };

  const apply = (r: AddResult, name: string): boolean => {
    if (r.error) {
      setMsg({ text: t(`gf.${r.error}`), error: true });
      return false;
    }
    save(r.list);
    setMsg({ text: t('gf.added', { name }), error: false });
    return true;
  };

  const addOwn = async (e: FormEvent) => {
    e.preventDefault();
    const src = text.trim();
    if (!src) return;
    // The other testament's values are needed when a G/H number names it.
    const other: GrammarTestament = testament === 'NT' ? 'OT' : 'NT';
    const otherFacets = /(^|[\s[])[GH]\d/i.test(src) ? await loadFacets(other).catch(() => null) : null;
    const r = parseGrammarText(src, (tt) => vocabOf(tt === testament ? facets : otherFacets), testament);
    if (!r.state) {
      setMsg({ text: t(`grammar.text.${r.error?.key ?? 'noSlot'}`, { token: r.error?.token ?? '' }), error: true });
      return;
    }
    if (apply(addFilter(filters, { name: src, grammar: r.state, basis: 'all' }), src)) setText('');
  };

  const addSaved = (id: string) => {
    const s = saved?.find((x) => String(x.id) === id);
    if (!s?.filters.grammar) return;
    apply(addFilter(filters, { name: s.name, grammar: s.filters.grammar, basis: s.filters.basis ?? 'na' }), s.name);
  };

  const full = filters.length >= MAX_FILTERS;
  const presets = GF_PRESET_IDS.filter((p) => GF_PRESETS[p].testament === testament);

  return (
    <>
      <button
        ref={btn}
        type="button"
        className={`icon-btn${active ? ' active' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t('gf.menu')}
        title={t('gf.menu')}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <ListFilter size={16} />
      </button>
      {open &&
        pos &&
        createPortal(
          <div
            ref={box}
            className="gf-dialog"
            role="dialog"
            aria-labelledby={titleId}
            style={{ top: pos.top, left: pos.left }}
            onKeyDown={(e) => {
              if (e.key !== 'Escape') return;
              e.preventDefault();
              e.stopPropagation();
              close();
            }}
          >
            <h2 id={titleId}>{t('gf.menu')}</h2>
            <h3>{t('gf.current')}</h3>
            {filters.length === 0 ? (
              <p className="gf-msg">{t('gf.none')}</p>
            ) : (
              <ul className="gf-list">
                {filters.map((f, i) => {
                  const name = filterLabel(f, t);
                  return (
                    <li key={f.id} className="gf-row">
                      <label>
                        <input type="checkbox" checked={f.on} aria-label={t('gf.toggle', { name })} onChange={() => save(toggleFilter(filters, f.id))} />
                        <span className="gf-sample" data-gf={i + 1} aria-hidden>
                          Aa
                        </span>
                        <span title={f.grammar.testament === testament ? undefined : t('gf.other')}>{name}</span>
                      </label>
                      <button type="button" aria-label={t('gf.remove', { name })} title={t('gf.remove', { name })} onClick={() => save(removeFilter(filters, f.id))}>
                        <X size={14} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            <h3>{t('gf.presets')}</h3>
            <div className="gf-presets">
              {presets.map((p) => (
                <button key={p} type="button" disabled={full} onClick={() => apply(addFilter(filters, presetFilter(p)), t(`gf.preset.${p}`))}>
                  {t(`gf.preset.${p}`)}
                </button>
              ))}
            </div>
            <h3>
              <label htmlFor={ownId}>{t('gf.own')}</label>
            </h3>
            <form className="gf-own" onSubmit={(e) => void addOwn(e)}>
              <input id={ownId} value={text} placeholder={t('gf.ownPlaceholder')} spellCheck={false} onChange={(e) => setText(e.target.value)} />
              <button type="submit" disabled={full || text.trim() === ''}>
                {t('gf.add')}
              </button>
            </form>
            <h3>{t('gf.saved')}</h3>
            <select value="" aria-label={t('gf.saved')} disabled={full || !saved || saved.length === 0} onChange={(e) => addSaved(e.target.value)}>
              <option value="">{saved && saved.length === 0 ? t('gf.savedNone') : t('gf.savedPick')}</option>
              {(saved ?? []).map((s) => (
                <option key={s.id} value={String(s.id)}>
                  {s.name}
                  {s.filters.grammar?.testament !== testament ? ` (${t('gf.other')})` : ''}
                </option>
              ))}
            </select>
            {full && <p className="gf-msg">{t('gf.full')}</p>}
            <p className={`gf-msg${msg?.error ? ' error' : ''}`} role="status">
              {msg?.text ?? ''}
            </p>
            <p className="gf-hint">{t('gf.hint')}</p>
          </div>,
          document.body,
        )}
    </>
  );
}
