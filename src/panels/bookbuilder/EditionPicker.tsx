/**
 * Edition chooser of a Bible block: a button with the chosen codes that opens a popover (shared
 * `<Floating>` layer, never clipped by the panel) with every installed edition grouped by language.
 */
import { useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import type { VersionInfo } from '../../ipc/api';
import { versionLabel } from '../../ipc/modules';
import { groupByLanguage } from '../../core/editions';
import { Floating, insideAny } from '../../app/floating';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';

export function EditionPicker({
  versions,
  chosen,
  max,
  onToggle,
}: {
  versions: readonly VersionInfo[];
  chosen: readonly string[];
  max: number;
  onToggle: (code: string) => void;
}) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const label = (code: string) => {
    const v = versions.find((x) => x.code === code);
    return v ? versionLabel(v) : code;
  };

  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      if (!insideAny(e.target, button.current, box.current)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        button.current?.focus();
      }
    };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('keydown', key);
    };
  }, [open]);

  return (
    <>
      <button ref={button} type="button" className="bb-editions" aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen((o) => !o)}>
        <span className="bb-edition-codes">{chosen.length > 0 ? chosen.map(label).join(' · ') : t('book.editions')}</span>
        <ChevronDown size={13} aria-hidden />
      </button>
      {open && (
        <Floating anchor={button} side="bottom" align="start" className="bb-edition-pop" floatingRef={box} role="dialog" aria-label={t('book.editions')}>
          <p className="bb-pop-hint">{t('book.editionsHint')}</p>
          {groupByLanguage(versions, uiLang).map((g) => (
            <div key={g.lang} className="bb-edition-group" role="group" aria-label={g.name}>
              <div className="bb-edition-lang">{g.name}</div>
              {g.versions.map((v) => {
                const on = chosen.includes(v.code);
                return (
                  <label key={v.code} className="bb-check" title={v.title}>
                    <input type="checkbox" checked={on} disabled={!on && chosen.length >= max} onChange={() => onToggle(v.code)} />
                    <span className="bb-edition-code">{versionLabel(v)}</span>
                    <span className="bb-edition-title">{v.title}</span>
                    {v.protected && <span className="bb-protected">{t('book.protected')}</span>}
                  </label>
                );
              })}
            </div>
          ))}
        </Floating>
      )}
    </>
  );
}
