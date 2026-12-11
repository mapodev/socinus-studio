//! Bible references in personal books become links when the book is imported ("Stellenerkennung").
//!
//! The scanner and checker of the reference auditor ([`crate::audit`]) find German, English,
//! Polish and Latin forms ("Kol 2,16", "1 Cor. 13:4-7", "Rz 5,8", "Ioan. 1. v. 1") in every block
//! of every section; only references that exist in the reference versifications are linked (span
//! flag `r`, a KJV canon range), so the reader opens them and the hover card previews them.
//! Spans that already carry a link (EPUB/MyBible links, Strong numbers, anchors) stay unchanged.

use rusqlite::{params, Connection};

use crate::audit::check::{passage_spans, Context};
use crate::audit::extract::{Document, Format, Line, PageNumbering, Part};
use crate::audit::{detect_lang, scan, DocLang, PsalmNumbering};
use crate::mcp::refs::{Lang, Passage};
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
const UNITS: [&str; 57] = [
    "km", "cm", "mm", "kg", "ml", "min", "uhr", "mio", "mrd", "tys", "mln", "mld", "euro", "eur", "usd", "zł", "zl", "pln", "roku", "rok", "lat", "prozent", "proc", "percent", "procent", "tsd",
    "minuten", "stunden", "sekunden", "tage", "tagen", "wochen", "monate", "monaten", "jahre", "jahren", "meter", "metern", "kilometer", "minutes", "hours", "days", "weeks", "months", "years",
    "miles", "minut", "godzin", "godziny", "godz", "std", "h", "m", "million", "millionen", "milliarden", "billion",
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

/// Where the text stands, for references without a book ("V. 36", "(22,6–9)"): book and chapter
/// (document numbering) of the last reference linked before. One per section.
#[derive(Debug, Default, Clone, Copy)]
pub struct Trail {
    last: Option<(i64, i64)>,
}

/// Marks of a verse in the chapter the text is about ("V. 36", "vv. 12-13", "w. 24", "Vers 5");
/// longer forms first.
const VERSE_MARKS: [&str; 19] = [
    "Vv.", "VV.", "V.", "vv.", "ver.", "v.", "ww.", "w.", "Versen", "Verse", "Vers", "verses", "verse", "wierszu", "wiersze", "wiersz", "wersecie", "wersety", "werset",
];

/// Words that make chapter-verse numbers without a book a reference to the book the text is
/// about ("in 22,16", "vgl. 3,5", "zob. 2,1"); an opening bracket does the same ("(22,6–9)").
const BARE_LEAD: [&str; 10] = ["in", "vgl.", "siehe", "s.", "cf.", "see", "zob.", "por.", "w", "aus"];

/// A reference without a book: verses of the current chapter (`chapter` = None) or chapter and
/// verses of the current book.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Loose {
    start: usize,
    end: usize,
    chapter: Option<i64>,
    from: i64,
    to: i64,
}

fn skip_spaces(text: &str, at: usize) -> usize {
    at + text[at..].len() - text[at..].trim_start_matches([' ', '\u{a0}', '\u{202f}']).len()
}

/// A number of 1–3 digits at `at`: (value, end).
fn number_at(text: &str, at: usize) -> Option<(i64, usize)> {
    let n = text[at..].bytes().take_while(u8::is_ascii_digit).count();
    if !(1..=3).contains(&n) {
        return None;
    }
    Some((text[at..at + n].parse().ok()?, at + n))
}

/// Verses at `at`: "36", "12-13", "12–14", "38f"; (from, to, end). Nothing alphanumeric may follow.
fn verses_at(text: &str, at: usize) -> Option<(i64, i64, usize)> {
    let (from, mut end) = number_at(text, at)?;
    let mut to = from;
    let rest = &text[end..];
    let dash_at = skip_spaces(text, end);
    if let Some(dash) = text[dash_at..].chars().next().filter(|c| matches!(c, '-' | '–' | '—' | '‑' | '‒')) {
        if let Some((n, e)) = number_at(text, skip_spaces(text, dash_at + dash.len_utf8())) {
            (to, end) = (n, e);
        }
    } else if rest.starts_with('f') && !rest[1..].starts_with(char::is_alphanumeric) {
        (to, end) = (from + 1, end + 1);
    }
    if text[end..].starts_with(char::is_alphanumeric) || to < from {
        return None;
    }
    Some((from, to, end))
}

/// Chapter and verses at `at`: "22,16", "22:6-9"; (chapter, from, to, end). A list or a longer
/// number ("22,6.8", "1,234,5") is left alone.
fn chapter_verses_at(text: &str, at: usize) -> Option<(i64, i64, i64, usize)> {
    let (chapter, end) = number_at(text, at)?;
    let sep = text[end..].chars().next().filter(|c| matches!(c, ',' | ':'))?;
    let (from, to, end) = verses_at(text, end + sep.len_utf8())?;
    let mut rest = text[end..].chars();
    if matches!(rest.next(), Some(',' | '.' | ':')) && rest.next().is_some_and(|c| c.is_ascii_digit()) {
        return None;
    }
    Some((chapter, from, to, end))
}

/// The text before a number ends with an opening bracket or a lead word ([`BARE_LEAD`]).
fn bare_lead(before: &str) -> bool {
    let t = before.trim_end_matches([' ', '\u{a0}', '\u{202f}']);
    if t.ends_with(['(', '[']) {
        return true;
    }
    t.len() < before.len()
        && BARE_LEAD.iter().any(|w| {
            t.len() >= w.len()
                && t.is_char_boundary(t.len() - w.len())
                && (if *w == "s." { &t[t.len() - w.len()..] == "s." } else { t[t.len() - w.len()..].eq_ignore_ascii_case(w) })
                && !t[..t.len() - w.len()].ends_with(char::is_alphanumeric)
        })
}

/// `t` ends with the word `w` (any case), with nothing alphanumeric glued in front.
fn ends_with_word(t: &str, w: &str) -> bool {
    t.len() >= w.len()
        && t.is_char_boundary(t.len() - w.len())
        && t[t.len() - w.len()..].eq_ignore_ascii_case(w)
        && !t[..t.len() - w.len()].ends_with(char::is_alphanumeric)
}

/// Words before a book form that make its bare chapter a reference, besides [`BARE_LEAD`] ("Siehe
/// dazu Ez 43", "beriefen sich auf Mi 6", "Man denke an Ex 20").
const CHAPTER_LEAD: [&str; 4] = ["dazu", "auf", "an", "nach"];

/// The text before a short or risky book form ("Mi", "Ez", "Ex", "Mal") names a passage to come:
/// an opening bracket, a lead word ("vgl.", "siehe dazu", "in") or a label ("Zum Nachlesen:").
/// Without such a cue these forms need chapter and verse ("am Mi 6 Uhr", "zum ersten Mal 3 Tage").
fn chapter_cue(before: &str) -> bool {
    let t = before.trim_end_matches([' ', '\u{a0}', '\u{202f}']);
    if t.len() == before.len() && !t.ends_with(['(', '[']) {
        return false;
    }
    bare_lead(before) || t.ends_with(':') || CHAPTER_LEAD.iter().any(|w| ends_with_word(t, w))
}

/// The candidate's chapter is written in Arabic digits ("Mi 6"), not as a lone Roman letter ("In
/// Romans I think" is no chapter 1).
fn arabic_chapter(text: &str, cand: &scan::Candidate) -> bool {
    cand.toks.first().and_then(|t| text.get(t.start..t.end)).is_some_and(|c| !c.is_empty() && c.bytes().all(|b| b.is_ascii_digit()))
}

/// Book forms that are also prepositions before ordinals and dates ("am 3. Mai", "na 3. stronie",
/// "za 2. razem").
const DATE_WORDS: [&str; 3] = ["am", "na", "za"];

/// Lead words that only ever announce a passage (unlike "in", "an", "auf" or a colon).
const REF_LEAD: [&str; 7] = ["vgl.", "siehe", "s.", "cf.", "see", "zob.", "por."];

/// The text before ends with a word of [`REF_LEAD`] and a space.
fn ref_lead(before: &str) -> bool {
    let t = before.trim_end_matches([' ', '\u{a0}', '\u{202f}']);
    t.len() < before.len() && REF_LEAD.iter().any(|w| ends_with_word(t, w))
}

/// After a number: a dot, a space and a word ("3. Tag", "24. Dezember"), as an ordinal or a date.
fn ordinal_follows(after: &str) -> bool {
    let Some(rest) = after.strip_prefix('.') else { return false };
    let t = rest.trim_start_matches([' ', '\u{a0}', '\u{202f}']);
    t.len() < rest.len() && t.starts_with(char::is_alphabetic)
}

/// Words that point back to the passage cited just before ("(ebd.)", "ibid.", "tamże").
const IBID: [&str; 12] = ["ebd.", "Ebd.", "ebenda", "Ebenda", "ibid.", "Ibid.", "ibidem", "Ibidem", "ib.", "Ib.", "tamże", "Tamże"];

/// What may follow such a word when it points to a page or a verse of its own ("ebd., S. 12",
/// "ibid. p. 4", "ebd. V. 5"): then it is no link to the passage itself.
const IBID_MORE: [&str; 10] = ["S.", "s.", "p.", "pp.", "Sp.", "V.", "v.", "vv.", "w.", "Vers"];

/// Places of [`IBID`] words: (start, end).
fn ibid_marks(text: &str) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    for w in IBID {
        for (i, _) in text.match_indices(w) {
            let end = i + w.len();
            if text[..i].ends_with(char::is_alphanumeric) || text[end..].starts_with(char::is_alphabetic) {
                continue;
            }
            let rest = text[end..].trim_start_matches([',', ' ', '\u{a0}', '\u{202f}']);
            if rest.starts_with(|c: char| c.is_ascii_digit()) || IBID_MORE.iter().any(|m| rest.starts_with(m)) {
                continue;
            }
            out.push((i, end));
        }
    }
    out.sort_unstable();
    out.dedup_by(|b, a| b.0 < a.1);
    out
}

/// Words that name a chapter ("chapter 28, verse 20", "Kapitel 3, Vers 5", "rozdział 2, wiersz 4").
const CHAPTER_MARKS: [&str; 10] = ["chapter", "chap.", "ch.", "cap.", "c.", "kapitel", "kap.", "rozdział", "rozdz.", "rozdziale"];

/// The chapter number named in words right before a verse mark ("…, chapter 28, " → 28).
fn chapter_named_before(before: &str) -> Option<i64> {
    let t = before.trim_end_matches([' ', ',', '\u{a0}']);
    let digits = t.len() - t.trim_end_matches(|c: char| c.is_ascii_digit()).len();
    if digits == 0 || digits > 3 {
        return None;
    }
    let n = t[t.len() - digits..].parse().ok()?;
    let w = t[..t.len() - digits].trim_end();
    let word = w.rsplit([' ', '(', '[', '\u{a0}']).next().unwrap_or("").to_lowercase();
    CHAPTER_MARKS.contains(&word.as_str()).then_some(n)
}

/// References without a book in `text`: verse marks ("V. 36", "vv. 12-13") and chapter-verse
/// numbers after an opening bracket or a lead word ("(22,6–9)", "In 22,16").
fn loose_refs(text: &str) -> Vec<Loose> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < text.len() {
        let prev = text[..i].chars().next_back();
        if prev.is_some_and(|c| c.is_alphanumeric() || matches!(c, ',' | '.' | ':' | '-' | '–')) {
            i += text[i..].chars().next().map_or(1, char::len_utf8);
            continue;
        }
        let rest = &text[i..];
        let mark = VERSE_MARKS.iter().find(|m| rest.starts_with(*m) && (m.ends_with('.') || !rest[m.len()..].starts_with(char::is_alphabetic)));
        if let Some(m) = mark {
            let at = skip_spaces(text, i + m.len());
            if at > i + m.len() || m.ends_with('.') {
                if let Some((from, to, end)) = verses_at(text, at) {
                    out.push(Loose { start: i, end, chapter: None, from, to });
                    i = end;
                    continue;
                }
            }
        }
        if rest.starts_with(|c: char| c.is_ascii_digit()) && bare_lead(&text[..i]) {
            if let Some((chapter, from, to, end)) = chapter_verses_at(text, i) {
                out.push(Loose { start: i, end, chapter: Some(chapter), from, to });
                i = end;
                continue;
            }
        }
        i += rest.chars().next().map_or(1, char::len_utf8);
    }
    out
}

/// Short forms and names of books outside the canon (de, en, pl, la), which the vernacular book
/// tables do not know: a passage there is not the passage the text goes on with.
const OTHER_BOOKS: [&str; 25] = [
    "Tob", "Tobit", "Tb", "Jdt", "Judit", "Judith", "Weish", "Weisheit", "Wis", "Wisdom", "Mdr", "Sap", "Sir", "Sirach", "Syr", "Eccli", "Ecclus", "Bar", "Baruch", "Ba", "Makk", "Macc",
    "Mach", "Mch", "ZusEst",
];

/// Where passages in books outside the canon start: a name of [`OTHER_BOOKS`] (after an ordinal
/// such as "1 " or "2"), chapter and verse ("Sir 24,8", "1 Makk 2,3", "Mdr 3:1").
fn other_books(text: &str) -> Vec<usize> {
    let mut out = Vec::new();
    for name in OTHER_BOOKS {
        for (i, _) in text.match_indices(name) {
            if text[..i].ends_with(char::is_alphabetic) {
                continue;
            }
            let rest = &text[i + name.len()..];
            let rest = rest.strip_prefix('.').unwrap_or(rest).trim_start_matches([' ', '\u{a0}']);
            let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
            let tail = &rest[digits..];
            if (1..=3).contains(&digits) && tail.starts_with([',', ':']) && tail[1..].trim_start().starts_with(|c: char| c.is_ascii_digit()) {
                out.push(i);
            }
        }
    }
    out
}

/// Where a sentence ends between `from` and `to`: a full stop, a space and a capital letter.
fn sentence_end(text: &str, from: usize, to: usize) -> Option<usize> {
    let t = text.get(from..to)?;
    t.match_indices(". ").find(|(i, _)| t[i + 2..].trim_start().starts_with(char::is_uppercase)).map(|(i, _)| from + i)
}

/// What a block contributes, in text order: the links of a reference with a book and the place
/// it leaves the text at, or a reference without a book.
enum Found {
    Hit(Vec<(usize, usize, [i64; 2])>, Option<(i64, i64)>),
    Loose(Loose),
    /// A book outside the canon ("Sir 24,8"), or a passage in a form that is not linked: the text
    /// has left the passage before.
    Other,
    /// "ebd.", "ibid.": the passage linked just before in the same block.
    Ibid(usize, usize),
}

/// Links the references of one section's blocks; returns how many were linked. A note does not
/// go on with the passage before it (its "V. 31" belongs to the place of its mark), and the text
/// after a note goes on with its own.
pub fn link_section(blocks: &mut [Block], ctx: &Context<'_>, tables: &[crate::mcp::refs::Table]) -> usize {
    let mut trail = Trail::default();
    let mut n = 0;
    for b in blocks.iter_mut() {
        if is_note(b) {
            let text = trail.last.take();
            n += link_block(b, ctx, tables, &mut trail);
            trail.last = text;
        } else {
            n += link_block(b, ctx, tables, &mut trail);
        }
    }
    n
}

/// A footnote or endnote opens with its mark: a superscript number or a short link back to the
/// text ("[2]", "↑").
fn is_note(b: &Block) -> bool {
    b.s.iter().find(|s| !s.t.trim().is_empty()).is_some_and(|s| {
        let t = s.t.trim();
        is_note_marker(s) || (s.a.is_some() && t.chars().count() <= 6 && t.chars().all(|c| c.is_ascii_digit() || matches!(c, '*' | '†' | '‡' | '[' | ']' | '(' | ')' | '↑' | '^')))
    })
}

/// Links the references of one block; returns how many were linked. `trail` carries the passage
/// the text is about from block to block (references without a book continue it).
pub fn link_block(block: &mut Block, ctx: &Context<'_>, tables: &[crate::mcp::refs::Table], trail: &mut Trail) -> usize {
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
    let mut events: Vec<(usize, Found)> = Vec::new();
    let mut taken = linked.clone();
    for cand in scan::scan_line(&text, tables) {
        // Linked before (by an earlier version, or a module's own link): not linked again, but the
        // text is still about its passage.
        let pre = linked.iter().any(|&(a, b)| cand.start < b && a < cand.end);
        taken.push((cand.start, cand.end));
        let hit = match ctx.interpret(&line, &cand) {
            Some(hit) => hit,
            // A short or risky form ("Mi 6", "Ez 43", "Mal 3") with a chapter only: a passage when
            // the text announces one; otherwise the text has still left the passage before (a "V. 5"
            // after "Wer Mi 6 liest" is not a verse of the chapter before).
            None if cand.needs_verse && text[cand.start..].starts_with(char::is_uppercase) && arabic_chapter(&text, &cand) => {
                // "Am 3. Tag", "(Am 24. Dezember)", "Na 3. stronie": a preposition before an ordinal
                // (a date, a page), no chapter; it neither links nor leaves the passage before.
                // After "vgl.", "siehe" … it is the passage at the end of a sentence ("vgl. Am 3.
                // Dort …").
                if DATE_WORDS.contains(&cand.name.to_lowercase().as_str())
                    && cand.toks.first().is_some_and(|t| ordinal_follows(&text[t.end..]))
                    && !ref_lead(&text[..cand.start])
                {
                    continue;
                }
                let relaxed = scan::Candidate { needs_verse: false, ..cand.clone() };
                match ctx.interpret(&line, &relaxed) {
                    Some(hit) if chapter_cue(&text[..cand.start]) => hit,
                    Some(_) => {
                        events.push((cand.start, Found::Other));
                        continue;
                    }
                    None => continue,
                }
            }
            None => continue,
        };
        if unit_follows(&text[cand.end..]) {
            continue;
        }
        if hit.book <= 0 {
            events.push((cand.start, Found::Other));
            continue;
        }
        // A sentence that ends inside a list ends it ("5. Mose 5,6-21. Kapitel 3 dieses
        // Vortrags"); what follows may be a reference of its own ("Vers 24").
        let parts = passage_spans(&cand.toks).filter(|p| p.len() > 1 && p.len() == hit.local.len());
        let (kept, end) = match &parts {
            Some(p) => {
                let cut = sentence_end(&text, p[0].1, cand.end).unwrap_or(cand.end);
                (p.iter().take_while(|x| x.1 <= cut).count(), cut)
            }
            None => (hit.local.len(), cand.end),
        };
        if let Some(t) = taken.last_mut() {
            t.1 = end;
        }
        let local = &hit.local[..kept];
        let mut links = Vec::new();
        match parts.as_ref().filter(|_| !pre) {
            // A list ("Joh 1,1.14; 3,16", "Offb 1,8 und 21,6"): one link per passage that exists,
            // the first one with the book name.
            Some(p) if kept > 1 => {
                for (k, (&(from, to), passage)) in p.iter().zip(local).enumerate() {
                    if let Some(r) = ctx.resolve(std::slice::from_ref(passage)).and_then(|r| link_range(&r)) {
                        push_link(&mut links, &text, if k == 0 { cand.start } else { from }, to, r);
                    }
                }
            }
            // One passage: one link (a hull of several ranges in one chapter).
            Some(p) => {
                if let Some(r) = ctx.resolve(local).and_then(|r| link_range(&r)) {
                    push_link(&mut links, &text, cand.start, p[0].1, r);
                }
            }
            None if !pre => {
                if let Some(r) = link_range(&hit.ranges) {
                    push_link(&mut links, &text, cand.start, cand.end, r);
                }
            }
            None => {}
        }
        let after = local.last().map(|p| (hit.book, p.chapter_to));
        events.push((cand.start, Found::Hit(links, after)));
    }
    // References without a book outside the candidates (sorted and merged once: a block can be
    // long).
    taken.sort_unstable();
    let mut spans: Vec<(usize, usize)> = Vec::with_capacity(taken.len());
    for (a, b) in taken {
        match spans.last_mut() {
            Some(last) if a < last.1 => last.1 = last.1.max(b),
            _ => spans.push((a, b)),
        }
    }
    events.extend(other_books(&text).into_iter().map(|i| (i, Found::Other)));
    for (start, end) in ibid_marks(&text) {
        let k = spans.partition_point(|t| t.1 <= start);
        if !spans.get(k).is_some_and(|t| t.0 < end) {
            events.push((start, Found::Ibid(start, end)));
        }
    }
    for l in loose_refs(&text) {
        let k = spans.partition_point(|t| t.1 <= l.start);
        if !spans.get(k).is_some_and(|t| t.0 < l.end) && !unit_follows(&text[l.end..]) {
            events.push((l.start, Found::Loose(l)));
        }
    }
    events.sort_by_key(|e| e.0);
    let mut found: Vec<(usize, usize, [i64; 2])> = Vec::new();
    // The passage linked last in this block and where its link ends (for "ebd.").
    let mut here: Option<([i64; 2], usize)> = None;
    for (_, f) in events {
        match f {
            Found::Hit(links, after) => {
                if let Some(l) = links.last() {
                    here = Some((l.2, l.1));
                }
                found.extend(links);
                if after.is_some() {
                    trail.last = after;
                }
            }
            Found::Other => {
                trail.last = None;
                here = None;
            }
            // Only right after the passage: numbers in between (a page, a year, another source)
            // make it point elsewhere.
            Found::Ibid(start, end) => {
                if let Some((r, _)) = here.filter(|(_, at)| text.get(*at..start).is_some_and(|t| !t.bytes().any(|b| b.is_ascii_digit()))) {
                    push_link(&mut found, &text, start, end, r);
                    here = Some((r, end));
                }
            }
            Found::Loose(l) => {
                let Some((book, chapter)) = trail.last else { continue };
                // "as Isaiah says, chapter 28, verse 20": a chapter named in words belongs to a
                // book named in words; only the chapter of the passage before is safe.
                if l.chapter.is_none() && chapter_named_before(&text[..l.start]).is_some_and(|n| n != chapter) {
                    continue;
                }
                let chapter = l.chapter.unwrap_or(chapter);
                let p = Passage { book, chapter_from: chapter, verse_from: Some(l.from), chapter_to: chapter, verse_to: Some(l.to) };
                if let Some(r) = ctx.resolve(&[p]).and_then(|r| link_range(&r)) {
                    push_link(&mut found, &text, l.start, l.end, r);
                    trail.last = Some((book, chapter));
                    here = Some((r, l.end));
                }
            }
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
        let n = link_section(&mut blocks, &ctx, tables);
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
        let n = link_block(&mut b, &ctx, lang.tables(), &mut Trail::default());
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
        // Old English style with a lower-case Roman chapter, never without a verse.
        let (b, n) = link(vec![span("For God so loved the world (John iii. 16); see Rom. viii. 28, Job i. e. the patriarch.")], DocLang::En);
        assert_eq!(n, 2, "{:?}", b.s);
        assert!(b.s.iter().any(|s| s.t == "John iii. 16" && s.r == Some([43_003_016, 43_003_016])), "{:?}", b.s);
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
        // A numbered heading: "3.2" is the section, not "2 Johannes".
        assert_eq!(refs("3.2 Johannes 1,1–18 im Zusammenhang", DocLang::De), vec![("Johannes 1,1–18".into(), [43_001_001, 43_001_018])]);
        // After a verse, "N." is the end of a reference, not a section number.
        assert_eq!(refs("Vgl. Röm 5,8.2 Kor 5,21.", DocLang::De), vec![("Röm 5,8".into(), [45_005_008, 45_005_008]), ("2 Kor 5,21".into(), [47_005_021, 47_005_021])]);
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

    fn linked_in(texts: &[&str], lang: DocLang) -> Vec<(String, [i64; 2])> {
        let ctx = Context::new(lang, PsalmNumbering::Hebrew, &[], Lang::En);
        let mut trail = Trail::default();
        let mut out = Vec::new();
        for t in texts {
            let mut b = block(vec![span(t)]);
            link_block(&mut b, &ctx, lang.tables(), &mut trail);
            out.extend(b.s.into_iter().filter_map(|s| s.r.map(|r| (s.t, r))));
        }
        out
    }

    fn one(id: i64) -> [i64; 2] {
        [id, id]
    }

    /// Every passage of a list is its own link, so each one opens and is cited on its own.
    #[test]
    fn every_passage_of_a_list_is_its_own_link() {
        let l = |t: &str, lang: DocLang| linked_in(&[t], lang);
        assert_eq!(l("Vgl. Joh 1,1.14; 3,16.", DocLang::De), vec![("Joh 1,1".into(), one(43_001_001)), ("14".into(), one(43_001_014)), ("3,16".into(), one(43_003_016))]);
        assert_eq!(l("Offb 1,8 und 21,6", DocLang::De), vec![("Offb 1,8".into(), one(66_001_008)), ("21,6".into(), one(66_021_006))]);
        assert_eq!(l("Rev 1:8 and 21:6", DocLang::En), vec![("Rev 1:8".into(), one(66_001_008)), ("21:6".into(), one(66_021_006))]);
        assert_eq!(l("Ap 1,8 oraz 21,6", DocLang::Pl), vec![("Ap 1,8".into(), one(66_001_008)), ("21,6".into(), one(66_021_006))]);
        assert_eq!(
            l("Röm 3,23; 6,23 und 1 Kor 13,4-7", DocLang::De),
            vec![("Röm 3,23".into(), one(45_003_023)), ("6,23".into(), one(45_006_023)), ("1 Kor 13,4-7".into(), [46_013_004, 46_013_007])]
        );
        // A sentence end closes the list: "Kapitel 3 dieses Vortrags" is no Deut 3.
        assert_eq!(l("Dazu 5. Mose 5,6-21. Kapitel 3 dieses Vortrags hat 4 Seiten.", DocLang::De), vec![("5. Mose 5,6-21".into(), [5_005_006, 5_005_021])]);
        // One passage stays one link.
        assert_eq!(l("Mt 5–7 und Röm 8,38f.", DocLang::De), vec![("Mt 5–7".into(), [40_005_000, 40_007_999]), ("Röm 8,38f".into(), [45_008_038, 45_008_039])]);
    }

    /// A reference without a book continues the passage before it: verse marks ("V. 36",
    /// "v. 37", "vv. 12-13", "w. 24") and chapter and verse in brackets or after "in"
    /// ("(22,6–9)", "In 22,16"). Never without a passage before, never for a verse that does not
    /// exist, never for a quantity.
    #[test]
    fn references_without_a_book_continue_the_passage_before() {
        assert_eq!(
            linked_in(&["Jesus sagt in Joh 8,34: „Wer die Sünde tut …“ Dazu passt vgl. V. 36, nicht aber V. 99."], DocLang::De),
            vec![("Joh 8,34".into(), one(43_008_034)), ("V. 36".into(), one(43_008_036))]
        );
        assert_eq!(
            linked_in(
                &[
                    "Kapitel 4 – Der Abschluss [Offb 22]",
                    "Zuerst spricht der Engel (22,6–9). Dann kommen die Ich-Worte (22,12–13).",
                    "Sprecher: In 22,16 stellt sich Jesus vor. Der Weg ist 3,5 km lang (12,5 %), wir beginnen um 10,30 Uhr (in 10,30 Minuten).",
                ],
                DocLang::De
            ),
            vec![("Offb 22".into(), [66_022_000, 66_022_999]), ("22,6–9".into(), [66_022_006, 66_022_009]), ("22,12–13".into(), [66_022_012, 66_022_013]), ("22,16".into(), one(66_022_016))]
        );
        assert_eq!(
            linked_in(&["Jesus answers the lawyer in Luke 10:25-37, and in v. 37 he says: go.", "Read John 15:9-13, especially vv. 12-13."], DocLang::En),
            vec![("Luke 10:25-37".into(), [42_010_025, 42_010_037]), ("v. 37".into(), one(42_010_037)), ("John 15:9-13".into(), [43_015_009, 43_015_013]), ("vv. 12-13".into(), [43_015_012, 43_015_013])]
        );
        assert_eq!(linked_in(&["Jezus mówi w J 16,23: proście. Potem (w. 24) dodaje."], DocLang::Pl), vec![("J 16,23".into(), one(43_016_023)), ("w. 24".into(), one(43_016_024))]);
        assert_eq!(linked_in(&["Am Anfang steht V. 36 und (3,16), in 2,5 Jahren."], DocLang::De), vec![]);
        // A chapter named in words belongs to a book named in words, not to the passage before.
        assert_eq!(
            linked_in(&["The Law is holy (Romans 7:12). It cannot hold two, as Isaiah says, chapter 28, verse 20. Read on in chapter 7, verse 14."], DocLang::En),
            vec![("Romans 7:12".into(), one(45_007_012)), ("verse 14".into(), one(45_007_014))]
        );
    }

    /// A reference linked before (by an earlier version, or a module's own link) is not linked
    /// again, but the text is still about it.
    #[test]
    fn linked_references_still_lead_the_passage() {
        let ctx = Context::new(DocLang::De, PsalmNumbering::Hebrew, &[], Lang::En);
        let pre = Span { t: "Joh 3,16".into(), r: Some(one(43_003_016)), ..Span::default() };
        let mut b = block(vec![span("Paulus schreibt Kol 2,16"), Span { t: "1".into(), sup: true, ..Span::default() }, span(" und Jesus sagt "), pre, span(", vgl. V. 17.")]);
        link_block(&mut b, &ctx, DocLang::De.tables(), &mut Trail::default());
        let refs: Vec<(&str, [i64; 2])> = b.s.iter().filter_map(|s| s.r.map(|r| (s.t.as_str(), r))).collect();
        assert_eq!(refs, vec![("Kol 2,16", one(51_002_016)), ("Joh 3,16", one(43_003_016)), ("V. 17", one(43_003_017))]);
    }

    /// What follows a sentence end inside a list is not the passage the text goes on with, even
    /// when it names a chapter the book does not have.
    #[test]
    fn a_sentence_end_closes_the_passage() {
        assert_eq!(
            linked_in(&["Dazu 5. Mose 5,6-21. Kapitel 3 dieses Vortrags hat 4 Seiten. In V. 12 steht das Sabbatgebot."], DocLang::De),
            vec![("5. Mose 5,6-21".into(), [5_005_006, 5_005_021]), ("V. 12".into(), one(5_005_012))]
        );
        assert_eq!(linked_in(&["Vgl. Gal 5,1. Kapitel 7 dieses Vortrags folgt. Dort V. 13."], DocLang::De), vec![("Gal 5,1".into(), one(48_005_001)), ("V. 13".into(), one(48_005_013))]);
        // A passage of a list that does not exist is left out, the others stay.
        assert_eq!(linked_in(&["Joh 3,16; 22,1 und 4,1"], DocLang::De), vec![("Joh 3,16".into(), one(43_003_016)), ("4,1".into(), one(43_004_001))]);
    }

    /// A book outside the canon ("Sir 24,8") leaves the passage before: its verses are not that
    /// passage's verses.
    #[test]
    fn a_book_outside_the_canon_leaves_the_passage() {
        assert_eq!(linked_in(&["Joh 1,14 sagt es, so wie Sir 24,8 (V. 12)."], DocLang::De), vec![("Joh 1,14".into(), one(43_001_014))]);
        assert_eq!(linked_in(&["J 1,14 mówi to, podobnie 2 Mch 7,9 (w. 12)."], DocLang::Pl), vec![("J 1,14".into(), one(43_001_014))]);
        assert_eq!(linked_in(&["John 1:14 says it, as does Wis 7:26 (v. 12)."], DocLang::En), vec![("John 1:14".into(), one(43_001_014))]);
        // A word that starts like such a book ("Barmherzigkeit", "Tobias") leaves nothing.
        assert_eq!(linked_in(&["Joh 1,14 und Barmherzigkeit 2,5 (V. 12)."], DocLang::De), vec![("Joh 1,14".into(), one(43_001_014)), ("V. 12".into(), one(43_001_012))]);
    }

    /// A note's "V. 31" belongs to the place of its mark, not to the note or the text before it;
    /// the text after a note goes on with its own passage.
    #[test]
    fn notes_neither_take_nor_leave_a_passage() {
        let ctx = Context::new(DocLang::De, PsalmNumbering::Hebrew, &[], Lang::En);
        let mark = |n: &str| Span { t: n.into(), sup: true, ..Span::default() };
        let back = |n: &str| Span { t: n.into(), a: Some(format!("#fnref{n}")), ..Span::default() };
        let mut blocks = vec![
            block(vec![span("Paulus schreibt in Röm 8,28"), mark("1"), span(" vom Guten, dazu V. 29.")]),
            block(vec![mark("1"), span(" Vgl. Joh 3,16.")]),
            block(vec![mark("2"), span(" Siehe V. 31.")]),
            block(vec![back("3"), span(" Siehe V. 32.")]),
            block(vec![span("Weiter in V. 30.")]),
        ];
        link_section(&mut blocks, &ctx, DocLang::De.tables());
        let refs: Vec<(String, [i64; 2])> = blocks.iter().flat_map(|b| b.s.iter().filter_map(|s| s.r.map(|r| (s.t.clone(), r)))).collect();
        assert_eq!(
            refs,
            vec![("Röm 8,28".into(), one(45_008_028)), ("V. 29".into(), one(45_008_029)), ("Joh 3,16".into(), one(43_003_016)), ("V. 30".into(), one(45_008_030))]
        );
    }

    /// Short or risky book forms ("Mi", "Ez", "Ex", "Mal") with a chapter only are passages when
    /// the text announces one (a bracket, "vgl.", "siehe dazu", "in", a label with a colon);
    /// without a cue they get no link, and the text has still left the passage before.
    #[test]
    fn short_forms_with_a_chapter_only_need_a_cue() {
        let ch = |b: i64, c: i64| [b * 1_000_000 + c * 1000, b * 1_000_000 + c * 1000 + 999];
        assert_eq!(linked_in(&["Siehe dazu Ez 43. Vgl. Mi 6 und (Ex 20)."], DocLang::De), vec![("Ez 43".into(), ch(26, 43)), ("Mi 6".into(), ch(33, 6)), ("Ex 20".into(), ch(2, 20))]);
        assert_eq!(linked_in(&["- Zum Nachlesen: Mal 3", "Sie beriefen sich auf Mi 6."], DocLang::De), vec![("Mal 3".into(), ch(39, 3)), ("Mi 6".into(), ch(33, 6))]);
        assert_eq!(linked_in(&["Joh 3,16 ist bekannt. Wer Mi 6 liest, sieht V. 8."], DocLang::De), vec![("Joh 3,16".into(), one(43_003_016))]);
        assert_eq!(linked_in(&["Zum ersten Mal 3 Tage frei, am Mi 6 Uhr (Am 3 km), vgl. mal 3."], DocLang::De), vec![]);
        assert_eq!(linked_in(&["Przyjdzie (na 3 sposoby), zob. za 5 dni."], DocLang::Pl), vec![]);
        // A date after a cue is no chapter of Amos, and does not leave the passage before.
        assert_eq!(linked_in(&["Termin: Am 3. Tag (Am 24. Dezember)."], DocLang::De), vec![]);
        assert_eq!(linked_in(&["Joh 3,16 ist bekannt. Am 3. Tag lesen wir V. 17."], DocLang::De), vec![("Joh 3,16".into(), one(43_003_016)), ("V. 17".into(), one(43_003_017))]);
        // After "vgl." it is Amos 3 at the end of a sentence.
        assert_eq!(linked_in(&["Das Gericht kommt, vgl. Am 3. Dort heißt es mehr."], DocLang::De), vec![("Am 3".into(), ch(30, 3))]);
        // A lone Roman letter after a book name is a word, not chapter 1.
        assert_eq!(linked_in(&["In Romans I think Paul is clear, and in John I see it too."], DocLang::En), vec![]);
    }

    /// "ebd.", "ibid.", "tamże" right after a passage (same paragraph, no numbers in between) link
    /// to that passage; with a page or a verse of their own, after other numbers or in another
    /// paragraph they stay text.
    #[test]
    fn ibid_points_to_the_passage_just_before() {
        assert_eq!(linked_in(&["Die Worte (Lk 22,45) stehen betont am Anfang (ebd.)."], DocLang::De), vec![("Lk 22,45".into(), one(42_022_045)), ("ebd".into(), one(42_022_045))]);
        assert_eq!(linked_in(&["As John 1:14 says (ibid.)."], DocLang::En), vec![("John 1:14".into(), one(43_001_014)), ("ibid".into(), one(43_001_014))]);
        assert_eq!(linked_in(&["Jak mówi J 1,14 (tamże)."], DocLang::Pl), vec![("J 1,14".into(), one(43_001_014)), ("tamże".into(), one(43_001_014))]);
        assert_eq!(
            linked_in(&["Joh 3,16 zitiert Harnack (S. 12; ebd.), vgl. Joh 3,17 (ebd., S. 4) und (ebd. V. 18)."], DocLang::De),
            vec![("Joh 3,16".into(), one(43_003_016)), ("Joh 3,17".into(), one(43_003_017)), ("V. 18".into(), one(43_003_018))]
        );
        assert_eq!(linked_in(&["Joh 3,16 steht dort.", "Später heißt es (ebd.)."], DocLang::De), vec![("Joh 3,16".into(), one(43_003_016))]);
    }

    /// Quantities and pages after a lead word are no chapter and verse of the passage before.
    #[test]
    fn quantities_after_a_lead_word_are_no_passages() {
        let pl = linked_in(&["Jezus mówi w J 16,23: proście. Spotkanie trwa w 3,5 godziny, ok. (2,3 godz.)."], DocLang::Pl);
        assert_eq!(pl, vec![("J 16,23".into(), one(43_016_023))]);
        let de = linked_in(&["Jesus sagt in Joh 8,34: „Wer die Sünde tut …“ Es kostet (2,3 Milliarden), in 1,5 Std. ist es fertig, S. 12,3 zeigt es."], DocLang::De);
        assert_eq!(de, vec![("Joh 8,34".into(), one(43_008_034))]);
        // "s." (siehe) still leads a passage.
        assert_eq!(linked_in(&["Jesus sagt in Joh 8,34: „Wer die Sünde tut …“, s. 8,36."], DocLang::De), vec![("Joh 8,34".into(), one(43_008_034)), ("8,36".into(), one(43_008_036))]);
    }

    #[test]
    fn existing_links_stay() {
        let strong = Span { t: "Joh 3,16".into(), a: Some("x".into()), ..Span::default() };
        let (b, n) = link(vec![strong.clone(), span(" und Joh 3,17")], DocLang::De);
        assert_eq!(n, 1);
        assert_eq!(b.s[0], strong);
    }
}
