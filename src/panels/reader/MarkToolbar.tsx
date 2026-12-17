/**
 * Floating mini toolbar over a verse selection (B07): five highlight colours and underline, a note
 * on the passage, add to a verse list, copy with citation (and "Copy as…" footnote formats), share,
 * slides and favourite. Verse copies are formatted with a citation (`verseQuotable`).
 */
import { useEffect, useId, useRef, useState } from 'react';
import { markStyleNow, rememberMarkColor, rememberMarkStyle } from '../../app/sync/markColor';
import { Check, Copy, ListPlus, Presentation, Quote, Share2, Star, StickyNote, Underline, X } from 'lucide-react';
import { MARK_COLORS, userApi, type Anchor, type Highlight, type MarkColor, type MarkStyle } from '../../ipc/api';
import { formatReference } from '../../core/bibleref';
import { useSettings } from '../../app/store';
import { useT } from '../../app/i18n';
import { errorText, useUserData } from '../../app/userData';
import { newSlideDeck } from '../../app/actions';
import { copyQuotable, verseQuotable, type VerseSelection } from '../../app/cite/copy';
import { CopyMenu } from '../../app/cite/CopyMenu';
import type { CopyFormat } from '../../core/cite/formats';
import { openShare } from '../share/openShare';
import { CopyLinkButton } from '../../app/CopyLinkButton';
import { Floating } from '../../app/floating';
import { refLink } from '../../core/deeplink';
import { replacedBy, runsOf, selectionAnchors, touching } from './marks';
import { highlightsApi } from '../../ipc/highlights';
import { MARK_KEYS, ariaKeys, withKeys } from './markKeys';
import { useColorNames } from '../highlights/labels';
import { colorName, markTitle } from '../highlights/model';
import './markTexts';
import './marks.css';

export interface SelectedVerse {
  /** Local verse number of the edition. */
  verse: number;
  canonIds: readonly number[];
  text: string;
}

interface Props {
  selection: ReadonlySet<number>;
  /** Selected verses of the edition used for copy and share, in order. */
  verses: SelectedVerse[];
  book: number;
  chapter: number;
  version: string;
  highlights: readonly Highlight[];
  onClear: () => void;
  onMessage: (text: string, error?: boolean) => void;
  /** Opens a popup from outside (context menu "Add note …", "New verse list …"); `n` makes repeats count. */
  request?: { tool: 'note' | 'list'; n: number } | null;
}

const LAST_COLOR_KEY = 'sozzini.markColor';

/** The colour the underline button uses: the last fill colour chosen. */
export function lastMarkColor(): MarkColor {
  const c = localStorage.getItem(LAST_COLOR_KEY) as MarkColor | null;
  return c && MARK_COLORS.includes(c) ? c : 'blue';
}

/**
 * Highlights the selected verses in `color` and `style` (toolbar and the ⌥1–⌥6 shortcuts): older
 * highlights of that style inside the selection are replaced, not piled up.
 */
export async function markSelection(selection: ReadonlySet<number>, highlights: readonly Highlight[], color: MarkColor, style: MarkStyle): Promise<void> {
  const runs = runsOf(selection);
  await Promise.all(replacedBy(highlights, runs, style).map((h) => userApi.deleteHighlight(h.id)));
  for (const a of selectionAnchors(selection)) await userApi.addHighlight(a, color, style);
  rememberMarkColor(color);
}

/**
 * Removes the shown highlights (both styles) that touch the selected verses, as one undoable action
 * (Edit › Undo); resolves to their number.
 */
export async function clearSelectionMarks(selection: ReadonlySet<number>, highlights: readonly Highlight[]): Promise<number> {
  const ids = touching(highlights, selection).map((h) => h.id);
  return ids.length > 0 ? highlightsApi.remove(ids) : 0;
}

/**
 * Copies selected verses with their citation in the default style: `cited` for the toolbar and
 * Edit › Copy with Citation, the footnote format of the settings for Edit › Copy as Footnote.
 * Resolves to "shortened".
 */
export async function copySelectedVerses(sel: VerseSelection, format: CopyFormat = 'cited'): Promise<boolean> {
  const r = await copyQuotable(await verseQuotable(sel), format);
  return r.truncated;
}

export function MarkToolbar({ selection, verses, book, chapter, version, highlights, onClear, onMessage, request }: Props) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const names = useColorNames();
  const [popup, setPopup] = useState<'note' | 'list' | 'cite' | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const popId = useId();
  const owns = (p: typeof popup) => ({ 'aria-expanded': popup === p, 'aria-controls': popup === p ? popId : undefined });
  useEffect(() => {
    if (request) setPopup(request.tool);
  }, [request]);
  const [lastColor, setLastColor] = useState<MarkColor>(lastMarkColor);
  // the style of the colour buttons, kept and synced (`shared.markStyle`)
  const [style, setStyle] = useState<MarkStyle>(markStyleNow);
  const underlineIn = (c: MarkColor) => t('highlights.markNamed', { mark: t('mark.underline'), name: colorName(t, c, names) });
  const sorted = [...selection].sort((a, b) => a - b);
  const first = sorted[0]!;
  const last = sorted.at(-1)!;
  const ref = formatReference(first, last, uiLang, 'short');
  const passageAnchor: Anchor = { type: 'bible', version: null, canonFrom: first, canonTo: last };

  const run = async (job: () => Promise<string | null>) => {
    try {
      const done = await job();
      if (done) onMessage(done);
    } catch (e) {
      onMessage(errorText(e, t), true);
    }
  };

  const mark = (color: MarkColor, style: MarkStyle) =>
    run(async () => {
      await markSelection(selection, highlights, color, style);
      setLastColor(color);
      onClear();
      return null;
    });

  const copy = () =>
    run(async () => {
      const truncated = await copySelectedVerses({ verses, book, chapter, version });
      return truncated ? `${t('mark.copied')} ${t('cite.truncated')}` : t('mark.copied');
    });

  const verseNumbers = verses.map((v) => v.verse);

  return (
    <div ref={bar} className="rd-marktools" role="toolbar" aria-label={t('mark.toolbar')}>
      <span className="rd-marktools-ref">{ref}</span>
      {MARK_COLORS.map((c, i) => (
        <button
          key={c}
          type="button"
          className={`rd-swatch sw-${c}`}
          // ⌥1–⌥5 always highlight; in underline mode the buttons underline in their colour
          title={style === 'underline' ? underlineIn(c) : withKeys(markTitle(t, c, names), MARK_KEYS[i])}
          aria-label={style === 'underline' ? underlineIn(c) : markTitle(t, c, names)}
          aria-keyshortcuts={style === 'underline' ? undefined : ariaKeys(MARK_KEYS[i])}
          onClick={() => void mark(c, style)}
        />
      ))}
      <button
        type="button"
        className={`rd-mt ul-btn ul-${lastColor}${style === 'underline' ? ' active' : ''}`}
        title={t('mark.underlineMode')}
        aria-label={t('mark.underlineMode')}
        aria-pressed={style === 'underline'}
        data-testid="mark-style"
        onClick={() => {
          const next: MarkStyle = style === 'underline' ? 'fill' : 'underline';
          setStyle(next);
          rememberMarkStyle(next);
        }}
      >
        <Underline size={15} />
      </button>
      <span className="rd-mt-sep" />
      <button type="button" className={`rd-mt${popup === 'note' ? ' active' : ''}`} title={t('mark.note')} aria-label={t('mark.note')} {...owns('note')} onClick={() => setPopup(popup === 'note' ? null : 'note')}>
        <StickyNote size={15} />
      </button>
      <button type="button" className={`rd-mt${popup === 'list' ? ' active' : ''}`} title={t('mark.list')} aria-label={t('mark.list')} {...owns('list')} onClick={() => setPopup(popup === 'list' ? null : 'list')}>
        <ListPlus size={15} />
      </button>
      <button type="button" className="rd-mt" title={t('mark.copy')} aria-label={t('mark.copy')} onClick={() => void copy()}>
        <Copy size={15} />
      </button>
      <CopyLinkButton className="rd-mt" link={refLink(first, last, version)} />
      <button type="button" className={`rd-mt${popup === 'cite' ? ' active' : ''}`} title={t('cite.copyAs')} aria-label={t('cite.copyAs')} aria-haspopup="menu" {...owns('cite')} onClick={() => setPopup(popup === 'cite' ? null : 'cite')}>
        <Quote size={15} />
      </button>
      <button
        type="button"
        className="rd-mt"
        title={t('mark.share')}
        aria-label={t('mark.share')}
        onClick={() => openShare({ kind: 'bible', version, book, chapter, verses: verseNumbers })}
      >
        <Share2 size={15} />
      </button>
      <button type="button" className="rd-mt" title={t('mark.slides')} aria-label={t('mark.slides')} onClick={() => void run(async () => (await newSlideDeck(ref), null))}>
        <Presentation size={15} />
      </button>
      <button
        type="button"
        className="rd-mt"
        title={t('mark.favourite')}
        aria-label={t('mark.favourite')}
        onClick={() => void run(async () => (await userApi.addBookmark(passageAnchor, ref), t('mark.favourited')))}
      >
        <Star size={15} />
      </button>
      <span className="rd-mt-sep" />
      <button type="button" className="rd-mt" title={t('mark.clear')} aria-label={t('mark.clear')} onClick={onClear}>
        <X size={15} />
      </button>
      {/* Popups float in the window layer (F14): a narrow or short panel must not clip them. */}
      {popup && (
        <Floating id={popId} anchor={bar} side="top" align="end" gap={8}>
          {popup === 'note' && <NotePopup anchor={passageAnchor} refText={ref} onDone={(m) => (setPopup(null), m && onMessage(m))} onError={(m) => onMessage(m, true)} />}
          {popup === 'cite' && (
            <div className="cite-pop">
              <CopyMenu load={() => verseQuotable({ verses, book, chapter, version })} onMessage={onMessage} onDone={() => setPopup(null)} />
            </div>
          )}
          {popup === 'list' && <ListPopup anchor={passageAnchor} refText={ref} onDone={(m) => (setPopup(null), m && onMessage(m))} onError={(m) => onMessage(m, true)} />}
        </Floating>
      )}
    </div>
  );
}

function NotePopup({ anchor, refText, onDone, onError }: { anchor: Anchor; refText: string; onDone: (m: string | null) => void; onError: (m: string) => void }) {
  const t = useT();
  const [body, setBody] = useState('');
  const save = async () => {
    if (!body.trim()) return onDone(null);
    try {
      await userApi.addNote(anchor, body.trim());
      onDone(t('mark.noteSaved'));
    } catch (e) {
      onError(errorText(e, t));
    }
  };
  return (
    <div className="rd-mt-popup">
      <textarea
        autoFocus
        rows={3}
        value={body}
        placeholder={t('mark.notePlaceholder', { ref: refText })}
        aria-label={t('mark.notePlaceholder', { ref: refText })}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void save();
          if (e.key === 'Escape') onDone(null);
        }}
      />
      <button type="button" className="rd-mt-primary" onClick={() => void save()}>
        <Check size={14} /> {t('mark.noteSave')}
      </button>
    </div>
  );
}

function ListPopup({ anchor, refText, onDone, onError }: { anchor: Anchor; refText: string; onDone: (m: string | null) => void; onError: (m: string) => void }) {
  const t = useT();
  const lists = useUserData(() => userApi.listCollections(), ['collections'], []);
  const [name, setName] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (name !== null) input.current?.focus();
  }, [name]);
  const add = async (id: number, listName: string) => {
    try {
      await userApi.addCollectionItem(id, anchor, refText);
      onDone(t('mark.listAdded', { name: listName }));
    } catch (e) {
      onError(errorText(e, t));
    }
  };
  const create = async () => {
    const n = name?.trim();
    if (!n) return;
    try {
      const c = await userApi.createCollection(n);
      await add(c.id, c.name);
    } catch (e) {
      onError(errorText(e, t));
    }
  };
  return (
    <div className="rd-mt-popup rd-mt-lists">
      {lists.data?.map((c) => (
        <button key={c.id} type="button" className="rd-mt-item" onClick={() => void add(c.id, c.name)}>
          {c.name}
        </button>
      ))}
      {name === null ? (
        <button type="button" className="rd-mt-item muted" onClick={() => setName('')}>
          {t('mark.newList')}
        </button>
      ) : (
        <input
          ref={input}
          value={name}
          placeholder={t('mark.listName')}
          aria-label={t('mark.listName')}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void create();
            if (e.key === 'Escape') setName(null);
          }}
        />
      )}
    </div>
  );
}
