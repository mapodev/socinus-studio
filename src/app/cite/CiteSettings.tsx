/**
 * Settings › Reading › Citations: default style (with a live preview), language of the reference,
 * the format of "Copy as Footnote" and the address for error reports.
 */
import { useState } from 'react';
import { cite, CITE_STYLE_IDS, CITE_STYLE_NAMES, plainOf, type CiteSource } from '../../core/cite/styles';
import { FOOTNOTE_FORMATS, type CopyFormat } from '../../core/cite/formats';
import { DEFAULT_ERRATA_ADDRESS, validAddress } from '../../core/cite/errata';
import { useT, type UiLang } from '../i18n';
import { useSettings } from '../store';
import { useCiteSettings, type CiteLangSetting } from './settings';
import './texts';
import './cite.css';

const SAMPLE_VERSE: CiteSource = { type: 'verse', canonFrom: 43003016, canonTo: 43003016, edition: { code: 'KJV', title: 'King James Version', lang: 'en' } };
const SAMPLE_WORK: Record<UiLang, CiteSource> = {
  de: { type: 'work', slug: 'ueber-die-obrigkeit', lang: 'de', title: 'Über die Obrigkeit', author: 'Fausto Sozzini', section: 'Kapitel 1', yearOrig: null, revision: '8ad3cac' },
  en: { type: 'work', slug: 'ueber-die-obrigkeit', lang: 'en', title: 'On the Civil Magistrate', author: 'Faustus Socinus', section: 'Chapter 1', yearOrig: null, revision: '8ad3cac' },
  pl: { type: 'work', slug: 'ueber-die-obrigkeit', lang: 'pl', title: 'O urzędzie', author: 'Faust Socyn', section: 'Rozdział 1', yearOrig: null, revision: '8ad3cac' },
};
const LANG_OPTIONS: readonly CiteLangSetting[] = ['auto', 'de', 'en', 'pl'];
const LANG_NAMES: Record<string, string> = { de: 'Deutsch', en: 'English', pl: 'Polski' };

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="set-row">
      <div className="set-row-text">
        <div className="set-label">{label}</div>
        {hint && <div className="set-hint">{hint}</div>}
      </div>
      <div className="set-control">{children}</div>
    </div>
  );
}

export function CiteSettings() {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const s = useCiteSettings();
  const [address, setAddress] = useState(s.errataAddress);
  const lang = s.citeLang === 'auto' ? uiLang : s.citeLang;
  const preview = [SAMPLE_VERSE, SAMPLE_WORK[uiLang]].map((src) => plainOf(cite(src, s.style, lang).inText));
  const commitAddress = () => {
    const a = address.trim();
    if (a === '') {
      setAddress(DEFAULT_ERRATA_ADDRESS);
      s.setErrataAddress(DEFAULT_ERRATA_ADDRESS);
    } else if (validAddress(a)) s.setErrataAddress(a);
  };
  return (
    <>
      <div className="set-group-title">{t('cite.settings')}</div>
      <Row label={t('cite.style')} hint={t('cite.styleHint')}>
        <select value={s.style} aria-label={t('cite.style')} onChange={(e) => s.setStyle(e.target.value as typeof s.style)}>
          {CITE_STYLE_IDS.map((id) => (
            <option key={id} value={id}>
              {CITE_STYLE_NAMES[id]}
            </option>
          ))}
        </select>
      </Row>
      <div className="cite-preview" aria-label={t('cite.preview')}>
        {preview.map((p, i) => (
          <div key={i}>{p}</div>
        ))}
      </div>
      <Row label={t('cite.lang')}>
        <select value={s.citeLang} aria-label={t('cite.lang')} onChange={(e) => s.setCiteLang(e.target.value as CiteLangSetting)}>
          {LANG_OPTIONS.map((l) => (
            <option key={l} value={l}>
              {l === 'auto' ? t('cite.lang.auto') : LANG_NAMES[l]}
            </option>
          ))}
        </select>
      </Row>
      <Row label={t('cite.footnote')} hint={t('cite.footnoteHint')}>
        <select value={s.footnoteFormat} aria-label={t('cite.footnote')} onChange={(e) => s.setFootnoteFormat(e.target.value as CopyFormat)}>
          {FOOTNOTE_FORMATS.map((f) => (
            <option key={f} value={f}>
              {t(`cite.format.${f}`)}
            </option>
          ))}
        </select>
      </Row>
      <Row label={t('cite.errataAddress')} hint={t('cite.errataAddressHint')}>
        <input
          type="email"
          className={`cite-address${address.trim() !== '' && !validAddress(address) ? ' invalid' : ''}`}
          value={address}
          aria-label={t('cite.errataAddress')}
          placeholder={DEFAULT_ERRATA_ADDRESS}
          onChange={(e) => setAddress(e.target.value)}
          onBlur={commitAddress}
          onKeyDown={(e) => e.key === 'Enter' && commitAddress()}
        />
      </Row>
    </>
  );
}
