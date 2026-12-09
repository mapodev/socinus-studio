/**
 * Settings › Reading › Read Aloud (V030 F3): voice per language of the installed editions, speed,
 * continuing with the next chapter and headings. Offline OS voices only.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { api, inTauri } from '../../ipc/api';
import { translate, useT, type UiLang } from '../i18n';
import { useSettings } from '../store';
import { claimSpeech, languageName, pickVoice, releaseSpeech, speechLang, useLocalVoices, voicesFor, webSynth, type SpeechOwner } from './engine';
import { RATES, setRate, setSpeech, setVoice, useSpeech } from './store';
import './texts';
import './speech.css';

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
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

function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} className={`set-switch${checked ? ' on' : ''}`} onClick={() => onChange(!checked)}>
      <span />
    </button>
  );
}

/** Speech languages of the installed editions (the interface language first). */
function useEditionLangs(uiLang: UiLang): string[] {
  const [langs, setLangs] = useState<string[]>([]);
  useEffect(() => {
    if (!inTauri()) return;
    api
      .listVersions()
      .then((vs) => setLangs([...new Set(vs.map((v) => speechLang(v.lang)).filter(Boolean))]))
      .catch(() => setLangs([]));
  }, []);
  return [...new Set([uiLang as string, ...langs])];
}

const isUiLang = (l: string): l is UiLang => l === 'de' || l === 'en' || l === 'pl';

export function SpeechSettings() {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const voices = useLocalVoices();
  const prefs = useSpeech();
  const langs = useEditionLangs(uiLang).filter((l) => voices != null && voicesFor(l, voices).length > 0);

  /** "Test": a sample sentence; whoever was reading aloud stops first. */
  const test = (lang: UiLang) => {
    const synth = webSynth();
    const voice = voices ? pickVoice(lang, voices, prefs.voices[lang]) : null;
    if (!synth || !voice) return;
    const sample: SpeechOwner = { stop: () => synth.cancel() };
    claimSpeech(sample);
    synth.cancel();
    synth.speak(translate(lang, 'speech.sample'), { voice, lang, rate: prefs.rate }, () => releaseSpeech(sample));
  };

  return (
    <>
      <div className="set-group-title">{t('speech.settings')}</div>
      {voices != null && voices.length === 0 ? (
        <p className="set-hint">{t('speech.noVoices')}</p>
      ) : (
        <>
          <p className="set-hint">{t('speech.settingsHint')}</p>
          {langs.map((lang) => {
            const name = languageName(lang, uiLang);
            const auto = voices ? pickVoice(lang, voices, null) : null;
            return (
              <Row key={lang} label={t('speech.voiceFor', { lang: name })}>
                <select value={prefs.voices[lang] ?? ''} aria-label={t('speech.voiceFor', { lang: name })} onChange={(e) => setVoice(lang, e.target.value || null)}>
                  <option value="">{`${t('speech.auto')}${auto ? ` (${auto.name})` : ''}`}</option>
                  {voicesFor(lang, voices ?? []).map((v) => (
                    <option key={v.voiceURI} value={v.voiceURI}>
                      {`${v.name} · ${v.lang}`}
                    </option>
                  ))}
                </select>
                {isUiLang(lang) && (
                  <button type="button" className="set-button sp-settings-test" onClick={() => test(lang)}>
                    {t('speech.test')}
                  </button>
                )}
              </Row>
            );
          })}
          <Row label={t('speech.rate')}>
            <select value={prefs.rate} aria-label={t('speech.rate')} onChange={(e) => setRate(Number(e.target.value))}>
              {(RATES.includes(prefs.rate) ? RATES : [...RATES, prefs.rate].sort((a, b) => a - b)).map((r) => (
                <option key={r} value={r}>
                  {`${r.toLocaleString(uiLang)}×`}
                </option>
              ))}
            </select>
          </Row>
          <Row label={t('speech.continue')}>
            <Switch label={t('speech.continue')} checked={prefs.continueChapters} onChange={(v) => setSpeech('undo.speech.continue', { continueChapters: v })} />
          </Row>
          <Row label={t('speech.headings')} hint={t('speech.headingsHint')}>
            <Switch label={t('speech.headings')} checked={prefs.headings} onChange={(v) => setSpeech('undo.speech.headings', { headings: v })} />
          </Row>
        </>
      )}
    </>
  );
}
