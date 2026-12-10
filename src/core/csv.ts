/** CSV cells (RFC 4180) for the text exports (highlights, text differences, word lists). */

/**
 * A CSV cell: quoted when it holds a comma, quote or line break. A text starting with `=`, `+`,
 * `-`, `@`, tab or carriage return gets a leading `'`, so a spreadsheet does not run it as a
 * formula (colour names and labels are typed by the user). Numbers stay numbers.
 */
export function csvCell(v: unknown): string {
  if (typeof v === 'number') return String(v);
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
