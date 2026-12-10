//! Interpretation and checks of a scanned candidate.
//!
//! 1. The tail becomes one or more readings in the syntax of `refs::parse_chapter_verse`
//!    (':' chapter/verse, ',' verses, ';' chapters). The chapter/verse separator is the first
//!    separator after the chapter (Latin `5. 44`, German `5,44`, English `5:44`) or a verse marker
//!    (`v.`, `℣.`). A dotted chain (`Matth. 6. 14. 18. 35.`) has two readings: chapter/verse pairs
//!    (6:14; 18:35) and one chapter with a verse list (6:14, 18, 35); the valid one wins.
//! 2. Each book reading (an abbreviation can name several books: `Jud.`, `1 Reg.`, `Es.`) and each
//!    reading of the numbers is checked against the document's versification first (Luther 1912
//!    for German and Latin, Biblia Gdańska for Polish, KJV for English), then the others.
//! 3. Flags: chapter/verse does not exist; valid only in another versification; ambiguous
//!    abbreviation; dotted chain; Vulgate psalm numbering; format differs from the document's
//!    prevailing one; deuterocanonical book.

use std::collections::HashMap;

use serde::Serialize;

use super::scan::{Candidate, Tok, TokAt};
use super::{DocLang, Hit, Line, PsalmNumbering, CONTEXT_CHARS};
use crate::mcp::refs::{self, Lang, Passage};
use crate::modules::canon::{kjv_verse_count, RefEdition};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Severity {
    Info,
    Warning,
    Error,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum Flag {
    /// The book has no such chapter in any versification.
    #[serde(rename_all = "camelCase")]
    NoChapter { reference: String, chapters: i64 },
    /// The chapter has no such verse in any versification.
    #[serde(rename_all = "camelCase")]
    NoVerse { reference: String, verses: i64 },
    /// Valid only in another versification than the document's.
    #[serde(rename_all = "camelCase")]
    Versification { scheme: String, equivalent: String },
    /// The abbreviation also names other books.
    #[serde(rename_all = "camelCase")]
    Ambiguous { chosen: String, others: Vec<String>, others_valid: bool },
    /// A dotted chain read one way; `other` is the second reading when it is valid as well.
    #[serde(rename_all = "camelCase")]
    Chain { chosen: String, other: Option<String> },
    /// Vulgate/LXX psalm number: `converted` (option "Vulgate") or a hint in Latin documents.
    #[serde(rename_all = "camelCase")]
    Psalm { written: String, hebrew: String, converted: bool },
    /// Format differs from the document's prevailing one.
    #[serde(rename_all = "camelCase")]
    Format { prevailing: String },
    /// Book outside the 66-book canon (Wisdom, Sirach, Maccabees …): not checked.
    Deutero,
}

impl Flag {
    pub fn severity(&self) -> Severity {
        match self {
            Flag::NoChapter { .. } | Flag::NoVerse { .. } => Severity::Error,
            Flag::Versification { .. } | Flag::Format { .. } => Severity::Warning,
            Flag::Ambiguous { others_valid, .. } => {
                if *others_valid {
                    Severity::Warning
                } else {
                    Severity::Info
                }
            }
            Flag::Chain { other, .. } => {
                if other.is_some() {
                    Severity::Warning
                } else {
                    Severity::Info
                }
            }
            Flag::Psalm { .. } | Flag::Deutero => Severity::Info,
        }
    }

    /// Short code for CSV exports.
    pub fn code(&self) -> &'static str {
        match self {
            Flag::NoChapter { .. } => "no-chapter",
            Flag::NoVerse { .. } => "no-verse",
            Flag::Versification { .. } => "versification",
            Flag::Ambiguous { .. } => "ambiguous",
            Flag::Chain { .. } => "chain",
            Flag::Psalm { .. } => "psalm",
            Flag::Format { .. } => "format",
            Flag::Deutero => "deutero",
        }
    }

    /// Message in the interface language.
    pub fn message(&self, lang: Lang) -> String {
        let t = |de: String, en: String, pl: String| match lang {
            Lang::De => de,
            Lang::En => en,
            Lang::Pl => pl,
        };
        match self {
            Flag::NoChapter { reference, chapters } => t(
                format!("{reference} gibt es nicht: das Buch hat {chapters} Kapitel."),
                format!("{reference} does not exist: the book has {chapters} chapters."),
                format!("{reference} nie istnieje: księga ma {chapters} rozdz."),
            ),
            Flag::NoVerse { reference, verses } => t(
                format!("{reference} gibt es nicht: das Kapitel hat {verses} Verse."),
                format!("{reference} does not exist: the chapter has {verses} verses."),
                format!("{reference} nie istnieje: rozdział ma {verses} wersetów."),
            ),
            Flag::Versification { scheme, equivalent } => t(
                format!("Nur in der Zählung von {scheme} gültig; entspricht {equivalent}."),
                format!("Valid only in the numbering of {scheme}; corresponds to {equivalent}."),
                format!("Poprawne tylko w numeracji {scheme}; odpowiada {equivalent}."),
            ),
            Flag::Ambiguous { chosen, others, others_valid } => {
                let o = others.join("; ");
                if *others_valid {
                    t(
                        format!("Mehrdeutige Abkürzung: gelesen als {chosen}, möglich auch {o}."),
                        format!("Ambiguous abbreviation: read as {chosen}, could also be {o}."),
                        format!("Niejednoznaczny skrót: odczytano jako {chosen}, możliwe też {o}."),
                    )
                } else {
                    t(
                        format!("Abkürzung gelesen als {chosen}; {o} gibt es nicht."),
                        format!("Abbreviation read as {chosen}; {o} does not exist."),
                        format!("Skrót odczytano jako {chosen}; {o} nie istnieje."),
                    )
                }
            }
            Flag::Chain { chosen, other } => match other {
                Some(o) => t(
                    format!("Punktkette mehrdeutig: gelesen als {chosen}, möglich auch {o}."),
                    format!("Ambiguous dotted chain: read as {chosen}, could also be {o}."),
                    format!("Niejednoznaczny ciąg z kropkami: odczytano jako {chosen}, możliwe też {o}."),
                ),
                None => t(
                    format!("Punktkette gelesen als {chosen}."),
                    format!("Dotted chain read as {chosen}."),
                    format!("Ciąg z kropkami odczytano jako {chosen}."),
                ),
            },
            Flag::Psalm { written, hebrew, converted } => {
                if *converted {
                    t(
                        format!("Vulgata-Zählung {written} umgerechnet in hebräische Zählung: {hebrew}."),
                        format!("Vulgate numbering {written} converted to the Hebrew numbering: {hebrew}."),
                        format!("Numerację Wulgaty {written} przeliczono na hebrajską: {hebrew}."),
                    )
                } else {
                    t(
                        format!("Falls nach der Vulgata gezählt: hebräisch {hebrew}."),
                        format!("If numbered after the Vulgate: Hebrew {hebrew}."),
                        format!("Jeśli według numeracji Wulgaty: hebrajsko {hebrew}."),
                    )
                }
            }
            Flag::Format { prevailing } => t(
                format!("Anderes Format als im übrigen Dokument (sonst: {prevailing})."),
                format!("Format differs from the rest of the document (elsewhere: {prevailing})."),
                format!("Inny format niż w reszcie dokumentu (gdzie indziej: {prevailing})."),
            ),
            Flag::Deutero => t(
                "Deuterokanonisches Buch: nicht geprüft.".into(),
                "Deuterocanonical book: not checked.".into(),
                "Księga deuterokanoniczna: nie sprawdzono.".into(),
            ),
        }
    }
}

/// A flag as sent to the interface: severity and message ready to show.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlagOut {
    pub severity: Severity,
    pub message: String,
    #[serde(flatten)]
    pub flag: Flag,
}

impl FlagOut {
    pub fn new(flag: Flag, lang: Lang) -> FlagOut {
        FlagOut { severity: flag.severity(), message: flag.message(lang), flag }
    }
}

/// How a reference is written (for consistency checks and the corrected form).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Style {
    pub book_form: String,
    pub gap: String,
    /// Chapter/verse separator as written (", ", ":", ". v. "), if the reference has verses.
    pub cv: Option<String>,
    /// Separator between verses of one chapter, if the reference has a verse list.
    pub list: Option<String>,
    pub dash: Option<char>,
}

// ---- readings of the tail ----------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum It {
    N(i64),
    Cv,
    List,
    Dash,
    Follow(bool),
    Group,
}

/// Readings of the numbers, preferred first.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reading {
    pub text: String,
    /// One of several readings of the same numbers.
    pub chain: bool,
    /// Worth a note even when the other reading is invalid.
    pub note: bool,
}

/// Index of the next non-separator token after `i`.
fn next_tok(toks: &[TokAt], i: usize) -> Option<Tok> {
    toks.get(i + 1).map(|t| t.tok)
}

fn items(toks: &[TokAt]) -> Vec<It> {
    items_at(toks).into_iter().map(|(it, _, _)| it).collect()
}

/// [`items`] with the byte range of the token each item comes from.
fn items_at(toks: &[TokAt]) -> Vec<(It, usize, usize)> {
    // Verse-marker mode: the chapter is followed by a verse marker ("1. v. 1", "21. cap. ℣. 24").
    // A later marker ("Joh. 16,28; V. 27") only means "verse of the same chapter".
    let verse_mode = toks.iter().skip(1).find(|t| !matches!(t.tok, Tok::Sep(c) if c != ';') && t.tok != Tok::Chapter).is_some_and(|t| t.tok == Tok::Verse);
    let cv_char = if verse_mode {
        None
    } else {
        toks.windows(2).find_map(|w| match (w[0].tok, w[1].tok) {
            (Tok::Sep(c @ (':' | ',' | '.')), Tok::Num(_)) => Some(c),
            _ => None,
        })
    };
    let list_char = match cv_char {
        Some(',') => '.',
        _ => ',',
    };
    let mut out: Vec<(It, usize, usize)> = Vec::new();
    for (i, t) in toks.iter().enumerate() {
        let it = match t.tok {
            Tok::Num(n) => {
                // In verse-marker mode a number followed by a verse marker opens a chapter.
                let opens = verse_mode
                    && i > 0
                    && (next_tok(toks, i) == Some(Tok::Verse)
                        || (matches!(next_tok(toks, i), Some(Tok::Sep(_))) && toks.get(i + 2).map(|t| t.tok) == Some(Tok::Verse)));
                if opens && !matches!(last(&out), Some(It::Group) | None) {
                    while matches!(last(&out), Some(It::List | It::Cv)) {
                        out.pop();
                    }
                    out.push((It::Group, t.start, t.end));
                }
                It::N(n)
            }
            Tok::Sep(';') => It::Group,
            Tok::Sep(c) => {
                if verse_mode {
                    if matches!(next_tok(toks, i), Some(Tok::Verse | Tok::Chapter)) {
                        continue;
                    }
                    It::List
                } else if Some(c) == cv_char && c != list_char {
                    It::Cv
                } else {
                    It::List
                }
            }
            Tok::Verse => {
                if !verse_mode && last(&out) == Some(It::Group) {
                    out.pop();
                    It::List
                } else if matches!(last(&out), Some(It::N(_))) && last_group_has_no_cv(&out.iter().map(|x| x.0).collect::<Vec<_>>()) {
                    It::Cv
                } else {
                    continue;
                }
            }
            Tok::Chapter => {
                if matches!(next_tok(toks, i), Some(Tok::Num(_))) && !out.is_empty() {
                    It::Group
                } else {
                    continue;
                }
            }
            Tok::Dash => It::Dash,
            Tok::Follow(d) => It::Follow(d),
            Tok::And => It::List,
        };
        // Collapse separators: a group break wins over list/cv marks around it; "et seq." = f.
        match (last(&out), it) {
            (Some(It::List), It::List) | (Some(It::Group), It::List | It::Group) => continue,
            (Some(It::List | It::Cv), It::Group) => {
                out.pop();
                out.push((It::Group, t.start, t.end));
                continue;
            }
            (Some(It::List), It::Follow(_)) => {
                out.pop();
            }
            _ => {}
        }
        out.push((it, t.start, t.end));
    }
    while matches!(last(&out), Some(It::List | It::Cv | It::Dash | It::Group)) {
        out.pop();
    }
    out
}

fn last(out: &[(It, usize, usize)]) -> Option<It> {
    out.last().map(|x| x.0)
}

/// Byte ranges of the passages of a tail as written, in order: one per list item of each group
/// ("1,1.14; 3,16" → "1,1", "14", "3,16"; "1,8 und 21,6" → "1,8", "21,6"), the same passages
/// as the plain reading. `None` for a dotted chain with several readings, where the numbers of a
/// passage depend on the reading the checker chooses.
pub fn passage_spans(toks: &[TokAt]) -> Option<Vec<(usize, usize)>> {
    if readings(toks).len() != 1 {
        return None;
    }
    let mut out = Vec::new();
    let mut cur: Option<(usize, usize)> = None;
    for (it, start, end) in items_at(toks) {
        if matches!(it, It::List | It::Group) {
            out.extend(cur.take());
        } else {
            cur = Some((cur.map_or(start, |c| c.0), end));
        }
    }
    out.extend(cur);
    Some(out)
}

fn last_group_has_no_cv(out: &[It]) -> bool {
    let start = out.iter().rposition(|i| *i == It::Group).map(|p| p + 1).unwrap_or(0);
    !out[start..].contains(&It::Cv)
}

fn render_items(items: &[It]) -> String {
    let mut s = String::new();
    for it in items {
        match it {
            It::N(n) => s.push_str(&n.to_string()),
            It::Cv => s.push(':'),
            It::List => s.push(','),
            It::Dash => s.push('-'),
            It::Follow(false) => s.push('f'),
            It::Follow(true) => s.push_str("ff"),
            It::Group => s.push(';'),
        }
    }
    s
}

/// Readings of a tail: one, or two for a dotted chain (pairs first when the count is even).
pub fn readings(toks: &[TokAt]) -> Vec<Reading> {
    let items = items(toks);
    // Find the first chain: N Cv N Cv N … (three or more numbers joined by the chapter/verse mark).
    let mut i = 0;
    while i < items.len() {
        if let It::N(_) = items[i] {
            let mut j = i;
            let mut count = 1;
            while j + 2 < items.len() && items[j + 1] == It::Cv && matches!(items[j + 2], It::N(_)) {
                j += 2;
                count += 1;
            }
            let ends_clean = !matches!(items.get(j + 1), Some(It::Dash));
            let starts_clean = i == 0 || !matches!(items[i - 1], It::Dash);
            if count >= 3 && ends_clean && starts_clean {
                let mut list = items.clone();
                let mut pairs = items.clone();
                let mut cv_index = 0;
                for k in (i + 1..j).step_by(2) {
                    cv_index += 1;
                    if cv_index >= 2 {
                        list[k] = It::List;
                    }
                    if cv_index % 2 == 0 {
                        pairs[k] = It::Group;
                    }
                }
                if count % 2 == 0 {
                    // Even: chapter/verse pairs first ("6. 14. 18. 35" = 6:14; 18:35).
                    return vec![
                        Reading { text: render_items(&pairs), chain: true, note: true },
                        Reading { text: render_items(&list), chain: true, note: true },
                    ];
                }
                // Odd: a verse list first ("Rom. 1. 24. 26"); else pairs whose last number is a
                // chapter ("Joh. 1. 20. 3. 28. 5") or pairs with the verse after a comma
                // ("2 Cor. 1. 23. 11, 31" = 1:23; 11:31).
                if items.get(j + 1) == Some(&It::List) && matches!(items.get(j + 2), Some(It::N(_))) {
                    pairs[j + 1] = It::Cv;
                }
                return vec![
                    Reading { text: render_items(&list), chain: true, note: false },
                    Reading { text: render_items(&pairs), chain: true, note: true },
                ];
            }
            i = j + 1;
        } else {
            i += 1;
        }
    }
    let plain = Reading { text: render_items(&items), chain: false, note: false };
    // "Deut. 7, et 28": two numbers joined by "and" may be two chapters.
    let nums: Vec<i64> = toks.iter().filter_map(|t| if let Tok::Num(n) = t.tok { Some(n) } else { None }).collect();
    let joined_by_and = toks.iter().any(|t| t.tok == Tok::And) && toks.iter().all(|t| matches!(t.tok, Tok::Num(_) | Tok::Sep(_) | Tok::And));
    if nums.len() == 2 && joined_by_and {
        let chapters = Reading { text: format!("{};{}", nums[0], nums[1]), chain: true, note: true };
        return vec![plain, chapters];
    }
    vec![plain]
}

// ---- versification -------------------------------------------------------------------------------

/// Vulgate/LXX psalm numbering (`data/psalms-vulgate.tsv`): rows (vg_first, vg_last, v_first, v_last, hebrew_first, shift).
static PSALM_TABLE: std::sync::LazyLock<Vec<[i64; 6]>> = std::sync::LazyLock::new(|| {
    include_str!("../../data/psalms-vulgate.tsv")
        .lines()
        .filter(|l| !l.starts_with('#') && !l.trim().is_empty())
        .filter_map(|l| {
            let v: Vec<i64> = l.split('\t').filter_map(|c| c.trim().parse().ok()).collect();
            (v.len() == 6).then(|| [v[0], v[1], v[2], v[3], v[4], v[5]])
        })
        .collect()
});

/// Hebrew psalm and verse of a Vulgate psalm and verse (verse 0 = whole psalm).
pub fn vulgate_to_hebrew(psalm: i64, verse: i64) -> (i64, i64) {
    for r in PSALM_TABLE.iter() {
        if (r[0]..=r[1]).contains(&psalm) {
            let v = verse.max(1);
            if (r[2]..=r[3]).contains(&v) {
                let h = r[4] + (psalm - r[0]);
                return (h, if verse == 0 { 0 } else { verse + r[5] });
            }
        }
    }
    (psalm, verse)
}

fn convert_psalms(p: &Passage) -> Passage {
    let (cf, vf) = vulgate_to_hebrew(p.chapter_from, p.verse_from.unwrap_or(0));
    let (ct, vt) = vulgate_to_hebrew(p.chapter_to, p.verse_to.unwrap_or(0));
    Passage {
        book: p.book,
        chapter_from: cf,
        verse_from: p.verse_from.map(|_| vf),
        chapter_to: ct,
        verse_to: p.verse_to.map(|_| vt),
    }
}

/// A versification: KJV counts or a reference edition's checked `verse_map`.
#[derive(Clone, Copy)]
enum Scheme<'a> {
    Kjv,
    Edition(&'a RefEdition),
}

impl Scheme<'_> {
    fn code(&self) -> &str {
        match self {
            Scheme::Kjv => "KJV",
            Scheme::Edition(r) => &r.code,
        }
    }

    fn max_verse(&self, book: i64, chapter: i64) -> Option<i64> {
        match self {
            Scheme::Kjv => kjv_verse_count(book, chapter),
            Scheme::Edition(r) => r.max_verse(book, chapter),
        }
    }

    fn valid(&self, p: &Passage) -> bool {
        let ok = |c: i64, v: Option<i64>| self.max_verse(p.book, c).is_some_and(|m| v.is_none_or(|v| v >= 1 && v <= m));
        ok(p.chapter_from, p.verse_from) && ok(p.chapter_to, p.verse_to) && (p.chapter_from..=p.chapter_to).all(|c| self.max_verse(p.book, c).is_some())
    }

    /// Canon range of a passage valid in this scheme.
    fn canon(&self, p: &Passage) -> [i64; 2] {
        let id = |c: i64, v: i64| p.book * 1_000_000 + c * 1000 + v;
        match (self, p.verse_from) {
            (Scheme::Edition(r), Some(vf)) => {
                let rows = |c: i64| r.chapters.get(&(p.book, c)).map(|(_, rows)| rows.as_slice()).unwrap_or(&[]);
                let from = rows(p.chapter_from).iter().filter(|(lv, _)| *lv == vf).map(|(_, c)| *c).min();
                let vt = p.verse_to.unwrap_or_else(|| self.max_verse(p.book, p.chapter_to).unwrap_or(vf));
                let to = rows(p.chapter_to).iter().filter(|(lv, _)| *lv == vt).map(|(_, c)| *c).max();
                match (from, to) {
                    (Some(f), Some(t)) if t >= f => [f, t],
                    _ => [id(p.chapter_from, vf), id(p.chapter_to, vt)],
                }
            }
            _ => [p.canon_from(), p.canon_to()],
        }
    }
}

/// Result of checking one reading against the versifications.
#[derive(Debug, Clone)]
struct Checked {
    ranges: Vec<[i64; 2]>,
    flags: Vec<Flag>,
    ok: bool,
}

pub struct Context<'a> {
    lang: DocLang,
    psalms: PsalmNumbering,
    pub ui: Lang,
    primary: Scheme<'a>,
    others: Vec<Scheme<'a>>,
}

impl<'a> Context<'a> {
    pub fn new(lang: DocLang, psalms: PsalmNumbering, refs: &'a [RefEdition], ui: Lang) -> Context<'a> {
        let primary = lang.scheme().and_then(|code| refs.iter().find(|r| r.code == code)).map(Scheme::Edition).unwrap_or(Scheme::Kjv);
        let mut others: Vec<Scheme<'a>> = Vec::new();
        if !matches!(primary, Scheme::Kjv) {
            others.push(Scheme::Kjv);
        }
        for r in refs {
            if !matches!(primary, Scheme::Edition(p) if p.code == r.code) {
                others.push(Scheme::Edition(r));
            }
        }
        Context { lang, psalms, ui, primary, others }
    }

    pub fn scheme_code(&self) -> &str {
        self.primary.code()
    }

    /// Canon ranges of passages written in the document's numbering (like [`Hit::local`]);
    /// `None` when one of them does not exist.
    pub fn resolve(&self, passages: &[Passage]) -> Option<Vec<[i64; 2]>> {
        let c = self.check(passages);
        (c.ok && !c.ranges.is_empty()).then_some(c.ranges)
    }

    fn label(&self, p: &Passage) -> String {
        p.label(self.ui)
    }

    fn check(&self, passages: &[Passage]) -> Checked {
        let mut out = Checked { ranges: Vec::new(), flags: Vec::new(), ok: true };
        for p in passages {
            if self.primary.valid(p) {
                out.ranges.push(self.primary.canon(p));
                continue;
            }
            if let Some(s) = self.others.iter().find(|s| s.valid(p)) {
                let r = s.canon(p);
                out.ranges.push(r);
                out.flags.push(Flag::Versification { scheme: s.code().to_string(), equivalent: refs::from_canon_range(r[0], r[1]).label(self.ui) });
                continue;
            }
            out.ok = false;
            let all = std::iter::once(&self.primary).chain(self.others.iter());
            let chapter_missing = (p.chapter_from..=p.chapter_to).any(|c| all.clone().all(|s| s.max_verse(p.book, c).is_none()));
            let reference = self.label(p);
            if chapter_missing {
                let chapters = refs::book(p.book).map(|b| b.chapters).unwrap_or(0);
                out.flags.push(Flag::NoChapter { reference, chapters });
            } else {
                let bad = if self.primary.max_verse(p.book, p.chapter_from).is_some_and(|m| p.verse_from.is_some_and(|v| v > m)) {
                    p.chapter_from
                } else {
                    p.chapter_to
                };
                let verses = self.primary.max_verse(p.book, bad).or_else(|| kjv_verse_count(p.book, bad)).unwrap_or(0);
                out.flags.push(Flag::NoVerse { reference, verses });
            }
        }
        out
    }

    /// Passages of a reading for a book, in the document's numbering (Vulgate psalms converted).
    fn passages(&self, book: i64, reading: &Reading) -> Option<Vec<Passage>> {
        let ps = refs::parse_chapter_verse(book, &reading.text).ok()?;
        if book == 19 && self.psalms == PsalmNumbering::Vulgate {
            return Some(ps.iter().map(convert_psalms).collect());
        }
        Some(ps)
    }

    /// Interprets a candidate; `None` when it is no reference after all (risky form without a
    /// valid chapter and verse, numbers that do not parse).
    pub fn interpret(&self, line: &Line, cand: &Candidate) -> Option<Hit> {
        let readings = readings(&cand.toks);
        let has_verse = readings.iter().any(|r| r.text.contains(':'));
        let found = line.text.get(cand.start..cand.end)?.replace(super::extract::LINE_BREAK, " ");
        let mut flags: Vec<Flag> = Vec::new();
        let (book, local, checked, chosen_reading) = if cand.books.first() == Some(&0) {
            // Deuterocanonical: recognised, never checked; needs chapter and verse.
            if !has_verse {
                return None;
            }
            flags.push(Flag::Deutero);
            (0, Vec::new(), Checked { ranges: Vec::new(), flags: Vec::new(), ok: true }, None)
        } else {
            // Every (book, reading) combination; the first valid one in preference order wins.
            let mut options: Vec<(i64, usize, Vec<Passage>, Checked)> = Vec::new();
            for &b in cand.books.iter().filter(|b| **b > 0) {
                for (ri, r) in readings.iter().enumerate() {
                    if let Some(ps) = self.passages(b, r) {
                        let c = self.check(&ps);
                        options.push((b, ri, ps, c));
                    }
                }
            }
            let single_chapter = |b: i64| refs::book(b).is_some_and(|x| x.chapters == 1);
            let best = options.iter().position(|o| o.3.ok).or(if options.is_empty() { None } else { Some(0) })?;
            let (b, ri, ps, c) = options[best].clone();
            if cand.needs_verse && (!c.ok || !(has_verse || single_chapter(b))) {
                return None;
            }
            // Other books the abbreviation can name (with the same numbers).
            let mut others: Vec<(String, bool)> = Vec::new();
            for o in options.iter().filter(|o| o.0 != b && o.1 == ri) {
                if !others.iter().any(|(l, _)| *l == join_labels(&o.2, self.ui)) {
                    others.push((join_labels(&o.2, self.ui), o.3.ok));
                }
            }
            if !others.is_empty() {
                let others_valid = c.ok && others.iter().any(|(_, ok)| *ok);
                flags.push(Flag::Ambiguous { chosen: join_labels(&ps, self.ui), others: others.into_iter().map(|(l, _)| l).collect(), others_valid });
            }
            if readings[ri].chain {
                let other = options.iter().find(|o| o.0 == b && o.1 != ri && o.3.ok).map(|o| join_labels(&o.2, self.ui)).filter(|_| c.ok);
                if other.is_some() || readings[ri].note {
                    flags.push(Flag::Chain { chosen: join_labels(&ps, self.ui), other });
                }
            }
            (b, ps, c, Some(ri))
        };
        let _ = chosen_reading;
        // Psalm numbering notes.
        if book == 19 {
            let written: Vec<Passage> = refs::parse_chapter_verse(19, &readings[chosen_reading.unwrap_or(0)].text).unwrap_or_default();
            if self.psalms == PsalmNumbering::Vulgate {
                if written != local {
                    flags.push(Flag::Psalm { written: join_labels(&written, self.ui), hebrew: join_labels(&local, self.ui), converted: true });
                }
            } else if self.lang == DocLang::La {
                let alt: Vec<Passage> = written.iter().map(convert_psalms).collect();
                if alt != written {
                    flags.push(Flag::Psalm { written: join_labels(&written, self.ui), hebrew: join_labels(&alt, self.ui), converted: false });
                }
            }
        }
        flags.extend(checked.flags.iter().cloned());
        let label = if book == 0 { found.clone() } else { checked.ranges.iter().map(|r| refs::from_canon_range(r[0], r[1]).label(self.ui)).collect::<Vec<_>>().join("; ") };
        let (context, at, len) = excerpt(&line.text, cand.start, cand.end);
        let context = context.replace(super::extract::LINE_BREAK, " ");
        Some(Hit {
            part: line.part,
            page: line.page,
            line: line.line,
            found: found.clone(),
            context,
            at,
            len,
            book,
            ranges: checked.ranges.clone(),
            label,
            corrected: found,
            flags: flags.into_iter().map(|f| FlagOut::new(f, self.ui)).collect(),
            local,
            style: style_of(line, cand),
        })
    }
}

fn join_labels(ps: &[Passage], lang: Lang) -> String {
    ps.iter().map(|p| p.label(lang)).collect::<Vec<_>>().join("; ")
}

/// Line excerpt around a byte range: (text, char offset, char length).
fn excerpt(text: &str, start: usize, end: usize) -> (String, u32, u32) {
    let before: Vec<char> = text[..start].chars().collect();
    let inner = text[start..end].chars().count();
    let after: Vec<char> = text[end..].chars().collect();
    let b0 = before.len().saturating_sub(CONTEXT_CHARS);
    let a1 = after.len().min(CONTEXT_CHARS);
    let mut s = String::new();
    let mut at = before.len() - b0;
    if b0 > 0 {
        s.push('…');
        at += 1;
    }
    s.extend(&before[b0..]);
    s.push_str(&text[start..end]);
    s.extend(&after[..a1]);
    if a1 < after.len() {
        s.push('…');
    }
    (s, at as u32, inner as u32)
}

/// Style of a candidate as written.
fn style_of(line: &Line, cand: &Candidate) -> Style {
    let toks = &cand.toks;
    let text = &line.text;
    let mut style = Style { book_form: cand.book_form.clone(), gap: cand.gap.clone(), ..Style::default() };
    // cv: the text between the chapter and the next number, when only separators/markers lie between.
    let nums: Vec<usize> = toks.iter().enumerate().filter(|(_, t)| matches!(t.tok, Tok::Num(_))).map(|(i, _)| i).collect();
    if nums.len() >= 2 {
        let between = &toks[nums[0] + 1..nums[1]];
        if !between.is_empty() && between.iter().all(|t| matches!(t.tok, Tok::Sep(c) if c != ';') || t.tok == Tok::Verse) {
            style.cv = text.get(toks[nums[0]].end..toks[nums[1]].start).map(str::to_string);
        }
    }
    if nums.len() >= 3 {
        let between = &toks[nums[1] + 1..nums[2]];
        if !between.is_empty() && between.iter().all(|t| matches!(t.tok, Tok::Sep(c) if c != ';') || t.tok == Tok::And) {
            let s = text.get(toks[nums[1]].end..toks[nums[2]].start).map(str::to_string);
            if s != style.cv {
                style.list = s;
            }
        }
    }
    style.dash = toks.iter().find(|t| t.tok == Tok::Dash).and_then(|t| text.get(t.start..t.end)).and_then(|s| s.chars().next());
    style
}

// ---- consistency and corrected forms -----------------------------------------------------------

fn normalize_space(s: &str) -> String {
    s.chars().map(|c| if super::scan::is_space(c) { ' ' } else { c }).collect()
}

fn prevailing<T: Clone + Eq + std::hash::Hash>(values: impl Iterator<Item = T>) -> Option<(T, usize)> {
    let mut counts: HashMap<T, (usize, usize)> = HashMap::new();
    for (i, v) in values.enumerate() {
        let e = counts.entry(v).or_insert((0, i));
        e.0 += 1;
    }
    counts.into_iter().max_by_key(|(_, (n, first))| (*n, std::cmp::Reverse(*first))).map(|(v, (n, _))| (v, n))
}

fn default_cv(lang: DocLang) -> &'static str {
    if lang == DocLang::En {
        ":"
    } else {
        ","
    }
}

/// Renders passages of one book in a style.
pub fn render(ps: &[Passage], style: &Style, cv: &str, list: &str, dash: char) -> String {
    let single = ps.first().and_then(|p| refs::book(p.book)).is_some_and(|b| b.chapters == 1);
    let mut s = format!("{}{}", style.book_form, style.gap);
    let verse_part = |p: &Passage, s: &mut String| {
        let vf = p.verse_from.unwrap_or(1);
        s.push_str(&vf.to_string());
        match p.verse_to {
            Some(vt) if p.chapter_to == p.chapter_from && vt != vf => s.push_str(&format!("{dash}{vt}")),
            Some(_) if p.chapter_to == p.chapter_from => {}
            Some(vt) => s.push_str(&format!("{dash}{}{cv}{vt}", p.chapter_to)),
            None if p.chapter_to == p.chapter_from => s.push_str("ff"),
            None => s.push_str(&format!("{dash}{}", p.chapter_to)),
        }
    };
    let mut prev: Option<&Passage> = None;
    for p in ps {
        if let Some(q) = prev {
            if p.verse_from.is_some() && q.verse_from.is_some() && q.chapter_to == p.chapter_from {
                s.push_str(list);
                verse_part(p, &mut s);
                prev = Some(p);
                continue;
            }
            s.push_str("; ");
        }
        if p.verse_from.is_none() {
            if !single {
                s.push_str(&p.chapter_from.to_string());
                if p.chapter_to != p.chapter_from {
                    s.push_str(&format!("{dash}{}", p.chapter_to));
                }
            }
        } else {
            if !single {
                s.push_str(&format!("{}{cv}", p.chapter_from));
            }
            verse_part(p, &mut s);
        }
        prev = Some(p);
    }
    s.trim_end().to_string()
}

fn list_for(cv: &str) -> String {
    if cv.trim() == "," {
        ".".to_string()
    } else {
        ", ".to_string()
    }
}

/// Corrected forms in each reference's own style (Latin documents: their format is the source's).
pub fn plain_corrections(hits: &mut [Hit], ctx: &Context<'_>) {
    for h in hits.iter_mut().filter(|h| h.book > 0 && !h.local.is_empty()) {
        let cv = h.style.cv.clone().unwrap_or_else(|| default_cv(ctx.lang).to_string());
        let list = h.style.list.clone().unwrap_or_else(|| list_for(&cv));
        h.corrected = render(&h.local, &h.style, &cv, &list, h.style.dash.unwrap_or('–'));
    }
}

/// Flags formats that differ from the document's prevailing one and writes every corrected form in
/// that format (book form per book; gap, separators and dash for the whole document).
/// A reference right after an opening quotation mark quotes a source ("Im Druck „Apoc. 5. 5“"):
/// it keeps its form and does not count for the document's style.
fn quoted(h: &Hit) -> bool {
    h.at > 0 && h.context.chars().nth(h.at as usize - 1).is_some_and(|c| matches!(c, '„' | '“' | '"' | '«' | '»' | '‚' | '‘' | '\'' | '‹' | '›'))
}

pub fn consistency(hits: &mut [Hit], ctx: &Context<'_>) {
    let norm = |s: &str| normalize_space(s);
    let own = || hits.iter().filter(|h| !quoted(h));
    let gap = prevailing(own().map(|h| norm(&h.style.gap))).map(|(v, _)| v);
    let cv = prevailing(own().filter_map(|h| h.style.cv.as_deref().map(norm))).map(|(v, _)| v);
    let list = prevailing(own().filter_map(|h| h.style.list.as_deref().map(norm))).map(|(v, _)| v);
    let dash = prevailing(own().filter_map(|h| h.style.dash)).map(|(v, _)| v);
    let mut forms: HashMap<i64, Vec<String>> = HashMap::new();
    for h in own() {
        forms.entry(h.book).or_default().push(h.style.book_form.clone());
    }
    let book_forms: HashMap<i64, String> = forms.into_iter().filter_map(|(b, f)| prevailing(f.into_iter()).map(|(v, _)| (b, v))).collect();
    for h in hits.iter_mut().filter(|h| h.book > 0 && !h.local.is_empty() && !quoted(h)) {
        let mut target = h.style.clone();
        if let Some(f) = book_forms.get(&h.book) {
            target.book_form = f.clone();
        }
        if let Some(g) = &gap {
            target.gap = g.clone();
        }
        let cv_t = cv.clone().unwrap_or_else(|| default_cv(ctx.lang).to_string());
        let list_t = list.clone().unwrap_or_else(|| list_for(&cv_t));
        let dash_t = dash.unwrap_or('–');
        h.corrected = render(&h.local, &target, &cv_t, &list_t, dash_t);
        let differs = norm(&h.style.book_form) != norm(&target.book_form)
            || norm(&h.style.gap) != norm(&target.gap)
            || h.style.cv.as_deref().is_some_and(|c| norm(c) != cv_t)
            || h.style.list.as_deref().is_some_and(|l| norm(l) != list_t)
            || h.style.dash.is_some_and(|d| d != dash_t);
        if differs && norm(&h.found) != norm(&h.corrected) {
            h.flags.push(FlagOut::new(Flag::Format { prevailing: h.corrected.clone() }, ctx.ui));
        }
    }
}
