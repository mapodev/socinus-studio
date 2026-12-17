import { describe, expect, it } from 'vitest';
import { BODY_MAX, CRASH_MAIL, URL_MAX, crashMail, crashSubject, summaryOf } from './mail';

const report = (logLines: number, line = 'INFO sync: cycle 12 ms') =>
  `Socinus Studio crash report\nVersion: 0.9.1\nKind: ui\n\nError:\nboom\n\nStack:\nat render (app.js:1:2)\n\nLog (last ${logLines} lines):\n${Array.from({ length: logLines }, () => line).join('\n')}\n`;

describe('crash mail', () => {
  it('puts a short report into the mail whole', () => {
    const r = report(3);
    const { url, truncated } = crashMail(r, '0.9.1', 'NOTE');
    expect(truncated).toBe(false);
    expect(url.startsWith(`mailto:${CRASH_MAIL}?subject=`)).toBe(true);
    const q = new URLSearchParams(url.slice(url.indexOf('?') + 1));
    expect(q.get('subject')).toBe('Socinus Studio Absturzbericht 0.9.1');
    expect(q.get('body')).toBe(r);
    expect(url).not.toMatch(/\s/);
  });

  it('sends the summary with a note when the report is too long, within the link limit', () => {
    const r = report(300, 'INFO sync: cycle ąęłż 😀 '.repeat(4));
    const { url, truncated } = crashMail(r, '0.9.1', 'Vollständiger Bericht in der Zwischenablage – bitte einfügen');
    expect(truncated).toBe(true);
    expect(url.length).toBeLessThanOrEqual(URL_MAX);
    const body = new URLSearchParams(url.slice(url.indexOf('?') + 1)).get('body')!;
    expect(body.startsWith('Vollständiger Bericht in der Zwischenablage')).toBe(true);
    expect(body).toContain('Stack:\nat render');
    expect(body).not.toContain('Log (last');
    expect(Array.from(body).length).toBeLessThanOrEqual(BODY_MAX);
  });

  it('cuts a huge summary on whole characters', () => {
    const r = `Socinus Studio crash report\n\nStack:\n${'😀'.repeat(9000)}`;
    const { url, truncated } = crashMail(r, '1.0.0', 'n');
    expect(truncated).toBe(true);
    expect(url.length).toBeLessThanOrEqual(URL_MAX);
    expect(() => decodeURIComponent(url)).not.toThrow();
  });

  it('finds the summary and the subject', () => {
    expect(summaryOf(report(2))).toBe('Socinus Studio crash report\nVersion: 0.9.1\nKind: ui\n\nError:\nboom\n\nStack:\nat render (app.js:1:2)');
    expect(crashSubject('0.9.1')).toBe('Socinus Studio Absturzbericht 0.9.1');
  });
});
