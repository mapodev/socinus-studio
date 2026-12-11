//! Studio anchors ⇄ canonical anchors (§11.1, plan D7): Studio counts words of a verse and
//! characters of a block, the file counts UTF-16 code units; work blocks are named by section slug
//! and ordinal instead of Studio's package-internal block id. Protected anchors carry the text check
//! `tc` of the whole unit (§11.2), never any text.

use std::collections::HashMap;

use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};

use super::catalogue::Catalogue;
use super::protect::{char_to_utf16, text_check, utf16_to_char};
use crate::user::Anchor;

/// A verse of an edition as this device has it: its text and token spans (UTF-16 offsets).
#[derive(Debug, Clone, PartialEq)]
pub struct VerseText {
    pub text: String,
    pub spans: Vec<(i64, i64)>,
}

/// A work block as this device has it.
#[derive(Debug, Clone, PartialEq)]
pub struct BlockText {
    pub block_id: i64,
    pub work: String,
    pub lang: String,
    pub sec: String,
    pub ord: i64,
    pub text: String,
}

/// The content the conversion needs (the content packages, or a fake in tests).
pub trait Content {
    fn verse(&self, ed: &str, canon: i64) -> Option<VerseText>;
    fn block_by_id(&self, block_id: i64) -> Option<BlockText>;
    fn block_at(&self, work: &str, lang: &str, sec: &str, ord: i64) -> Option<BlockText>;
}

/// No content (tests of entities without anchors; a Studio without content packages).
pub struct NoContent;

impl Content for NoContent {
    fn verse(&self, _: &str, _: i64) -> Option<VerseText> {
        None
    }
    fn block_by_id(&self, _: i64) -> Option<BlockText> {
        None
    }
    fn block_at(&self, _: &str, _: &str, _: &str, _: i64) -> Option<BlockText> {
        None
    }
}

/// Why an anchor cannot be placed on this device (the record stays pending, §11.2).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Unplaced {
    /// The work, block or verse is not in this device's content.
    Missing,
    /// The text check differs: the sender anchored against another text.
    TextDiffers,
    /// Not an anchor Studio can hold (lexicon target, invalid values).
    Invalid,
}

/// Token spans of `verse.tokens_json` (`[gap, ±length, …]` rows, UTF-16 offsets).
pub fn token_spans(tokens_json: &str) -> Vec<(i64, i64)> {
    let rows: Vec<Vec<i64>> = serde_json::from_str(tokens_json).unwrap_or_default();
    let mut cursor = 0i64;
    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        if row.len() < 2 {
            return Vec::new();
        }
        let start = cursor + row[0].max(0);
        let end = start + row[1].abs();
        out.push((start, end));
        cursor = end;
    }
    out
}

fn protected_verse(ed: Option<&str>, cat: &Catalogue) -> bool {
    ed.is_none_or(|e| !cat.is_free(e))
}

/// The canonical form of a Studio anchor. `None` when a word or character range cannot be
/// expressed because the text is missing here (the anchor is then not emitted at all, so no
/// lossy whole-verse value replaces the range).
pub fn to_canonical(a: &Anchor, content: &dyn Content, cat: &Catalogue) -> Option<Value> {
    match a {
        Anchor::Bible { version, canon_from, canon_to, word_from, word_to } => {
            let mut o = json!({"k": "v", "ed": version, "from": canon_from, "to": canon_to});
            let needs_text = word_from.is_some() || (version.is_some() && protected_verse(version.as_deref(), cat));
            if !needs_text {
                return Some(o);
            }
            let ed = version.as_deref()?;
            let first = content.verse(ed, *canon_from);
            let last = if canon_to == canon_from { first.clone() } else { content.verse(ed, *canon_to) };
            if let (Some(wf), Some(wt)) = (word_from, word_to) {
                let (f, l) = (first.as_ref()?, last.as_ref()?);
                let start = f.spans.get(*wf as usize)?.0;
                let end = l.spans.get(*wt as usize)?.1;
                if canon_from == canon_to && start >= end {
                    return None;
                }
                o["r"] = json!([start, end]);
            }
            if protected_verse(version.as_deref(), cat) {
                // §11.2: whole verses only; a passage spanning a missing verse gets no check
                let mut units = Vec::new();
                let mut c = *canon_from;
                while c <= *canon_to && units.len() < 200 {
                    if let Some(v) = content.verse(ed, c) {
                        units.push(v.text);
                    }
                    c += 1;
                    if c % 1000 > 200 {
                        c = (c / 1000 + 1) * 1000 + 1;
                    }
                }
                if !units.is_empty() && c > *canon_to {
                    let refs: Vec<&str> = units.iter().map(String::as_str).collect();
                    o["tc"] = json!(text_check(&refs));
                } else if word_from.is_some() {
                    return None;
                }
            }
            Some(o)
        }
        Anchor::Work { block_id, char_start, char_end, .. } => {
            let b = content.block_by_id(*block_id)?;
            let len = b.text.chars().count() as i64;
            let mut o = json!({"k": "w", "work": b.work, "lang": b.lang, "sec": b.sec, "ord": b.ord, "tc": text_check(&[b.text.as_str()])});
            if !(*char_start == 0 && *char_end >= len) {
                let s = char_to_utf16(&b.text, *char_start as usize).ok()?;
                let e = char_to_utf16(&b.text, (*char_end).min(len) as usize).ok()?;
                if s < e {
                    o["r"] = json!([s, e]);
                }
            }
            Some(o)
        }
    }
}

/// First and last token overlapping `[start, end)`; `None` if every token is covered.
fn words(spans: &[(i64, i64)], start: i64, end: i64) -> Option<(i64, i64)> {
    let hit: Vec<i64> = spans.iter().enumerate().filter(|(_, (s, e))| *s < end && *e > start).map(|(i, _)| i as i64).collect();
    let (first, last) = (*hit.first()?, *hit.last()?);
    (first != 0 || last != spans.len() as i64 - 1).then_some((first, last))
}

/// The Studio anchor of a canonical anchor.
pub fn to_local(v: &Value, content: &dyn Content) -> Result<Anchor, Unplaced> {
    let int = |k: &str| v[k].as_i64().ok_or(Unplaced::Invalid);
    let range = v["r"].as_array().and_then(|r| Some((r.first()?.as_i64()?, r.get(1)?.as_i64()?)));
    match v["k"].as_str() {
        Some("v") => {
            let (from, to) = (int("from")?, int("to")?);
            let ed = v["ed"].as_str().map(str::to_string);
            let tc = v["tc"].as_str();
            let (mut wf, mut wt) = (None, None);
            if let (Some(e), Some(tc)) = (ed.as_deref(), tc) {
                let mut units = Vec::new();
                let mut c = from;
                while c <= to && units.len() < 200 {
                    if let Some(x) = content.verse(e, c) {
                        units.push(x.text);
                    }
                    c += 1;
                    if c % 1000 > 200 {
                        c = (c / 1000 + 1) * 1000 + 1;
                    }
                }
                if units.is_empty() {
                    return Err(Unplaced::Missing);
                }
                let refs: Vec<&str> = units.iter().map(String::as_str).collect();
                if text_check(&refs) != tc {
                    return Err(Unplaced::TextDiffers);
                }
            }
            if let (Some(e), Some((s, end))) = (ed.as_deref(), range) {
                let first = content.verse(e, from).ok_or(Unplaced::Missing)?;
                if from == to {
                    if let Some((a, b)) = words(&first.spans, s, end) {
                        (wf, wt) = (Some(a), Some(b));
                    }
                } else {
                    let last = content.verse(e, to).ok_or(Unplaced::Missing)?;
                    let a = words(&first.spans, s, i64::MAX).map_or(0, |x| x.0);
                    let b = words(&last.spans, 0, end).map_or(last.spans.len() as i64 - 1, |x| x.1);
                    if a != 0 || b != last.spans.len() as i64 - 1 {
                        (wf, wt) = (Some(a), Some(b.max(0)));
                    }
                }
            }
            let a = Anchor::Bible { version: ed, canon_from: from, canon_to: to, word_from: wf, word_to: wt };
            a.validate().map_err(|_| Unplaced::Invalid)?;
            Ok(a)
        }
        Some("w") => {
            let (work, lang, sec) = (v["work"].as_str(), v["lang"].as_str(), v["sec"].as_str());
            let (Some(work), Some(lang), Some(sec)) = (work, lang, sec) else { return Err(Unplaced::Invalid) };
            let b = content.block_at(work, lang, sec, int("ord")?).ok_or(Unplaced::Missing)?;
            if let Some(tc) = v["tc"].as_str() {
                if text_check(&[b.text.as_str()]) != tc {
                    return Err(Unplaced::TextDiffers);
                }
            }
            let len = b.text.chars().count() as i64;
            let (start, end) = match range {
                Some((s, e)) => (
                    utf16_to_char(&b.text, s as usize).map_err(|_| Unplaced::TextDiffers)? as i64,
                    utf16_to_char(&b.text, e as usize).map_err(|_| Unplaced::TextDiffers)? as i64,
                ),
                None => (0, len),
            };
            // an empty block (image, rule) still needs a non-empty range
            let start = start.min(len);
            Ok(Anchor::Work { work_slug: work.into(), lang: lang.into(), block_id: b.block_id, char_start: start, char_end: end.max(start + 1) })
        }
        _ => Err(Unplaced::Invalid),
    }
}

/// The content packages of this installation, with a small cache per cycle.
pub struct StoreContent<'a> {
    pub store: &'a crate::content::ContentStore,
    verses: parking_lot::Mutex<HashMap<(String, i64), Option<VerseText>>>,
}

impl<'a> StoreContent<'a> {
    pub fn new(store: &'a crate::content::ContentStore) -> Self {
        Self { store, verses: Default::default() }
    }

    fn block(&self, sql: &str, p: &[&dyn rusqlite::ToSql]) -> Option<BlockText> {
        self.store
            .with(crate::content::Db::Library, |c| {
                Ok(c.query_row(sql, p, |r| {
                    Ok(BlockText {
                        block_id: r.get(0)?,
                        work: r.get(1)?,
                        lang: r.get(2)?,
                        sec: r.get(3)?,
                        ord: r.get(4)?,
                        text: crate::guard::block_text(&r.get::<_, String>(5)?),
                    })
                })
                .optional()?)
            })
            .ok()
            .flatten()
    }
}

const BLOCK_SQL: &str = "SELECT b.id, w.slug, w.lang, s.slug, b.ordinal, b.json FROM block b JOIN section s ON s.id = b.section_id JOIN work w ON w.id = s.work_id";

impl Content for StoreContent<'_> {
    fn verse(&self, ed: &str, canon: i64) -> Option<VerseText> {
        let k = (ed.to_string(), canon);
        if let Some(v) = self.verses.lock().get(&k) {
            return v.clone();
        }
        let v = self
            .store
            .with(crate::commands::bible::locate_version(ed), |c| {
                Ok(c.query_row(
                    "SELECT v.text, v.tokens_json FROM verse v JOIN version x ON x.id = v.version_id WHERE x.code = ?1 AND v.canon_id = ?2 LIMIT 1",
                    params![ed, canon],
                    |r| Ok(VerseText { text: r.get(0)?, spans: token_spans(&r.get::<_, String>(1)?) }),
                )
                .optional()?)
            })
            .ok()
            .flatten();
        self.verses.lock().insert(k, v.clone());
        v
    }

    fn block_by_id(&self, block_id: i64) -> Option<BlockText> {
        self.block(&format!("{BLOCK_SQL} WHERE b.id = ?1"), &[&block_id])
    }

    fn block_at(&self, work: &str, lang: &str, sec: &str, ord: i64) -> Option<BlockText> {
        self.block(&format!("{BLOCK_SQL} WHERE w.slug = ?1 AND w.lang = ?2 AND s.slug = ?3 AND b.ordinal = ?4"), &[&work, &lang, &sec, &ord])
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::sync::catalogue::global;

    /// Content with a few verses and one protected block for the projection tests.
    pub struct Fake;

    impl Content for Fake {
        fn verse(&self, ed: &str, canon: i64) -> Option<VerseText> {
            let text = match canon {
                43003016 => "Also hat Gott die Welt geliebt",
                43003017 => "Denn Gott hat seinen Sohn nicht gesandt",
                _ => return None,
            };
            if !matches!(ed, "LUT1912" | "RNT1630") {
                return None;
            }
            let mut spans = Vec::new();
            let mut at = 0i64;
            for w in text.split(' ') {
                let n = w.encode_utf16().count() as i64;
                spans.push((at, at + n));
                at += n + 1;
            }
            Some(VerseText { text: text.into(), spans })
        }
        fn block_by_id(&self, block_id: i64) -> Option<BlockText> {
            (block_id == 7).then(|| BlockText { block_id: 7, work: "retter".into(), lang: "de".into(), sec: "kap-1".into(), ord: 3, text: "Ä𝔊 Christus ist".into() })
        }
        fn block_at(&self, work: &str, lang: &str, sec: &str, ord: i64) -> Option<BlockText> {
            (work == "retter" && lang == "de" && sec == "kap-1" && ord == 3).then(|| self.block_by_id(7)).flatten()
        }
    }

    #[test]
    fn verse_ranges_round_trip_through_utf16() {
        let cat = global();
        let a = Anchor::Bible { version: Some("LUT1912".into()), canon_from: 43003016, canon_to: 43003016, word_from: Some(1), word_to: Some(2) };
        let c = to_canonical(&a, &Fake, cat).unwrap();
        assert_eq!(c, json!({"k": "v", "ed": "LUT1912", "from": 43003016, "to": 43003016, "r": [5, 13]}));
        assert_eq!(to_local(&c, &Fake).unwrap(), a);
        // a range over two verses
        let a = Anchor::Bible { version: Some("LUT1912".into()), canon_from: 43003016, canon_to: 43003017, word_from: Some(2), word_to: Some(1) };
        let c = to_canonical(&a, &Fake, cat).unwrap();
        assert_eq!(c["r"], json!([9, 9]));
        assert_eq!(to_local(&c, &Fake).unwrap(), a);
        // whole verse, edition-less: no range, no check
        let a = Anchor::Bible { version: None, canon_from: 43003016, canon_to: 43003016, word_from: None, word_to: None };
        assert_eq!(to_canonical(&a, &Fake, cat).unwrap(), json!({"k": "v", "ed": null, "from": 43003016, "to": 43003016}));
        // a range in a missing edition cannot be expressed
        let a = Anchor::Bible { version: Some("KJV".into()), canon_from: 43003016, canon_to: 43003016, word_from: Some(1), word_to: Some(1) };
        assert_eq!(to_canonical(&a, &Fake, cat), None);
    }

    #[test]
    fn protected_anchors_carry_only_the_text_check() {
        let cat = global();
        let a = Anchor::Bible { version: Some("RNT1630".into()), canon_from: 43003016, canon_to: 43003016, word_from: None, word_to: None };
        let c = to_canonical(&a, &Fake, cat).unwrap();
        assert_eq!(c["tc"], json!(text_check(&["Also hat Gott die Welt geliebt"])));
        assert_eq!(c.as_object().unwrap().len(), 5);
        let mut other = c.clone();
        other["tc"] = json!("0000000000000000");
        assert_eq!(to_local(&other, &Fake), Err(Unplaced::TextDiffers));
        // work: chars ⇄ UTF-16 (𝔊 is a surrogate pair)
        let a = Anchor::Work { work_slug: "retter".into(), lang: "de".into(), block_id: 7, char_start: 2, char_end: 11 };
        let c = to_canonical(&a, &Fake, cat).unwrap();
        assert_eq!(c["r"], json!([3, 12]));
        assert_eq!((c["sec"].as_str(), c["ord"].as_i64()), (Some("kap-1"), Some(3)));
        assert_eq!(to_local(&c, &Fake).unwrap(), a);
        let whole = Anchor::Work { work_slug: "retter".into(), lang: "de".into(), block_id: 7, char_start: 0, char_end: 15 };
        let c = to_canonical(&whole, &Fake, cat).unwrap();
        assert!(c.get("r").is_none());
        assert_eq!(to_local(&c, &Fake).unwrap(), whole);
        let mut gone = c.clone();
        gone["ord"] = json!(4);
        assert_eq!(to_local(&gone, &Fake), Err(Unplaced::Missing));
        // nothing but addresses and the check
        for k in c.as_object().unwrap().keys() {
            assert!(["k", "work", "lang", "sec", "ord", "r", "tc"].contains(&k.as_str()));
        }
    }
}
