/**
 * Search range selector (V040-ACCORDANCE #4): built-in ranges and the user's own named ranges,
 * plus a small manager to create, edit and delete own ranges (text such as "Röm; 1 Kor 1–4; Gal",
 * parsed by `ranges.ts`). Used by the Bible/Strong tabs and the grammar tab.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Pencil, Trash2, X } from 'lucide-react';
import { inTauri } from '../../ipc/api';
import { rangesApi, type SearchRange } from '../../ipc/searches';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { useDialogFocus } from '../../app/focusTrap';
import { Floating } from '../../app/floating';
import { errorText, useUserDataChanged } from '../../app/userData';
import { BUILTIN_RANGES, builtinName, builtinSpans, parseRangeKey, parseRangeSpec, rangeKey, type Span } from './ranges';
import './grammar/texts';

type Listener = () => void;
const listeners = new Set<Listener>();
let cache: SearchRange[] | null = null;

/**
 * Own ranges, shared by every open search tab; reloaded after each change, also after Undo/Redo,
 * a restored backup or a sync (`user-data-changed` for `searches`).
 */
export function useSavedRanges(): [SearchRange[], () => void] {
  const [list, setList] = useState<SearchRange[]>(cache ?? []);
  const reload = useCallback(() => {
    if (!inTauri()) return;
    rangesApi
      .list()
      .then((l) => {
        cache = l;
        listeners.forEach((f) => f());
      })
      .catch(() => undefined);
  }, []);
  useUserDataChanged(['searches'], reload);
  useEffect(() => {
    const f = () => setList(cache ?? []);
    listeners.add(f);
    if (cache == null) reload();
    return () => {
      listeners.delete(f);
    };
  }, [reload]);
  return [list, reload];
}

/** Spans of a range key (`builtin:gospels`, `saved:3`); undefined = whole Bible or unknown. */
export function spansOfKey(key: string, saved: readonly SearchRange[]): Span[] | undefined {
  const r = parseRangeKey(key);
  if (!r) return undefined;
  if (r.kind === 'builtin') return builtinSpans(r.id);
  return saved.find((s) => s.id === r.id)?.spans;
}

interface SelectProps {
  value: string;
  onChange: (key: string) => void;
  /** Only ranges touching this testament are offered (grammar search). */
  testament?: 'OT' | 'NT';
}

const MANAGE = '__manage';

export function RangeSelect({ value, onChange, testament }: SelectProps) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [saved, reload] = useSavedRanges();
  const [managing, setManaging] = useState(false);
  const anchor = useRef<HTMLSpanElement>(null);
  const fits = (spans: readonly Span[]) => !testament || spans.some(([a, b]) => (testament === 'NT' ? b >= 40_000_000 : a < 40_000_000));
  const builtins = BUILTIN_RANGES.filter((r) => fits(builtinSpans(r.id)) && !(testament && (r.id === 'ot' || r.id === 'nt')));
  const own = saved.filter((s) => fits(s.spans));
  // A saved range deleted elsewhere: fall back to all books.
  useEffect(() => {
    const r = parseRangeKey(value);
    if (r?.kind === 'saved' && cache != null && !saved.some((s) => s.id === r.id)) onChange('');
  }, [value, saved, onChange]);
  return (
    <span ref={anchor} className="range-select">
      <select
        aria-label={t('range.label')}
        title={t('range.label')}
        value={value}
        onChange={(e) => {
          if (e.target.value === MANAGE) setManaging(true);
          else onChange(e.target.value);
        }}
      >
        <option value="">{t('range.any')}</option>
        <optgroup label={t('range.builtin')}>
          {builtins.map((r) => (
            <option key={r.id} value={rangeKey({ kind: 'builtin', id: r.id })}>
              {builtinName(r, lang)}
            </option>
          ))}
        </optgroup>
        {own.length > 0 && (
          <optgroup label={t('range.own')}>
            {own.map((r) => (
              <option key={r.id} value={rangeKey({ kind: 'saved', id: r.id })}>
                {r.name}
              </option>
            ))}
          </optgroup>
        )}
        {inTauri() && <option value={MANAGE}>{t('range.manage')}</option>}
      </select>
      {managing && <RangeManager anchor={anchor} saved={saved} reload={reload} onClose={() => setManaging(false)} onPick={onChange} />}
    </span>
  );
}

interface ManagerProps {
  anchor: RefObject<HTMLSpanElement | null>;
  saved: SearchRange[];
  reload: () => void;
  onClose: () => void;
  onPick: (key: string) => void;
}

function RangeManager({ anchor, saved, reload, onClose, onPick }: ManagerProps) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const ref = useRef<HTMLDivElement>(null);
  useDialogFocus(ref, true, { onClose });
  const [editing, setEditing] = useState<number | null>(null);
  const [name, setName] = useState('');
  const [spec, setSpec] = useState('');
  const [error, setError] = useState<string | null>(null);
  const parsed = useMemo(() => parseRangeSpec(spec, lang), [spec, lang]);
  const edit = (r: SearchRange | null) => {
    setEditing(r?.id ?? null);
    setName(r?.name ?? '');
    setSpec(r?.spec ?? '');
    setError(null);
  };
  const save = async () => {
    if (!name.trim() || !spec.trim()) return;
    if (parsed.spans.length === 0) {
      setError(t('range.empty'));
      return;
    }
    // A part that was not understood would be dropped silently from the saved range.
    if (parsed.unknown.length > 0) return;
    try {
      const input = { name: name.trim(), spec: spec.trim(), spans: parsed.spans };
      const r = editing != null ? await rangesApi.update(editing, input) : await rangesApi.create(input);
      reload();
      onPick(rangeKey({ kind: 'saved', id: r.id }));
      edit(null);
    } catch (e) {
      setError(errorText(e, t));
    }
  };
  const remove = async (r: SearchRange) => {
    try {
      await rangesApi.delete(r.id);
      reload();
      if (editing === r.id) edit(null);
    } catch (e) {
      setError(errorText(e, t));
    }
  };
  return (
    <Floating anchor={anchor} align="start" gap={4} floatingRef={ref} className="saved-pop range-pop" role="dialog" aria-label={t('range.title')}>
      <div className="range-head">
        <strong>{t('range.title')}</strong>
        <button type="button" className="icon-btn" onClick={onClose} aria-label={t('app.close')} title={t('app.close')}>
          <X size={14} />
        </button>
      </div>
      {saved.length === 0 ? (
        <p className="saved-empty">{t('range.none')}</p>
      ) : (
        <ul className="range-list">
          {saved.map((r) => (
            <li key={r.id} className={editing === r.id ? 'on' : ''}>
              <span className="range-name">{r.name}</span>
              <span className="range-spec">{r.spec}</span>
              <button type="button" className="icon-btn" onClick={() => edit(r)} aria-label={t('range.edit')} title={t('range.edit')}>
                <Pencil size={13} />
              </button>
              <button type="button" className="icon-btn" onClick={() => void remove(r)} aria-label={t('range.delete')} title={t('range.delete')}>
                <Trash2 size={13} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="range-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <strong className="range-sub">{editing != null ? t('range.edit') : t('range.new')}</strong>
        <label>
          <span>{t('range.name')}</span>
          <input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} spellCheck={false} />
        </label>
        <label>
          <span>{t('range.spec')}</span>
          <input value={spec} maxLength={1000} placeholder={t('range.spec.placeholder')} onChange={(e) => setSpec(e.target.value)} spellCheck={false} />
        </label>
        <p className="saved-hint">{t('range.hint')}</p>
        {spec.trim() && (
          <p className="range-check" role="status">
            {parsed.unknown.length > 0 ? <span className="range-bad">{t('range.unknown', { parts: parsed.unknown.join('; ') })}</span> : t('range.spans', { n: parsed.spans.length })}
          </p>
        )}
        {error && (
          <p className="saved-error" role="alert">
            {error}
          </p>
        )}
        <div className="saved-actions">
          {editing != null && (
            <button type="button" className="saved-btn" onClick={() => edit(null)}>
              {t('range.cancel')}
            </button>
          )}
          <button type="submit" className="saved-btn primary" disabled={!name.trim() || !spec.trim() || parsed.spans.length === 0 || parsed.unknown.length > 0}>
            {t('range.save')}
          </button>
        </div>
      </form>
    </Floating>
  );
}
