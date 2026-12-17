/**
 * Slides from a run sheet (FEATURES A5): a title slide, then per cue in order verse slides for the
 * passages of reading cues, a numbered section slide for every main point and a title slide for
 * the other points and for songs, prayers and announcements; illustrations are speaker material
 * and get none. Every slide remembers its cue (`cueOf`), so the run sheet follows the slides while
 * presenting. Verses come in as `PassageInput` loaded through the slides module (`loadPassages`,
 * which reads like the slides panel does, protected editions included). Pure.
 */
import { capSlides, randomId, rangeFromCanon, sectionSlide, titleSlide, verseSlides, type NewId, type PassageInput, type PassageRange, type Slide } from '../slides/deck';
import { rangeKey } from './timing';
import type { CueKind, RunSheet } from './runsheet';

/** Passages of the reading cues to load, by `rangeKey` (each once). */
export function runSheetRanges(sheet: RunSheet): Map<string, PassageRange> {
  const out = new Map<string, PassageRange>();
  for (const c of sheet.cues) {
    if (c.kind !== 'reading') continue;
    for (const r of c.refs ?? []) out.set(rangeKey(r), rangeFromCanon(r.canonFrom, r.canonTo));
  }
  return out;
}

export interface RunSlides {
  slides: Slide[];
  /** Cue id of every slide (by slide id). */
  cueOf: Record<string, string>;
  /** Slides past the deck limit were left out. */
  cut: boolean;
}

/**
 * The slides of `sheet`; `passages` maps `rangeKey` to the loaded passage (missing: a title slide
 * naming the cue); `kindLabel` names a cue without a title.
 */
export function slidesFromRunSheet(
  sheet: RunSheet,
  title: string,
  passages: ReadonlyMap<string, PassageInput[]>,
  kindLabel: (kind: CueKind) => string,
  newId: NewId = randomId,
): RunSlides {
  const out: { slide: Slide; cue: string }[] = [];
  const first = sheet.cues[0];
  if (title.trim() && first) out.push({ slide: titleSlide(title.trim(), '', newId), cue: first.id });
  let main = 0;
  for (const c of sheet.cues) {
    const name = c.title.trim() || kindLabel(c.kind);
    const push = (...slides: Slide[]) => slides.forEach((slide) => out.push({ slide, cue: c.id }));
    switch (c.kind) {
      case 'reading': {
        const loaded = (c.refs ?? []).flatMap((r) => passages.get(rangeKey(r)) ?? []);
        if (loaded.length > 0) push(...loaded.flatMap((p) => verseSlides(p, newId)));
        else push(titleSlide(name, '', newId));
        break;
      }
      case 'point':
        if (c.main) {
          main += 1;
          push(sectionSlide(String(main), name, '', newId));
        } else push(titleSlide(name, title.trim(), newId));
        break;
      case 'illustration':
        break;
      default:
        push(titleSlide(name, '', newId));
    }
  }
  const { slides, cut } = capSlides(out);
  const cueOf: Record<string, string> = {};
  for (const s of slides) cueOf[s.slide.id] = s.cue;
  return { slides: slides.map((s) => s.slide), cueOf, cut };
}
