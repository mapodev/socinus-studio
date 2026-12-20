/**
 * Read aloud on the dossier page (PH3): what is spoken and in which order.
 *
 * The page is read section by section in page order: the head (title, question), the Bible
 * passage, the key words, the note on the text, the received and the Socinian reading with their
 * arguments, and the background. Compare passages, related dossiers and the work passages are not
 * read: the first two are lists of links, and the work passages are protected text that leaves the
 * guard only through its own export rule.
 *
 * Content protection: the sections are built from what the page already shows (the dossier it
 * loaded once through `dossierApi.get`, counted by the dossier read throttle, and the passage of a
 * free Bible edition). Reading aloud makes no request, so it is no new dossier read and is not
 * charged again; nothing is recorded or written.
 *
 * Hook for word highlighting (AB8): every part is the text of one element of the page that carries
 * `data-speak-part="<part key>"` inside the element `data-speak-section="<section key>"`, and the
 * spoken text is `speakable(element.textContent)` (`dossierPartElement`). A character offset in an
 * utterance is an offset in that spoken text: where `speakable` removed signs or spaces, AB8 maps it
 * back to the element's text. Still to come with AB8: the queue reports only the section (not the
 * part being spoken), and the synthesizer passes on no word boundaries.
 */
import { speakable, type SpeechItem } from '../../app/speech/queue';
import type { Dossier } from '../../ipc/dossier';

export interface SpeakPart {
  /** `data-speak-part` of the element whose text this is. */
  key: string;
  /** The text as spoken (`speakable`), never empty. */
  text: string;
}

export interface SpeakSection {
  /** `data-speak-section` of the element marked while the section is read. */
  key: string;
  parts: SpeakPart[];
}

export interface PageHead {
  title: string;
  question: string;
}

type T = (key: string, vars?: Record<string, string | number>) => string;

/** Sections of the page in reading order; empty texts and empty sections are left out. */
export function dossierSections(head: PageHead, verses: readonly { canonId: number; text: string }[], d: Dossier | null, t: T): SpeakSection[] {
  const out: SpeakSection[] = [];
  const add = (key: string, parts: [string, string | null | undefined][]) => {
    const list = parts.flatMap(([k, raw]) => {
      const text = speakable(raw ?? '');
      return text ? [{ key: k, text }] : [];
    });
    if (list.length > 0) out.push({ key, parts: list });
  };
  add('head', [
    ['head.title', head.title],
    ['head.question', head.question],
  ]);
  add(
    'verse',
    verses.map((v) => [`verse.${v.canonId}`, v.text]),
  );
  if (!d) return out;
  if (d.keyTerms.length > 0) {
    add('terms', [
      ['terms.h', t('dossier.terms')],
      ...d.keyTerms.flatMap((k, i): [string, string | null | undefined][] => [
        [`terms.${i}.translit`, k.translit],
        // a gloss in another language than the dossier's would be read with the wrong voice
        [`terms.${i}.gloss`, k.gloss && !k.gloss.fallback ? k.gloss.text : null],
        [`terms.${i}.note`, k.note],
      ]),
    ]);
  }
  if (d.textNote) {
    add('textNote', [
      ['textNote.h', t('dossier.textNote')],
      ['textNote.text', d.textNote],
    ]);
  }
  for (const side of ['common', 'socinian'] as const) {
    const r = d[side];
    add(side, [
      [`${side}.h`, t(`dossier.${side}`)],
      [`${side}.summary`, r.summary],
      ...r.arguments.flatMap((a, i): [string, string][] => [
        [`${side}.${i}.kind`, t(`dossier.kind.${a.kind}`)],
        [`${side}.${i}.text`, a.text],
      ]),
    ]);
  }
  if (d.background) {
    add('background', [
      ['background.h', t('dossier.background')],
      ['background.text', d.background],
    ]);
  }
  return out;
}

/** Queue items: item `n + 1` is section `n` (the queue reports it as its "verse"). */
export function speechItems(sections: readonly SpeakSection[]): SpeechItem[] {
  return sections.map((s, i) => ({ verse: i + 1, parts: s.parts.map((p) => p.text) }));
}

/** The element of a part on the page (`root`: the dossier page), for word highlighting (AB8). */
export function dossierPartElement(root: ParentNode, key: string): HTMLElement | null {
  return root.querySelector<HTMLElement>(`[data-speak-part="${CSS.escape(key)}"]`);
}
