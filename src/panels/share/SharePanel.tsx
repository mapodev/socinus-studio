/**
 * Share panel: large preview, style and format choice as small cards, save as PNG, copy image + text,
 * copy as text in four citation styles. Params: `{ share: ShareParams }` (see `openShare`).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Copy, Image as ImageIcon, Save } from 'lucide-react';
import { api, inTauri } from '../../ipc/api';
import { useSettings } from '../../app/store';
import { useT } from '../../app/i18n';
import { errorText } from '../../app/userData';
import { isDarkScheme } from '../../theme/colors';
import { brandFor, CARD_STYLES, cardColors, FORMAT_SIZE, SHARE_FORMATS, type CardStyle, type ShareFormat } from '../../share/cardTheme';
import { defaultImageTemplate, IMAGE_TEMPLATES, type ImageTemplateId, imageTemplate } from '../../share/imageTheme';
import { CITE_STYLES, shareText, type CiteStyle } from '../../share/citeStyles';
import { cardFits, imageFits } from '../../share/layout';
import { loadShare, shareLoadLang, ShareMissingError, type LoadedShare, type ShareParams } from '../../share/load';
import { cardTextOf, type ShareLang } from '../../share/quote';
import { renderCard, type Rendered } from '../../share/renderCard';
import { canNumber, citationText, renderVerseImage, segmentsText } from '../../share/renderImage';
import type { PanelProps } from '../registry';
import './texts';
import './palette';
import './share.css';

type Mode = 'card' | 'image';

function toBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG'))), 'image/png'));
}

function safeName(text: string): string {
  return text.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '') || 'share';
}

export function SharePanel(props: PanelProps) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const scheme = useSettings((s) => s.scheme);
  const params = props.params.share as ShareParams | undefined;
  const brand = brandFor(uiLang);

  const [loaded, setLoaded] = useState<LoadedShare | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>('card');
  const [cardStyle, setCardStyle] = useState<CardStyle>('paper');
  const [templateId, setTemplateId] = useState<ImageTemplateId>(() => defaultImageTemplate(isDarkScheme(scheme)));
  const [format, setFormat] = useState<ShareFormat>('square');
  const [numbers, setNumbers] = useState(true);
  const [hint, setHint] = useState(true);
  const [withBody, setWithBody] = useState(true);
  const [citeStyle, setCiteStyle] = useState<CiteStyle>('standard');
  const [rendered, setRendered] = useState<Rendered | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const urlRef = useRef<string | null>(null);

  const loadLang = params ? shareLoadLang(params, uiLang as ShareLang) : null;
  useEffect(() => {
    if (!params) return;
    let alive = true;
    setLoaded(null);
    setError(null);
    loadShare(params, loadLang ?? (uiLang as ShareLang))
      .then((l) => {
        if (!alive) return;
        setLoaded(l);
        if ('denied' in l.image) setMode('card');
      })
      .catch((e) => alive && setError(e instanceof ShareMissingError ? t(`share.missing.${e.missing}`) : errorText(e instanceof Error ? e.message : e, t)));
    return () => {
      alive = false;
    };
  }, [params, loadLang, uiLang, t]);

  const imageAllowed = loaded !== null && 'content' in loaded.image;
  const activeMode: Mode = mode === 'image' && imageAllowed ? 'image' : 'card';

  // Whether the selection fits an image of this format at all (estimate at the smallest step).
  const fits = useMemo(() => {
    if (!loaded) return true;
    if (activeMode === 'image' && 'content' in loaded.image) {
      const c = loaded.image.content;
      return imageFits(format, { text: segmentsText(c.segments, numbers && canNumber(c.segments)), citation: citationText(c), hint });
    }
    return cardFits(format, cardTextOf(loaded.quote, withBody));
  }, [loaded, activeMode, format, numbers, hint, withBody]);

  useEffect(() => {
    if (!loaded || !fits) {
      setRendered(null);
      return;
    }
    let alive = true;
    const job =
      activeMode === 'image' && 'content' in loaded.image
        ? renderVerseImage(loaded.image.content, imageTemplate(templateId), format, { numbers, hint, brand })
        : renderCard(cardTextOf(loaded.quote, withBody), cardStyle, format, brand);
    job
      .then(async (r) => {
        if (!alive) return;
        const blob = await toBlob(r.canvas);
        if (!alive) return;
        if (urlRef.current) URL.revokeObjectURL(urlRef.current);
        urlRef.current = URL.createObjectURL(blob);
        setRendered(r);
        setPreviewUrl(urlRef.current);
      })
      .catch((e) => alive && setError(errorText(e instanceof Error ? e.message : e, t)));
    return () => {
      alive = false;
    };
  }, [loaded, fits, activeMode, templateId, cardStyle, format, numbers, hint, withBody, brand, t]);

  useEffect(
    () => () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    },
    [],
  );

  if (!params) return <div className="panel share"><p className="muted share-empty">{t('share.empty')}</p></div>;

  const text = loaded ? shareText(loaded.quote, citeStyle, brand) : '';
  const canImage = rendered !== null && rendered.fitted;
  const stem = loaded ? `${safeName(loaded.fileStem)}-${format}` : 'share';
  const fail = (e: unknown) => setStatus(t('share.error', { message: errorText(e instanceof Error ? e.message : e, t) }));

  const save = async () => {
    if (!rendered) return;
    try {
      const target = await api.pickSaveTarget('png', `${stem}.png`);
      if (!target) return;
      const blob = await toBlob(rendered.canvas);
      await api.shareWritePng(target.ticket, new Uint8Array(await blob.arrayBuffer()));
      setStatus(t('share.saved', { path: target.path }));
    } catch (e) {
      fail(e);
    }
  };
  const copyImage = async () => {
    if (!rendered) return;
    try {
      const png = await toBlob(rendered.canvas);
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png, 'text/plain': new Blob([text], { type: 'text/plain' }) })]);
      setStatus(t('share.copiedImage'));
    } catch (e) {
      fail(e);
    }
  };
  const copyText = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setStatus(t('share.copiedText'));
    } catch (e) {
      fail(e);
    }
  };

  const size = FORMAT_SIZE[format];
  const denied = loaded && 'denied' in loaded.image ? loaded.image.denied : null;

  return (
    <div className="panel share">
      <div className="share-body">
        <div className="share-preview">
          {error && <p className="error">{error}</p>}
          {!loaded && !error && <p className="muted">{t('share.loading')}</p>}
          {loaded && !fits && <p className="share-note">{t('share.tooLong')}</p>}
          {previewUrl && fits && (
            <img
              className="share-img"
              src={previewUrl}
              alt={loaded?.quote.citation ?? ''}
              style={{ aspectRatio: `${size.width} / ${size.height}` }}
            />
          )}
          {loaded?.quote.truncated && <p className="share-note">{t('share.truncated')}</p>}
        </div>

        <div className="share-controls">
          {loaded && (
            <div className="share-seg" role="tablist">
              <button type="button" role="tab" aria-selected={activeMode === 'card'} className={activeMode === 'card' ? 'on' : ''} onClick={() => setMode('card')}>
                {t('share.card')}
              </button>
              <button type="button" role="tab" aria-selected={activeMode === 'image'} className={activeMode === 'image' ? 'on' : ''} disabled={!imageAllowed} onClick={() => setMode('image')}>
                {t('share.image')}
              </button>
            </div>
          )}
          {denied && <p className="muted share-small">{t(`share.noImage.${denied}`)}</p>}

          <h4>{t(activeMode === 'image' ? 'share.template' : 'share.style')}</h4>
          <div className="share-swatches" role="radiogroup">
            {activeMode === 'card'
              ? CARD_STYLES.map((s) => {
                  const c = cardColors[s];
                  return (
                    <button key={s} type="button" role="radio" aria-checked={cardStyle === s} className={`swatch${cardStyle === s ? ' on' : ''}`} onClick={() => setCardStyle(s)} title={t(`share.style.${s}`)}>
                      <span className="swatch-face" style={{ background: c.ground }}>
                        <i style={{ background: c.rubric }} />
                        <b style={{ background: c.quote }} />
                        <b style={{ background: c.quote, width: '55%' }} />
                        <em style={{ background: c.band }} />
                      </span>
                      <span>{t(`share.style.${s}`)}</span>
                    </button>
                  );
                })
              : IMAGE_TEMPLATES.map((tpl) => (
                  <button key={tpl.id} type="button" role="radio" aria-checked={templateId === tpl.id} className={`swatch${templateId === tpl.id ? ' on' : ''}`} onClick={() => setTemplateId(tpl.id)} title={t(`share.template.${tpl.id}`)}>
                    <span className="swatch-face" style={{ background: `linear-gradient(${tpl.direction === 'diagonal' ? '135deg' : '180deg'}, ${tpl.from}, ${tpl.to})`, alignItems: tpl.align === 'center' ? 'center' : 'flex-start' }}>
                      <i style={{ background: tpl.rubric }} />
                      <b style={{ background: tpl.text }} />
                      <b style={{ background: tpl.secondary, width: '55%' }} />
                    </span>
                    <span>{t(`share.template.${tpl.id}`)}</span>
                  </button>
                ))}
          </div>

          <h4>{t('share.format')}</h4>
          <div className="share-formats" role="radiogroup">
            {SHARE_FORMATS.map((f) => {
              const s = FORMAT_SIZE[f];
              return (
                <button key={f} type="button" role="radio" aria-checked={format === f} className={`fmt${format === f ? ' on' : ''}`} onClick={() => setFormat(f)}>
                  <span className="fmt-shape" style={{ aspectRatio: `${s.width} / ${s.height}` }} />
                  <span>
                    {t(`share.format.${f}`)}
                    <small>{t(`share.format.${f}.hint`)}</small>
                  </span>
                </button>
              );
            })}
          </div>

          <div className="share-switches">
            {activeMode === 'image' && loaded && 'content' in loaded.image && canNumber(loaded.image.content.segments) && (
              <label><input type="checkbox" checked={numbers} onChange={(e) => setNumbers(e.target.checked)} /> {t('share.numbers')}</label>
            )}
            {activeMode === 'image' && (
              <label><input type="checkbox" checked={hint} onChange={(e) => setHint(e.target.checked)} /> {t('share.hint')}</label>
            )}
            {activeMode === 'card' && loaded?.quote.body && (
              <label><input type="checkbox" checked={withBody} onChange={(e) => setWithBody(e.target.checked)} /> {t('share.body')}</label>
            )}
          </div>

          <h4>{t('share.citeStyle')}</h4>
          <select aria-label={t('share.citeStyle')} value={citeStyle} onChange={(e) => setCiteStyle(e.target.value as CiteStyle)}>
            {CITE_STYLES.map((s) => (
              <option key={s} value={s}>{t(`share.cite.${s}`)}</option>
            ))}
          </select>
          <pre className="share-text">{text}</pre>

          <div className="share-actions">
            <button type="button" className="primary" disabled={!canImage || !inTauri()} onClick={save}>
              <Save size={15} /> {t('share.saveImage')}
            </button>
            <button type="button" disabled={!canImage} onClick={copyImage}>
              <ImageIcon size={15} /> {t('share.copyImage')}
            </button>
            <button type="button" disabled={!loaded} onClick={copyText}>
              <Copy size={15} /> {t('share.copyText')}
            </button>
          </div>
          {status && <p className="share-status" role="status">{status}</p>}
        </div>
      </div>
    </div>
  );
}
