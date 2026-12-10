//! Instant Details (V040, Accordance top 12 #9): one small, bounded summary of the word under the
//! mouse or the clicked word — lemma, Strong number, the form and its parsing in plain words, glosses,
//! a short excerpt of the main full lexicon (Abbott-Smith for Greek, BDB for Hebrew; open data package),
//! the number of occurrences and, for Old Testament words, the Septuagint at the same verse.
//!
//! The Septuagint is not lemmatised, so the data links an Old Testament word to the LXX only through its
//! verse (`verse_map` of the LXX package): the command returns that one verse (free text, at most
//! [`MAX_LXX_CHARS`]), never a word-level equivalent it cannot back with data.
//!
//! Bounds: one Strong number, one source word, one verse; the lexicon excerpt is plain text of at most
//! [`EXCERPT_CHARS`] characters. Nothing of the protected texts (works, RNT 1630) is read.

use std::collections::BTreeSet;

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use tauri::State;

use crate::commands::bible::version_id;
use crate::commands::lexica;
use crate::commands::reader::words_and_strongs;
use crate::commands::wordstudy::lexicon_entry_in;
use crate::commands::wordstudy::text::{LText, Lang};
use crate::commands::wordstudy::variants::occurrence_counts;
use crate::content::{open, ContentError, ContentStore, Db, Result};
use crate::AppState;

/// Characters of the lexicon excerpt.
pub const EXCERPT_CHARS: usize = 320;
/// Bytes of an entry's HTML read for the excerpt (LSJ articles run to hundreds of kilobytes).
const EXCERPT_HTML_BYTES: usize = 24_000;
/// Characters of the Septuagint verse text.
pub const MAX_LXX_CHARS: usize = 900;
/// Strong's definition: characters shown.
const DEF_CHARS: usize = 240;
const LXX_CODE: &str = "M_LXXG";

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LexExcerpt {
    pub dataset: String,
    pub title: String,
    pub license: String,
    pub headword: String,
    /// Plain text, at most [`EXCERPT_CHARS`] characters.
    pub text: String,
    /// The entry goes on (open the word study for the whole article).
    pub more: bool,
}

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LxxVerse {
    /// Chapter and verse in the Septuagint's own numbering.
    pub chapter: i64,
    pub verse: i64,
    pub text: String,
}

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct InstantWord {
    pub testament: String,
    pub number: i64,
    pub lemma: Option<String>,
    pub translit: Option<String>,
    pub pronunciation: Option<String>,
    /// Lexicon gloss in the interface language (fallback flagged).
    pub gloss: Option<LText>,
    /// Strong's definition in the interface language, shortened.
    pub def: Option<LText>,
    /// The hovered word itself (when the edition links it to a source word).
    pub surface: Option<String>,
    pub morph: Option<String>,
    /// Parsing in plain words in the interface language.
    pub morph_label: Option<LText>,
    /// Gloss of this occurrence.
    pub word_gloss: Option<LText>,
    /// Occurrences of the lemma in its testament (tagged source text); `None` without the study index.
    pub occurrences: Option<i64>,
    pub lexicon: Option<LexExcerpt>,
    /// Old Testament only: the Septuagint at the same verse.
    pub lxx: Option<LxxVerse>,
}

fn check_testament(t: &str) -> Result<()> {
    if t == "OT" || t == "NT" {
        Ok(())
    } else {
        Err(ContentError::Other(format!("unknown testament {t}")))
    }
}

/// Cuts `s` to at most `max` characters at a word boundary, with an ellipsis; `true` if cut.
pub fn shorten(s: &str, max: usize) -> (String, bool) {
    if s.chars().count() <= max {
        return (s.to_string(), false);
    }
    let cut: String = s.chars().take(max).collect();
    let at = cut.rfind(char::is_whitespace).filter(|&i| i > max / 2).unwrap_or(cut.len());
    (format!("{}…", cut[..at].trim_end_matches([',', ';', ':', ' '])), true)
}

fn entity(name: &str) -> Option<char> {
    match name {
        "amp" => Some('&'),
        "lt" => Some('<'),
        "gt" => Some('>'),
        "quot" => Some('"'),
        "apos" => Some('\''),
        "nbsp" => Some(' '),
        _ => {
            let n = name.strip_prefix('#')?;
            let code = match n.strip_prefix(['x', 'X']) {
                Some(h) => u32::from_str_radix(h, 16).ok()?,
                None => n.parse().ok()?,
            };
            char::from_u32(code)
        }
    }
}

/// Plain text of an HTML fragment: tags dropped (block ends become spaces), entities decoded,
/// whitespace collapsed. One pass, linear in the input.
pub fn plain_text(html: &str) -> String {
    let mut out = String::with_capacity(html.len().min(4096));
    let mut rest = html;
    while let Some(c) = rest.chars().next() {
        match c {
            '<' => {
                let end = rest.find('>').map_or(rest.len(), |e| e + 1);
                out.push(' ');
                rest = &rest[end..];
            }
            '&' => {
                let semi = rest[1..].char_indices().take(10).find(|(_, ch)| *ch == ';').map(|(i, _)| i + 1);
                match semi.and_then(|i| entity(&rest[1..i]).map(|ch| (ch, i))) {
                    Some((ch, i)) => {
                        out.push(ch);
                        rest = &rest[i + 1..];
                    }
                    None => {
                        out.push('&');
                        rest = &rest[1..];
                    }
                }
            }
            _ => {
                out.push(c);
                rest = &rest[c.len_utf8()..];
            }
        }
    }
    let mut collapsed = String::with_capacity(out.len());
    for w in out.split_whitespace() {
        // No space before punctuation that followed a tag.
        if !collapsed.is_empty() && !w.starts_with([',', '.', ';', ':', ')', '·']) {
            collapsed.push(' ');
        }
        collapsed.push_str(w);
    }
    collapsed
}

/// Start of `html` of at most `max` bytes, on a character boundary.
fn head(html: &str, max: usize) -> &str {
    if html.len() <= max {
        return html;
    }
    let mut end = max;
    while !html.is_char_boundary(end) {
        end -= 1;
    }
    &html[..end]
}

/// Datasets for the excerpt, best first.
fn excerpt_datasets(testament: &str) -> &'static [&'static str] {
    if testament == "OT" {
        &["bdb", "bdb-oshb"]
    } else {
        &["abbott-smith", "lsj"]
    }
}

/// First entry of the main full lexicon for the number, as a short plain-text excerpt.
pub fn lexicon_excerpt_on(c: &Connection, testament: &str, number: i64) -> Result<Option<LexExcerpt>> {
    for dataset in excerpt_datasets(testament) {
        let row: Option<(String, String)> = c
            .prepare_cached(&format!(
                "SELECT e.headword, e.html FROM {0}.lex_strong s JOIN {0}.lex_entry e ON e.id = s.entry_id
                  WHERE s.testament = ?1 AND s.number = ?2 AND s.dataset = ?3 ORDER BY e.id LIMIT 1",
                open::SCHEMA
            ))?
            .query_row(params![testament, number, dataset], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()?;
        let Some((headword, html)) = row else { continue };
        let part = if *dataset == "bdb" { lexica::bdb_part(&html, number).unwrap_or(&html) } else { &html };
        let source = head(part, EXCERPT_HTML_BYTES);
        let mut text = plain_text(source);
        // BDB marks the Strong number first ("[Str 430 ]"): the panel shows it already.
        if text.starts_with("[Str") {
            if let Some(end) = text.find(']') {
                text = text[end + 1..].trim_start().to_string();
            }
        }
        // The entry repeats its headword first: drop it, the panel shows the lemma already.
        if let Some(rest) = text.strip_prefix(headword.trim()) {
            text = rest.trim_start_matches([' ', ',', '.', ':']).to_string();
        }
        if text.is_empty() {
            continue;
        }
        let (text, cut) = shorten(&text, EXCERPT_CHARS);
        let (title, license, _) = lexica::licence(dataset);
        return Ok(Some(LexExcerpt { dataset: dataset.to_string(), title, license, headword, text, more: cut || source.len() < part.len() }));
    }
    Ok(None)
}

/// The Septuagint at a Hebrew-canon verse (its own numbering via the package's `verse_map`).
pub fn lxx_verse_on(c: &Connection, canon_id: i64) -> Result<Option<LxxVerse>> {
    let vid = version_id(c, LXX_CODE)?;
    let has_map: bool = c.query_row("SELECT count(*) > 0 FROM sqlite_master WHERE type = 'table' AND name = 'verse_map'", [], |r| r.get(0))?;
    let sql = if has_map {
        "SELECT v.local_chapter, v.local_verse, v.text FROM verse_map m
           JOIN verse v ON v.version_id = m.version_id AND v.local_book = m.local_book
                       AND v.local_chapter = m.local_chapter AND v.local_verse = m.local_verse
          WHERE m.version_id = ?1 AND m.canon_id = ?2 ORDER BY v.local_chapter, v.local_verse LIMIT 3"
    } else {
        "SELECT local_chapter, local_verse, text FROM verse WHERE version_id = ?1 AND canon_id = ?2 ORDER BY local_verse LIMIT 3"
    };
    let mut stmt = c.prepare_cached(sql)?;
    let rows: Vec<(i64, i64, String)> =
        stmt.query_map(params![vid, canon_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<std::result::Result<_, _>>()?;
    let Some(first) = rows.first() else { return Ok(None) };
    let joined = rows.iter().map(|r| r.2.trim()).filter(|t| !t.is_empty()).collect::<Vec<_>>().join(" ");
    if joined.is_empty() {
        return Ok(None);
    }
    Ok(Some(LxxVerse { chapter: first.0, verse: first.1, text: shorten(&joined, MAX_LXX_CHARS).0 }))
}

pub fn instant_word_in(
    store: &ContentStore,
    testament: &str,
    number: i64,
    src_word_id: Option<i64>,
    canon_id: Option<i64>,
    lang: Lang,
) -> Result<Option<InstantWord>> {
    check_testament(testament)?;
    let Some(entry) = lexicon_entry_in(store, testament, number, lang)? else { return Ok(None) };
    let def = entry.def.map(|d| LText { text: shorten(&d.text, DEF_CHARS).0, ..d });
    let mut out = InstantWord {
        testament: testament.to_string(),
        number,
        lemma: entry.lemma,
        translit: entry.translit,
        pronunciation: entry.pronunciation,
        gloss: entry.gloss,
        def,
        surface: None,
        morph: None,
        morph_label: None,
        word_gloss: None,
        occurrences: None,
        lexicon: None,
        lxx: None,
    };
    if let Some(id) = src_word_id {
        let (words, _) = words_and_strongs(store, &BTreeSet::from([id]), &[], lang)?;
        // Only the word of this lemma (an edition token may stand for a word of another number).
        if let Some(w) = words.into_iter().find(|w| w.strong == Some(number) && w.testament == testament) {
            out.surface = Some(clean_surface(&w.surface));
            out.morph = w.morph;
            out.morph_label = w.morph_label;
            out.word_gloss = w.gloss;
        }
    }
    out.occurrences = occurrence_counts(store, testament, &[number])?.get(&number).copied();
    if store.open_data() {
        out.lexicon = store.with(Db::Bible, |c| lexicon_excerpt_on(c, testament, number))?;
    }
    if let Some(canon) = canon_id.filter(|_| testament == "OT" && store.has(Db::LxxGrc)) {
        // Hebrew canon only (no deuterocanonical additions); a package without the LXX edition
        // simply has no verse.
        if (1_000_000..40_000_000).contains(&canon) {
            out.lxx = store.with(Db::LxxGrc, |c| lxx_verse_on(c, canon)).ok().flatten();
        }
    }
    Ok(Some(out))
}

/// Original-language form without punctuation and morpheme separators (like `cleanSurface` in
/// `src/panels/reader/words.ts`).
pub fn clean_surface(s: &str) -> String {
    const EDGE: &[char] = &[' ', '.', ',', ';', ':', '·', '\u{37e}', '\'', '’', '"', '“', '”', '(', ')', '[', ']', '⸂', '⸃'];
    s.replace('/', "").trim_matches(EDGE).to_string()
}

#[tauri::command]
pub async fn instant_word(
    state: State<'_, AppState>,
    testament: String,
    number: i64,
    src_word_id: Option<i64>,
    canon_id: Option<i64>,
    lang: Option<Lang>,
) -> Result<Option<InstantWord>> {
    let store = state.store()?;
    tauri::async_runtime::spawn_blocking(move || instant_word_in(&store, &testament, number, src_word_id, canon_id, lang.unwrap_or(Lang::En)))
        .await
        .map_err(|e| ContentError::Other(e.to_string()))?
}

#[cfg(test)]
mod unit_tests {
    use super::*;

    #[test]
    fn plain_text_drops_tags_and_decodes_entities() {
        let html = "<div><b>ἀγάπη</b>, -ης, ἡ, <i>love</i>:&nbsp;Mt 24:12 &amp; <a href=\"x\">Jn 13:35</a>&#46;</div><br/>x &bogus; &#x3b1;";
        assert_eq!(plain_text(html), "ἀγάπη, -ης, ἡ, love: Mt 24:12 & Jn 13:35. x &bogus; α");
        assert_eq!(plain_text("a<unclosed"), "a");
        assert_eq!(plain_text(""), "");
    }

    #[test]
    fn shorten_cuts_at_a_word_boundary() {
        assert_eq!(shorten("short", 10), ("short".to_string(), false));
        let (s, cut) = shorten("one two three four five", 12);
        assert!(cut);
        assert_eq!(s, "one two…");
        // No whitespace in the second half: hard cut, still on a char boundary.
        let (s, cut) = shorten("αααααααααααααααα", 5);
        assert!(cut);
        assert_eq!(s, "ααααα…");
    }

    #[test]
    fn head_stays_on_char_boundaries() {
        let s = "αβγ";
        assert_eq!(head(s, 3), "α");
        assert_eq!(head(s, 100), s);
    }

    #[test]
    fn clean_surface_like_the_reader() {
        assert_eq!(clean_surface("λόγος,"), "λόγος");
        assert_eq!(clean_surface("וְ/הָ/אָרֶץ"), "וְהָאָרֶץ");
    }
}

#[cfg(all(test, has_material))]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use unicode_normalization::UnicodeNormalization;

    fn nfc(s: Option<&str>) -> String {
        s.unwrap_or_default().nfc().collect()
    }

    fn store() -> Option<ContentStore> {
        let dir = crate::content::locate_content_dir(None)
            .or_else(|| Some(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../content")))
            .filter(|d| d.join("bible.szdb").exists())?;
        Some(ContentStore::open(&dir).expect("open package"))
    }

    #[test]
    fn logos_in_john_1_1() {
        let Some(s) = store() else { return };
        let w = instant_word_in(&s, "NT", 3056, None, Some(43_001_001), Lang::De).unwrap().expect("G3056");
        assert_eq!(nfc(w.lemma.as_deref()), "λόγος");
        assert!(w.gloss.is_some());
        assert!(w.occurrences.unwrap_or(0) > 300, "λόγος occurs 330× in the NT: {:?}", w.occurrences);
        // NT word: no Septuagint verse.
        assert!(w.lxx.is_none());
        if s.open_data() {
            let lex = w.lexicon.expect("Abbott-Smith has λόγος");
            assert_eq!(lex.dataset, "abbott-smith");
            assert!(lex.text.chars().count() <= EXCERPT_CHARS + 1);
            assert!(!lex.text.contains("</"), "{}", lex.text);
        }
    }

    #[test]
    fn source_word_gives_form_and_parsing() {
        let Some(s) = store() else { return };
        // First word of John 1:1 with Strong G3056 (λόγος).
        let id: Option<i64> = s
            .with(Db::Bible, |c| {
                Ok(c.query_row(
                    "SELECT id FROM src_word WHERE canon_id = 43001001 AND testament = 'NT' AND strong = 3056 ORDER BY ordinal LIMIT 1",
                    [],
                    |r| r.get(0),
                )
                .optional()?)
            })
            .unwrap();
        let Some(id) = id else { return };
        let w = instant_word_in(&s, "NT", 3056, Some(id), Some(43_001_001), Lang::En).unwrap().unwrap();
        assert_eq!(nfc(w.surface.as_deref()), "λόγος");
        assert!(w.morph_label.as_ref().is_some_and(|m| m.text.to_lowercase().contains("noun")), "{:?}", w.morph_label);
        // A source word of another lemma is not mixed in.
        let other = instant_word_in(&s, "NT", 2316, Some(id), None, Lang::En).unwrap().unwrap();
        assert!(other.surface.is_none());
    }

    #[test]
    fn hebrew_word_with_bdb_and_septuagint() {
        let Some(s) = store() else { return };
        // H430 אֱלֹהִים in Gen 1:1.
        let w = instant_word_in(&s, "OT", 430, None, Some(1_001_001), Lang::En).unwrap().expect("H430");
        assert!(w.occurrences.unwrap_or(0) > 2000);
        if s.has(Db::LxxGrc) {
            let lxx = w.lxx.expect("LXX Gen 1:1");
            assert_eq!((lxx.chapter, lxx.verse), (1, 1));
            assert!(lxx.text.to_lowercase().contains("θεὸς"), "{}", lxx.text);
            assert!(lxx.text.chars().count() <= MAX_LXX_CHARS + 1);
        }
        if s.open_data() {
            let lex = w.lexicon.expect("BDB has אֱלֹהִים");
            assert!(lex.dataset.starts_with("bdb"));
            assert!(!lex.text.starts_with("[Str"), "{}", lex.text);
        }
        assert!(instant_word_in(&s, "XX", 1, None, None, Lang::En).is_err());
        assert!(instant_word_in(&s, "NT", 999_999, None, None, Lang::En).unwrap().is_none());
    }
}
