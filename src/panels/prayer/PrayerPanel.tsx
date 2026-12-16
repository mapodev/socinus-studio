/**
 * Prayer list panel (V030 F6, Logos "Prayer Lists"): lists of prayer requests with linked verses
 * (reference chips with hover preview), a schedule and a status; "Pray today" walks through the
 * requests due today one by one. Every change is one undoable action (Rust). Private: nothing here
 * is reachable through MCP. Export as Markdown carries only the user's own text and references.
 */
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowDown, ArrowUp, Archive, Check, CircleCheck, Download, HandHeart, Pencil, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { useT, type UiLang } from '../../app/i18n';
import { useLinks, useSettings, type LinkGroup } from '../../app/store';
import { anchorLabel, anchorPassage, errorText, passageAnchor, useUserData } from '../../app/userData';
import { refAttrs } from '../../app/RefHoverCard';
import { recordInfo } from '../../app/undo';
import { parseQuery } from '../../core/bibleref';
import { userApi } from '../../ipc/api';
import { prayerApi, type PrayerItem, type PrayerItemInput, type PrayerList, type PrayerRef, type PrayerStatus } from '../../ipc/prayer';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { dayNumber, msToMidnight, formatSchedule, listMarkdown, parseSchedule, scheduleLabel, toggleDay, weekdayNames, WORKDAYS, type Schedule } from './schedule';
import './texts';
import './prayer.css';
import { FIND_ROOT } from '../../app/find/registry';

type Act = (fn: () => Promise<unknown>) => Promise<void>;

function move<T>(list: readonly T[], from: number, to: number): T[] {
  const out = [...list];
  const [x] = out.splice(from, 1);
  if (x !== undefined) out.splice(to, 0, x);
  return out;
}

function useAct(): [string | null, Act, (e: string | null) => void] {
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const act: Act = async (fn) => {
    try {
      setError(null);
      await fn();
    } catch (e) {
      setError(errorText(e, t));
    }
  };
  return [error, act, setError];
}

export function PrayerPanel(props: PanelProps) {
  const t = useT();
  const [group] = usePanelGroup(props);
  const selected = (props.params.listId as number | undefined) ?? null;
  const today = props.params.mode === 'today';
  const setParams = (p: Record<string, unknown>) => props.api.updateParameters({ ...props.params, ...p });
  const lists = useUserData(() => prayerApi.lists(), ['prayer'], []);
  const list = lists.data ?? [];
  // Without a (valid) choice the first list is shown.
  const current = list.find((l) => l.id === selected) ?? list[0] ?? null;
  const [message, setMessage] = useState<string | null>(null);
  const [error, act, setError] = useAct();
  const uiLang = useSettings((s) => s.uiLang);

  const exportList = (l: PrayerList) =>
    act(async () => {
      const items = await prayerApi.items(l.id);
      const path = await userApi.saveMarkdown(l.name, listMarkdown(l, items, t, uiLang));
      if (path) {
        recordInfo('undo.prayer.export');
        setMessage(t('prayer.exported', { path }));
      }
    });

  return (
    <div className="panel prayer-panel">
      <PanelHeader props={props}>
        <span className="panel-title">{t('panel.prayer')}</span>
        <button type="button" className="prayer-btn" aria-pressed={today} onClick={() => setParams({ mode: today ? 'lists' : 'today' })}>
          <HandHeart size={15} /> {today ? t('prayer.backToLists') : t('prayer.today')}
        </button>
        {!today && current && (
          <button type="button" className="prayer-icon" title={t('prayer.export')} aria-label={t('prayer.export')} onClick={() => void exportList(current)}>
            <Download size={15} />
          </button>
        )}
      </PanelHeader>
      {(message || error) && (
        <p className={`prayer-message${error ? ' error' : ''}`} role="status">
          {error ?? message}
          <button type="button" className="prayer-icon" aria-label={t('prayer.cancel')} onClick={() => {
            setMessage(null);
            setError(null);
          }}>
            <X size={13} />
          </button>
        </p>
      )}
      {today ? (
        <TodayView group={group} />
      ) : (
        <div className="prayer-layout">
          <ListsSide lists={list} loaded={!!lists.data} selected={current?.id ?? null} onSelect={(id) => setParams({ listId: id })} />
          <section className="prayer-main" {...FIND_ROOT}>
            {current ? (
              <ListView key={current.id} list={current} group={group} editItem={(props.params.editItem as number | undefined) ?? null} onEdit={(id) => setParams({ editItem: id })} onDeleted={() => setParams({ listId: null })} />
            ) : (
              <p className="muted prayer-placeholder">{t('prayer.select')}</p>
            )}
            <p className="muted prayer-private">{t('prayer.private')}</p>
          </section>
        </div>
      )}
    </div>
  );
}

function ListsSide({ lists, loaded, selected, onSelect }: { lists: PrayerList[]; loaded: boolean; selected: number | null; onSelect: (id: number) => void }) {
  const t = useT();
  const [name, setName] = useState('');
  const [dragging, setDragging] = useState<number | null>(null);
  const [error, act] = useAct();
  const create = () =>
    act(async () => {
      if (!name.trim()) return;
      const l = await prayerApi.createList(name.trim());
      setName('');
      onSelect(l.id);
    });
  const reorder = (from: number, to: number) => act(() => prayerApi.reorderLists(move(lists, from, to).map((l) => l.id)));
  return (
    <aside className="prayer-side">
      <form
        className="prayer-create"
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <input value={name} maxLength={80} placeholder={t('prayer.newList')} aria-label={t('prayer.listName')} onChange={(e) => setName(e.target.value)} />
        <button type="submit" className="prayer-icon" title={t('prayer.create')} aria-label={t('prayer.create')} disabled={!name.trim()}>
          <Plus size={16} />
        </button>
      </form>
      {loaded && lists.length === 0 && <p className="muted prayer-small">{t('prayer.noLists')}</p>}
      <ul className="prayer-lists">
        {lists.map((l, i) => (
          <li
            key={l.id}
            draggable
            onDragStart={() => setDragging(i)}
            onDragOver={(e) => e.preventDefault()}
            onDrop={() => {
              if (dragging !== null && dragging !== i) void reorder(dragging, i);
              setDragging(null);
            }}
          >
            <button type="button" className={`prayer-list-btn${l.id === selected ? ' active' : ''}`} aria-current={l.id === selected || undefined} onClick={() => onSelect(l.id)}>
              <span className="prayer-list-name">{l.name}</span>
              <span className="muted prayer-small">{t('prayer.openCount', { n: l.openCount })}</span>
            </button>
            <span className="prayer-list-move">
              <button type="button" className="prayer-icon" title={t('prayer.up')} aria-label={`${t('prayer.up')}: ${l.name}`} disabled={i === 0} onClick={() => void reorder(i, i - 1)}>
                <ArrowUp size={13} />
              </button>
              <button type="button" className="prayer-icon" title={t('prayer.down')} aria-label={`${t('prayer.down')}: ${l.name}`} disabled={i === lists.length - 1} onClick={() => void reorder(i, i + 1)}>
                <ArrowDown size={13} />
              </button>
            </span>
          </li>
        ))}
      </ul>
      {error && <p className="error prayer-small">{error}</p>}
    </aside>
  );
}

const FILTERS: PrayerStatus[] = ['open', 'answered', 'archived'];

function ListView({
  list,
  group,
  editItem,
  onEdit,
  onDeleted,
}: {
  list: PrayerList;
  group: LinkGroup | null;
  /** Item whose editor is open (panel param, so the verse menu can open it too). */
  editItem: number | null;
  onEdit: (id: number | null) => void;
  onDeleted: () => void;
}) {
  const onEdited = () => onEdit(null);
  const t = useT();
  const [filter, setFilter] = useState<PrayerStatus>('open');
  const [renaming, setRenaming] = useState(false);
  const [newName, setNewName] = useState(list.name);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // The confirmation replaces the trash button: move the focus onto it.
  const confirmRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (confirmDelete) confirmRef.current?.focus();
  }, [confirmDelete]);
  const [adding, setAdding] = useState(false);
  const [dragging, setDragging] = useState<number | null>(null);
  const [error, act] = useAct();
  const tabsId = useId();
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const items = useUserData(() => prayerApi.items(list.id), ['prayer'], [list.id]);
  /** Arrow keys, Home and End move between the filter tabs (WAI-ARIA tabs, automatic activation). */
  const onTabKey = (e: KeyboardEvent, i: number) => {
    const n = FILTERS.length;
    const to = e.key === 'ArrowRight' ? (i + 1) % n : e.key === 'ArrowLeft' ? (i + n - 1) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    setFilter(FILTERS[to]!);
    tabRefs.current[to]?.focus();
  };
  const all = items.data ?? [];
  const shown = all.filter((i) => i.status === filter);

  // Moves within the shown items, expressed as an order of all items of the list.
  const reorder = (from: number, to: number) =>
    act(async () => {
      const a = shown[from];
      const b = shown[to];
      if (!a || !b) return;
      const ids = all.map((i) => i.id);
      await prayerApi.reorderItems(list.id, move(ids, ids.indexOf(a.id), ids.indexOf(b.id)));
    });

  return (
    <div className="prayer-view">
      <div className="prayer-head">
        {renaming ? (
          <form
            className="prayer-rename"
            onSubmit={(e) => {
              e.preventDefault();
              void act(async () => {
                await prayerApi.renameList(list.id, newName);
                setRenaming(false);
              });
            }}
          >
            <input autoFocus value={newName} maxLength={80} aria-label={t('prayer.listName')} onChange={(e) => setNewName(e.target.value)} />
            <button type="button" className="prayer-icon" aria-label={t('prayer.cancel')} onClick={() => setRenaming(false)}>
              <X size={16} />
            </button>
          </form>
        ) : (
          <h2 className="prayer-title">{list.name}</h2>
        )}
        <button type="button" className="prayer-icon" title={t('prayer.rename')} aria-label={t('prayer.rename')} onClick={() => setRenaming(true)}>
          <Pencil size={15} />
        </button>
        {confirmDelete ? (
          <button ref={confirmRef} type="button" className="prayer-danger" onBlur={() => setConfirmDelete(false)} onClick={() => void act(async () => {
            await prayerApi.deleteList(list.id);
            onDeleted();
          })}>
            {t('prayer.deleteConfirm')}
          </button>
        ) : (
          <button type="button" className="prayer-icon" title={t('prayer.deleteList')} aria-label={t('prayer.deleteList')} onClick={() => setConfirmDelete(true)}>
            <Trash2 size={15} />
          </button>
        )}
      </div>
      <div className="prayer-toolbar">
        <div className="prayer-filters" role="tablist" aria-label={list.name}>
          {FILTERS.map((f, i) => (
            <button
              key={f}
              ref={(el) => {
                tabRefs.current[i] = el;
              }}
              type="button"
              role="tab"
              id={`${tabsId}-tab-${f}`}
              aria-controls={`${tabsId}-panel`}
              aria-selected={filter === f}
              tabIndex={filter === f ? 0 : -1}
              className="prayer-filter"
              onClick={() => setFilter(f)}
              onKeyDown={(e) => onTabKey(e, i)}
            >
              {t(`prayer.filter.${f}`)} <span className="prayer-count">{all.filter((i) => i.status === f).length}</span>
            </button>
          ))}
        </div>
        <button type="button" className="prayer-btn primary" onClick={() => setAdding(true)} disabled={adding}>
          <Plus size={15} /> {t('prayer.newItem')}
        </button>
      </div>
      {error && <p className="error prayer-small">{error}</p>}
      {adding && (
        <ItemEditor
          group={group}
          onCancel={() => setAdding(false)}
          onSave={(input) =>
            act(async () => {
              await prayerApi.createItem(list.id, input);
              setAdding(false);
              setFilter('open');
            })
          }
        />
      )}
      <div role="tabpanel" id={`${tabsId}-panel`} aria-labelledby={`${tabsId}-tab-${filter}`}>
      {items.data && shown.length === 0 && !adding && <p className="muted prayer-empty">{t('prayer.noItems')}</p>}
      <ol className="prayer-items">
        {shown.map((item, i) => (
          <li
            key={item.id}
            className={`prayer-entry${dragging === i ? ' dragging' : ''}`}
            draggable={editItem !== item.id}
            onDragStart={() => setDragging(i)}
            onDragEnd={() => setDragging(null)}
            onDragOver={(e) => e.preventDefault()}
            onDrop={() => {
              if (dragging !== null && dragging !== i) void reorder(dragging, i);
              setDragging(null);
            }}
          >
            {editItem === item.id ? (
              <ItemEditor
                group={group}
                initial={item}
                onCancel={onEdited}
                onSave={(input, base) =>
                  act(async () => {
                    await prayerApi.updateItem(item.id, input, base);
                    onEdited();
                  })
                }
              />
            ) : (
              <ItemCard
                item={item}
                group={group}
                act={act}
                first={i === 0}
                last={i === shown.length - 1}
                onEdit={() => onEdit(item.id)}
                onMove={(d) => void reorder(i, i + d)}
              />
            )}
          </li>
        ))}
      </ol>
      </div>
    </div>
  );
}

function RefChips({ refs, group, onRemove }: { refs: readonly PrayerRef[]; group: LinkGroup | null; onRemove?: (i: number) => void }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const setPassage = useLinks((s) => s.setPassage);
  if (refs.length === 0) return null;
  return (
    <span className="prayer-chips">
      {refs.map((r, i) => {
        const label = anchorLabel(r, uiLang);
        return (
          <span key={`${r.canonFrom}-${r.canonTo}-${i}`} className="prayer-chip">
            <button type="button" className="prayer-chip-ref" {...refAttrs(r.canonFrom, r.canonTo, group)} onClick={() => setPassage(group ?? 'A', anchorPassage(r))}>
              {label}
            </button>
            {onRemove && (
              <button type="button" className="prayer-chip-x" aria-label={t('prayer.removeVerse', { ref: label })} onClick={() => onRemove(i)}>
                <X size={11} />
              </button>
            )}
          </span>
        );
      })}
    </span>
  );
}

function dateText(ms: number, lang: UiLang): string {
  return new Date(ms).toLocaleDateString(lang, { year: 'numeric', month: 'short', day: 'numeric' });
}

function ItemCard({
  item,
  group,
  act,
  first,
  last,
  onEdit,
  onMove,
}: {
  item: PrayerItem;
  group: LinkGroup | null;
  act: Act;
  first: boolean;
  last: boolean;
  onEdit: () => void;
  onMove: (d: -1 | 1) => void;
}) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [answering, setAnswering] = useState(false);
  const schedule = parseSchedule(item.schedule);
  return (
    <div className="prayer-card">
      <div className="prayer-card-main">
        <div className="prayer-card-head">
          <h3>{item.title}</h3>
          {schedule.kind !== 'none' && item.status === 'open' && <span className="prayer-badge">{scheduleLabel(schedule, t, uiLang)}</span>}
        </div>
        {item.body && <p className="prayer-body">{item.body}</p>}
        <RefChips refs={item.refs} group={group} />
        {item.status === 'answered' && item.answeredAt != null && (
          <p className="prayer-answer">
            <CircleCheck size={14} /> {t('prayer.answeredOn', { date: dateText(item.answeredAt, uiLang) })}
            {item.answerNote && <span className="prayer-answer-note"> — {item.answerNote}</span>}
          </p>
        )}
        {item.prayedDays > 0 && <span className="muted prayer-small">{t('prayer.prayedCount', { n: item.prayedDays })}</span>}
        {answering && <AnswerForm item={item} act={act} onDone={() => setAnswering(false)} />}
      </div>
      <div className="prayer-actions">
        {item.status === 'open' && (
          <button type="button" className="prayer-icon" title={t('prayer.answer')} aria-label={t('prayer.answer')} onClick={() => setAnswering(!answering)}>
            <CircleCheck size={15} />
          </button>
        )}
        {item.status !== 'open' && (
          <button type="button" className="prayer-icon" title={t('prayer.reopen')} aria-label={t('prayer.reopen')} onClick={() => void act(() => prayerApi.setStatus(item.id, 'open'))}>
            <RotateCcw size={15} />
          </button>
        )}
        {item.status !== 'archived' && (
          <button type="button" className="prayer-icon" title={t('prayer.archive')} aria-label={t('prayer.archive')} onClick={() => void act(() => prayerApi.setStatus(item.id, 'archived'))}>
            <Archive size={15} />
          </button>
        )}
        <button type="button" className="prayer-icon" title={t('prayer.edit')} aria-label={t('prayer.edit')} onClick={onEdit}>
          <Pencil size={15} />
        </button>
        <button type="button" className="prayer-icon" title={t('prayer.up')} aria-label={t('prayer.up')} disabled={first} onClick={() => onMove(-1)}>
          <ArrowUp size={14} />
        </button>
        <button type="button" className="prayer-icon" title={t('prayer.down')} aria-label={t('prayer.down')} disabled={last} onClick={() => onMove(1)}>
          <ArrowDown size={14} />
        </button>
        <button type="button" className="prayer-icon" title={t('prayer.delete')} aria-label={t('prayer.delete')} onClick={() => void act(() => prayerApi.deleteItem(item.id))}>
          <Trash2 size={14} />
        </button>
      </div>
    </div>
  );
}

function AnswerForm({ item, act, onDone }: { item: PrayerItem; act: Act; onDone: () => void }) {
  const t = useT();
  const [note, setNote] = useState(item.answerNote ?? '');
  return (
    <form
      className="prayer-answer-form"
      onSubmit={(e) => {
        e.preventDefault();
        void act(async () => {
          await prayerApi.setStatus(item.id, 'answered', note);
          onDone();
        });
      }}
    >
      <textarea autoFocus rows={2} maxLength={4000} value={note} placeholder={t('prayer.answerNote')} aria-label={t('prayer.answerNote')} onChange={(e) => setNote(e.target.value)} />
      <div className="prayer-form-actions">
        <button type="button" className="prayer-btn" onClick={onDone}>
          {t('prayer.cancel')}
        </button>
        <button type="submit" className="prayer-btn primary">
          <Check size={14} /> {t('prayer.markAnswered')}
        </button>
      </div>
    </form>
  );
}

function SchedulePicker({ value, onChange }: { value: Schedule; onChange: (s: Schedule) => void }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const names = useMemo(() => weekdayNames(uiLang), [uiLang]);
  const kind = value.kind;
  return (
    <div className="prayer-schedule">
      <select
        aria-label={t('prayer.schedule')}
        value={kind}
        onChange={(e) => {
          const k = e.target.value as Schedule['kind'];
          onChange(k === 'weekdays' ? { kind: k, mask: WORKDAYS } : k === 'monthly' ? { kind: k, day: new Date().getDate() } : { kind: k });
        }}
      >
        <option value="none">{t('prayer.schedule.none')}</option>
        <option value="daily">{t('prayer.schedule.daily')}</option>
        <option value="weekdays">{t('prayer.schedule.weekdays')}</option>
        <option value="monthly">{t('prayer.schedule.monthly')}</option>
      </select>
      {value.kind === 'weekdays' && (
        <span className="prayer-days" role="group" aria-label={t('prayer.schedule.weekdays')}>
          {names.map((n, i) => (
            <button
              key={n}
              type="button"
              className="prayer-day"
              aria-pressed={(value.mask & (1 << i)) !== 0}
              onClick={() => {
                const mask = toggleDay(value.mask, i);
                if (mask !== 0) onChange({ kind: 'weekdays', mask });
              }}
            >
              {n}
            </button>
          ))}
        </span>
      )}
      {value.kind === 'monthly' && (
        <label className="prayer-small">
          {t('prayer.schedule.dayOfMonth')}{' '}
          <input
            type="number"
            min={1}
            max={31}
            value={value.day}
            onChange={(e) => onChange({ kind: 'monthly', day: Math.min(31, Math.max(1, Number(e.target.value) || 1)) })}
          />
        </label>
      )}
    </div>
  );
}

/**
 * Form for a new or an existing item. An existing item is saved on top of the version it was
 * opened with (`base`); if it changes elsewhere meanwhile, the form says so and the user keeps
 * their text or takes the current one (never overwritten unseen).
 */
export function ItemEditor({
  initial,
  group,
  onSave,
  onCancel,
}: {
  initial?: PrayerItem;
  group: LinkGroup | null;
  onSave: (input: PrayerItemInput, base: number | null) => Promise<void>;
  onCancel: () => void;
}) {
  const t = useT();
  const [base, setBase] = useState(initial?.updatedAt ?? null);
  const stale = initial != null && base != null && initial.updatedAt !== base;
  const uiLang = useSettings((s) => s.uiLang);
  const passage = useLinks((s) => s.passage[group ?? 'A']);
  const [title, setTitle] = useState(initial?.title ?? '');
  const [body, setBody] = useState(initial?.body ?? '');
  const [refs, setRefs] = useState<PrayerRef[]>(initial?.refs ?? []);
  const [schedule, setSchedule] = useState<Schedule>(parseSchedule(initial?.schedule ?? 'none'));
  const [ref, setRef] = useState('');
  const [refError, setRefError] = useState(false);

  const addRef = (r: PrayerRef) => setRefs((rs) => (rs.some((x) => x.canonFrom === r.canonFrom && x.canonTo === r.canonTo) || rs.length >= 30 ? rs : [...rs, r]));
  const addTyped = () => {
    const parsed = parseQuery(ref, uiLang);
    if (!parsed) {
      setRefError(true);
      return;
    }
    addRef({ type: 'bible', version: null, canonFrom: parsed.canonFrom, canonTo: parsed.canonTo });
    setRef('');
    setRefError(false);
  };

  return (
    <form
      className="prayer-editor"
      onSubmit={(e) => {
        e.preventDefault();
        if (title.trim()) void onSave({ title: title.trim(), body, refs, schedule: formatSchedule(schedule) }, base);
      }}
    >
      {stale && initial && (
        <div className="prayer-conflict" role="alert">
          <p>{t('userdata.conflict')}</p>
          <p className="muted prayer-small">
            {t('userdata.conflictCurrent')} {initial.title}
            {initial.body ? ` – ${initial.body.length > 160 ? `${initial.body.slice(0, 160)}…` : initial.body}` : ''}
          </p>
          <div className="prayer-conflict-actions">
            <button type="button" className="prayer-btn" onClick={() => setBase(initial.updatedAt)}>
              {t('userdata.keepMine')}
            </button>
            <button
              type="button"
              className="prayer-btn"
              onClick={() => {
                setTitle(initial.title);
                setBody(initial.body);
                setRefs(initial.refs);
                setSchedule(parseSchedule(initial.schedule));
                setBase(initial.updatedAt);
              }}
            >
              {t('userdata.takeCurrent')}
            </button>
          </div>
        </div>
      )}
      <input autoFocus className="prayer-editor-title" value={title} maxLength={200} placeholder={t('prayer.title')} aria-label={t('prayer.title')} onChange={(e) => setTitle(e.target.value)} />
      <textarea rows={3} maxLength={20000} value={body} placeholder={t('prayer.body')} aria-label={t('prayer.body')} onChange={(e) => setBody(e.target.value)} />
      <div className="prayer-editor-refs">
        <RefChips refs={refs} group={group} onRemove={(i) => setRefs((rs) => rs.filter((_, j) => j !== i))} />
        <span className="prayer-ref-add">
          <input
            value={ref}
            placeholder={t('prayer.addVerse')}
            aria-label={t('prayer.addVerse')}
            aria-invalid={refError}
            onChange={(e) => {
              setRef(e.target.value);
              setRefError(false);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                if (ref.trim()) addTyped();
              }
            }}
          />
          <button type="button" className="prayer-icon" aria-label={t('prayer.addVerse')} title={t('prayer.addVerse')} disabled={!ref.trim()} onClick={addTyped}>
            <Plus size={15} />
          </button>
          <button type="button" className="prayer-btn" onClick={() => addRef(passageAnchor(passage) as PrayerRef)}>
            {t('prayer.addCurrent')}
          </button>
        </span>
        {refError && <span className="error prayer-small">{t('prayer.invalidRef')}</span>}
      </div>
      <SchedulePicker value={schedule} onChange={setSchedule} />
      <div className="prayer-form-actions">
        <button type="button" className="prayer-btn" onClick={onCancel}>
          {t('prayer.cancel')}
        </button>
        <button type="submit" className="prayer-btn primary" disabled={!title.trim()}>
          {t('prayer.save')}
        </button>
      </div>
    </form>
  );
}

function TodayView({ group }: { group: LinkGroup | null }) {
  const t = useT();
  const [day, setDay] = useState(() => dayNumber(new Date()));
  const [index, setIndex] = useState(0);
  // The day follows the calendar: re-checked when the window comes back and at midnight.
  useEffect(() => {
    const check = () => setDay(dayNumber(new Date()));
    let timer = window.setTimeout(function tick() {
      check();
      timer = window.setTimeout(tick, msToMidnight(new Date()));
    }, msToMidnight(new Date()));
    const onVisible = () => document.visibilityState === 'visible' && check();
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
  useEffect(() => setIndex(0), [day]);
  const today = useUserData(() => prayerApi.today(day), ['prayer'], [day]);
  const [answering, setAnswering] = useState(false);
  const [error, act] = useAct();
  const list = today.data ?? [];
  const total = list.length;
  const done = list.filter((x) => x.prayed).length;
  const at = Math.min(index, Math.max(0, total - 1));
  const entry = list[at];

  useEffect(() => setAnswering(false), [at]);

  if (!today.data) return <div className="prayer-today" aria-busy="true" />;
  if (total === 0) return <p className="muted prayer-today-empty">{t('prayer.todayEmpty')}</p>;
  const finished = done === total;

  return (
    <div className="prayer-today">
      <div className="prayer-progress" role="group" aria-label={t('prayer.todayProgress', { n: at + 1, total })}>
        {list.map((x, i) => (
          <button key={x.item.id} type="button" className={`prayer-dot${x.prayed ? ' done' : ''}${i === at ? ' current' : ''}`} aria-label={x.item.title} onClick={() => setIndex(i)} />
        ))}
      </div>
      {finished && <p className="prayer-today-done">{t('prayer.todayDone')}</p>}
      {entry && (
        <article className="prayer-today-card">
          <span className="muted prayer-small">
            {entry.listName} · {t('prayer.todayProgress', { n: at + 1, total })}
          </span>
          <h2>{entry.item.title}</h2>
          {entry.item.body && <p className="prayer-body">{entry.item.body}</p>}
          <RefChips refs={entry.item.refs} group={group} />
          {answering && <AnswerForm item={entry.item} act={act} onDone={() => setAnswering(false)} />}
          {error && <p className="error prayer-small">{error}</p>}
          <div className="prayer-today-actions">
            <button type="button" className="prayer-btn" disabled={at === 0} onClick={() => setIndex(at - 1)}>
              {t('prayer.prev')}
            </button>
            <button
              type="button"
              className={`prayer-btn${entry.prayed ? '' : ' primary'}`}
              aria-pressed={entry.prayed}
              onClick={() =>
                void act(async () => {
                  await prayerApi.log(entry.item.id, day, !entry.prayed);
                  if (!entry.prayed && at < total - 1) setIndex(at + 1);
                })
              }
            >
              <Check size={15} /> {entry.prayed ? t('prayer.prayedUndo') : t('prayer.prayed')}
            </button>
            <button type="button" className="prayer-btn" onClick={() => setAnswering(!answering)}>
              <CircleCheck size={15} /> {t('prayer.answer')}
            </button>
            <button type="button" className="prayer-btn" disabled={at >= total - 1} onClick={() => setIndex(at + 1)}>
              {t('prayer.next')}
            </button>
          </div>
        </article>
      )}
    </div>
  );
}
