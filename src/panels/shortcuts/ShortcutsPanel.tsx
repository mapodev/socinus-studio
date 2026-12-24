/**
 * Keyboard shortcuts overview (Help menu, ⌘/), generated from the menu model: every visible entry
 * with a shortcut, by menu, in the conventions of the platform (⌘ symbols on macOS, Ctrl+…
 * elsewhere), plus the reader's own keys and the menu bar keys; filtered by typing, with the
 * conflict check and print / PDF of the overview (`overview.ts`, PLAN-1.0.0 §4.2 PT1). The list
 * alone is also shown in Settings › Shortcuts.
 */
import { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, FileDown, Printer } from 'lucide-react';
import { formatKeys } from '../../app/actions';
import { fold } from '../../app/palette/intents';
import { useT, type UiLang } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { useUi } from '../../app/ui';
import { errorTextNow } from '../../app/userData';
import { menuEnv, useMenuVersion } from '../../app/menu/env';
import { resolveMenus, type RNode } from '../../app/menu/state';
import { api, inTauri, type PdfOptions } from '../../ipc/api';
import type { PanelProps } from '../registry';
import { findConflicts, shortcutsOutsideMenu, shortcutsPdfData, type Conflict } from './overview';
import '../../app/menu/texts';
import '../../app/find/texts';
import './texts';
import './shortcuts.css';

export interface ShortcutGroup {
  id: string;
  title: string;
  rows: { id: string; label: string; keys: string }[];
}

function collect(nodes: RNode[], path: string, out: ShortcutGroup['rows']): void {
  for (const n of nodes) {
    if (n.kind === 'submenu') collect(n.items, `${path}${n.label} › `, out);
    else if (n.kind === 'item' && n.keys) out.push({ id: n.id, label: `${path}${n.label.replace(/\s*…$/, '')}`, keys: n.keys });
  }
}

/** Shortcut groups of the menus for the current platform and language. */
export function useShortcutGroups(): ShortcutGroup[] {
  const v = useMenuVersion();
  const lang = useSettings((s) => s.uiLang);
  return useMemo(() => {
    const { plat, env } = menuEnv();
    return resolveMenus(plat, lang, env)
      .map((m) => {
        const rows: ShortcutGroup['rows'] = [];
        collect(m.items, '', rows);
        return { id: m.id, title: m.label, rows };
      })
      .filter((g) => g.rows.length > 0);
    // `v` changes whenever the menus may look different.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `v` re-reads the menu state
  }, [v, lang]);
}

/** The groups shown for `filter`: the menus' shortcuts, the reader's own keys and the menu bar keys. */
export function useShownGroups(filter: string): ShortcutGroup[] {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const { plat } = menuEnv();
  const mac = plat === 'mac';
  const groups = useShortcutGroups();
  const outside = shortcutsOutsideMenu(plat, lang).map((r) => ({ ...r, keys: formatKeys(r.keys, mac) }));
  const extra: ShortcutGroup[] = [
    ...(outside.length > 0 ? [{ id: 'other', title: t('shortcuts.other'), rows: outside }] : []),
    {
      id: 'reader',
      title: t('shortcuts.inReader'),
      rows: [
        { id: 'r-arrows', label: t('shortcuts.reader.arrows'), keys: '← →' },
        { id: 'r-updown', label: t('shortcuts.reader.updown'), keys: '↑ ↓' },
        { id: 'r-esc', label: t('shortcuts.reader.esc'), keys: 'Esc' },
        { id: 'r-find', label: t('action.findInPanel'), keys: formatKeys('mod+f', mac) },
        { id: 'r-find-step', label: t('shortcuts.find.enter'), keys: mac ? '↩ · ⇧↩' : 'Enter · Shift+Enter' },
        { id: 'r-find-esc', label: t('shortcuts.find.esc'), keys: 'Esc' },
        { id: 'r-instant', label: t('instantCard.keys'), keys: mac ? '⌥↩' : 'Alt+Enter' },
      ],
    },
    ...(mac ? [] : [{ id: 'menubar', title: t('shortcuts.menubar'), rows: [{ id: 'm-alt', label: t('shortcuts.menubar.alt'), keys: 'Alt · F10' }] }]),
  ];
  const q = fold(filter.trim());
  return [...groups.map((g) => ({ ...g, rows: g.rows.map((r) => ({ ...r, keys: formatKeys(r.keys, mac) })) })), ...extra]
    .map((g) => ({ ...g, rows: q ? g.rows.filter((r) => fold(`${g.title} ${r.label} ${r.keys}`).includes(q)) : g.rows }))
    .filter((g) => g.rows.length > 0);
}

export function ShortcutList({ filter = '', conflicts }: { filter?: string; conflicts?: ReadonlySet<string> }) {
  const t = useT();
  const shown = useShownGroups(filter);
  if (shown.length === 0) return <p className="sc-none">{t('shortcuts.none')}</p>;
  return (
    <div className="sc-groups">
      {shown.map((g) => (
        <section key={g.id} className="sc-group">
          <h3>{g.title}</h3>
          {g.rows.map((r) => {
            const clash = conflicts?.has(r.id) ?? false;
            return (
              <div key={r.id} className={`sc-row${clash ? ' sc-clash' : ''}`} data-row={r.id}>
                <span>
                  {r.label}
                  {clash && <span className="sc-clash-tag">{t('shortcuts.conflictRow')}</span>}
                </span>
                <kbd>{r.keys}</kbd>
              </div>
            );
          })}
        </section>
      ))}
    </div>
  );
}

function ConflictCheck({ conflicts }: { conflicts: Conflict[] }) {
  const t = useT();
  if (conflicts.length === 0) {
    return (
      <p className="sc-check sc-ok" data-conflicts="0">
        <CheckCircle2 size={15} aria-hidden /> {t('shortcuts.noConflicts')}
      </p>
    );
  }
  return (
    <div className="sc-check sc-bad" role="alert" data-conflicts={conflicts.length}>
      <p>
        <AlertTriangle size={15} aria-hidden /> {t('shortcuts.conflicts', { n: conflicts.length })}
      </p>
      <ul>
        {conflicts.map((c) => (
          <li key={c.combo}>
            <kbd>{formatKeys(c.keys, menuEnv().plat === 'mac')}</kbd> {c.entries.map((e) => e.label).join(' · ')}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ShortcutsPanel(_props: PanelProps) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang) as UiLang;
  const [filter, setFilter] = useState('');
  const plat = menuEnv().plat;
  const conflicts = useMemo(() => findConflicts(plat, lang), [plat, lang]);
  const clashIds = useMemo(() => new Set(conflicts.flatMap((c) => c.entries.map((e) => e.id))), [conflicts]);
  // Print the whole overview, whatever the filter shows.
  const all = useShownGroups('');
  const notice = (text: string, error = false) => useUi.getState().showNotice({ text, error });
  const data = () => shortcutsPdfData(all, lang, plat);
  // As `pdfOptions` of `app/docExport.ts`, whose note/study/sermon exporters this panel does not need.
  const pdfOptions: PdfOptions = { paper: 'a4', marginMm: 22, fontSize: 10.5, columns: 1, toc: false, lang };
  const print = () => void api.pdfOpen('document', data(), pdfOptions).catch((e: unknown) => notice(errorTextNow(e), true));
  const savePdf = async () => {
    try {
      const target = await api.pickSaveTarget('pdf', `${t('panel.shortcuts')}.pdf`);
      if (!target) return;
      const saved = await api.pdfSave('document', data(), pdfOptions, target.ticket);
      notice(t('shortcuts.saved', { path: saved.path }));
    } catch (e) {
      notice(errorTextNow(e), true);
    }
  };
  return (
    <div className="sc-panel">
      <header className="sc-head">
        <h2>{t('panel.shortcuts')}</h2>
        <p>{t('shortcuts.intro')}</p>
        <div className="sc-tools">
          <input type="search" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t('shortcuts.filter')} aria-label={t('shortcuts.filter')} />
          <button type="button" className="sc-btn" onClick={print} disabled={!inTauri()}>
            <Printer size={14} aria-hidden /> {t('shortcuts.print')}
          </button>
          <button type="button" className="sc-btn" onClick={() => void savePdf()} disabled={!inTauri()}>
            <FileDown size={14} aria-hidden /> {t('shortcuts.savePdf')}
          </button>
        </div>
        <ConflictCheck conflicts={conflicts} />
      </header>
      <ShortcutList filter={filter} conflicts={clashIds} />
    </div>
  );
}
