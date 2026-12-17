//! Bible quizzes for study groups and livestreams (FEATURES N25 "quiz & cloze generator", A9): a
//! title and a typed body with the questions (multiple choice, true/false, "which reference?",
//! "fill the missing word", "who said it?", "which book?"), the edition the quoted verses come
//! from, a countdown per question and the team names of the score board.
//!
//! Content protection: the only text a quiz holds besides the user's own is Bible verse text of the
//! edition named in `version`, which must be a free edition (`guard::policy::version_protection`);
//! a body that carries verse text under an unknown edition is refused. Work passages never enter a
//! quiz. The body is parsed into the types below with unknown fields refused, so no other text
//! field can be smuggled in.
//!
//! Every user-initiated change is one undoable action (`commands::quiz`, area `quizzes`). Not
//! synced (no entity in `docs/sync/SPEC.md`): quizzes stay on this device and travel in backups
//! (field `quizzes`).

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

use super::{now_ms, Result, UserError};

/// Schema step (appended to `schema::MIGRATIONS`; its number is its position).
pub const MIGRATION: &[&str] = &[
    "CREATE TABLE quiz (
       id         INTEGER PRIMARY KEY,
       uid        TEXT NOT NULL UNIQUE CHECK (length(uid) BETWEEN 8 AND 64),
       title      TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
       body       TEXT NOT NULL CHECK (length(body) <= 1000000),
       created_at INTEGER NOT NULL,
       updated_at INTEGER NOT NULL)",
    "CREATE INDEX quiz_updated_idx ON quiz (updated_at)",
];

pub const MAX_QUIZZES: i64 = 1_000;
pub const MAX_TITLE: usize = 200;
pub const MAX_QUESTIONS: usize = 200;
pub const MAX_PROMPT: usize = 1_000;
pub const MAX_OPTION: usize = 300;
pub const MIN_OPTIONS: usize = 2;
pub const MAX_OPTIONS: usize = 6;
/// Characters of the verse shown when the answer is revealed.
pub const MAX_VERSE: usize = 2_000;
pub const MAX_NOTE: usize = 2_000;
pub const MAX_TEAMS: usize = 12;
pub const MAX_TEAM: usize = 40;
pub const MAX_POINTS: u32 = 10;
/// Countdown per question: 0 (none) or within these bounds (seconds).
pub const MIN_SECONDS: u32 = 5;
pub const MAX_SECONDS: u32 = 600;
/// Serialized body (bytes).
pub const MAX_BODY_BYTES: usize = 1_000_000;
/// Most quizzes one list returns.
pub const MAX_LIST: usize = 500;
const MAX_ID: usize = 64;
const FIRST_CANON: i64 = 1_000_000;
const LAST_CANON: i64 = 66_999_999;

/// Kind of a question.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    /// Multiple choice with own options.
    Choice,
    /// True or false: no options, `answer` 0 = true, 1 = false.
    TrueFalse,
    /// "Which verse / reference?": the options are references.
    Reference,
    /// "Fill the missing word": the prompt is a verse with a gap, the options are words.
    Gap,
    /// "Who said it?": the options are persons.
    Speaker,
    /// "Which book?": the options are book names.
    Book,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Question {
    pub id: String,
    pub kind: Kind,
    pub prompt: String,
    #[serde(default)]
    pub options: Vec<String>,
    /// Index of the right option (true/false: 0 = true, 1 = false).
    #[serde(default)]
    pub answer: u32,
    /// The verse the question is about (canon ids, inclusive).
    #[serde(default)]
    pub range: Option<[i64; 2]>,
    /// Text of that verse in the quiz's edition, shown with the answer.
    #[serde(default)]
    pub verse: String,
    #[serde(default = "one")]
    pub points: u32,
    /// Host note (not shown to the participants).
    #[serde(default)]
    pub note: String,
}

fn one() -> u32 {
    1
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct Body {
    /// Edition of the quoted verses; empty when the quiz quotes none.
    pub version: String,
    /// Language of references and book names ("de", "en", "pl").
    pub lang: String,
    /// Countdown per question in seconds; 0 = none.
    pub seconds: u32,
    pub teams: Vec<String>,
    pub questions: Vec<Question>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Quiz {
    pub id: i64,
    pub uid: String,
    pub title: String,
    pub body: Body,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub id: i64,
    pub title: String,
    pub questions: usize,
    pub updated_at: i64,
}

/// A new or edited quiz.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Input {
    pub title: String,
    #[serde(default)]
    pub body: Body,
}

fn invalid(msg: &str) -> UserError {
    UserError::Invalid(msg.into())
}

/// Whether verse text of `version` may be stored in a quiz: a known free edition.
pub fn free_edition(version: &str) -> bool {
    !version.is_empty() && version.len() <= 32 && matches!(crate::guard::policy::version_protection(version), Ok(false))
}

/// Trimmed text of at most `max` characters; control characters only where `multiline` allows
/// line breaks and tabs.
fn clean(s: &str, max: usize, what: &str, required: bool, multiline: bool) -> Result<String> {
    let s = s.trim();
    let bad = |c: char| c.is_control() && !(multiline && matches!(c, '\n' | '\t' | '\r'));
    if (required && s.is_empty()) || s.chars().count() > max || s.chars().any(bad) {
        return Err(invalid(what));
    }
    Ok(s.replace("\r\n", "\n"))
}

fn check_range(r: &[i64; 2]) -> Result<()> {
    let [a, b] = *r;
    if !(FIRST_CANON..=LAST_CANON).contains(&a) || !(FIRST_CANON..=LAST_CANON).contains(&b) || a > b {
        return Err(invalid("invalid passage"));
    }
    Ok(())
}

fn check_question(q: &Question, free: bool) -> Result<Question> {
    if q.id.is_empty() || q.id.len() > MAX_ID || !q.id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
        return Err(invalid("invalid question id"));
    }
    let prompt = clean(&q.prompt, MAX_PROMPT, "invalid question", true, true)?;
    let options = q.options.iter().map(|o| clean(o, MAX_OPTION, "invalid option", true, false)).collect::<Result<Vec<_>>>()?;
    match q.kind {
        Kind::TrueFalse => {
            if !options.is_empty() || q.answer > 1 {
                return Err(invalid("a true/false question has no options"));
            }
        }
        _ => {
            if !(MIN_OPTIONS..=MAX_OPTIONS).contains(&options.len()) || q.answer as usize >= options.len() {
                return Err(invalid("invalid options"));
            }
        }
    }
    if let Some(r) = &q.range {
        check_range(r)?;
    }
    let verse = clean(&q.verse, MAX_VERSE, "invalid verse", false, true)?;
    if !verse.is_empty() && !free {
        return Err(invalid("verse text only from a free edition"));
    }
    if !(1..=MAX_POINTS).contains(&q.points) {
        return Err(invalid("invalid points"));
    }
    let note = clean(&q.note, MAX_NOTE, "invalid note", false, true)?;
    Ok(Question { id: q.id.clone(), kind: q.kind, prompt, options, answer: q.answer, range: q.range, verse, points: q.points, note })
}

/// Checks a body and returns it cleaned (texts trimmed).
pub fn check_body(body: &Body) -> Result<Body> {
    let version = body.version.trim().to_string();
    let free = free_edition(&version);
    if !version.is_empty() && !free {
        return Err(invalid("unknown edition"));
    }
    let lang = match body.lang.as_str() {
        "" | "de" | "en" | "pl" => body.lang.clone(),
        _ => return Err(invalid("invalid language")),
    };
    if body.seconds != 0 && !(MIN_SECONDS..=MAX_SECONDS).contains(&body.seconds) {
        return Err(invalid("invalid countdown"));
    }
    if body.teams.len() > MAX_TEAMS {
        return Err(invalid("too many teams"));
    }
    let teams = body.teams.iter().map(|t| clean(t, MAX_TEAM, "invalid team", true, false)).collect::<Result<Vec<_>>>()?;
    if body.questions.len() > MAX_QUESTIONS {
        return Err(invalid("too many questions"));
    }
    let questions = body.questions.iter().map(|q| check_question(q, free)).collect::<Result<Vec<_>>>()?;
    let mut ids = std::collections::HashSet::new();
    if !questions.iter().all(|q| ids.insert(q.id.as_str())) {
        return Err(invalid("duplicate question id"));
    }
    Ok(Body { version, lang, seconds: body.seconds, teams, questions })
}

fn check_input(input: &Input) -> Result<(String, String)> {
    let title = clean(&input.title, MAX_TITLE, "invalid title", true, false)?;
    let body = serde_json::to_string(&check_body(&input.body)?).map_err(|e| invalid(&e.to_string()))?;
    if body.len() > MAX_BODY_BYTES {
        return Err(invalid("quiz too large"));
    }
    Ok((title, body))
}

const COLUMNS: &str = "id, uid, title, body, created_at, updated_at";

fn from_row(r: &Row<'_>) -> rusqlite::Result<(i64, String, String, String, i64, i64)> {
    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?))
}

fn to_quiz((id, uid, title, body, created_at, updated_at): (i64, String, String, String, i64, i64)) -> Result<Quiz> {
    let body: Body = serde_json::from_str(&body).map_err(|e| UserError::Format(e.to_string()))?;
    Ok(Quiz { id, uid, title, body, created_at, updated_at })
}

pub fn get(c: &Connection, id: i64) -> Result<Quiz> {
    let row = c.query_row(&format!("SELECT {COLUMNS} FROM quiz WHERE id = ?1"), [id], from_row).optional()?.ok_or(UserError::NotFound)?;
    to_quiz(row)
}

pub fn by_uid(c: &Connection, uid: &str) -> Result<Option<Quiz>> {
    let row = c.query_row(&format!("SELECT {COLUMNS} FROM quiz WHERE uid = ?1"), [uid], from_row).optional()?;
    row.map(to_quiz).transpose()
}

/// Quizzes, newest change first (at most [`MAX_LIST`]).
pub fn list(c: &Connection) -> Result<Vec<Summary>> {
    let mut stmt = c.prepare(&format!(
        "SELECT id, title, coalesce(json_array_length(body, '$.questions'), 0), updated_at FROM quiz ORDER BY updated_at DESC, id DESC LIMIT {MAX_LIST}"
    ))?;
    let rows = stmt
        .query_map([], |r| Ok(Summary { id: r.get(0)?, title: r.get(1)?, questions: r.get::<_, i64>(2)? as usize, updated_at: r.get(3)? }))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

fn insert(c: &Connection, uid: &str, input: &Input, created_at: i64, updated_at: i64) -> Result<Quiz> {
    let (title, body) = check_input(input)?;
    if !super::pack::valid_uid(uid) {
        return Err(invalid("invalid uid"));
    }
    let total: i64 = c.query_row("SELECT count(*) FROM quiz", [], |r| r.get(0))?;
    if total >= MAX_QUIZZES {
        return Err(invalid("too many quizzes"));
    }
    c.execute(
        "INSERT INTO quiz (uid, title, body, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![uid, title, body, created_at, updated_at],
    )?;
    get(c, c.last_insert_rowid())
}

pub fn create(c: &Connection, input: &Input) -> Result<Quiz> {
    let now = now_ms();
    insert(c, &super::pack::new_uid(), input, now, now)
}

pub fn update(c: &Connection, id: i64, input: &Input) -> Result<Quiz> {
    let current = get(c, id)?;
    let (title, body) = check_input(input)?;
    if current.title == title && serde_json::to_string(&current.body).ok().as_deref() == Some(body.as_str()) {
        return Ok(current);
    }
    c.execute("UPDATE quiz SET title = ?2, body = ?3, updated_at = ?4 WHERE id = ?1", params![id, title, body, now_ms().max(current.updated_at + 1)])?;
    get(c, id)
}

pub fn delete(c: &Connection, id: i64) -> Result<()> {
    if c.execute("DELETE FROM quiz WHERE id = ?1", [id])? == 0 {
        return Err(UserError::NotFound);
    }
    Ok(())
}

/// All quizzes (backup), oldest first.
pub fn export(c: &Connection) -> Result<Vec<Quiz>> {
    let mut stmt = c.prepare(&format!("SELECT {COLUMNS} FROM quiz ORDER BY created_at, id"))?;
    let rows = stmt.query_map([], from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    rows.into_iter().map(to_quiz).collect()
}

/// Backup restore of one quiz: one with the same uid is kept as it is. Returns whether it was
/// added: `false` for one that is there already, an invalid one or one past [`MAX_QUIZZES`].
pub fn merge(c: &Connection, q: &Quiz) -> Result<bool> {
    let same: bool = c.query_row("SELECT EXISTS (SELECT 1 FROM quiz WHERE uid = ?1)", [&q.uid], |r| r.get(0))?;
    if same {
        return Ok(false);
    }
    match insert(c, &q.uid, &Input { title: q.title.clone(), body: q.body.clone() }, q.created_at, q.updated_at) {
        Ok(_) => Ok(true),
        Err(UserError::Invalid(_)) => Ok(false),
        Err(other) => Err(other),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::user::open_memory;
    use crate::user::undo::{self, Act};

    const JOHN_3_16: [i64; 2] = [43_003_016, 43_003_016];

    fn question(id: &str, kind: Kind) -> Question {
        let options = if kind == Kind::TrueFalse { vec![] } else { vec!["Gott".to_string(), "Welt".to_string(), "Sohn".to_string()] };
        Question {
            id: id.into(),
            kind,
            prompt: "Also hat _____ die Welt geliebt".into(),
            options,
            answer: 0,
            range: Some(JOHN_3_16),
            verse: "Also hat Gott die Welt geliebt, daß er seinen eingeborenen Sohn gab".into(),
            points: 1,
            note: String::new(),
        }
    }

    fn input(title: &str) -> Input {
        Input {
            title: title.into(),
            body: Body {
                version: "LUT1912".into(),
                lang: "de".into(),
                seconds: 20,
                teams: vec!["Rot".into(), "Blau".into()],
                questions: vec![question("a", Kind::Gap), question("b", Kind::TrueFalse)],
            },
        }
    }

    #[test]
    fn migration_creates_the_table_and_an_older_database_keeps_its_data() {
        let c = open_memory().unwrap();
        let n: i64 = c.query_row("SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'quiz'", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 1);
        let step = crate::user::schema::MIGRATIONS.iter().position(|m| *m == MIGRATION).unwrap();
        assert_eq!(step + 1, 22, "V22");
        let mut c = rusqlite::Connection::open_in_memory().unwrap();
        let tx = c.transaction().unwrap();
        for s in &crate::user::schema::MIGRATIONS[..step] {
            for ddl in *s {
                tx.execute_batch(ddl).unwrap();
            }
        }
        tx.execute("INSERT INTO schema_version (version) VALUES (?1)", [step as i64]).unwrap();
        tx.execute("INSERT INTO tag (name, created_at) VALUES ('kept', 1)", []).unwrap();
        tx.commit().unwrap();
        crate::user::migrate(&mut c).unwrap();
        assert_eq!(crate::user::schema_version(&c).unwrap(), crate::user::schema::current_version());
        let kept: i64 = c.query_row("SELECT count(*) FROM tag WHERE name = 'kept'", [], |r| r.get(0)).unwrap();
        assert_eq!(kept, 1);
        crate::user::undo::install(&c).unwrap();
        assert_eq!(create(&c, &input("Quiz")).unwrap().title, "Quiz");
    }

    #[test]
    fn create_get_list_update_delete() {
        let c = open_memory().unwrap();
        let mut i = input("  Johannes 3  ");
        i.body.questions[0].prompt = "  Also hat _____ die Welt geliebt \r\n zweite Zeile ".into();
        let q = create(&c, &i).unwrap();
        assert_eq!(q.title, "Johannes 3");
        assert_eq!(q.body.questions[0].prompt, "Also hat _____ die Welt geliebt \n zweite Zeile", "trimmed, line breaks kept");
        assert!(crate::user::pack::valid_uid(&q.uid));
        assert_eq!(get(&c, q.id).unwrap(), q);
        assert_eq!(by_uid(&c, &q.uid).unwrap().unwrap().id, q.id);
        let l = list(&c).unwrap();
        assert_eq!(l, vec![Summary { id: q.id, title: "Johannes 3".into(), questions: 2, updated_at: q.updated_at }]);
        let same = update(&c, q.id, &Input { title: "Johannes 3".into(), body: q.body.clone() }).unwrap();
        assert_eq!(same.updated_at, q.updated_at, "no change, no write");
        let mut edit = input("Römer 8");
        edit.body.questions.truncate(1);
        edit.body.seconds = 0;
        let u = update(&c, q.id, &edit).unwrap();
        assert_eq!((u.title.as_str(), u.body.questions.len(), u.body.seconds, u.uid.as_str()), ("Römer 8", 1, 0, q.uid.as_str()));
        assert!(u.updated_at > q.updated_at);
        delete(&c, q.id).unwrap();
        assert!(matches!(get(&c, q.id), Err(UserError::NotFound)));
        assert!(matches!(delete(&c, q.id), Err(UserError::NotFound)));
        assert!(list(&c).unwrap().is_empty());
    }

    #[test]
    fn invalid_quizzes_are_refused() {
        let c = open_memory().unwrap();
        let bad: Vec<Box<dyn Fn(&mut Input)>> = vec![
            Box::new(|i| i.title = " ".into()),
            Box::new(|i| i.title = "t".repeat(MAX_TITLE + 1)),
            Box::new(|i| i.title = "a\u{0}b".into()),
            Box::new(|i| i.body.version = "NOPE".into()),
            Box::new(|i| i.body.lang = "fr".into()),
            Box::new(|i| i.body.seconds = 2),
            Box::new(|i| i.body.seconds = MAX_SECONDS + 1),
            Box::new(|i| i.body.teams = vec!["x".into(); MAX_TEAMS + 1]),
            Box::new(|i| i.body.teams = vec![" ".into()]),
            Box::new(|i| i.body.teams = vec!["t".repeat(MAX_TEAM + 1)]),
            Box::new(|i| i.body.questions = (0..=MAX_QUESTIONS).map(|n| question(&format!("q{n}"), Kind::Gap)).collect()),
            Box::new(|i| i.body.questions[1].id = "a".into()),
            Box::new(|i| i.body.questions[0].id = "<b>".into()),
            Box::new(|i| i.body.questions[0].prompt = String::new()),
            Box::new(|i| i.body.questions[0].prompt = "p".repeat(MAX_PROMPT + 1)),
            Box::new(|i| i.body.questions[0].options = vec!["nur eine".into()]),
            Box::new(|i| i.body.questions[0].options = vec!["o".into(); MAX_OPTIONS + 1]),
            Box::new(|i| i.body.questions[0].options[1] = " ".into()),
            Box::new(|i| i.body.questions[0].options[1] = "o".repeat(MAX_OPTION + 1)),
            Box::new(|i| i.body.questions[0].answer = 3),
            Box::new(|i| i.body.questions[1].options = vec!["Ja".into(), "Nein".into()]),
            Box::new(|i| i.body.questions[1].answer = 2),
            Box::new(|i| i.body.questions[0].range = Some([43_003_017, 43_003_016])),
            Box::new(|i| i.body.questions[0].range = Some([1, 2])),
            Box::new(|i| i.body.questions[0].verse = "v".repeat(MAX_VERSE + 1)),
            Box::new(|i| i.body.questions[0].points = 0),
            Box::new(|i| i.body.questions[0].points = MAX_POINTS + 1),
            Box::new(|i| i.body.questions[0].note = "n".repeat(MAX_NOTE + 1)),
        ];
        for (n, f) in bad.iter().enumerate() {
            let mut i = input("Quiz");
            f(&mut i);
            assert!(create(&c, &i).is_err(), "case {n}");
        }
        assert!(list(&c).unwrap().is_empty(), "nothing stored");
        // the bounds themselves are fine
        let mut ok = input("Quiz");
        ok.body.seconds = MIN_SECONDS;
        ok.body.teams = vec!["t".repeat(MAX_TEAM); MAX_TEAMS];
        ok.body.questions[0].options = (0..MAX_OPTIONS).map(|n| format!("o{n}")).collect();
        ok.body.questions[0].points = MAX_POINTS;
        assert!(create(&c, &ok).is_ok());
    }

    #[test]
    fn verse_text_only_under_a_free_edition_and_unknown_fields_are_refused() {
        let c = open_memory().unwrap();
        // no edition: own questions without verse text are fine, quoted verse text is not
        let mut own = input("Eigenes");
        own.body.version = String::new();
        assert!(create(&c, &own).is_err(), "verse text without an edition");
        for q in &mut own.body.questions {
            q.verse.clear();
        }
        assert!(create(&c, &own).is_ok());
        for code in ["LUT1912", "KJV", "BSB", "ELB1905", "PLBG", "RNT1630"] {
            let mut i = input(code);
            i.body.version = code.into();
            assert!(create(&c, &i).is_ok(), "{code}");
        }
        // a field that is not part of the format (could carry work text) is refused
        let smuggled = serde_json::json!({ "title": "x", "body": { "questions": [], "quote": "Text eines Werks" } });
        assert!(serde_json::from_value::<Input>(smuggled).is_err());
        let smuggled = serde_json::json!({ "title": "x", "body": { "questions": [{ "id": "a", "kind": "choice", "prompt": "p", "options": ["a", "b"], "workText": "geschützt" }] } });
        assert!(serde_json::from_value::<Input>(smuggled).is_err());
        let kind = serde_json::json!({ "title": "x", "body": { "questions": [{ "id": "a", "kind": "essay", "prompt": "p" }] } });
        assert!(serde_json::from_value::<Input>(kind).is_err());
    }

    #[test]
    fn every_change_is_one_undo_step() {
        let mut c = open_memory().unwrap();
        let q = create(&c, &input("A")).unwrap();
        let snapshot = |c: &Connection| export(c).unwrap();
        type Op = Box<dyn Fn(&Connection) -> Result<()>>;
        let ops: Vec<(&str, Op)> = vec![
            ("undo.quiz.create", Box::new(|c| create(c, &input("B")).map(drop))),
            ("undo.quiz.edit", Box::new(move |c| update(c, q.id, &input("A2")).map(drop))),
            ("undo.quiz.delete", Box::new(move |c| delete(c, q.id))),
        ];
        for (key, op) in ops {
            let before = snapshot(&c);
            undo::action(&mut c, Act::new(key), |tx| op(tx)).unwrap();
            let after = snapshot(&c);
            assert_ne!(before, after, "{key}");
            assert!(undo::undo_step(&mut c, None).unwrap().is_some());
            assert_eq!(snapshot(&c), before, "{key} undone");
            assert!(undo::redo_step(&mut c, None).unwrap().is_some());
            assert_eq!(snapshot(&c), after, "{key} redone");
        }
    }

    #[test]
    fn backup_round_trip_merge_and_replace() {
        use crate::user::backup::{collect, restore, ImportMode};
        let src = open_memory().unwrap();
        let a = create(&src, &input("Johannes 3")).unwrap();
        let data = collect(&src).unwrap();
        assert_eq!(data.counts().quizzes, 1);
        let data: crate::user::backup::BackupData = serde_json::from_str(&serde_json::to_string(&data).unwrap()).unwrap();
        let mut dst = open_memory().unwrap();
        create(&dst, &input("Eigen")).unwrap();
        let n = restore(&mut dst, &data, ImportMode::Merge).unwrap();
        assert_eq!(n.quizzes, 1);
        restore(&mut dst, &data, ImportMode::Merge).unwrap();
        let mut all = export(&dst).unwrap().into_iter().map(|q| q.title).collect::<Vec<_>>();
        all.sort();
        assert_eq!(all, vec!["Eigen", "Johannes 3"], "merged once");
        let back = by_uid(&dst, &a.uid).unwrap().unwrap();
        assert_eq!((back.body, back.created_at), (a.body.clone(), a.created_at));
        restore(&mut dst, &data, ImportMode::Replace).unwrap();
        assert_eq!(export(&dst).unwrap().len(), 1);
        // an older backup without the field leaves the quizzes alone on Replace
        let mut old = data.clone();
        old.quizzes = None;
        create(&dst, &input("Neu")).unwrap();
        restore(&mut dst, &old, ImportMode::Replace).unwrap();
        assert_eq!(export(&dst).unwrap().len(), 2);
        // a damaged entry is skipped, the rest is restored
        let mut damaged = data.clone();
        damaged.quizzes = Some(vec![serde_json::json!({ "uid": "x" }), serde_json::to_value(&a).unwrap()]);
        let mut fresh = open_memory().unwrap();
        assert_eq!(restore(&mut fresh, &damaged, ImportMode::Merge).unwrap().quizzes, 1);
    }
}
