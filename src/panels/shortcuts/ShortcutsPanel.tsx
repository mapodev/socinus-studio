/**
 * Keyboard shortcuts overview (Help menu), generated from the menu model: every visible entry with
 * a shortcut, by menu, in the conventions of the platform (⌘ symbols on macOS, Ctrl+… elsewhere),
 * plus the reader's own keys and the menu bar keys. Also shown in Settings › Shortcuts.
 */
import { useMemo, useState } from 'react';
import { formatKeys } from '../../app/actions';
import { fold } from '../../app/palette/intents';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { menuEnv, useMenuVersion } from '../../app/menu/env';
import { resolveMenus, type RNode } from '../../app/menu/state';
import type { PanelProps } from '../registry';
import '../../app/menu/texts';
import '../../app/find/texts';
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

export function ShortcutList({ filter = '' }: { filter?: string }) {
  const t = useT();
  const mac = menuEnv().plat === 'mac';
  const groups = useShortcutGroups();
  const extra: ShortcutGroup[] = [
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
  const shown = [...groups.map((g) => ({ ...g, rows: g.rows.map((r) => ({ ...r, keys: formatKeys(r.keys, mac) })) })), ...extra]
    .map((g) => ({ ...g, rows: q ? g.rows.filter((r) => fold(`${g.title} ${r.label} ${r.keys}`).includes(q)) : g.rows }))
    .filter((g) => g.rows.length > 0);
  if (shown.length === 0) return <p className="sc-none">{t('shortcuts.none')}</p>;
  return (
    <div className="sc-groups">
      {shown.map((g) => (
        <section key={g.id} className="sc-group">
          <h3>{g.title}</h3>
          {g.rows.map((r) => (
            <div key={r.id} className="sc-row">
              <span>{r.label}</span>
              <kbd>{r.keys}</kbd>
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}

export function ShortcutsPanel(_props: PanelProps) {
  const t = useT();
  const [filter, setFilter] = useState('');
  return (
    <div className="sc-panel">
      <header className="sc-head">
        <h2>{t('panel.shortcuts')}</h2>
        <p>{t('shortcuts.intro')}</p>
        <input type="search" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t('shortcuts.filter')} aria-label={t('shortcuts.filter')} />
      </header>
      <ShortcutList filter={filter} />
    </div>
  );
}
