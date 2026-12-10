/** CSV cells (RFC 4180) for the text exports (highlights, text differences, word lists). */

/** A text a spreadsheet would run as a formula: `=`, `+`, `-` or `@` as its first visible
 * character (leading spaces are skipped by some spreadsheet apps), or a leading tab or carriage
 * return. */
const FORMULA = /^(?:[\t\r]|[\s]*[=+\-@])/;

/**
 * A CSV cell. Numbers stay numbers. Every other non-empty value is quoted (so a `;` or tab, which
 * spreadsheet apps in many locales take as the separator, never splits it) and, when it would
 * start a formula, gets a leading `'` (colour names, labels and imported texts are not trusted).
 */
export function csvCell(v: unknown): string {
  if (typeof v === 'number') return String(v);
  let s = v == null ? '' : String(v);
  if (s === '') return '';
  if (FORMULA.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}
