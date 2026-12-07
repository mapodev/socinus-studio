/**
 * Export of a deck as PNG sequence or PDF (one slide per page). Protected slides pass the export
 * guard first (`slides_check_export`); only granted slides are rendered. Rust picks the target via
 * the system dialog and writes the files, so the WebView never handles a path.
 */
import { PDFDocument } from 'pdf-lib';
import { api } from '../../ipc/api';
import { applyGrant, exportSources, type Deck, type Slide } from './deck';
import { FORMAT_SIZE, type LayoutLabels } from './layout';
import { slideFontsReady, slidePng } from './render';

export type ExportKind = 'pdf' | 'png';

export interface ExportResult {
  path: string;
  truncated: boolean;
}

/** Slides the export guard allows (all of them if none is protected). */
export async function grantedSlides(slides: readonly Slide[]): Promise<{ slides: Slide[]; truncated: boolean }> {
  const sources = exportSources(slides);
  if (sources.length === 0) return { slides: [...slides], truncated: false };
  const grant = await api.slidesCheckExport(sources);
  const kept = applyGrant(slides, grant);
  return { slides: kept, truncated: grant.truncated || kept.length < slides.length };
}

/** PDF page size in points: 13.333 × 7.5 in (16:9) or 10 × 7.5 in (4:3), like presentation software. */
function pageSize(format: Deck['format']): [number, number] {
  const { width, height } = FORMAT_SIZE[format];
  return [Math.round((540 * width) / height), 540];
}

export async function exportDeck(
  deck: Deck,
  kind: ExportKind,
  labels: LayoutLabels,
  meta: { creator: string },
  onProgress: (done: number, total: number) => void,
): Promise<ExportResult | null> {
  const { slides, truncated } = await grantedSlides(deck.slides);
  if (slides.length === 0) return null;
  const picked = await api.slidesExportTarget(kind, deck.title || 'Folien');
  if (!picked) return null;
  await slideFontsReady();
  const opts = { style: deck.style, format: deck.format, labels };
  let path = '';
  if (kind === 'png') {
    for (let i = 0; i < slides.length; i++) {
      onProgress(i, slides.length);
      path = await api.slidesExportWrite(await slidePng(slides[i] as Slide, opts), i + 1);
    }
  } else {
    const pdf = await PDFDocument.create();
    pdf.setTitle(deck.title || meta.creator);
    pdf.setCreator(meta.creator);
    pdf.setProducer(meta.creator);
    const [w, h] = pageSize(deck.format);
    for (let i = 0; i < slides.length; i++) {
      onProgress(i, slides.length);
      const image = await pdf.embedPng(await slidePng(slides[i] as Slide, opts));
      pdf.addPage([w, h]).drawImage(image, { x: 0, y: 0, width: w, height: h });
    }
    path = await api.slidesExportWrite(await pdf.save(), 1);
  }
  onProgress(slides.length, slides.length);
  return { path, truncated };
}
