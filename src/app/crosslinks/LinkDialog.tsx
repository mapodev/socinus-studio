/**
 * "Link to…" (feature A1): a small non-modal dialog that links the passage it was opened for to a
 * target passage — typed ("Joh 1,1-3", "John 1:1") or picked by clicking a verse in any linked
 * reader while "Pick in a reader" is on — with an optional type, label and note. Also edits an
 * existing link. Opened from the reader's verse menu, the cross-references panel and search hits;
 * mounted once in `MenuDialogs`. Each save is one undo step (Rust side).
 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Crosshair, Link2, X } from 'lucide-react';
import { crosslinksApi, LINK_KINDS, CROSSLINK_LIMITS, type CanonPair, type CrossLinkKind } from '../../ipc/api';
import { refLabel } from '../../panels/work/refs';
import { useDialogFocus } from '../focusTrap';
import { useT } from '../i18n';
import { useLinks, useSettings, type LinkGroup, type Passage } from '../store';
import { useUi } from '../ui';
import { errorText } from '../userData';
import { pairOfPassage, parseTarget } from './model';
import { useLinkDialog } from './store';
import './texts';
import './crosslinks.css';

const GROUPS: LinkGroup[] = ['A', 'B', 'C'];

/** The first group whose passage changed between two states (with a verse: a click on a verse). */
export function pickedPassage(prev: Record<LinkGroup, Passage>, next: Record<LinkGroup, Passage>): Passage | null {
  for (const g of GROUPS) {
    const a = prev[g];
    const b = next[g];
    if (b && b !== a && b.verse != null && (a?.book !== b.book || a?.chapter !== b.chapter || a?.verse !== b.verse || a?.verseTo !== b.verseTo)) return b;
  }
  return null;
}

function Dialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const request = useLinkDialog((s) => s.request)!;
  const nonce = useLinkDialog((s) => s.nonce);
  const showNotice = useUi((s) => s.showNotice);
  const editing = request.editing ?? null;
  const from: CanonPair = editing?.from ?? request.from;
  const [target, setTarget] = useState(() => (editing ? refLabel(editing.to[0], editing.to[1], lang) : ''));
  const [picked, setPicked] = useState<CanonPair | null>(editing?.to ?? null);
  const [kind, setKind] = useState<CrossLinkKind>(editing?.kind ?? '');
  const [label, setLabel] = useState(editing?.label ?? '');
  const [note, setNote] = useState(editing?.note ?? '');
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLDivElement>(null);
  useDialogFocus(dialog, true, { onClose, modal: false });

  // A new request (another verse, another link to edit) starts over.
  useEffect(() => {
    const r = useLinkDialog.getState().request;
    if (!r) return;
    const e = r.editing ?? null;
    setTarget(e ? refLabel(e.to[0], e.to[1], useSettings.getState().uiLang) : '');
    setPicked(e?.to ?? null);
    setKind(e?.kind ?? '');
    setLabel(e?.label ?? '');
    setNote(e?.note ?? '');
    setPicking(false);
    setError(null);
  }, [nonce]);

  // "Pick in a reader": the next verse clicked in any linked reader becomes the target.
  useEffect(() => {
    if (!picking) return;
    return useLinks.subscribe((s, prev) => {
      const p = pickedPassage(prev.passage, s.passage);
      if (!p) return;
      const pair = pairOfPassage(p);
      setPicked(pair);
      setTarget(refLabel(pair[0], pair[1], useSettings.getState().uiLang));
      setPicking(false);
      setError(null);
    });
  }, [picking]);

  const resolve = (): CanonPair | string => {
    const typed = target.trim();
    // the picked passage stands as long as the field shows it
    if (picked && typed === refLabel(picked[0], picked[1], lang)) return picked;
    const pair = parseTarget(typed, lang);
    if (!pair) return t('xlink.badTarget');
    return pair;
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const to = resolve();
    if (typeof to === 'string') return setError(to);
    if (to[0] === from[0] && to[1] === from[1]) return setError(t('xlink.same'));
    const input = { from, to, kind, label: label.trim(), note: note.trim() };
    setBusy(true);
    try {
      if (editing) {
        await crosslinksApi.update(editing.id, input);
        showNotice({ text: t('xlink.saved') });
      } else {
        const r = await crosslinksApi.create(input);
        showNotice({ text: t(r.created ? 'xlink.saved' : 'xlink.exists') });
      }
      onClose();
    } catch (err) {
      setError(errorText(err, t));
    } finally {
      setBusy(false);
    }
  };

  const title = t(editing ? 'xlink.editTitle' : 'xlink.linkToTitle');
  return (
    <div ref={dialog} className="xl-dialog" role="dialog" aria-label={title}>
      <div className="xl-head">
        <h2>
          <Link2 size={16} aria-hidden /> {title}
        </h2>
        <button type="button" className="icon-btn" aria-label={t('xlink.cancel')} onClick={onClose}>
          <X size={14} />
        </button>
      </div>
      <form className="xl-form" onSubmit={(e) => void save(e)}>
        <div className="xl-row">
          <span className="xl-label">{t('xlink.from')}</span>
          <span className="xl-from">{refLabel(from[0], from[1], lang)}</span>
        </div>
        <div className="xl-field">
          <span className="xl-label" id="xl-to-label">
            {t('xlink.to')}
          </span>
          <span className="xl-target">
            <input
              className="xl-to"
              aria-labelledby="xl-to-label"
              value={target}
              placeholder={t('xlink.toHint')}
              onChange={(e) => {
                setTarget(e.target.value);
                setError(null);
              }}
            />
            <button type="button" className={`xl-pick${picking ? ' on' : ''}`} aria-pressed={picking} onClick={() => setPicking((p) => !p)}>
              <Crosshair size={14} aria-hidden /> {t('xlink.pick')}
            </button>
          </span>
        </div>
        {picking && (
          <p className="xl-hint" role="status">
            {t('xlink.picking')}
          </p>
        )}
        <label className="xl-field">
          <span className="xl-label">{t('xlink.kind')}</span>
          <select className="xl-kind" value={kind} onChange={(e) => setKind(e.target.value as CrossLinkKind)}>
            {LINK_KINDS.map((k) => (
              <option key={k} value={k}>
                {t(`xlink.kind.${k || 'none'}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="xl-field">
          <span className="xl-label">{t('xlink.label')}</span>
          <input className="xl-labelinput" value={label} maxLength={CROSSLINK_LIMITS.label} onChange={(e) => setLabel(e.target.value)} />
        </label>
        <label className="xl-field">
          <span className="xl-label">{t('xlink.note')}</span>
          <textarea className="xl-note" value={note} rows={3} maxLength={CROSSLINK_LIMITS.note} onChange={(e) => setNote(e.target.value)} />
        </label>
        {error && (
          <p className="error xl-error" role="alert">
            {error}
          </p>
        )}
        <div className="xl-actions">
          <button type="button" onClick={onClose}>
            {t('xlink.cancel')}
          </button>
          <button type="submit" className="primary xl-save" disabled={busy}>
            {t('xlink.save')}
          </button>
        </div>
      </form>
    </div>
  );
}

export function LinkDialog() {
  const open = useLinkDialog((s) => s.request !== null);
  const close = useLinkDialog((s) => s.close);
  return open ? <Dialog onClose={close} /> : null;
}
