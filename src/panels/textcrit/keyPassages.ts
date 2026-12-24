/**
 * Key passages of the witness view (V040 feature 4): 29 trinitarian proof texts with readings,
 * their oldest witnesses and century, editions that print each reading, printing history and early
 * critics. Every claim carries source ids; points nobody could verify stand apart in `uncertain`
 * and are shown as unverified, never as facts. Data: `keyPassages.json`
 * (`scripts/import-witnesses.py`), loaded only with the witness panel.
 */
import type { UiLang } from '../../app/i18n';
import data from './keyPassages.json';

export type PassageKind = 'variant' | 'grammar' | 'punctuation' | 'patristic-citation-form';

export interface Witness {
  siglum: string;
  century: string;
  note: string;
}

export interface Reading {
  id: string;
  greek: string;
  gloss_en: string;
  in_text_of: string[];
  witnesses_early: Witness[];
  witnesses_cited?: string;
  note?: string;
  source_ids: string[];
}

export interface PrintEntry {
  edition: string;
  /** Reading the edition prints; `null` = not checked against a source. */
  reading_id: string | null;
  source_ids: string[];
  note: string;
}

export interface Critic {
  who: string;
  what: string;
  source_ids: string[];
}

export interface Source {
  id: string;
  title: string;
  url: string;
  accessed: string;
  kind: string;
}

export interface KeyPassage {
  osis: string;
  from: number;
  to: number;
  kind: PassageKind;
  title: Record<UiLang, string>;
  topic: string;
  readings: Reading[];
  print_history: PrintEntry[];
  early_critics: Critic[];
  notes: string;
  uncertain: string[];
  sources: string[];
  dossiers: { id: string; title: Record<UiLang, string> }[];
}

export const KEY_PASSAGES = data.passages as KeyPassage[];
const SOURCES = new Map((data.sources as Source[]).map((s) => [s.id, s]));

/** The key passage covering a verse, if any. */
export function keyPassageFor(canonId: number): KeyPassage | undefined {
  return KEY_PASSAGES.find((p) => canonId >= p.from && canonId <= p.to);
}

/** Key passages within a chapter, in canon order. */
export function keyPassagesInChapter(book: number, chapter: number): KeyPassage[] {
  const base = book * 1_000_000 + chapter * 1000;
  return KEY_PASSAGES.filter((p) => p.to >= base && p.from <= base + 999);
}

const EDITIONS: Record<string, string> = {
  'TR-Stephanus1550': 'Stephanus 1550 (TR)',
  'TR-Scrivener1894': 'Scrivener 1894 (TR)',
  Tischendorf8: 'Tischendorf 8',
  WH1881: 'Westcott–Hort 1881',
  RP2018: 'Robinson–Pierpont 2018',
  THGNT: 'Tyndale House GNT',
};

/**
 * A witness line in parts: the sources write what stands raised after a caret ("D^p", "it^a,ff2c",
 * "cop^sa,bo"), a list of raised letters runs without spaces.
 */
export function raisedParts(text: string): { text: string; raised: boolean }[] {
  return text
    .split(/(\^[\p{L}\d*]+(?:,[\p{L}\d*]+)*)/u)
    .filter(Boolean)
    .map((s) => (s.startsWith('^') && s.length > 1 ? { text: s.slice(1), raised: true } : { text: s, raised: false }));
}

/** Display name of an edition code of the data. */
export function editionLabel(code: string): string {
  return EDITIONS[code] ?? code;
}

/**
 * The sources a passage cites, numbered in order of first use (readings, printing history, critics,
 * then the rest of the passage's list), so claims can show `[n]` and the list below resolves them.
 */
export function numberedSources(p: KeyPassage): { order: Source[]; index: Map<string, number> } {
  const ids: string[] = [];
  const add = (xs: readonly string[]) => xs.forEach((x) => ids.includes(x) || ids.push(x));
  p.readings.forEach((r) => add(r.source_ids));
  p.print_history.forEach((e) => add(e.source_ids));
  p.early_critics.forEach((c) => add(c.source_ids));
  add(p.sources);
  const order = ids.map((id) => SOURCES.get(id)).filter((s): s is Source => !!s);
  return { order, index: new Map(order.map((s, i) => [s.id, i + 1])) };
}

/** Printing history split into checked rows (reading known from a source) and unchecked editions. */
export function printRows(p: KeyPassage): { checked: PrintEntry[]; unchecked: PrintEntry[] } {
  return {
    checked: p.print_history.filter((e) => e.reading_id != null),
    unchecked: p.print_history.filter((e) => e.reading_id == null),
  };
}

/** Totals over all key passages (for the list head and the docs). */
export function keyPassageStats(): { passages: number; unverified: number; withUnverified: number } {
  return {
    passages: KEY_PASSAGES.length,
    unverified: KEY_PASSAGES.reduce((n, p) => n + p.uncertain.length, 0),
    withUnverified: KEY_PASSAGES.filter((p) => p.uncertain.length > 0).length,
  };
}
