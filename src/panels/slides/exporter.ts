/**
 * Export of a deck: vector PDF (Typst with embedded fonts, one slide per page or as handout with
 * 2/4/6 slides per A4 page and note lines) or a PNG per slide. Rust shows the target dialog first
 * and only then applies the export guard to the protected slides (`slides_export_target`), so a
 * cancelled dialog costs nothing; only granted slides are rendered, quotes with exactly the granted
 * text. Rust writes the files to that target, once, so the WebView never handles a path.
 */
import { api } from '../../ipc/api';
import { applyGrant, exportSources, type Deck, type Slide } from './deck';
import type { LayoutLabels } from './layout';
import { deckPdfDocument, type HandoutLayout } from './pdf';
import { cachedLayout, slideFontsReady, slidePng } from './render';
import { slideTheme } from './themes';

export type ExportKind = 'pdf' | 'png';

export interface ExportResult {
  path: string;
  truncated: boolean;
}

export interface ExportOptions {
  /** 0 (default) = one slide per page; 2, 4 or 6 = handout. */
  handout?: HandoutLayout;
  /** Language of the PDF metadata (de/en/pl). */
  lang?: string;
  /** Appended to the file name of a handout („Handzettel“). */
  handoutLabel?: string;
}

/**
 * Asks for the target, then for the guard's grant; the slides to export (`null` when the dialog
 * was cancelled).
 */
export async function grantedSlides(
  slides: readonly Slide[],
  kind: ExportKind,
  name: string,
): Promise<{ slides: Slide[]; truncated: boolean } | null> {
  const grant = await api.slidesExportTarget(kind, name, exportSources(slides), kind === 'png' ? slides.length : 1);
  if (!grant) return null;
  const kept = applyGrant(slides, grant);
  return { slides: kept, truncated: grant.truncated || kept.length < slides.length || grant.quotes.some((q) => q?.truncated) };
}

/** File name of an export: the deck title, for handouts with the label appended. */
export function exportName(deck: Pick<Deck, 'title'>, fallback: string, handout: HandoutLayout, handoutLabel = ''): string {
  const base = deck.title.trim() || fallback;
  return handout > 0 && handoutLabel ? `${base} – ${handoutLabel}` : base;
}

/** Slides laid out between two progress updates of a PDF export. */
const PDF_LAYOUT_STEP = 20;

/** Lets the window paint (progress) before the next step of synchronous work. */
const nextFrame = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export async function exportDeck(
  deck: Deck,
  kind: ExportKind,
  labels: LayoutLabels,
  meta: { creator: string },
  onProgress: (done: number, total: number) => void,
  options: ExportOptions = {},
): Promise<ExportResult | null> {
  if (deck.slides.length === 0) return null;
  const handout = kind === 'pdf' ? (options.handout ?? 0) : 0;
  const granted = await grantedSlides(deck.slides, kind, exportName(deck, 'Folien', handout, options.handoutLabel));
  if (!granted || granted.slides.length === 0) return null;
  const { slides, truncated } = granted;
  await slideFontsReady();
  const theme = slideTheme(deck.theme, deck.style);
  let path = '';
  if (kind === 'png') {
    const opts = { style: deck.style, theme: deck.theme, format: deck.format, labels };
    for (let i = 0; i < slides.length; i++) {
      onProgress(i, slides.length);
      path = await api.slidesExportWrite(await slidePng(slides[i] as Slide, opts), i + 1, slides.length);
    }
  } else {
    // Layouts come from the canvas cache (granted slides that are unchanged are the shown objects);
    // the rest is fitted in steps with the progress painted between them, not in one frozen frame.
    const opts = { style: deck.style, theme: deck.theme, format: deck.format, labels };
    for (let i = 0; i < slides.length; i++) {
      if (i % PDF_LAYOUT_STEP === 0) {
        onProgress(i, slides.length);
        await nextFrame();
      }
      cachedLayout(slides[i] as Slide, opts);
    }
    const doc = deckPdfDocument(slides, { title: deck.title || meta.creator, lang: options.lang ?? 'de', format: deck.format, handout, theme, labels }, (s) =>
      cachedLayout(s, opts),
    );
    path = await api.slidesExportPdf(doc);
  }
  onProgress(slides.length, slides.length);
  return { path, truncated };
}
