//! Structured documents: Bible studies (L63) and sermon outlines (L64) live in `note_document`
//! like note documents, with `kind = 'study' | 'sermon'` and a typed JSON body instead of
//! ProseMirror.
//!
//! Sanitizing parses the JSON into the types below and serializes them again, so unknown fields
//! (which could carry text) are dropped. Work passages (Racovian Catechism questions, Socinian
//! quotes) are kept only as [`Anchor`]s plus a short citation label; their text is never stored
//! and is shown through `user_resolve_quotes`.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::doc::MAX_DOC_BYTES;
use super::{Anchor, Result, UserError};

/// Characters of one text field (question, answer, outline point …).
const MAX_FIELD: usize = 20_000;
/// Characters of a citation label.
const MAX_LABEL: usize = 300;
const MAX_ITEMS: usize = 400;
const MAX_REFS: usize = 12;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Range {
    pub canon_from: i64,
    pub canon_to: i64,
}

impl Range {
    fn validate(&self) -> Result<()> {
        Anchor::Bible { version: None, canon_from: self.canon_from, canon_to: self.canon_to, word_from: None, word_to: None }.validate()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum SectionKind {
    Observe,
    Interpret,
    Apply,
    Catechism,
    #[default]
    Own,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct StudyQuestion {
    pub id: String,
    /// Own question text (empty for questions taken from a work: those are `anchor` only).
    pub text: String,
    /// Leader notes / expected answer (printed only in the leader version).
    pub answer: String,
    pub anchor: Option<Anchor>,
    /// Citation of an anchored question ("Racovian Catechism – Of the Person of Christ").
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct StudySection {
    pub kind: SectionKind,
    pub title: String,
    pub questions: Vec<StudyQuestion>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudyQuote {
    pub anchor: Anchor,
    #[serde(default)]
    pub label: String,
    /// Own comment on the quote.
    #[serde(default)]
    pub note: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudyDoc {
    #[serde(rename = "type")]
    pub kind: String,
    pub passage: Range,
    pub version: String,
    #[serde(default)]
    pub lang: String,
    /// Leader introduction / notes for the whole study.
    #[serde(default)]
    pub intro: String,
    #[serde(default)]
    pub sections: Vec<StudySection>,
    #[serde(default)]
    pub quotes: Vec<StudyQuote>,
    #[serde(default)]
    pub note_lines: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum ItemKind {
    #[default]
    Point,
    Passage,
    Illustration,
    Note,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct SermonItem {
    pub id: String,
    pub kind: ItemKind,
    /// 0 = main point, 1 = sub-point, up to 3.
    pub level: u8,
    pub text: String,
    pub refs: Vec<Range>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SermonDoc {
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub passage: Option<Range>,
    #[serde(default)]
    pub version: String,
    #[serde(default)]
    pub lang: String,
    #[serde(default)]
    pub items: Vec<SermonItem>,
}

fn clip(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        s.to_string()
    } else {
        s.chars().take(max).collect()
    }
}

fn short(s: &str, max: usize) -> String {
    clip(s.trim(), max)
}

fn check_version(v: &str) -> Result<()> {
    if v.is_empty() || v.len() > 32 {
        return Err(UserError::Invalid("invalid edition".into()));
    }
    Ok(())
}

fn push_line(out: &mut String, s: &str) {
    let s = s.trim();
    if !s.is_empty() {
        out.push_str(s);
        out.push('\n');
    }
}

fn finish(value: Value, text: String) -> Result<(Value, String)> {
    let bytes = serde_json::to_vec(&value).map_err(|e| UserError::Invalid(e.to_string()))?;
    if bytes.len() > MAX_DOC_BYTES {
        return Err(UserError::Invalid("document too large".into()));
    }
    Ok((value, text.trim().to_string()))
}

/// Validates and cleans a Bible study; returns the clean JSON and its plain text (search).
pub fn sanitize_study(raw: &Value) -> Result<(Value, String)> {
    let mut d: StudyDoc = serde_json::from_value(raw.clone()).map_err(|e| UserError::Invalid(format!("Bible study: {e}")))?;
    if d.kind != "study" {
        return Err(UserError::Invalid("Bible study must be of type study".into()));
    }
    d.passage.validate()?;
    check_version(&d.version)?;
    d.lang = short(&d.lang, 8);
    d.intro = clip(&d.intro, MAX_FIELD);
    d.note_lines = d.note_lines.min(60);
    if d.sections.len() > 20 || d.quotes.len() > 40 {
        return Err(UserError::Invalid("Bible study too long".into()));
    }
    let mut text = String::new();
    push_line(&mut text, &d.intro);
    let mut count = 0usize;
    for s in &mut d.sections {
        s.title = short(&s.title, MAX_LABEL);
        push_line(&mut text, &s.title);
        for q in &mut s.questions {
            count += 1;
            q.id = short(&q.id, 64);
            q.label = short(&q.label, MAX_LABEL);
            q.answer = clip(&q.answer, MAX_FIELD);
            if let Some(a) = &q.anchor {
                a.validate()?;
                // Text of a work passage is never stored, only the reference.
                if a.is_protected() || matches!(a, Anchor::Bible { version: None, .. }) {
                    q.text.clear();
                }
            }
            q.text = clip(&q.text, MAX_FIELD);
            push_line(&mut text, &q.text);
            push_line(&mut text, &q.label);
            push_line(&mut text, &q.answer);
        }
    }
    if count > MAX_ITEMS {
        return Err(UserError::Invalid("Bible study too long".into()));
    }
    for q in &mut d.quotes {
        q.anchor.validate()?;
        q.label = short(&q.label, MAX_LABEL);
        q.note = clip(&q.note, MAX_FIELD);
        push_line(&mut text, &q.label);
        push_line(&mut text, &q.note);
    }
    let value = serde_json::to_value(&d).map_err(|e| UserError::Invalid(e.to_string()))?;
    finish(value, text)
}

/// Validates and cleans a sermon outline; returns the clean JSON and its plain text (search).
pub fn sanitize_sermon(raw: &Value) -> Result<(Value, String)> {
    let mut d: SermonDoc = serde_json::from_value(raw.clone()).map_err(|e| UserError::Invalid(format!("sermon: {e}")))?;
    if d.kind != "sermon" {
        return Err(UserError::Invalid("sermon must be of type sermon".into()));
    }
    if let Some(p) = &d.passage {
        p.validate()?;
    }
    if !d.version.is_empty() {
        check_version(&d.version)?;
    }
    d.lang = short(&d.lang, 8);
    if d.items.len() > MAX_ITEMS {
        return Err(UserError::Invalid("sermon too long".into()));
    }
    let mut text = String::new();
    for item in &mut d.items {
        item.id = short(&item.id, 64);
        item.level = item.level.min(3);
        item.text = clip(&item.text, MAX_FIELD);
        item.refs.truncate(MAX_REFS);
        for r in &item.refs {
            r.validate()?;
        }
        push_line(&mut text, &item.text);
    }
    let value = serde_json::to_value(&d).map_err(|e| UserError::Invalid(e.to_string()))?;
    finish(value, text)
}

/// Kind of a note document.
pub const KINDS: [&str; 3] = ["note", "study", "sermon"];

/// Sanitizes a document body by kind.
pub fn sanitize(kind: &str, raw: &Value) -> Result<(Value, String)> {
    match kind {
        "note" => super::doc::sanitize(raw),
        "study" => sanitize_study(raw),
        "sermon" => sanitize_sermon(raw),
        other => Err(UserError::Invalid(format!("unknown document kind {other}"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn james() -> Value {
        json!({
            "type": "study",
            "passage": {"canonFrom": 59001019, "canonTo": 59001027},
            "version": "LUT1912",
            "lang": "de",
            "intro": "Hören und Tun",
            "secret": "DROPPED",
            "sections": [
                {"kind": "observe", "title": "Beobachten", "questions": [
                    {"id": "o1", "text": "Was soll jeder Mensch sein?", "answer": "schnell zum Hören", "extra": "DROPPED"}
                ]},
                {"kind": "catechism", "title": "Rakauer Katechismus", "questions": [
                    {"id": "k1", "text": "GEHEIMER KATECHISMUSTEXT", "label": "Rakauer Katechismus – Vom Gehorsam",
                     "anchor": {"type": "work", "workSlug": "rakower-katechismus", "lang": "de", "blockId": 812, "charStart": 0, "charEnd": 80}}
                ]}
            ],
            "quotes": [
                {"anchor": {"type": "work", "workSlug": "sozzini", "lang": "de", "blockId": 5, "charStart": 10, "charEnd": 200},
                 "label": "Sozzini, Werk – Kap. 1", "text": "GEHEIMES ZITAT"}
            ],
            "noteLines": 400
        })
    }

    #[test]
    fn study_keeps_own_text_and_drops_work_text() {
        let (clean, text) = sanitize("study", &james()).unwrap();
        let s = clean.to_string();
        assert!(!s.contains("GEHEIM"), "{s}");
        assert!(!s.contains("DROPPED"), "{s}");
        assert!(s.contains("schnell zum Hören"));
        assert_eq!(clean["noteLines"], 60);
        assert_eq!(clean["sections"][1]["questions"][0]["anchor"]["blockId"], 812);
        assert!(text.contains("Was soll jeder Mensch sein?"));
        assert!(text.contains("Vom Gehorsam"));
        // Round trip: a clean document stays the same.
        assert_eq!(sanitize("study", &clean).unwrap().0, clean);
    }

    #[test]
    fn study_rejects_bad_passages_and_kinds() {
        let mut bad = james();
        bad["passage"]["canonTo"] = json!(1);
        assert!(sanitize("study", &bad).is_err());
        assert!(sanitize("study", &json!({"type": "doc"})).is_err());
        assert!(sanitize("poem", &json!({"type": "doc"})).is_err());
    }

    #[test]
    fn sermon_items_are_clamped_and_validated() {
        let raw = json!({
            "type": "sermon",
            "passage": {"canonFrom": 59001019, "canonTo": 59001027},
            "version": "LUT1912",
            "items": [
                {"id": "a", "kind": "point", "level": 9, "text": "Schnell zum Hören", "refs": [{"canonFrom": 20018013, "canonTo": 20018013}]},
                {"id": "b", "kind": "illustration", "text": "Zwei Ohren, ein Mund"}
            ]
        });
        let (clean, text) = sanitize("sermon", &raw).unwrap();
        assert_eq!(clean["items"][0]["level"], 3);
        assert_eq!(clean["items"][1]["kind"], "illustration");
        assert!(text.contains("Zwei Ohren"));
        let mut bad = raw.clone();
        bad["items"][0]["refs"][0]["canonFrom"] = json!(3);
        assert!(sanitize("sermon", &bad).is_err());
    }
}
