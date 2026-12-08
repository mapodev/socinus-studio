/**
 * Verse images (model: Socinus Bible, DESIGN §7 "Verse images", `theme/verseImage.ts`): a few free
 * Bible verses as a calm, designed image. Six templates using palette colors only; soft gradients
 * between palette tones are allowed here. No photos, ornaments, shadows or quotation marks.
 */
import { palettes } from '../theme/colors';
import type { ShareFormat } from './cardTheme';

export type ImageTemplateId = 'paper' | 'wash' | 'ultramarine' | 'night' | 'dusk' | 'carmine';

export interface ImageTemplate {
  id: ImageTemplateId;
  tone: 'light' | 'dark';
  /** Ground: start and end of the gradient; equal for a flat ground. */
  from: string;
  to: string;
  direction: 'vertical' | 'diagonal';
  text: string;
  /** Rule above the text, verse numbers and verse reference. */
  rubric: string;
  /** Edition and app hint. */
  secondary: string;
  align: 'start' | 'center';
}

const light = palettes.light;
const dark = palettes.dark;

export const IMAGE_TEMPLATES: readonly ImageTemplate[] = [
  { id: 'paper', tone: 'light', from: light.background, to: light.background, direction: 'vertical', text: light.text, rubric: light.reference, secondary: light.textSecondary, align: 'start' },
  { id: 'wash', tone: 'light', from: light.background, to: light.accentSurface, direction: 'diagonal', text: light.text, rubric: light.accent, secondary: light.textSecondary, align: 'center' },
  { id: 'ultramarine', tone: 'dark', from: light.accent, to: dark.accentSurface, direction: 'diagonal', text: light.onAccent, rubric: light.onAccent, secondary: light.accentSurface, align: 'start' },
  { id: 'night', tone: 'dark', from: dark.background, to: dark.background, direction: 'vertical', text: dark.text, rubric: dark.reference, secondary: dark.textSecondary, align: 'start' },
  { id: 'dusk', tone: 'dark', from: dark.groupedBackground, to: dark.accentSurface, direction: 'vertical', text: dark.text, rubric: dark.accent, secondary: dark.textSecondary, align: 'center' },
  { id: 'carmine', tone: 'dark', from: light.reference, to: dark.highlight, direction: 'diagonal', text: light.onSelection, rubric: light.onSelection, secondary: light.highlight, align: 'start' },
];

export function imageTemplate(id: string | null | undefined): ImageTemplate {
  return IMAGE_TEMPLATES.find((t) => t.id === id) ?? (IMAGE_TEMPLATES[0] as ImageTemplate);
}

/** Default by appearance: paper for light, night for dark and black. */
export function defaultImageTemplate(darkScheme: boolean): ImageTemplateId {
  return darkScheme ? 'night' : 'paper';
}

export interface ImageStep {
  fontSize: number;
  lineHeight: number;
  letterSpacing: number;
}

export interface ImageGeometry {
  width: number;
  height: number;
  padX: number;
  padTop: number;
  padBottom: number;
  rule: { width: number; height: number; gap: number };
  steps: readonly ImageStep[];
  numberScale: number;
  citationGap: number;
  citation: { fontSize: number; lineHeight: number };
  hint: { fontSize: number; lineHeight: number; letterSpacing: number; gap: number };
}

/** Large tight (line height 1.16, −0.02 em), small more open (1.36, −0.005 em). */
function steps(sizes: readonly number[]): ImageStep[] {
  const largest = sizes[0] ?? 1;
  const smallest = sizes.at(-1) ?? 1;
  return sizes.map((size) => {
    const share = largest === smallest ? 0 : (largest - size) / (largest - smallest);
    return {
      fontSize: size,
      lineHeight: Math.round(size * (1.16 + 0.2 * share)),
      letterSpacing: Math.round(size * (-0.02 + 0.015 * share) * 100) / 100,
    };
  });
}

export const imageGeometry: Readonly<Record<ShareFormat, ImageGeometry>> = {
  square: {
    width: 1080, height: 1080, padX: 112, padTop: 104, padBottom: 88,
    rule: { width: 72, height: 6, gap: 44 },
    steps: steps([88, 78, 70, 62, 56, 50, 45, 41, 37, 34, 31, 28, 26]),
    numberScale: 0.55, citationGap: 48,
    citation: { fontSize: 32, lineHeight: 42 },
    hint: { fontSize: 24, lineHeight: 30, letterSpacing: 0.6, gap: 32 },
  },
  story: {
    width: 1080, height: 1920, padX: 112, padTop: 280, padBottom: 380,
    rule: { width: 80, height: 6, gap: 52 },
    steps: steps([104, 92, 82, 74, 66, 60, 54, 49, 45, 41, 38, 35, 33, 31]),
    numberScale: 0.55, citationGap: 60,
    citation: { fontSize: 36, lineHeight: 47 },
    hint: { fontSize: 26, lineHeight: 32, letterSpacing: 0.6, gap: 40 },
  },
  landscape: {
    width: 1920, height: 1080, padX: 176, padTop: 96, padBottom: 88,
    rule: { width: 80, height: 6, gap: 40 },
    steps: steps([88, 78, 70, 62, 56, 50, 45, 41, 37, 34, 31, 28, 26]),
    numberScale: 0.55, citationGap: 44,
    citation: { fontSize: 34, lineHeight: 44 },
    hint: { fontSize: 26, lineHeight: 32, letterSpacing: 0.6, gap: 28 },
  },
  banner: {
    width: 1640, height: 856, padX: 144, padTop: 72, padBottom: 64,
    rule: { width: 64, height: 6, gap: 30 },
    steps: steps([72, 64, 57, 51, 46, 41, 37, 34, 31, 28, 26, 24]),
    numberScale: 0.55, citationGap: 36,
    citation: { fontSize: 30, lineHeight: 40 },
    hint: { fontSize: 22, lineHeight: 28, letterSpacing: 0.6, gap: 22 },
  },
};

export const imageFonts = {
  text: { family: 'Inter Display', weight: 600 },
  hebrew: { family: 'Noto Sans Hebrew', weight: 500 },
  number: { family: 'Inter Display', weight: 600 },
  reference: { family: 'Inter Text', weight: 600 },
  edition: { family: 'Inter Text', weight: 400 },
  hint: { family: 'Inter Small', weight: 500 },
} as const;

export function imageColumnWidth(g: ImageGeometry): number {
  return g.width - 2 * g.padX;
}
export function imageColumnHeight(g: ImageGeometry): number {
  return g.height - g.padTop - g.padBottom;
}

/** Limits of a verse image: at most 6 verses and 1,000 characters. */
export const IMAGE_MAX_VERSES = 6;
export const IMAGE_MAX_CHARS = 1000;
