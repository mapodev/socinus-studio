/**
 * One block of a book in the editor: kind, drag handle, move/remove buttons and the editor of its
 * content. Typing is kept in a local draft and saved shortly after (one coalesced undo entry per
 * block in Rust), so a reload never overwrites what is being typed.
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, Bold, GripVertical, Italic, List, ListOrdered, Trash2 } from 'lucide-react';
import type { VersionInfo } from '../../ipc/api';
import { MAX_PARALLEL, MAX_VERSIONS, type BlockData, type BookBlock } from '../../ipc/bookbuilder';
import { flushOnHide, trackSave } from '../../app/autosave';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { anchorLabel } from '../../app/userData';
import { EditionPicker } from './EditionPicker';
import { isStorable, parseBookPassages, passagesLabel, setLayout, toggleList, toggleMarker, toggleVersion, type TextEdit } from './model';

const SAVE_DELAY_MS = 500;

/** Told when typing starts in a draft (the block's edit base is frozen from then on). */
const BeginEdit = createContext<() => void>(() => undefined);

/**
 * Block data as Rust stores it (`BlockData::validated`: headings trimmed, repeated editions
 * dropped), with sorted keys: an echo of the own save compares equal to the edit that caused it.
 */
export function storedForm(d: BlockData): string {
  let v: BlockData = d;
  if (d.kind === 'heading') v = { ...d, text: d.text.trim() };
  if (d.kind === 'bible') v = { ...d, versions: d.versions.filter((x, i) => x !== d.versions[i - 1]) };
  const sorted = (x: unknown): unknown =>
    Array.isArray(x) ? x.map(sorted) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b)).map(([k, y]) => [k, sorted(y)])) : x;
  return JSON.stringify(sorted(v));
}

/** Edits refused because the block changed elsewhere, by block id: kept until the user decides. */
const refused = new Map<number, BlockData>();

/**
 * A local copy of a server value: edits are saved after a pause, on blur and on unmount, and the
 * pending draft is registered with `flushOnHide` so the quit-save round, app undo and hiding the
 * window write it too.
 */
function useDraft<T>(value: T, save: (v: T) => Promise<unknown> | void): [T, (v: T) => void, () => void] {
  const [draft, setDraftState] = useState(value);
  const dirty = useRef(false);
  const latest = useRef(value);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const saveRef = useRef(save);
  saveRef.current = save;
  const begin = useContext(BeginEdit);
  const key = JSON.stringify(value);
  useEffect(() => {
    if (!dirty.current) {
      latest.current = value;
      setDraftState(value);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` is the value's content; a new object with equal content must not reset the draft
  }, [key]);
  const running = useRef<Promise<unknown> | undefined>(undefined);
  const flush = useCallback((): Promise<void> => {
    clearTimeout(timer.current);
    if (!dirty.current) return (running.current ?? Promise.resolve()).then(() => undefined, () => undefined);
    dirty.current = false;
    const done = Promise.resolve(saveRef.current(latest.current));
    running.current = done;
    return done.then(() => undefined, () => undefined);
  }, []);
  const setDraft = useCallback(
    (v: T) => {
      if (!dirty.current) begin();
      latest.current = v;
      dirty.current = true;
      setDraftState(v);
      clearTimeout(timer.current);
      timer.current = setTimeout(flush, SAVE_DELAY_MS);
    },
    [flush, begin],
  );
  useEffect(() => {
    const stop = flushOnHide({ flush, pending: () => dirty.current });
    return () => {
      stop();
      void flush();
    };
  }, [flush]);
  const flushNow = useCallback(() => void flush(), [flush]);
  return [draft, setDraft, flushNow];
}

function TextBlock({ data, save }: { data: Extract<BlockData, { kind: 'text' }>; save: (d: BlockData) => Promise<unknown> | void }) {
  const t = useT();
  const [text, setText, flush] = useDraft(data.text, (v) => save({ kind: 'text', text: v }));
  const area = useRef<HTMLTextAreaElement>(null);
  const apply = (edit: (s: string, a: number, b: number) => TextEdit) => {
    const el = area.current;
    if (!el) return;
    const r = edit(text, el.selectionStart, el.selectionEnd);
    setText(r.text);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(r.start, r.end);
    });
  };
  const tool = (label: string, icon: ReactNode, edit: (s: string, a: number, b: number) => TextEdit) => (
    <button type="button" className="bb-tool" title={label} aria-label={label} onMouseDown={(e) => e.preventDefault()} onClick={() => apply(edit)}>
      {icon}
    </button>
  );
  return (
    <div className="bb-text">
      <div className="bb-toolbar" role="toolbar" aria-label={t('book.kind.text')}>
        {tool(t('book.bold'), <Bold size={14} />, (s, a, b) => toggleMarker(s, a, b, '**'))}
        {tool(t('book.italic'), <Italic size={14} />, (s, a, b) => toggleMarker(s, a, b, '*'))}
        {tool(t('book.bullets'), <List size={14} />, (s, a, b) => toggleList(s, a, b, 'bullet'))}
        {tool(t('book.numbered'), <ListOrdered size={14} />, (s, a, b) => toggleList(s, a, b, 'ordered'))}
      </div>
      <textarea
        ref={area}
        className="bb-textarea"
        value={text}
        rows={Math.min(16, Math.max(3, text.split('\n').length + 1))}
        placeholder={t('book.textPlaceholder')}
        aria-label={t('book.kind.text')}
        onChange={(e) => setText(e.target.value)}
        onBlur={flush}
      />
    </div>
  );
}

function HeadingBlock({ data, save }: { data: Extract<BlockData, { kind: 'heading' }>; save: (d: BlockData) => Promise<unknown> | void }) {
  const t = useT();
  // The level is read when the draft is saved, so a late save of the text keeps a new level.
  const level = useRef(data.level);
  useEffect(() => {
    level.current = data.level;
  }, [data.level]);
  const [text, setText, flush] = useDraft(data.text, (v) => save({ ...data, text: v, level: level.current }));
  const setLevel = (l: 1 | 2) => {
    level.current = l;
    setText(text);
    flush();
  };
  return (
    <div className="bb-heading">
      <input
        className={`bb-heading-input level-${data.level}`}
        value={text}
        placeholder={t('book.headingText')}
        aria-label={t('book.headingText')}
        onChange={(e) => setText(e.target.value)}
        onBlur={flush}
      />
      <div className="bb-segments">
        {([1, 2] as const).map((l) => (
          <button key={l} type="button" className={data.level === l ? 'active' : ''} aria-pressed={data.level === l} onClick={() => setLevel(l)}>
            {t(l === 1 ? 'book.level1' : 'book.level2')}
          </button>
        ))}
      </div>
    </div>
  );
}

function BibleBlock({ data, versions, save }: { data: Extract<BlockData, { kind: 'bible' }>; versions: readonly VersionInfo[]; save: (d: BlockData) => Promise<unknown> | void }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const stored = passagesLabel(data.passages, uiLang);
  const [input, setInput] = useState(stored);
  const [invalid, setInvalid] = useState(false);
  useEffect(() => setInput(stored), [stored]);
  const commit = () => {
    if (input.trim() === stored) return;
    const passages = parseBookPassages(input, uiLang);
    setInvalid(passages.length === 0);
    if (passages.length > 0) save({ ...data, passages });
  };
  const store = (d: Extract<BlockData, { kind: 'bible' }>) => {
    if (isStorable(d)) save(d);
  };
  return (
    <div className="bb-bible">
      <label className="bb-field">
        <span>{t('book.passages')}</span>
        <input
          value={input}
          placeholder={t('book.passagesPlaceholder')}
          aria-invalid={invalid}
          onChange={(e) => setInput(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === 'Enter' && commit()}
        />
        {invalid && <small className="error">{t('book.passagesInvalid')}</small>}
      </label>
      <div className="bb-bible-options">
        <EditionPicker
          versions={versions}
          chosen={data.versions}
          max={data.layout === 'parallel' ? MAX_PARALLEL : MAX_VERSIONS}
          onToggle={(code) => store(toggleVersion(data, code))}
        />
        <div className="bb-segments">
          {(['sequential', 'parallel'] as const).map((l) => (
            <button key={l} type="button" className={data.layout === l ? 'active' : ''} aria-pressed={data.layout === l} onClick={() => store(setLayout(data, l))}>
              {t(`book.layout.${l}`)}
            </button>
          ))}
        </div>
        <label className="bb-check">
          <input type="checkbox" checked={data.verseNumbers} onChange={(e) => store({ ...data, verseNumbers: e.target.checked })} />
          {t('book.verseNumbers')}
        </label>
      </div>
    </div>
  );
}

function QuoteBlock({ data, save }: { data: Extract<BlockData, { kind: 'quote' }>; save: (d: BlockData) => Promise<unknown> | void }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [note, setNote, flush] = useDraft(data.note, (v) => save({ ...data, note: v }));
  return (
    <div className="bb-quote">
      <p className="bb-quote-ref">{anchorLabel(data.anchor, uiLang)}</p>
      <p className="muted small">{t('book.quoteInfo')}</p>
      <textarea
        className="bb-textarea"
        value={note}
        rows={2}
        placeholder={t('book.quoteNote')}
        aria-label={t('book.quoteNote')}
        onChange={(e) => setNote(e.target.value)}
        onBlur={flush}
      />
    </div>
  );
}

export interface BlockRowProps {
  block: BookBlock;
  index: number;
  count: number;
  versions: readonly VersionInfo[];
  dropMark: 'before' | 'after' | null;
  /** `base`: the data this edit started from (the block as shown, or the previous save). */
  onSave: (id: number, data: BlockData, base: BlockData) => Promise<unknown>;
  onMove: (from: number, to: number) => void;
  onRemove: (id: number) => void;
  onDragStart: (index: number) => void;
  onDragOver: (index: number, after: boolean) => void;
  onDrop: (index: number, after: boolean) => void;
  onDragEnd: () => void;
}

export function BlockRow(p: BlockRowProps) {
  const t = useT();
  const { block, index } = p;
  const d = block.data;
  // Saves are written on top of `base`: the data shown when the edit began, then the own saves.
  // Data from elsewhere (sync, undo) becomes the base only while nothing is being edited; during
  // an edit it is a conflict the user resolves (keep mine / take the current version).
  const base = useRef(block.data);
  const editing = useRef(false);
  const edits = useRef(0);
  const inFlight = useRef(0);
  const echoes = useRef<string[]>([]);
  const dropping = useRef(false);
  const [mine, setMine] = useState<BlockData | null>(() => refused.get(block.id) ?? null);
  const [stale, setStale] = useState(() => refused.has(block.id));
  const [gen, setGen] = useState(0);
  useEffect(() => {
    if (!editing.current && inFlight.current === 0 && !refused.has(block.id)) {
      base.current = block.data;
      return;
    }
    const json = storedForm(block.data);
    if (json !== storedForm(base.current) && !echoes.current.includes(json)) setStale(true);
  }, [block.id, block.data]);
  useEffect(() => {
    dropping.current = false;
  }, [gen]);
  const begin = useCallback(() => {
    editing.current = true;
    edits.current += 1;
  }, []);
  const save = (data: BlockData, on: BlockData = base.current): Promise<unknown> | undefined => {
    if (dropping.current) return undefined;
    editing.current = true;
    base.current = data;
    echoes.current = [...echoes.current.slice(-7), storedForm(data)];
    inFlight.current += 1;
    const at = edits.current;
    return trackSave(p.onSave(block.id, data, on)).then(
      () => {
        inFlight.current -= 1;
        if (inFlight.current === 0 && edits.current === at && !refused.has(block.id)) editing.current = false;
      },
      () => {
        // changed elsewhere: nothing was written; keep the edit until the user decides
        inFlight.current -= 1;
        base.current = on;
        refused.set(block.id, data);
        setMine(data);
        setStale(true);
      },
    );
  };
  const keepMine = () => {
    const data = refused.get(block.id);
    refused.delete(block.id);
    setMine(null);
    setStale(false);
    base.current = block.data;
    if (data) save(data, block.data);
  };
  const takeCurrent = () => {
    refused.delete(block.id);
    setMine(null);
    setStale(false);
    editing.current = false;
    base.current = block.data;
    // the editors restart from the current data; their pending drafts are dropped
    dropping.current = true;
    setGen((g) => g + 1);
  };
  const after = (e: DragEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    return e.clientY > r.top + r.height / 2;
  };
  return (
    <li
      className={`bb-block kind-${d.kind}${p.dropMark ? ` drop-${p.dropMark}` : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        p.onDragOver(index, after(e));
      }}
      onDrop={(e) => {
        e.preventDefault();
        p.onDrop(index, after(e));
      }}
    >
      <div className="bb-block-head">
        <span
          className="bb-grip"
          draggable
          title={t('book.dragHandle')}
          aria-hidden
          onDragStart={(e) => {
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', String(block.id));
            p.onDragStart(index);
          }}
          onDragEnd={p.onDragEnd}
        >
          <GripVertical size={14} />
        </span>
        <span className="bb-kind">{t(`book.kind.${d.kind}`)}</span>
        <span className="bb-spacer" />
        <button type="button" className="bb-icon" title={t('book.moveUp')} aria-label={t('book.moveUp')} disabled={index === 0} onClick={() => p.onMove(index, index - 1)}>
          <ArrowUp size={14} />
        </button>
        <button type="button" className="bb-icon" title={t('book.moveDown')} aria-label={t('book.moveDown')} disabled={index === p.count - 1} onClick={() => p.onMove(index, index + 1)}>
          <ArrowDown size={14} />
        </button>
        <button type="button" className="bb-icon" title={t('book.remove')} aria-label={t('book.remove')} onClick={() => p.onRemove(block.id)}>
          <Trash2 size={14} />
        </button>
      </div>
      {stale && (
        <div className="bb-conflict" role="alert">
          <p>{t('userdata.conflict')}</p>
          <p className="muted small">
            {t('userdata.conflictCurrent')} {blockSummary(d, t)}
          </p>
          {mine && (
            <p className="muted small">
              {t('userdata.conflictMine')} {blockSummary(mine, t)}
            </p>
          )}
          <div className="bb-conflict-actions">
            <button type="button" className="bb-button" onClick={keepMine}>
              {t('userdata.keepMine')}
            </button>
            <button type="button" className="bb-button" onClick={takeCurrent}>
              {t('userdata.takeCurrent')}
            </button>
          </div>
        </div>
      )}
      <BeginEdit.Provider value={begin} key={gen}>
        {d.kind === 'heading' && <HeadingBlock data={d} save={save} />}
        {d.kind === 'text' && <TextBlock data={d} save={save} />}
        {d.kind === 'bible' && <BibleBlock data={d} versions={p.versions} save={save} />}
        {d.kind === 'quote' && <QuoteBlock data={d} save={save} />}
      </BeginEdit.Provider>
      {d.kind === 'pageBreak' && <hr className="bb-pagebreak" aria-label={t('book.kind.pageBreak')} />}
    </li>
  );
}

/** A short line for the conflict notice. */
function blockSummary(d: BlockData, t: (key: string) => string): string {
  const s = 'text' in d ? d.text : 'note' in d ? d.note : '';
  return s.trim() ? (s.length > 160 ? `${s.slice(0, 160)}…` : s) : t(`book.kind.${d.kind}`);
}
