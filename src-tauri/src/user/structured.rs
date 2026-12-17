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
    /// "Main point" marker (the run sheet takes these later).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub main: bool,
    /// Sub-items hidden in the editor.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub collapsed: bool,
    /// Uid of the library illustration the item was taken from (`user::illustrations`).
    #[serde(skip_serializing_if = "String::is_empty")]
    pub illustration: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum CueKind {
    Song,
    Prayer,
    Reading,
    #[default]
    Point,
    Illustration,
    Announcement,
}

/// One cue of a run sheet (FEATURES A5): built from the outline (`src` = item id, or `#passage`
/// for the sermon text) or the user's own (song, prayer, announcement …).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Cue {
    pub id: String,
    pub kind: CueKind,
    pub title: String,
    /// Planned duration in seconds (0 … [`MAX_CUE_S`]).
    pub planned_s: u32,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub src: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub refs: Vec<Range>,
    /// Own text of the cue for the prompter.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub notes: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub main: bool,
    /// Duration set by hand (rebuilding keeps it).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub fixed: bool,
}

/// Run sheet of a sermon: ordered cues and the start time of the service ("HH:MM").
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct RunSheet {
    pub cues: Vec<Cue>,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub start: String,
}

/// Run sheet limits (as in `src/panels/sermon/runsheet.ts`).
pub const MAX_CUES: usize = 200;
pub const MAX_CUE_S: u32 = 4 * 3600;
const MAX_CUE_NOTES: usize = 4_000;

/// "HH:MM" with 00:00 … 23:59.
fn valid_start(s: &str) -> bool {
    let Some((h, m)) = s.split_once(':') else { return false };
    let num = |x: &str, max: u32| (1..=2).contains(&x.len()) && x.bytes().all(|b| b.is_ascii_digit()) && x.parse::<u32>().is_ok_and(|n| n <= max);
    num(h, 23) && m.len() == 2 && num(m, 59)
}

impl RunSheet {
    /// Checks and clamps the sheet; its titles and notes go into the search text.
    fn sanitize(&mut self, text: &mut String) -> Result<()> {
        if self.cues.len() > MAX_CUES {
            return Err(UserError::Invalid("run sheet too long".into()));
        }
        for c in &mut self.cues {
            c.id = short(&c.id, 64);
            c.title = short(&c.title, MAX_LABEL);
            c.planned_s = c.planned_s.min(MAX_CUE_S);
            c.src = short(&c.src, 64);
            c.notes = clip(&c.notes, MAX_CUE_NOTES);
            c.refs.truncate(MAX_REFS);
            for r in &c.refs {
                r.validate()?;
            }
            push_line(text, &c.title);
            push_line(text, &c.notes);
        }
        self.start = self.start.trim().to_string();
        if !valid_start(&self.start) {
            self.start.clear();
        }
        Ok(())
    }
}

/// Numbering styles of the outline (editor, Markdown export).
pub const NUMBERING: [&str; 4] = ["classic", "outline", "decimal", "none"];
/// Speaking rate bounds (words per minute) and longest target (minutes).
pub const WPM: std::ops::RangeInclusive<u32> = 60..=250;
pub const MAX_TARGET_MIN: u32 = 240;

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
    /// Numbering style ([`NUMBERING`]); empty = "classic".
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub numbering: String,
    /// Own speaking rate (words per minute); none = the default of the UI language.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wpm: Option<u32>,
    /// Target length in minutes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_min: Option<u32>,
    /// Run sheet of the service (FEATURES A5).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_sheet: Option<RunSheet>,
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
        if !item.illustration.is_empty() && !super::pack::valid_uid(&item.illustration) {
            item.illustration.clear();
        }
        push_line(&mut text, &item.text);
    }
    if !NUMBERING.contains(&d.numbering.as_str()) || d.numbering == "classic" {
        d.numbering.clear();
    }
    if let Some(sheet) = &mut d.run_sheet {
        sheet.sanitize(&mut text)?;
    }
    d.wpm = d.wpm.filter(|w| WPM.contains(w));
    d.target_min = d.target_min.filter(|m| (1..=MAX_TARGET_MIN).contains(m));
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
        // an older outline keeps its exact shape (no new fields written)
        assert!(clean.get("numbering").is_none() && clean.get("wpm").is_none() && clean["items"][0].get("main").is_none());
    }

    #[test]
    fn sermon_structure_and_timing_fields_are_kept_and_checked() {
        let raw = json!({
            "type": "sermon", "version": "LUT1912", "lang": "pl",
            "numbering": "decimal", "wpm": 115, "targetMin": 25,
            "items": [
                {"id": "a", "kind": "point", "text": "I", "main": true, "collapsed": true},
                {"id": "b", "kind": "illustration", "level": 1, "text": "Weber", "illustration": "0123456789abcdef0123456789abcdef"},
                {"id": "c", "kind": "illustration", "level": 1, "text": "x", "illustration": "NOT A UID <b>"}
            ]
        });
        let (clean, _) = sanitize("sermon", &raw).unwrap();
        assert_eq!((clean["numbering"].as_str(), clean["wpm"].as_u64(), clean["targetMin"].as_u64()), (Some("decimal"), Some(115), Some(25)));
        assert_eq!((clean["items"][0]["main"].as_bool(), clean["items"][0]["collapsed"].as_bool()), (Some(true), Some(true)));
        assert_eq!(clean["items"][1]["illustration"], "0123456789abcdef0123456789abcdef");
        assert!(clean["items"][2].get("illustration").is_none(), "an invalid uid is dropped");
        let odd = json!({"type": "sermon", "numbering": "fancy", "wpm": 5000, "targetMin": 0, "items": []});
        let (clean, _) = sanitize("sermon", &odd).unwrap();
        assert!(clean.get("numbering").is_none() && clean.get("wpm").is_none() && clean.get("targetMin").is_none());
    }

    #[test]
    fn run_sheet_is_kept_clamped_and_searchable() {
        let raw = json!({
            "type": "sermon", "version": "KJV", "items": [{"id": "a", "kind": "point", "text": "Grace"}],
            "runSheet": {
                "start": "9:30",
                "cues": [
                    {"id": "c1", "kind": "song", "title": "Amazing Grace", "plannedS": 240, "notes": "Hymn 12, verses 1-3", "secret": "dropped"},
                    {"id": "c2", "kind": "reading", "title": "Rom 8", "plannedS": 99999, "src": "#passage", "refs": [{"canonFrom": 45008028, "canonTo": 45008039}]},
                    {"id": "c3", "kind": "point", "title": "Grace", "plannedS": 300, "src": "a", "main": true, "fixed": true}
                ]
            }
        });
        let (clean, text) = sanitize("sermon", &raw).unwrap();
        let sheet = &clean["runSheet"];
        assert_eq!(sheet["start"], "9:30");
        assert_eq!(sheet["cues"].as_array().unwrap().len(), 3);
        assert_eq!(sheet["cues"][0]["kind"], "song");
        assert!(sheet["cues"][0].get("secret").is_none(), "unknown fields are dropped");
        assert_eq!(sheet["cues"][1]["plannedS"], MAX_CUE_S, "durations are clamped to 4 hours");
        assert_eq!((sheet["cues"][2]["main"].as_bool(), sheet["cues"][2]["fixed"].as_bool()), (Some(true), Some(true)));
        assert!(sheet["cues"][0].get("src").is_none() && sheet["cues"][0].get("main").is_none(), "empty fields stay out");
        assert!(text.contains("Amazing Grace") && text.contains("Hymn 12"), "titles and notes are searchable");
        // a sermon without a run sheet keeps its shape
        let (plain, _) = sanitize("sermon", &json!({"type": "sermon", "items": []})).unwrap();
        assert!(plain.get("runSheet").is_none());
    }

    #[test]
    fn run_sheet_rejects_bad_input() {
        let with = |sheet: serde_json::Value| json!({"type": "sermon", "items": [], "runSheet": sheet});
        assert!(sanitize("sermon", &with(json!({"cues": [{"id": "x", "kind": "dance"}]}))).is_err());
        assert!(sanitize("sermon", &with(json!({"cues": [{"id": "x", "kind": "reading", "refs": [{"canonFrom": 3, "canonTo": 4}]}]}))).is_err());
        let many: Vec<_> = (0..=MAX_CUES).map(|i| json!({"id": format!("c{i}"), "kind": "song"})).collect();
        assert!(sanitize("sermon", &with(json!({ "cues": many }))).is_err());
        let (clean, _) = sanitize("sermon", &with(json!({"start": "25:00", "cues": [{"id": "x", "kind": "prayer", "title": "p".repeat(MAX_LABEL + 50)}]}))).unwrap();
        assert!(clean["runSheet"].get("start").is_none());
        assert_eq!(clean["runSheet"]["cues"][0]["title"].as_str().unwrap().chars().count(), MAX_LABEL);
        for ok in ["0:00", "09:30", "23:59"] {
            assert!(valid_start(ok), "{ok}");
        }
        for bad in ["24:00", "9:5", "12:60", "x", "1:2:3", "", "123:00"] {
            assert!(!valid_start(bad), "{bad}");
        }
    }
}
