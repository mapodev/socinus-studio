/** Fields of the selected slide below the preview; protected text is shown read-only. */
import { useT } from '../../app/i18n';
import { textEditable, updateSlide, type Slide } from './deck';
import { useSlides } from './store';

function Field({ label, value, onChange, multiline = false, rows = 3, disabled = false }: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  multiline?: boolean;
  rows?: number;
  disabled?: boolean;
}) {
  return (
    <label className="slides-field">
      <span>{label}</span>
      {multiline ? (
        <textarea value={value} rows={rows} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
      ) : (
        <input value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
      )}
    </label>
  );
}

export function SlideEditor({ slide }: { slide: Slide }) {
  const t = useT();
  const slides = useSlides((s) => s.deck.slides);
  const setSlides = useSlides((s) => s.setSlides);
  const patch = (p: Partial<Slide>) => setSlides(updateSlide(slides, slide.id, p));
  const editable = textEditable(slide);

  return (
    <div className="slides-editor">
      <div className="slides-editor-kind">{t(`slides.kind.${slide.kind}`)}</div>
      <div className="slides-editor-fields">
        {slide.kind === 'title' && (
          <>
            <Field label={t('slides.field.title')} value={slide.title} onChange={(title) => patch({ title })} multiline rows={2} />
            <Field label={t('slides.field.subtitle')} value={slide.subtitle} onChange={(subtitle) => patch({ subtitle })} />
          </>
        )}
        {slide.kind === 'verse' && (
          <>
            <Field label={t('slides.field.text')} value={slide.text} onChange={(text) => patch({ text })} multiline disabled={!editable} />
            <div className="slides-field-row">
              <Field label={t('slides.field.reference')} value={slide.reference} onChange={(reference) => patch({ reference })} />
              <Field label={t('slides.field.edition')} value={slide.edition} onChange={(edition) => patch({ edition })} />
            </div>
          </>
        )}
        {slide.kind === 'quote' && (
          <>
            <Field label={t('slides.field.text')} value={slide.text} onChange={() => undefined} multiline disabled />
            <div className="slides-field-row">
              <Field label={t('slides.field.author')} value={slide.author} onChange={(author) => patch({ author })} />
              <Field label={t('slides.field.work')} value={slide.work} onChange={(work) => patch({ work })} />
            </div>
          </>
        )}
        {slide.kind === 'outline' && (
          <>
            <Field label={t('slides.field.title')} value={slide.title} onChange={(title) => patch({ title })} />
            <Field
              label={t('slides.field.items')}
              value={slide.items.join('\n')}
              onChange={(v) => patch({ items: v.split('\n') })}
              multiline
              rows={4}
            />
          </>
        )}
        {slide.kind === 'word' && (
          <>
            <div className="slides-field-row">
              <Field label={t('slides.field.lemma')} value={slide.lemma} onChange={(lemma) => patch({ lemma })} />
              <Field label={t('slides.field.translit')} value={slide.translit} onChange={(translit) => patch({ translit })} />
            </div>
            <Field label={t('slides.field.gloss')} value={slide.gloss} onChange={(gloss) => patch({ gloss })} />
            <Field label={t('slides.field.meaning')} value={slide.meaning} onChange={(meaning) => patch({ meaning })} multiline rows={2} />
          </>
        )}
        {!editable && slide.kind !== 'blank' && <p className="slides-hint">{t('slides.protectedText')}</p>}
        <Field label={t('slides.field.notes')} value={slide.notes} onChange={(notes) => patch({ notes })} multiline rows={3} />
      </div>
    </div>
  );
}
