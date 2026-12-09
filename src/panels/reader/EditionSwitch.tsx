/**
 * Reader header: "Show in …" (F11). The button shows the same passage in the offered edition with
 * one click (and leads back again); the chevron chooses any other edition and remembers it.
 */
import { ChevronDown, Languages } from 'lucide-react';
import type { VersionInfo } from '../../ipc/api';
import { versionLabel, versionOption } from '../../ipc/modules';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { VersionOptions } from '../../app/VersionOptions';
import { defaultOffers, rememberTarget, showInOffer } from './showIn';
import './lookupTexts';

interface Props {
  versions: VersionInfo[];
  version: string;
  /** The edition this reader came from by "show in" (panel parameter `showInFrom`). */
  from?: string;
  onShow: (code: string) => void;
}

export function EditionSwitch({ versions, version, from, onShow }: Props) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const target = useSettings((s) => s.targetEdition);
  const bibleByLang = useSettings((s) => s.bibleByLang);
  const offer = versions.find((v) => v.code === showInOffer(version, target, from, versions, defaultOffers(uiLang, bibleByLang)));
  const others = versions.filter((v) => v.code !== version);
  if (others.length === 0) return null;
  const show = (code: string, remember: boolean) => {
    if (remember) rememberTarget(code);
    onShow(code);
  };
  return (
    <span className="rd-showin">
      {offer && (
        <button
          type="button"
          className="rd-showin-btn"
          onClick={() => show(offer.code, offer.code !== from)}
          title={t('lookup.showInTitle', { title: offer.title })}
          aria-label={t('lookup.showIn', { edition: versionLabel(offer) })}
        >
          <Languages size={14} aria-hidden />
          <span>{versionLabel(offer)}</span>
        </button>
      )}
      <span className="rd-showin-more" title={t('lookup.choose')}>
        <ChevronDown size={13} aria-hidden />
        <select aria-label={t('lookup.choose')} value="" onChange={(e) => e.target.value && show(e.target.value, true)}>
          <option value="" disabled>
            {t('lookup.choose')}
          </option>
          <VersionOptions versions={others} label={(v) => versionOption(v, t('modules.badge'))} />
        </select>
      </span>
    </span>
  );
}
