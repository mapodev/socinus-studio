/**
 * Minimal markdown renderer for the bundled texts (licensing, changelog, release notes). Its own
 * module so the update dialog does not pull the whole settings dialog into the start chunk.
 */
import type { ReactNode } from 'react';

/** Inline markdown: **bold**, `code`, [text](link) → text. */
function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /\*\*(.+?)\*\*|`([^`]+)`|\[([^\]]+)\]\([^)]*\)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1]) out.push(<strong key={m.index}>{m[1]}</strong>);
    else if (m[2]) out.push(<code key={m.index}>{m[2]}</code>);
    else out.push(m[3]);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Minimal markdown for LICENSING.md: headings, paragraphs, lists, tables, quotes. */
export function Markdown({ source }: { source: string }) {
  const blocks: ReactNode[] = [];
  const lines = source.split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i += 1;
      continue;
    }
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    if (h) {
      const level = h[1]!.length;
      blocks.push(level === 1 ? <h3 key={i}>{inline(h[2]!)}</h3> : <h4 key={i}>{inline(h[2]!)}</h4>);
      i += 1;
    } else if (line.startsWith('|')) {
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.startsWith('|')) {
        if (!/^\|[\s:|-]+\|$/.test(lines[i]!.trim())) rows.push(lines[i]!.split('|').slice(1, -1).map((c) => c.trim()));
        i += 1;
      }
      blocks.push(
        <table key={i}>
          <tbody>
            {rows.map((r, n) => (
              <tr key={n}>{r.map((c, k) => (n === 0 ? <th key={k}>{inline(c)}</th> : <td key={k}>{inline(c)}</td>))}</tr>
            ))}
          </tbody>
        </table>,
      );
    } else if (/^[-*]\s/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*]\s/.test(lines[i]!)) items.push(lines[i++]!.replace(/^[-*]\s+/, ''));
      blocks.push(
        <ul key={i}>
          {items.map((it, n) => (
            <li key={n}>{inline(it)}</li>
          ))}
        </ul>,
      );
    } else {
      const para: string[] = [];
      while (i < lines.length && lines[i]!.trim() && !/^(#|\||[-*]\s)/.test(lines[i]!)) para.push(lines[i++]!.replace(/^>\s?/, ''));
      const text = para.join(' ');
      // A paragraph that is only a link ("[Deutsch](LICENSING.de.md)") points to the other language.
      if (!/^\[[^\]]+\]\([^)]*\)$/.test(text.trim())) blocks.push(<p key={i}>{inline(text)}</p>);
    }
  }
  return <div className="set-md">{blocks}</div>;
}
