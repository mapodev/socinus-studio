/**
 * The crash report as a `mailto:` link: the whole report when it fits, otherwise the summary and
 * the stacks with a note that the full report is on the clipboard. Pure, so it is tested alone.
 */
export const CRASH_MAIL = 'info@socinianism.com';
/** Longest body (characters) put into a mail link. */
export const BODY_MAX = 6000;
/** Longest link the mail program is handed (Rust refuses more than 8,000 characters). */
export const URL_MAX = 7900;

/** The report up to its log section (version, system, error, stacks). */
export function summaryOf(report: string): string {
  const i = report.indexOf('\nLog (last ');
  return (i >= 0 ? report.slice(0, i) : report).trimEnd();
}

function chars(s: string, n: number): string {
  // whole code points: a cut surrogate pair would break the URL encoding
  return Array.from(s).slice(0, n).join('');
}

export function crashSubject(version: string): string {
  return `Socinus Studio Absturzbericht ${version}`.trim();
}

/**
 * The link to open. `truncated`: the body holds only the summary (and `note`), so the caller puts
 * the full report on the clipboard first.
 */
export function crashMail(report: string, version: string, note: string): { url: string; truncated: boolean } {
  const make = (body: string) => `mailto:${CRASH_MAIL}?subject=${encodeURIComponent(crashSubject(version))}&body=${encodeURIComponent(body)}`;
  if (Array.from(report).length <= BODY_MAX && make(report).length <= URL_MAX) return { url: make(report), truncated: false };
  const body = `${note}\n\n${summaryOf(report)}`;
  let n = Math.min(Array.from(body).length, BODY_MAX);
  while (n > 0 && make(chars(body, n)).length > URL_MAX) n = Math.floor(n * 0.9);
  return { url: make(chars(body, n)), truncated: true };
}
