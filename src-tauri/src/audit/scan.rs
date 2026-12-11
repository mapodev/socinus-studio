//! Running-text scanner: finds "book name + chapter/verse" candidates in one line.
//!
//! A candidate is an optional ordinal (`1`, `1.`, `I`, `II`), a book name known to one of the
//! document's alias tables (up to three words, first letter upper case, optional dot), an optional
//! chapter marker (`cap.`, `c.`, `Kap.`, `ch.`, `rozdz.`), the chapter (Arabic or Roman numeral) and
//! a tail of numbers, separators (`, . : ;`), verse markers (`v.`, `vers.`, `℣.`, `V.`), ranges,
//! "and" words (`et`, `und`, `&`) and "following" marks (`f`, `ff`, `seq.`, `sqq.`, `nn.`). The tail
//! stops before an ordinal that starts the next reference ("… 44. 1 Cor. 15").
//! What the numbers mean is decided in `check` (it knows the book and the verse counts).

use crate::mcp::refs::{self, Table};
use crate::modules::canon::kjv_verse_count;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Word,
    Num,
    Space,
    Punct(char),
}

#[derive(Debug, Clone, Copy)]
struct Lex<'a> {
    kind: Kind,
    text: &'a str,
    start: usize,
    end: usize,
}

/// Spaces include TeX ties (`~`), no-break and thin spaces.
pub fn is_space(c: char) -> bool {
    c.is_whitespace() || matches!(c, '~' | '\u{a0}' | '\u{202f}' | '\u{2009}' | '\u{2007}')
}

fn lex(line: &str) -> Vec<Lex<'_>> {
    let mut out: Vec<Lex<'_>> = Vec::new();
    for (i, c) in line.char_indices() {
        let kind = if c.is_ascii_digit() {
            Kind::Num
        } else if c.is_alphabetic() {
            Kind::Word
        } else if is_space(c) {
            Kind::Space
        } else {
            Kind::Punct(c)
        };
        let end = i + c.len_utf8();
        if let Some(last) = out.last_mut() {
            if last.kind == kind && matches!(kind, Kind::Word | Kind::Num | Kind::Space) {
                last.end = end;
                last.text = &line[last.start..end];
                continue;
            }
        }
        out.push(Lex { kind, text: &line[i..end], start: i, end });
    }
    out
}

/// Tail tokens.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tok {
    Num(i64),
    Sep(char),
    Verse,
    Chapter,
    Dash,
    /// `f` (false) or `ff`/`sqq.` (true).
    Follow(bool),
    And,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TokAt {
    pub tok: Tok,
    pub start: usize,
    pub end: usize,
}

#[derive(Debug, Clone)]
pub struct Candidate {
    /// Byte range of the whole reference in the line.
    pub start: usize,
    pub end: usize,
    pub ordinal: Option<u8>,
    /// Book name as written (words joined by one space), without the trailing dot.
    pub name: String,
    /// Readings of the book in table order, distinct books (0 = deuterocanonical).
    pub books: Vec<i64>,
    /// Needs chapter and verse to count (risky short form or a lone Roman "I"/"V"/"X").
    pub needs_verse: bool,
    /// Ordinal, name and dot as written (spaces normalised).
    pub book_form: String,
    /// Text between the book form and the chapter number (" ", "~", "", " cap. ").
    pub gap: String,
    /// Tail, starting with the chapter.
    pub toks: Vec<TokAt>,
}

const CHAPTER_MARKERS: [&str; 12] = ["cap", "c", "kap", "kapitel", "ch", "chap", "chapter", "capite", "capitis", "caput", "rozdz", "rozdział"];
const VERSE_MARKERS: [&str; 15] =
    ["v", "vs", "vv", "ver", "vers", "versu", "versus", "versic", "verse", "verses", "w", "ww", "wiersz", "wers", "vss"];
const AND_WORDS: [&str; 9] = ["et", "und", "u", "and", "i", "ac", "atque", "oraz", "y"];
const FOLLOW_ONE: [&str; 3] = ["f", "seq", "sq"];
const FOLLOW_MANY: [&str; 5] = ["ff", "sqq", "seqq", "nn", "segg"];
/// Two-letter forms that are common enough as chapter-only references ("Ps 23", "Mt 5").
const SHORT_OK: [&str; 7] = ["ps", "mt", "mk", "lk", "jn", "rz", "dz"];

/// Value of a Roman numeral (1–176, one case throughout, canonical spelling only).
pub fn roman(s: &str) -> Option<i64> {
    if s.is_empty() || s.len() > 9 {
        return None;
    }
    let upper = s.chars().all(|c| c.is_ascii_uppercase());
    let lower = s.chars().all(|c| c.is_ascii_lowercase());
    if !upper && !lower {
        return None;
    }
    let val = |c: char| match c.to_ascii_uppercase() {
        'I' => Some(1),
        'V' => Some(5),
        'X' => Some(10),
        'L' => Some(50),
        'C' => Some(100),
        _ => None,
    };
    let digits: Vec<i64> = s.chars().map(val).collect::<Option<_>>()?;
    let mut total = 0;
    for (i, d) in digits.iter().enumerate() {
        if digits.get(i + 1).is_some_and(|n| n > d) {
            total -= d;
        } else {
            total += d;
        }
    }
    if !(1..=176).contains(&total) {
        return None;
    }
    // Canonical spelling only ("IIII" is accepted as old usage for 4).
    let canon = to_roman(total);
    (canon == s.to_ascii_uppercase() || s.eq_ignore_ascii_case("IIII")).then_some(total)
}

fn to_roman(mut n: i64) -> String {
    const T: [(i64, &str); 9] = [(100, "C"), (90, "XC"), (50, "L"), (40, "XL"), (10, "X"), (9, "IX"), (5, "V"), (4, "IV"), (1, "I")];
    let mut s = String::new();
    for (v, r) in T {
        while n >= v {
            s.push_str(r);
            n -= v;
        }
    }
    s
}

fn word_lower(l: &Lex<'_>) -> String {
    l.text.to_lowercase()
}

fn at<'a>(lx: &'a [Lex<'a>], i: usize) -> Option<&'a Lex<'a>> {
    lx.get(i)
}

fn skip_space(lx: &[Lex<'_>], mut i: usize) -> usize {
    while lx.get(i).is_some_and(|l| l.kind == Kind::Space) {
        i += 1;
    }
    i
}

fn skip_dot(lx: &[Lex<'_>], i: usize) -> usize {
    if lx.get(i).is_some_and(|l| l.kind == Kind::Punct('.')) {
        i + 1
    } else {
        i
    }
}

/// Ordinal at `i` ("1", "2.", "I", "II"), with the index of the word after it.
fn ordinal_at(lx: &[Lex<'_>], i: usize) -> Option<(u8, usize)> {
    let l = at(lx, i)?;
    let n = match l.kind {
        Kind::Num if l.text.len() == 1 => l.text.parse::<u8>().ok().filter(|n| (1..=5).contains(n))?,
        Kind::Word => match l.text {
            "I" => 1,
            "II" => 2,
            "III" => 3,
            "IIII" | "IV" => 4,
            _ => return None,
        },
        _ => return None,
    };
    let j = skip_space(lx, skip_dot(lx, i + 1));
    (at(lx, j)?.kind == Kind::Word).then_some((n, j))
}

/// Book readings of a name in the given tables (plus second readings of the Latin table).
fn resolve(tables: &[Table], ordinal: Option<u8>, name: &str) -> (Vec<i64>, bool) {
    let mut books = Vec::new();
    let mut risky = false;
    for &t in tables {
        if let Some(b) = refs::lookup_table(t, ordinal, name) {
            if books.is_empty() {
                risky = refs::is_risky(t, name);
            }
            if !books.contains(&b) {
                books.push(b);
            }
        }
        if t == Table::La {
            for b in refs::latin_alternatives(ordinal, name) {
                if !books.contains(&b) {
                    books.push(b);
                }
            }
        }
    }
    (books, risky)
}

/// Book name of up to three words starting at word `j`: (end index, name, books, risky).
fn book_at(lx: &[Lex<'_>], j: usize, ordinal: Option<u8>, tables: &[Table]) -> Option<(usize, String, Vec<i64>, bool)> {
    let first = at(lx, j)?;
    if first.kind != Kind::Word || !first.text.chars().next().is_some_and(char::is_uppercase) {
        return None;
    }
    // Word indices of up to three words separated by single spaces.
    let mut words = vec![j];
    let mut k = j;
    while words.len() < 3 {
        let (Some(s), Some(w)) = (at(lx, k + 1), at(lx, k + 2)) else { break };
        if s.kind != Kind::Space || s.text.chars().count() != 1 || w.kind != Kind::Word {
            break;
        }
        k += 2;
        words.push(k);
    }
    for n in (1..=words.len()).rev() {
        let last = words[n - 1];
        let name: String = words[..n].iter().map(|&w| lx[w].text).collect::<Vec<_>>().join(" ");
        let (books, risky) = resolve(tables, ordinal, &name);
        if !books.is_empty() {
            return Some((last + 1, name, books, risky));
        }
    }
    None
}

/// The chapter number after a book name ending at `k` (dot, spaces, chapter marker skipped).
fn number_after(lx: &[Lex<'_>], k: usize) -> Option<i64> {
    let mut k = skip_space(lx, skip_dot(lx, k));
    if at(lx, k).is_some_and(|l| l.kind == Kind::Word && CHAPTER_MARKERS.contains(&word_lower(l).as_str())) {
        k = skip_space(lx, skip_dot(lx, k + 1));
    }
    let l = at(lx, k)?;
    match l.kind {
        Kind::Num => l.text.parse().ok(),
        Kind::Word => roman(l.text),
        _ => None,
    }
}

/// Can `n` be the chapter (or, in a one-chapter book, the verse) of one of `books`?
fn fits(books: &[i64], n: i64) -> bool {
    books.iter().any(|&b| match refs::book(b) {
        None => b == 0,
        Some(bk) if bk.chapters == 1 => kjv_verse_count(b, 1).is_some_and(|m| n <= m),
        Some(bk) => n <= bk.chapters + 1,
    })
}

/// An ordinal reading that cannot fit ("Acto. 23. 3. Joh. 18. 22": 3 John has one chapter) gives
/// way to the bare book name when that is a book on its own.
fn ordinal_implausible(lx: &[Lex<'_>], j: usize, book_end: usize, books: &[i64], tables: &[Table]) -> bool {
    number_after(lx, book_end).is_some_and(|n| !fits(books, n)) && book_at(lx, j, None, tables).is_some()
}

/// Does a number at `i` open the next reference ("1 Cor.", "2. Sam")?
fn starts_reference(lx: &[Lex<'_>], i: usize, tables: &[Table]) -> bool {
    let Some((o, j)) = ordinal_at(lx, i) else { return false };
    let Some((end, _, books, _)) = book_at(lx, j, Some(o), tables) else { return false };
    !ordinal_implausible(lx, j, end, &books, tables)
}

fn tail_word(w: &str) -> Option<Tok> {
    if VERSE_MARKERS.contains(&w) {
        Some(Tok::Verse)
    } else if CHAPTER_MARKERS.contains(&w) {
        Some(Tok::Chapter)
    } else if AND_WORDS.contains(&w) {
        Some(Tok::And)
    } else if FOLLOW_ONE.contains(&w) {
        Some(Tok::Follow(false))
    } else if FOLLOW_MANY.contains(&w) {
        Some(Tok::Follow(true))
    } else {
        None
    }
}

fn try_at(line: &str, lx: &[Lex<'_>], i: usize, tables: &[Table]) -> Option<(Candidate, usize)> {
    // Must start a word: nothing alphanumeric glued in front.
    if i > 0 && matches!(lx[i - 1].kind, Kind::Word | Kind::Num) {
        return None;
    }
    // A number after "3." belongs to a section number ("3.2 Johannes 1,1–18"), not to the book;
    // after "5,8." it is an ordinal again ("Röm 5,8.2 Kor 5,21": a verse ends there).
    let section_number = i >= 2
        && lx[i - 1].kind == Kind::Punct('.')
        && lx[i - 2].kind == Kind::Num
        && !(i >= 3 && matches!(lx[i - 3].kind, Kind::Punct(',') | Kind::Punct(':')));
    let (ordinal, j) = match ordinal_at(lx, i).filter(|_| !section_number) {
        Some((o, j)) => (Some(o), j),
        None => (None, i),
    };
    let (book_end, name, books, risky) = book_at(lx, j, ordinal, tables)?;
    if ordinal.is_some() && ordinal_implausible(lx, j, book_end, &books, tables) {
        return None;
    }
    let mut k = book_end;
    let dotted = at(lx, k).is_some_and(|l| l.kind == Kind::Punct('.'));
    if dotted {
        k += 1;
    }
    let form_end = lx[k - 1].end;
    let book_form: String = line[lx[i].start..form_end].chars().map(|c| if is_space(c) { ' ' } else { c }).collect();
    let gap_start = form_end;
    k = skip_space(lx, k);
    // Chapter marker before the chapter ("Joh. cap. 4. 1", "Matth. c. 5").
    let mut marker = false;
    if let Some(l) = at(lx, k) {
        if l.kind == Kind::Word && CHAPTER_MARKERS.contains(&word_lower(l).as_str()) {
            let m = skip_space(lx, skip_dot(lx, k + 1));
            if at(lx, m).is_some_and(|n| n.kind == Kind::Num || (n.kind == Kind::Word && roman(n.text).is_some())) {
                marker = true;
                k = m;
            }
        }
    }
    let ch = at(lx, k)?;
    let (chapter, lone_roman) = match ch.kind {
        Kind::Num if ch.text.len() <= 3 => (ch.text.parse::<i64>().ok()?, false),
        Kind::Word if ch.text.chars().all(|c| c.is_ascii_uppercase()) || marker => (roman(ch.text)?, ch.text.len() == 1),
        // Old English style ("John iii. 16", "Rom. viii. 28"): a lower-case Roman chapter counts
        // with its dot and a verse only.
        Kind::Word
            if ch.text.chars().all(|c| c.is_ascii_lowercase())
                && at(lx, k + 1).is_some_and(|l| l.kind == Kind::Punct('.'))
                && at(lx, skip_space(lx, k + 2)).is_some_and(|l| l.kind == Kind::Num) =>
        {
            (roman(ch.text)?, true)
        }
        _ => return None,
    };
    let gap = line[gap_start..ch.start].to_string();
    // No glued letters after an Arabic chapter ("Rom 1C" is OCR noise), except f/ff.
    let mut toks = vec![TokAt { tok: Tok::Num(chapter), start: ch.start, end: ch.end }];
    let mut keep = 1usize;
    let mut end = ch.end;
    let mut k = k + 1;
    loop {
        if toks.len() > 80 {
            break;
        }
        let p = skip_space(lx, k);
        let Some(l) = at(lx, p) else { break };
        let (tok, next) = match l.kind {
            Kind::Punct(c @ (',' | '.' | ':' | ';')) => (Tok::Sep(c), p + 1),
            Kind::Punct('-' | '–' | '—' | '‒' | '‑') => (Tok::Dash, p + 1),
            Kind::Punct('&') => (Tok::And, p + 1),
            Kind::Punct('℣') => (Tok::Verse, skip_dot(lx, p + 1)),
            Kind::Word => {
                let w = word_lower(l);
                let prev = toks.last().map(|t| t.tok);
                if let Some(t) = tail_word(&w) {
                    // "V" upper case is a verse sign only with its dot ("V. 14").
                    if l.text == "V" && at(lx, p + 1).map(|n| n.kind) != Some(Kind::Punct('.')) {
                        break;
                    }
                    (t, skip_dot(lx, p + 1))
                } else if matches!(prev, Some(Tok::Chapter | Tok::Sep(';'))) && roman(l.text).is_some() && l.text.chars().all(|c| c.is_ascii_uppercase()) {
                    (Tok::Num(roman(l.text).unwrap_or(0)), p + 1)
                } else {
                    break;
                }
            }
            Kind::Num => {
                if l.text.len() > 3 || starts_reference(lx, p, tables) {
                    break;
                }
                // "… 5,40–42.⏎49 Gemeint": a number after a full stop at a PDF line end opens
                // something new (the next margin note).
                let line_break = lx[k..p].iter().any(|s| s.kind == Kind::Space && s.text.contains(crate::audit::extract::LINE_BREAK));
                if line_break && toks.last().map(|t| t.tok) == Some(Tok::Sep('.')) {
                    break;
                }
                // A number glued to letters other than f/ff is not a verse ("5a" is fine as 5).
                let Ok(n) = l.text.parse::<i64>() else { break };
                (Tok::Num(n), p + 1)
            }
            _ => break,
        };
        // Two numbers in a row without a separator end the reference.
        if matches!(tok, Tok::Num(_)) && matches!(toks.last().map(|t| t.tok), Some(Tok::Num(_))) {
            break;
        }
        let tok_end = lx[next - 1].end;
        toks.push(TokAt { tok, start: l.start, end: tok_end });
        if matches!(tok, Tok::Num(_) | Tok::Follow(_)) {
            keep = toks.len();
            end = tok_end;
        }
        k = next;
    }
    toks.truncate(keep);
    // Dates: "Am 5.3.2020", "Mal 3. 1990".
    let after = skip_space(lx, skip_dot(lx, skip_space(lx, toks_end_index(lx, end))));
    if at(lx, after).is_some_and(|l| l.kind == Kind::Num && l.text.len() == 4) && line[end..lx[after].start].contains('.') {
        return None;
    }
    let short = name.chars().count() <= 2 && ordinal.is_none() && !dotted && !SHORT_OK.contains(&refs::fold(&name).as_str());
    let next = toks_end_index(lx, end);
    Some((
        Candidate {
            start: lx[i].start,
            end,
            ordinal,
            name,
            books,
            needs_verse: risky || short || lone_roman,
            book_form,
            gap,
            toks,
        },
        next,
    ))
}

/// Index of the first lexeme starting at or after byte `end`.
fn toks_end_index(lx: &[Lex<'_>], end: usize) -> usize {
    lx.iter().position(|l| l.start >= end).unwrap_or(lx.len())
}

/// All reference candidates of one line.
pub fn scan_line(line: &str, tables: &[Table]) -> Vec<Candidate> {
    let lx = lex(line);
    let mut out = Vec::new();
    let mut i = 0;
    while i < lx.len() {
        if matches!(lx[i].kind, Kind::Word | Kind::Num) {
            if let Some((cand, next)) = try_at(line, &lx, i, tables) {
                out.push(cand);
                i = next.max(i + 1);
                continue;
            }
        }
        i += 1;
    }
    out
}
