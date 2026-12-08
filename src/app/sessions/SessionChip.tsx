/**
 * The session in the top bar: its name (the window's title), a link mark while it shares its
 * link groups with another session, and a menu — rename, new / duplicate session, link groups,
 * recent sessions.
 */
import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Copy, Layers, Link2, Pencil, Plus } from 'lucide-react';
import { useT } from '../i18n';
import { formatKeys } from '../actions';
import { useSettings } from '../store';
import { channelName, displayName, linkTargets, recentSessions, relativeTime } from './model';
import { duplicateSession, linkWith, newSessionWindow, openSession, promptRename, unlink, useSession } from './sessions';
import './sessions.css';

export function SessionChip() {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const s = useSession();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const name = displayName(s.name, t('session.untitled'));
  const linkedName = s.linkedTo ? displayName(channelName(s.list, s.linkedTo), t('session.untitled')) : '';

  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', down, true);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('mousedown', down, true);
      window.removeEventListener('keydown', key, true);
    };
  }, [open]);

  const run = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };
  const mine = s.linkedTo ?? s.id;
  const seen = new Set<string>();
  const targets = linkTargets(s.list, s.id).filter((x) => x.channel !== s.id && !seen.has(x.channel) && seen.add(x.channel));
  const recent = recentSessions(s.list, s.id, 6);

  return (
    <div className="session-chip-wrap" ref={box}>
      <button
        type="button"
        className={`session-chip${s.name ? '' : ' untitled'}${s.linkedTo ? ' linked' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        title={s.linkedTo ? `${name} · ${t('session.linkedWith', { name: linkedName })}` : name}
        onClick={() => setOpen((o) => !o)}
      >
        {s.linkedTo ? <Link2 size={13} className="session-chip-icon" aria-hidden /> : <Layers size={13} className="session-chip-icon" aria-hidden />}
        <span className="session-chip-name">{name}</span>
        {s.linkedTo && <span className="session-chip-link">{t('session.linkedWith', { name: linkedName })}</span>}
        <ChevronDown size={12} aria-hidden className="session-chip-caret" />
      </button>
      {open && (
        <div className="session-menu" role="menu">
          <div className="session-menu-head">
            <span className="session-menu-name">{name}</span>
            <span className="session-menu-sub">{relativeTime(s.created, lang)}</span>
          </div>
          <button type="button" role="menuitem" onClick={run(() => promptRename())}>
            <Pencil size={13} aria-hidden /> {t('session.rename')}
          </button>
          <button type="button" role="menuitem" onClick={run(newSessionWindow)}>
            <Plus size={13} aria-hidden /> {t('session.new')} <kbd>{formatKeys('mod+shift+n')}</kbd>
          </button>
          <button type="button" role="menuitem" onClick={run(duplicateSession)}>
            <Copy size={13} aria-hidden /> {t('session.duplicate')}
          </button>
          {targets.length > 0 && (
            <>
              <div className="session-menu-section">{t('session.linkSection')}</div>
              <button type="button" role="menuitemradio" aria-checked={mine === s.id} onClick={run(unlink)}>
                <span className="session-radio" aria-hidden /> {t('session.independent')}
              </button>
              {targets.map((x) => (
                <button key={x.channel} type="button" role="menuitemradio" aria-checked={mine === x.channel} onClick={run(() => linkWith(x.channel))}>
                  <span className="session-radio" aria-hidden /> {t('session.linkTo', { name: displayName(x.session.name, t('session.untitled')) })}
                </button>
              ))}
            </>
          )}
          {recent.length > 0 && (
            <>
              <div className="session-menu-section">{t('session.recent')}</div>
              {recent.map((r) => (
                <button key={r.id} type="button" role="menuitem" onClick={run(() => openSession(r.id))}>
                  <span className="session-menu-item-name">{displayName(r.name, t('session.untitled'))}</span>
                  <span className="session-menu-sub">{r.window ? t('session.openNow') : relativeTime(r.lastUsed, lang)}</span>
                </button>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}
