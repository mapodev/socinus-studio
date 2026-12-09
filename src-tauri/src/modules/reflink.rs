//! Bible references in personal books become links when the book is imported ("Stellenerkennung").
//!
//! The scanner and checker of the reference auditor ([`crate::audit`]) find German, English,
//! Polish and Latin forms ("Kol 2,16", "1 Cor. 13:4-7", "Rz 5,8", "Ioan. 1. v. 1") in every block
//! of every section; only references that exist in the reference versifications are linked (span
//! flag `r`, a KJV canon range), so the reader opens them and the hover card previews them.
//! Spans that already carry a link (EPUB/MyBible links, Strong numbers, anchors) stay unchanged.

use rusqlite::{params, Connection};

use crate::audit::check::Context;
use crate::audit::extract::{Document, Format, Line, PageNumbering, Part};
use crate::audit::{detect_lang, scan, DocLang, PsalmNumbering};
use crate::mcp::refs::Lang;
use crate::modules::canon::RefEdition;
use crate::modules::rich::{is_note_marker, plain, Block, Span};
use crate::modules::Result;

/// Document language for the alias tables: the book's language if it is one we know, else
/// guessed from the text.
pub fn doc_lang(lang: &str, sample: &str) -> DocLang {
    match lang {
        "de" => DocLang::De,
        "en" => DocLang::En,
        "pl" => DocLang::Pl,
        "la" => DocLang::La,
        _ => {
            let lines = sample.lines().take(4000).enumerate().map(|(i, l)| Line { part: Part::Body, page: None, line: i as u32 + 1, text: l.to_string() }).collect();
            detect_lang(&Document { format: Format::Text, pages: PageNumbering::None, lines })
        }
    }
}

/// The canon range a span links to: one range, or the hull of several in one chapter.
fn link_range(ranges: &[[i64; 2]]) -> Option<[i64; 2]> {
    let first = *ranges.first()?;
    let chapter = |id: i64| id / 1000;
    if ranges.iter().all(|r| chapter(r[0]) == chapter(first[0]) && chapter(r[1]) == chapter(first[0])) {
        let from = ranges.iter().map(|r| r[0]).min()?;
        let to = ranges.iter().map(|r| r[1]).max()?;
        return Some([from, to]);
    }
    Some(first)
}

/// Records a link over `text[start..end]` without trailing separators ("Kol 2,16." at the end of
/// a sentence keeps its full stop outside the link).
fn push_link(found: &mut Vec<(usize, usize, [i64; 2])>, text: &str, start: usize, end: usize, r: [i64; 2]) {
    let end = start + text[start..end].trim_end_matches(['.', ',', ';', ':', ' ']).len();
    if end > start {
        found.push((start, end, r));
    }
}

/// Words right after a reference that make its numbers a quantity, a price or a year, not a
/// passage ("Am 3,5 km", "Rz 2,5 %", "Na 2,5 tys.", "Joh 3,16 Mio", "Mk 1,5 Euro", "w 1 Kor 13 r.").
const UNITS: [&str; 26] = [
    "km", "cm", "mm", "kg", "ml", "min", "uhr", "mio", "mrd", "tys", "mln", "mld", "euro", "eur", "usd", "zł", "zl", "pln", "roku", "rok", "lat", "prozent", "proc", "percent", "procent", "tsd",
];

/// A unit, currency or year word follows (`rest` = the text after the reference).
fn unit_follows(rest: &str) -> bool {
    let rest = rest.trim_start();
    if rest.starts_with(['%', '‰', '€', '$', '£']) {
        return true;
    }
    let word: String = rest.chars().take_while(|c| c.is_alphabetic()).collect::<String>().to_lowercase();
    if word == "r" {
        // Polish "r." (roku): a year.
        return rest[1..].starts_with('.');
    }
    UNITS.contains(&word.as_str())
}

/// Links the references of one block; returns how many were linked.
pub fn link_block(block: &mut Block, ctx: &Context<'_>, tables: &[crate::mcp::refs::Table]) -> usize {
    if block.s.is_empty() || !block.s.iter().any(|s| s.t.bytes().any(|b| b.is_ascii_digit())) {
        return 0;
    }
    // Note markers read as spaces (same byte length, so positions stay): "Kol 2,16¹ dass" is
    // "Kol 2,16", not chapter 2 verse 161.
    let text: String = block.s.iter().map(|s| if is_note_marker(s) { " ".repeat(s.t.len()) } else { s.t.clone() }).collect();
    // Byte ranges of already linked spans (note markers are masked above, so a reference right
    // before a linked marker is still found).
    let mut linked = Vec::new();
    let mut at = 0;
    for s in &block.s {
        if (s.r.is_some() || s.g.is_some() || s.a.is_some()) && !is_note_marker(s) {
            linked.push((at, at + s.t.len()));
        }
        at += s.t.len();
    }
    let line = Line { part: Part::Body, page: None, line: 1, text: text.clone() };
    let mut found: Vec<(usize, usize, [i64; 2])> = Vec::new();
    for cand in scan::scan_line(&text, tables) {
        if linked.iter().any(|&(a, b)| cand.start < b && a < cand.end) {
            continue;
        }
        let Some(hit) = ctx.interpret(&line, &cand) else { continue };
        if hit.book <= 0 || unit_follows(&text[cand.end..]) {
            continue;
        }
        // A list ("Röm 3,23; 6,23"): one link per part when the parts match the ranges.
        let raw = &text[cand.start..cand.end];
        let parts: Vec<&str> = raw.split(';').collect();
        if hit.ranges.len() > 1 && parts.len() == hit.ranges.len() {
            let mut at = cand.start;
            for (part, r) in parts.iter().zip(&hit.ranges) {
                let lead = part.len() - part.trim_start().len();
                push_link(&mut found, &text, at + lead, at + part.len(), *r);
                at += part.len() + 1;
            }
        } else if let Some(r) = link_range(&hit.ranges) {
            push_link(&mut found, &text, cand.start, cand.end, r);
        }
    }
    if found.is_empty() {
        return 0;
    }
    let mut out: Vec<Span> = Vec::with_capacity(block.s.len() + found.len() * 2);
    let mut pos = 0;
    for s in block.s.drain(..) {
        let (start, end) = (pos, pos + s.t.len());
        pos = end;
        if s.r.is_some() || s.g.is_some() || s.a.is_some() || !found.iter().any(|f| f.0 < end && start < f.1) {
            out.push(s);
            continue;
        }
        // Cut points inside this span.
        let mut cuts = vec![start, end];
        for f in &found {
            for c in [f.0, f.1] {
                if c > start && c < end && s.t.is_char_boundary(c - start) {
                    cuts.push(c);
                }
            }
        }
        cuts.sort_unstable();
        cuts.dedup();
        for w in cuts.windows(2) {
            let piece = &s.t[w[0] - start..w[1] - start];
            if piece.is_empty() {
                continue;
            }
            let r = found.iter().find(|f| f.0 <= w[0] && w[1] <= f.1).map(|f| f.2);
            out.push(Span { t: piece.to_string(), r, ..s.clone() });
        }
    }
    block.s = merge(out);
    found.len()
}

/// Joins neighbouring spans with the same formatting and link (cut pieces of one reference).
fn merge(spans: Vec<Span>) -> Vec<Span> {
    let mut out: Vec<Span> = Vec::with_capacity(spans.len());
    for s in spans {
        if let Some(last) = out.last_mut() {
            if last.r.is_some() && last.r == s.r && last.b == s.b && last.i == s.i && last.u == s.u && last.sup == s.sup && last.red == s.red && last.g == s.g && last.a == s.a {
                last.t.push_str(&s.t);
                continue;
            }
        }
        out.push(s);
    }
    out
}

/// Links references in every section of a book module (inside the writer's open transaction);
/// returns the number of linked references.
pub fn link_book(conn: &Connection, refs: &[RefEdition]) -> Result<i64> {
    let lang: String = conn.query_row("SELECT value FROM meta WHERE key = 'lang'", [], |r| r.get(0)).unwrap_or_default();
    let sample: String = {
        let mut stmt = conn.prepare("SELECT plain FROM section ORDER BY ordinal LIMIT 12")?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        rows.flatten().collect::<Vec<_>>().join("\n")
    };
    let dl = doc_lang(&lang, &sample);
    let ctx = Context::new(dl, PsalmNumbering::Hebrew, refs, Lang::En);
    let tables = dl.tables();
    let rows: Vec<(i64, String)> = {
        let mut stmt = conn.prepare("SELECT id, body FROM section ORDER BY id")?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        rows.collect::<std::result::Result<_, _>>()?
    };
    let mut total = 0i64;
    let mut upd = conn.prepare("UPDATE section SET body = ?2 WHERE id = ?1")?;
    for (id, body) in rows {
        let Ok(mut blocks) = serde_json::from_str::<Vec<Block>>(&body) else { continue };
        let n: usize = blocks.iter_mut().map(|b| link_block(b, &ctx, tables)).sum();
        if n > 0 {
            debug_assert_eq!(plain(&blocks), plain(&serde_json::from_str::<Vec<Block>>(&body).unwrap_or_default()));
            upd.execute(params![id, crate::modules::rich::to_json(&blocks)])?;
            total += n as i64;
        }
    }
    Ok(total)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block(spans: Vec<Span>) -> Block {
        Block { k: "p".into(), s: spans, ids: vec![] }
    }

    fn span(t: &str) -> Span {
        Span { t: t.into(), ..Span::default() }
    }

    fn link(text: Vec<Span>, lang: DocLang) -> (Block, usize) {
        let ctx = Context::new(lang, PsalmNumbering::Hebrew, &[], Lang::En);
        let mut b = block(text);
        let n = link_block(&mut b, &ctx, lang.tables());
        (b, n)
    }

    #[test]
    fn german_references_across_spans_are_linked() {
        let bold = Span { t: "Kol 2".into(), b: true, ..Span::default() };
        let (b, n) = link(vec![span("geht es in "), bold, span(",16-17 nur um Feste. Vgl. Röm 14,5.")], DocLang::De);
        assert_eq!(n, 2);
        let refs: Vec<(&str, [i64; 2])> = b.s.iter().filter_map(|s| s.r.map(|r| (s.t.as_str(), r))).collect();
        assert_eq!(refs, vec![("Kol 2", [51_002_016, 51_002_017]), (",16-17", [51_002_016, 51_002_017]), ("Röm 14,5", [45_014_005, 45_014_005])]);
        assert!(b.s.iter().any(|s| s.t == "Kol 2" && s.b && s.r.is_some()), "formatting kept");
        assert_eq!(plain(std::slice::from_ref(&b)), "geht es in Kol 2,16-17 nur um Feste. Vgl. Röm 14,5.");
    }

    #[test]
    fn polish_and_english_forms_and_no_false_links() {
        let (b, n) = link(vec![span("Zob. J 3,16 oraz 1 Kor 13,4.")], DocLang::Pl);
        assert_eq!(n, 2, "{:?}", b.s);
        let (b, n) = link(vec![span("See Mark 2:27 and 1 Cor. 13:4-7; in 2026 we met 12 people.")], DocLang::En);
        assert_eq!(n, 2, "{:?}", b.s);
        assert!(b.s.iter().any(|s| s.t == "Mark 2:27" && s.r == Some([41_002_027, 41_002_027])));
        let (_, n) = link(vec![span("Kapitel 3 hat 45 Seiten; Röm 99,1 gibt es nicht.")], DocLang::De);
        assert_eq!(n, 0);
        // Quantities, prices and years after the numbers are no passages.
        for text in ["Am 3,5 km nördlich.", "Wzrost Rz 2,5 % rocznie.", "Na 2,5 tys. osób.", "Es kostet Mk 1,5 Euro.", "Joh 3,16 €"] {
            let (b, n) = link(vec![span(text)], DocLang::De);
            assert_eq!(n, 0, "{text}: {:?}", b.s);
        }
        // Polish short forms that are also words need chapter and verse ("za 5 lat", "na 3 sposoby").
        let (b, n) = link(vec![span("Przyjdzie za 5 dni, na 3 sposoby; Za 9,9 mówi o królu.")], DocLang::Pl);
        assert_eq!(n, 1, "{:?}", b.s);
        assert!(b.s.iter().any(|s| s.t == "Za 9,9" && s.r == Some([38_009_009, 38_009_009])), "{:?}", b.s);
    }

    /// The forms testers compare with Logos and theWord: abbreviations, full names, ranges, lists
    /// that continue with chapter and verse only, Polish genitive names and Latin.
    #[test]
    fn forms_from_the_field() {
        let refs = |text: &str, lang: DocLang| -> Vec<(String, [i64; 2])> {
            let (b, _) = link(vec![span(text)], lang);
            b.s.iter().filter_map(|s| s.r.map(|r| (s.t.clone(), r))).collect()
        };
        assert_eq!(refs("Lies Joh 3,16 heute.", DocLang::De), vec![("Joh 3,16".into(), [43_003_016, 43_003_016])]);
        assert_eq!(refs("Read John 3:16-18 again.", DocLang::En), vec![("John 3:16-18".into(), [43_003_016, 43_003_018])]);
        assert_eq!(refs("Zob. J 3,16.", DocLang::Pl), vec![("J 3,16".into(), [43_003_016, 43_003_016])]);
        assert_eq!(refs("Ewangelia Jana 1,1 mówi", DocLang::Pl).len(), 1);
        let list = refs("Vgl. Röm 3,23; 6,23 und Joh 1,1-3.", DocLang::De);
        let ranges: Vec<[i64; 2]> = list.iter().map(|r| r.1).collect();
        assert!(ranges.contains(&[45_003_023, 45_003_023]), "{list:?}");
        assert!(ranges.contains(&[45_006_023, 45_006_023]), "continuation without book: {list:?}");
        assert!(ranges.contains(&[43_001_001, 43_001_003]), "{list:?}");
        assert_eq!(refs("cf. Ioan. 3, 16", DocLang::La).len(), 1);
    }

    /// A footnote marker right after a reference ("Kol 2,16¹", "20,8-11.³") is no verse number.
    #[test]
    fn note_markers_do_not_hide_or_join_references() {
        let marker = |n: &str| Span { t: n.into(), sup: true, a: Some(format!("s3#fn{n}")), ..Span::default() };
        let (b, n) = link(vec![span("Paulus schreibt in Kol 2,16"), marker("1"), span(", dass. Manche: 2. Mose 20,8-11."), marker("3")], DocLang::De);
        assert_eq!(n, 2, "{:?}", b.s);
        let refs: Vec<(&str, [i64; 2])> = b.s.iter().filter_map(|s| s.r.map(|r| (s.t.as_str(), r))).collect();
        assert_eq!(refs, vec![("Kol 2,16", [51_002_016, 51_002_016]), ("2. Mose 20,8-11", [2_020_008, 2_020_011])]);
        assert!(b.s.iter().any(|s| s.t == "3" && s.sup && s.r.is_none() && s.a.is_some()), "the marker keeps its own link: {:?}", b.s);
        assert_eq!(plain(std::slice::from_ref(&b)), "Paulus schreibt in Kol 2,161, dass. Manche: 2. Mose 20,8-11.3");
    }

    #[test]
    fn existing_links_stay() {
        let strong = Span { t: "Joh 3,16".into(), a: Some("x".into()), ..Span::default() };
        let (b, n) = link(vec![strong.clone(), span(" und Joh 3,17")], DocLang::De);
        assert_eq!(n, 1);
        assert_eq!(b.s[0], strong);
    }
}
