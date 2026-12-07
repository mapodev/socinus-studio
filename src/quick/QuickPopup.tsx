/**
 * The quick-lookup popup (FEATURES N44): one input, candidates for what was typed, and a preview of
 * the chosen one (verses in the default edition, lexicon entry, or lexicon entries and verse hits
 * for a word). ↩ copies with citation (protected text through the guard), ⌘/Ctrl+↩ opens it in a
 * workspace window, Esc hides the popup and returns to the app the user came from.
 *
 * The popup only reads settings (theme, language, default Bible) and never writes workspace state.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Search } from 'lucide-react';
import { api, inTauri, quickApi, type QuickPreview, type TrayModel } from '../ipc/api';
import { useSettings } from '../app/store';
import { useT, type UiLang } from '../app/i18n';
import { copyWithCitation, formatCitedText } from '../app/copy';
import { errorText } from '../app/userData';
import { PLATFORM } from '../app/platform';
import { candidateOfTarget, definitionPreview, passageLabel, resolveQuick, targetOf, type QuickCandidate } from './resolve';
import type { LookupRequest } from '../ipc/quick';
import { previewClipboardGuard } from './protect';

const MAC = PLATFORM === 'macos';
const MOD = MAC ? '⌘' : 'Ctrl+';
const CACHE_MAX = 60;

function requestOf(c: QuickCandidate, version: string): LookupRequest {
  switch (c.kind) {
    case 'passage':
      return { kind: 'passage', version, from: c.from, to: c.to };
    case 'strong':
      return { kind: 'strong', testament: c.testament, number: c.number };
    case 'word':
      return { kind: 'word', version, text: c.text };
  }
}

function keyOf(c: QuickCandidate, version: string, lang: UiLang): string {
  return `${lang}|${version}|${JSON.stringify(requestOf(c, version))}`;
}

const strongId = (testament: string, number: number) => `${testament === 'OT' ? 'H' : 'G'}${number}`;

/** Text for the clipboard and its citation; protected verses are fetched through the guard. */
async function clipboardText(c: QuickCandidate, p: QuickPreview, lang: UiLang): Promise<string | null> {
  if (c.kind === 'strong') {
    const s = p.strongs[0];
    if (!s) return null;
    const head = [strongId(s.testament, s.number), s.lemma, s.translit ? `(${s.translit})` : null].filter(Boolean).join(' ');
    return s.gloss ? `${head}: ${s.gloss.text}` : head;
  }
  if (c.kind !== 'passage' || p.verses.length === 0 || !p.version) return null;
  const first = p.verses[0]!;
  const last = p.verses[p.verses.length - 1]!;
  // The citation names what is copied (a long passage is cut to the verses shown).
  const citation = `${passageLabel(first.canonId, last.canonId, lang)} (${p.version})`;
  if (p.protected) {
    const shared = await api.shareProtected({ kind: 'rnt', book: first.book, chapter: first.chapter, verses: p.verses.filter((v) => v.chapter === first.chapter).map((v) => v.verse) });
    const text = formatCitedText({ text: shared.verses.map((v) => v.text).join(' '), citation, lang });
    await navigator.clipboard.writeText(text);
    return text;
  }
  return copyWithCitation({ text: p.verses.map((v) => v.text).join(' '), citation, lang });
}

export function QuickPopup() {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const version = useSettings((s) => s.defaultVersion);
  const [input, setInput] = useState('');
  const [selected, setSelected] = useState(0);
  const [model, setModel] = useState<TrayModel | null>(null);
  const [preview, setPreview] = useState<QuickPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const cache = useRef(new Map<string, QuickPreview>());

  const typed = useMemo(() => resolveQuick(input, lang), [input, lang]);
  /** Empty input: verse of the day and recent passages from the tray model. */
  const suggestions = useMemo(() => {
    if (!model) return [];
    const entries = [...(model.verse ? [model.verse] : []), ...model.recent];
    return entries.map((e) => candidateOfTarget(e.target, e.label)).filter((c): c is QuickCandidate => c !== null);
  }, [model]);
  const candidates = input.trim() ? typed : suggestions;
  const current = candidates[Math.min(selected, candidates.length - 1)] ?? null;
  const currentKey = current ? keyOf(current, version, lang) : null;

  const reset = useCallback((e?: Event) => {
    const query = e instanceof CustomEvent && typeof e.detail === 'string' ? e.detail : '';
    setInput(query);
    setSelected(0);
    setFlash(null);
    setError(null);
    if (inTauri()) void quickApi.model().then(setModel).catch(() => undefined);
    window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
  }, []);

  useEffect(() => {
    reset();
    window.addEventListener('quick:reset', reset);
    return () => window.removeEventListener('quick:reset', reset);
  }, [reset]);

  useEffect(() => setSelected(0), [input]);

  // Preview of the chosen candidate; short debounce while typing, cached per request.
  useEffect(() => {
    setError(null);
    if (!current || !currentKey || !inTauri()) {
      setPreview(null);
      return;
    }
    const key = currentKey;
    const hit = cache.current.get(key);
    if (hit) {
      setPreview(hit);
      return;
    }
    let alive = true;
    const timer = window.setTimeout(() => {
      quickApi
        .lookup(requestOf(current, version), lang)
        .then((p) => {
          if (cache.current.size >= CACHE_MAX) cache.current.delete(cache.current.keys().next().value!);
          cache.current.set(key, p);
          if (alive) setPreview(p);
        })
        .catch((e: unknown) => {
          if (!alive) return;
          setPreview(null);
          setError(errorText(e, t));
        });
    }, 70);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
    // `currentKey` stands for the candidate, the edition and the language.
  }, [currentKey]);

  const hide = (giveBack: boolean) => {
    if (inTauri()) void quickApi.hide(giveBack);
  };

  const open = (c: QuickCandidate | null) => {
    if (!c || !inTauri()) return;
    void quickApi.open(targetOf(c)).catch((e: unknown) => setError(errorText(e, t)));
  };

  const copy = async () => {
    if (!current) return;
    // A word has nothing to copy: Enter searches it in Studio.
    if (current.kind === 'word') {
      open(current);
      return;
    }
    const p = (currentKey && cache.current.get(currentKey)) || preview;
    if (!p) return;
    try {
      const done = await clipboardText(current, p, lang);
      if (!done) return;
      setFlash(t('quick.copied'));
      window.setTimeout(() => hide(true), 320);
    } catch (e) {
      setError(errorText(e, t));
    }
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    const mod = MAC ? e.metaKey : e.ctrlKey;
    if (e.key === 'Escape') {
      e.preventDefault();
      if (input) setInput('');
      else hide(true);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (mod) open(current);
      else void copy();
    } else if (e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey)) {
      if (candidates.length < 2 && e.key === 'Tab') return;
      e.preventDefault();
      setSelected((i) => (candidates.length ? (i + 1) % candidates.length : 0));
    } else if (e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey)) {
      e.preventDefault();
      setSelected((i) => (candidates.length ? (i - 1 + candidates.length) % candidates.length : 0));
    }
  };

  const enterLabel = current?.kind === 'word' ? t('quick.search') : t('quick.copy');
  const showList = candidates.length > 1 || !input.trim();

  return (
    <div className="qk" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && inputRef.current?.focus()}>
      <header className="qk-head" data-tauri-drag-region>
        <span className="qk-band" aria-hidden />
        <Search size={18} className="qk-icon" aria-hidden />
        <input
          ref={inputRef}
          className="qk-input"
          value={input}
          spellCheck={false}
          autoComplete="off"
          placeholder={t('quick.placeholder')}
          aria-label={t('quick.placeholder')}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onKeyDown}
        />
        <span className="qk-version" title={version}>{preview?.version ?? version}</span>
      </header>
      <div className="qk-body">
        {showList && candidates.length > 0 && (
          <div className="qk-list" role="listbox" aria-label={t('quick.choose')}>
            {!input.trim() && <div className="qk-section">{model?.verse ? t('quick.verseOfDay') : t('quick.recent')}</div>}
            {candidates.map((c, i) => (
              <div key={`${i}-${c.label}`}>
                {!input.trim() && model?.verse && i === 1 && <div className="qk-section">{t('quick.recent')}</div>}
                <button
                  type="button"
                  role="option"
                  aria-selected={c === current}
                  className={`qk-cand${c === current ? ' on' : ''}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setSelected(i)}
                  onDoubleClick={() => open(c)}
                >
                  <span className="qk-cand-label">{c.label}</span>
                  {c.kind === 'passage' && c.pericope && <span className="qk-cand-note">{c.pericope}</span>}
                  {c.kind === 'word' && <span className="qk-cand-note">{t('quick.lexicon')} · {t('quick.verses')}</span>}
                </button>
              </div>
            ))}
          </div>
        )}
        <div
          className={`qk-preview${preview?.protected ? ' protected' : ''}`}
          aria-live="polite"
          onCopy={previewClipboardGuard(!!preview?.protected)}
          onCut={previewClipboardGuard(!!preview?.protected)}
        >
          {error && <div className="qk-error">{error}</div>}
          {!error && !current && <div className="qk-empty">{input.trim() ? t('quick.none') : t('quick.empty')}</div>}
          {!error && current && preview && <PreviewBody candidate={current} preview={preview} lang={lang} />}
        </div>
      </div>
      <footer className="qk-foot">
        {flash ? (
          <span className="qk-flash">✓ {flash}</span>
        ) : (
          <>
            <span><kbd>↩</kbd> {enterLabel}</span>
            <span><kbd>{MOD}↩</kbd> {t('quick.open')}</span>
            {candidates.length > 1 && <span><kbd>↑↓</kbd> {t('quick.choose')}</span>}
            <span className="qk-foot-end"><kbd>esc</kbd> {t('quick.close')}</span>
          </>
        )}
      </footer>
    </div>
  );
}

function PreviewBody({ candidate, preview, lang }: { candidate: QuickCandidate; preview: QuickPreview; lang: UiLang }) {
  const t = useT();
  if (candidate.kind === 'passage') {
    if (preview.verses.length === 0) return <div className="qk-empty">{t('quick.none')}</div>;
    const multi = preview.verses.some((v) => v.chapter !== preview.verses[0]!.chapter);
    return (
      <div className="qk-passage">
        <div className="qk-title">
          {candidate.label}
          {candidate.pericope && <span className="qk-sub"> · {candidate.pericope}</span>}
        </div>
        <p className="qk-text">
          {preview.verses.map((v) => (
            <span key={v.canonId}>
              <sup className="qk-vnum">{multi ? `${v.chapter},${v.verse}` : v.verse}</sup>
              {v.text}{' '}
            </span>
          ))}
        </p>
        {preview.more && <div className="qk-more">{t('quick.more')}</div>}
        {preview.protected && <div className="qk-note">{t('quick.protected')}</div>}
      </div>
    );
  }
  const strongs = preview.strongs;
  return (
    <div className="qk-word">
      {strongs.length > 0 && (
        <>
          {candidate.kind === 'word' && <div className="qk-section">{t('quick.lexicon')}</div>}
          {strongs.map((s) => (
            <div key={`${s.testament}${s.number}`} className="qk-strong">
              <div className="qk-strong-head">
                <span className="qk-strong-id">{strongId(s.testament, s.number)}</span>
                {s.lemma && <span className={`qk-lemma${s.testament === 'OT' ? ' hebrew' : ''}`}>{s.lemma}</span>}
                {s.translit && <span className="qk-translit">{s.translit}</span>}
                {s.gloss && <span className="qk-gloss">{s.gloss.text}</span>}
              </div>
              {candidate.kind === 'strong' && s.def && (
                <p className="qk-def">
                  {definitionPreview(s.def.text).map((r, i) => (
                    <span key={i} className={`${r.bold ? 'b' : ''}${r.italic ? ' i' : ''}`.trim() || undefined}>{r.text}</span>
                  ))}
                </p>
              )}
            </div>
          ))}
        </>
      )}
      {preview.hits.length > 0 && (
        <>
          <div className="qk-section">{t('quick.wordHits', { v: preview.version ?? '' })}</div>
          {preview.hits.map((h) => (
            <div key={h.canonId} className="qk-hit">
              <span className="qk-hit-ref">{passageLabel(h.canonId, h.canonId, lang)}</span>
              <span className="qk-hit-text">
                {h.segs.map((s, i) => (s.h ? <mark key={i}>{s.t}</mark> : <span key={i}>{s.t}</span>))}
              </span>
            </div>
          ))}
        </>
      )}
      {strongs.length === 0 && preview.hits.length === 0 && <div className="qk-empty">{t('quick.none')}</div>}
    </div>
  );
}
