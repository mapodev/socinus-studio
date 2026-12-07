/**
 * Export of a deck: vector PDF (Typst with embedded fonts, one slide per page or as handout with
 * 2/4/6 slides per A4 page and note lines) or a PNG per slide. Protected slides pass the export
 * guard first (`slides_check_export`); only granted slides are rendered. Rust picks the target via
 * the system dialog and writes the files, so the WebView never handles a path.
 */
import { api } from '../../ipc/api';
import { applyGrant, exportSources, type Deck, type Slide } from './deck';
import type { LayoutLabels } from './layout';
import { deckPdfDocument, type HandoutLayout } from './pdf';
import { canvasMeasure, slideFontsReady, slidePng } from './render';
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

/** Slides the export guard allows (all of them if none is protected). */
export async function grantedSlides(slides: readonly Slide[]): Promise<{ slides: Slide[]; truncated: boolean }> {
  const sources = exportSources(slides);
  if (sources.length === 0) return { slides: [...slides], truncated: false };
  const grant = await api.slidesCheckExport(sources);
  const kept = applyGrant(slides, grant);
  return { slides: kept, truncated: grant.truncated || kept.length < slides.length };
}

/** File name of an export: the deck title, for handouts with the label appended. */
export function exportName(deck: Pick<Deck, 'title'>, fallback: string, handout: HandoutLayout, handoutLabel = ''): string {
  const base = deck.title.trim() || fallback;
  return handout > 0 && handoutLabel ? `${base} – ${handoutLabel}` : base;
}

export async function exportDeck(
  deck: Deck,
  kind: ExportKind,
  labels: LayoutLabels,
  meta: { creator: string },
  onProgress: (done: number, total: number) => void,
  options: ExportOptions = {},
): Promise<ExportResult | null> {
  const { slides, truncated } = await grantedSlides(deck.slides);
  if (slides.length === 0) return null;
  const handout = kind === 'pdf' ? (options.handout ?? 0) : 0;
  const picked = await api.slidesExportTarget(kind, exportName(deck, 'Folien', handout, options.handoutLabel));
  if (!picked) return null;
  await slideFontsReady();
  const theme = slideTheme(deck.theme, deck.style);
  let path = '';
  if (kind === 'png') {
    const opts = { style: deck.style, theme: deck.theme, format: deck.format, labels };
    for (let i = 0; i < slides.length; i++) {
      onProgress(i, slides.length);
      path = await api.slidesExportWrite(await slidePng(slides[i] as Slide, opts), i + 1);
    }
  } else {
    onProgress(0, slides.length);
    const doc = deckPdfDocument(slides, { title: deck.title || meta.creator, lang: options.lang ?? 'de', format: deck.format, handout, theme, labels }, canvasMeasure);
    path = await api.slidesExportPdf(doc);
  }
  onProgress(slides.length, slides.length);
  return { path, truncated };
}
