/**
 * The 63 dispute dossiers („Streitstellen“, Socinus Bible ADR 0085/0100) and their eight groups,
 * which serve as topic paths. Same file as the context rail reads in Rust (`data/dossiers.json`):
 * the app's own short texts (title, question), no work text.
 */
import data from '../../../src-tauri/data/dossiers.json';

type Localized = { de: string; en: string; pl: string };

export interface Dossier {
  id: string;
  group: string;
  canonFrom: number;
  canonTo: number;
  label: string;
  title: string;
  question: string;
}

export interface DossierGroup {
  id: string;
  title: string;
  dossiers: Dossier[];
}

function pick(l: Localized, lang: string): string {
  return lang === 'de' ? l.de : lang === 'pl' ? l.pl : l.en;
}

export function dossiers(lang: string): Dossier[] {
  return data.dossiers.map((d) => ({
    id: d.id,
    group: d.group,
    canonFrom: d.canonFrom,
    canonTo: d.canonTo,
    label: pick(d.label, lang),
    title: pick(d.title, lang),
    question: pick(d.question, lang),
  }));
}

/** Groups in file order, each with its dossiers in file order (a topic path). */
export function dossierGroups(lang: string): DossierGroup[] {
  const all = dossiers(lang);
  return data.groups.map((g) => ({ id: g.id, title: pick(g.title, lang), dossiers: all.filter((d) => d.group === g.id) }));
}

export function dossierById(id: string, lang: string): Dossier | undefined {
  return dossiers(lang).find((d) => d.id === id);
}

/** Dossiers whose passage overlaps `from..to` (canon IDs). */
export function dossiersAt(from: number, to: number, lang: string): Dossier[] {
  return dossiers(lang).filter((d) => d.canonFrom <= to && from <= d.canonTo);
}

function fold(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/** Dossiers and groups matching a free text (title, label, question). */
export function findDossiers(query: string, lang: string, limit = 8): Dossier[] {
  const words = fold(query).split(/\s+/).filter((w) => w.length > 1);
  if (words.length === 0) return [];
  return dossiers(lang)
    .map((d) => {
      const hay = fold(`${d.title} ${d.label} ${d.question}`);
      const score = words.reduce((a, w) => a + (hay.includes(w) ? (fold(d.title).includes(w) || fold(d.label).includes(w) ? 3 : 1) : 0), 0);
      return { d, score, all: words.every((w) => hay.includes(w)) };
    })
    .filter((x) => x.all)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.d);
}

export function findGroups(query: string, lang: string): DossierGroup[] {
  const words = fold(query).split(/\s+/).filter((w) => w.length > 1);
  if (words.length === 0) return [];
  return dossierGroups(lang).filter((g) => words.every((w) => fold(g.title).includes(w)));
}
