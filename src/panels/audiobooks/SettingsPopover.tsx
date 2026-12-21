/**
 * Settings of the audiobooks panel (plan 1.0.0 AB3): how far the skip buttons and keys jump, and
 * whether imported files are copied into the app's folder or stay where they are (not offered in
 * the sandboxed store build, which may only keep copies), with what the books take on disk. AB5:
 * the Downloads watch (off until turned on; unavailable where the folder cannot be read).
 */
import { useEffect, useRef, useState, type RefObject } from 'react';
import { FolderDown, HardDrive } from 'lucide-react';
import { Floating, insideAny } from '../../app/floating';
import { useDialogFocus } from '../../app/focusTrap';
import { plural, useT } from '../../app/i18n';
import { useSandboxed } from '../../app/sandbox';
import { useSettings } from '../../app/store';
import { formatBytes } from '../../app/audio/format';
import { setAudioPrefs, SKIP_BACK_CHOICES, SKIP_FORWARD_CHOICES, useAudioPrefs } from '../../app/audio/store';
import { useDownloadsWatch } from '../../app/audio/watch';
import { audiobooksApi, inTauri, type AudiobookItem } from '../../ipc/api';
import { bookStorage, type BookStorage } from './model';
import './panelTexts';

interface SettingsPopoverProps {
  anchor: RefObject<HTMLElement | null>;
  books: AudiobookItem[];
  onClose: () => void;
}

/** What the books take on disk (details read a few at a time). */
function useStorage(books: AudiobookItem[]): BookStorage | null {
  const [sum, setSum] = useState<BookStorage | null>(null);
  const key = books.map((b) => `${b.id}:${b.updatedAt}`).join(',');
  useEffect(() => {
    if (!inTauri()) return;
    let alive = true;
    void (async () => {
      const total: BookStorage = { storedBytes: 0, inPlaceBytes: 0 };
      for (let i = 0; i < books.length && alive; i += 6) {
        const details = await Promise.all(books.slice(i, i + 6).map((b) => audiobooksApi.get(b.id).catch(() => null)));
        for (const d of details) {
          if (!d) continue;
          const s = bookStorage(d);
          total.storedBytes += s.storedBytes;
          total.inPlaceBytes += s.inPlaceBytes;
        }
      }
      if (alive) setSum(total);
    })();
    return () => {
      alive = false;
    };
    // `key` names the books and their versions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return sum;
}

export function SettingsPopover({ anchor, books, onClose }: SettingsPopoverProps) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const prefs = useAudioPrefs();
  const sandboxed = useSandboxed();
  const storage = useStorage(books);
  const [watch, setWatch] = useDownloadsWatch();
  const box = useRef<HTMLDivElement>(null);
  useDialogFocus(box, true, { onClose, modal: false });
  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (!insideAny(e.target, box.current, anchor.current)) onClose();
    };
    window.addEventListener('pointerdown', down, true);
    return () => window.removeEventListener('pointerdown', down, true);
  }, [anchor, onClose]);

  return (
    <Floating anchor={anchor} side="bottom" align="end" gap={6} floatingRef={box} className="ab-pop" role="dialog" aria-label={t('audiobooks.settings')}>
      <h3 className="ab-pop-title">{t('audiobooks.settings')}</h3>
      <fieldset className="ab-pop-sec">
        <legend>{t('audiobooks.set.back')}</legend>
        <div className="ab-chips">
          {SKIP_BACK_CHOICES.map((n) => (
            <button key={n} type="button" className="ab-chip" aria-pressed={prefs.skipBackSec === n} onClick={() => setAudioPrefs({ skipBackSec: n })}>
              {t('audiobooks.set.sec', { n })}
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset className="ab-pop-sec">
        <legend>{t('audiobooks.set.forward')}</legend>
        <div className="ab-chips">
          {SKIP_FORWARD_CHOICES.map((n) => (
            <button key={n} type="button" className="ab-chip" aria-pressed={prefs.skipForwardSec === n} onClick={() => setAudioPrefs({ skipForwardSec: n })}>
              {t('audiobooks.set.sec', { n })}
            </button>
          ))}
        </div>
        <p className="ab-pop-note">{t('audiobooks.set.system')}</p>
      </fieldset>
      <fieldset className="ab-pop-sec">
        <legend>{t('audiobooks.set.storage')}</legend>
        {!sandboxed && (
          <div className="ab-radios">
            <label className="ab-radio">
              <input type="radio" name="ab-storage" checked={!prefs.keepInPlace} onChange={() => setAudioPrefs({ keepInPlace: false })} />
              <span>
                <strong>{t('audiobooks.set.copy')}</strong>
                <small>{t('audiobooks.set.copyHint')}</small>
              </span>
            </label>
            <label className="ab-radio">
              <input type="radio" name="ab-storage" checked={prefs.keepInPlace} onChange={() => setAudioPrefs({ keepInPlace: true })} />
              <span>
                <strong>{t('audiobooks.set.keep')}</strong>
                <small>{t('audiobooks.set.keepHint')}</small>
              </span>
            </label>
          </div>
        )}
        <p className="ab-pop-usage">
          <HardDrive size={14} aria-hidden />
          <span>
            {storage == null
              ? t(plural('audiobooks.n.books', books.length, lang), { n: books.length })
              : storage.inPlaceBytes > 0
                ? t('audiobooks.set.usageBoth', { stored: formatBytes(storage.storedBytes, lang), inPlace: formatBytes(storage.inPlaceBytes, lang) })
                : t('audiobooks.set.usage', { stored: formatBytes(storage.storedBytes, lang) })}
          </span>
        </p>
      </fieldset>
      {watch && (
        <fieldset className="ab-pop-sec">
          <legend>{t('audiobooks.set.watch')}</legend>
          <div className="ab-watch">
            <FolderDown size={16} aria-hidden className="ab-watch-icon" />
            <span className="ab-watch-label">
              {t('audiobooks.set.watchLabel')}
              {watch.running && (
                <span className="ab-watch-on">
                  <i aria-hidden /> {t('audiobooks.set.watchOn')}
                </span>
              )}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={watch.enabled}
              aria-label={t('audiobooks.set.watchLabel')}
              disabled={!watch.available && !watch.enabled}
              className={`set-switch${watch.enabled ? ' on' : ''}`}
              onClick={() => setWatch(!watch.enabled)}
            >
              <span />
            </button>
          </div>
          <p className="ab-pop-note">{watch.available ? t('audiobooks.set.watchHint') : sandboxed ? t('audiobooks.set.watchSandbox') : t('audiobooks.set.watchNone')}</p>
        </fieldset>
      )}
    </Floating>
  );
}
