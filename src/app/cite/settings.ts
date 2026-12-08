/**
 * Citation settings (Settings › Reading › Citations): default style, language of the reference
 * part, the format of "Copy as Footnote" and the errata address. Persisted on their own so they
 * stay out of the shared settings store.
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { CITE_STYLE_IDS, type CiteLang, type CiteStyleId } from '../../core/cite/styles';
import { FOOTNOTE_FORMATS, type CopyFormat } from '../../core/cite/formats';
import { DEFAULT_ERRATA_ADDRESS } from '../../core/cite/errata';

/** `auto`: the language of the quoted text (German, Polish, otherwise English). */
export type CiteLangSetting = 'auto' | CiteLang;

interface CiteSettings {
  style: CiteStyleId;
  citeLang: CiteLangSetting;
  footnoteFormat: CopyFormat;
  errataAddress: string;
  setStyle: (s: CiteStyleId) => void;
  setCiteLang: (l: CiteLangSetting) => void;
  setFootnoteFormat: (f: CopyFormat) => void;
  setErrataAddress: (a: string) => void;
}

export const useCiteSettings = create<CiteSettings>()(
  persist(
    (set) => ({
      style: 'plain',
      citeLang: 'auto',
      footnoteFormat: 'word',
      errataAddress: DEFAULT_ERRATA_ADDRESS,
      setStyle: (style) => set({ style }),
      setCiteLang: (citeLang) => set({ citeLang }),
      setFootnoteFormat: (footnoteFormat) => set({ footnoteFormat }),
      setErrataAddress: (errataAddress) => set({ errataAddress }),
    }),
    {
      name: 'sozzini.cite',
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<CiteSettings>;
        const merged = { ...current, ...p };
        if (!CITE_STYLE_IDS.includes(merged.style)) merged.style = current.style;
        if (!FOOTNOTE_FORMATS.includes(merged.footnoteFormat)) merged.footnoteFormat = current.footnoteFormat;
        if (typeof merged.errataAddress !== 'string') merged.errataAddress = DEFAULT_ERRATA_ADDRESS;
        return merged;
      },
    },
  ),
);

/** Running footnote number for Markdown and the plain-text fallback, per app session. */
let footnoteNo = 0;
export function nextFootnoteNumber(): number {
  footnoteNo += 1;
  return footnoteNo;
}
