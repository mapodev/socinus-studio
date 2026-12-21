//! Schema of `user.db` as migration steps. A step is immutable once shipped; changes are appended
//! as a new step at the end of [`MIGRATIONS`].
//!
//! **Anchors** (Bible passage or work passage) live in fixed columns, never as passage text:
//! Bible `version?`, `canon_from`, `canon_to`, optional word range `word_from`/`word_to`;
//! work `work_slug`, `lang`, `block_id`, `char_start`, `char_end`. Work quotes are never stored as
//! plain text (PLAN §9), only as references.
//!
//! Timestamps are Unix milliseconds. Triggers clean up links (they apply regardless of
//! `PRAGMA foreign_keys`).

macro_rules! anchor_cols {
    () => {
        "anchor_type TEXT NOT NULL CHECK (anchor_type IN ('bible', 'work')),
         version     TEXT,
         canon_from  INTEGER,
         canon_to    INTEGER,
         word_from   INTEGER,
         word_to     INTEGER,
         work_slug   TEXT,
         lang        TEXT,
         block_id    INTEGER,
         char_start  INTEGER,
         char_end    INTEGER"
    };
}
pub(crate) use anchor_cols;

/// Table constraint for the anchor columns (must follow all column definitions).
macro_rules! anchor_check {
    () => {
        "CHECK ((anchor_type = 'bible' AND canon_from IS NOT NULL AND canon_to IS NOT NULL AND canon_to >= canon_from)
             OR (anchor_type = 'work' AND work_slug IS NOT NULL AND lang IS NOT NULL AND block_id IS NOT NULL
                 AND char_start IS NOT NULL AND char_end IS NOT NULL AND char_end > char_start))"
    };
}
pub(crate) use anchor_check;

/// Step 1: all user data tables.
const V1: &[&str] = &[
    "CREATE TABLE schema_version (version INTEGER NOT NULL)",
    concat!(
        "CREATE TABLE highlight (id INTEGER PRIMARY KEY, ",
        anchor_cols!(),
        ", color TEXT NOT NULL CHECK (color IN ('yellow', 'green', 'teal', 'blue', 'violet')),
           style TEXT NOT NULL CHECK (style IN ('fill', 'underline')),
           created_at INTEGER NOT NULL,
           updated_at INTEGER NOT NULL, ",
        anchor_check!(),
        ")"
    ),
    "CREATE INDEX highlight_bible_idx ON highlight (anchor_type, canon_from, canon_to)",
    "CREATE INDEX highlight_work_idx ON highlight (work_slug, lang, block_id)",
    concat!(
        "CREATE TABLE note (id INTEGER PRIMARY KEY, ",
        anchor_cols!(),
        ", body TEXT NOT NULL,
           created_at INTEGER NOT NULL,
           updated_at INTEGER NOT NULL, ",
        anchor_check!(),
        ")"
    ),
    "CREATE INDEX note_bible_idx ON note (anchor_type, canon_from, canon_to)",
    "CREATE INDEX note_work_idx ON note (work_slug, lang, block_id)",
    "CREATE TABLE note_document (
       id         INTEGER PRIMARY KEY,
       title      TEXT NOT NULL,
       doc_json   TEXT NOT NULL,
       plain_text TEXT NOT NULL,
       created_at INTEGER NOT NULL,
       updated_at INTEGER NOT NULL)",
    "CREATE TABLE tag (
       id         INTEGER PRIMARY KEY,
       name       TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK (length(trim(name)) > 0),
       created_at INTEGER NOT NULL)",
    "CREATE TABLE tag_link (
       tag_id   INTEGER NOT NULL,
       owner    TEXT NOT NULL CHECK (owner IN ('document', 'note')),
       owner_id INTEGER NOT NULL,
       PRIMARY KEY (tag_id, owner, owner_id))",
    "CREATE INDEX tag_link_owner_idx ON tag_link (owner, owner_id)",
    "CREATE TABLE collection (
       id          INTEGER PRIMARY KEY,
       name        TEXT NOT NULL CHECK (length(trim(name)) > 0),
       description TEXT NOT NULL DEFAULT '',
       position    INTEGER NOT NULL,
       created_at  INTEGER NOT NULL,
       updated_at  INTEGER NOT NULL)",
    concat!(
        "CREATE TABLE collection_item (id INTEGER PRIMARY KEY, collection_id INTEGER NOT NULL, ",
        anchor_cols!(),
        ", label TEXT NOT NULL DEFAULT '',
           position INTEGER NOT NULL,
           added_at INTEGER NOT NULL, ",
        anchor_check!(),
        ")"
    ),
    "CREATE INDEX collection_item_idx ON collection_item (collection_id, position)",
    concat!(
        "CREATE TABLE bookmark (id INTEGER PRIMARY KEY, ",
        anchor_cols!(),
        ", label TEXT NOT NULL DEFAULT '',
           created_at INTEGER NOT NULL, ",
        anchor_check!(),
        ")"
    ),
    concat!("CREATE TABLE history (id INTEGER PRIMARY KEY, ", anchor_cols!(), ", visited_at INTEGER NOT NULL, ", anchor_check!(), ")"),
    "CREATE INDEX history_visited_idx ON history (visited_at)",
    "CREATE TRIGGER tag_delete_links AFTER DELETE ON tag BEGIN DELETE FROM tag_link WHERE tag_id = OLD.id; END",
    "CREATE TRIGGER note_document_delete_links AFTER DELETE ON note_document
     BEGIN DELETE FROM tag_link WHERE owner = 'document' AND owner_id = OLD.id; END",
    "CREATE TRIGGER note_delete_links AFTER DELETE ON note
     BEGIN DELETE FROM tag_link WHERE owner = 'note' AND owner_id = OLD.id; END",
    "CREATE TRIGGER collection_delete_items AFTER DELETE ON collection
     BEGIN DELETE FROM collection_item WHERE collection_id = OLD.id; END",
];

/// Step 2: document kinds (note, Bible study, sermon) and folders ("notebooks", L69).
const V2: &[&str] = &[
    "CREATE TABLE folder (
       id         INTEGER PRIMARY KEY,
       name       TEXT NOT NULL CHECK (length(trim(name)) > 0),
       position   INTEGER NOT NULL,
       created_at INTEGER NOT NULL,
       updated_at INTEGER NOT NULL)",
    "ALTER TABLE note_document ADD COLUMN kind TEXT NOT NULL DEFAULT 'note' CHECK (kind IN ('note', 'study', 'sermon'))",
    "ALTER TABLE note_document ADD COLUMN folder_id INTEGER",
    "CREATE INDEX note_document_folder_idx ON note_document (folder_id)",
    "CREATE TRIGGER folder_delete_documents AFTER DELETE ON folder
     BEGIN UPDATE note_document SET folder_id = NULL WHERE folder_id = OLD.id; END",
];

/// Step 3: reading plans (FEATURES B18, milestone 0.6). `start_day` is the calendar day of plan day 1 as days
/// since 1970-01-01 (the same in every time zone, like `startedAt` of Socinus Bible); a paused plan has
/// `active = 0`. Completed days are kept per plan.
const V3: &[&str] = &[
    "CREATE TABLE plan_state (
       plan_id    TEXT PRIMARY KEY CHECK (length(plan_id) BETWEEN 1 AND 64),
       start_day  INTEGER NOT NULL,
       active     INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
       updated_at INTEGER NOT NULL)",
    "CREATE TABLE plan_day (
       plan_id      TEXT NOT NULL,
       day          INTEGER NOT NULL CHECK (day >= 1),
       completed_at INTEGER NOT NULL,
       PRIMARY KEY (plan_id, day))",
    "CREATE TRIGGER plan_state_delete_days AFTER DELETE ON plan_state
     BEGIN DELETE FROM plan_day WHERE plan_id = OLD.plan_id; END",
];

/// Step 4: stable item ids for study packs (FEATURES N53, `user::pack`) and `socinusstudio://note/…`
/// links. Local row ids differ between installations; a `uid` (random, hex) travels with an item.
/// An item may carry several uids (its own and those of packs it was matched with on import).
const V4: &[&str] = &[
    "CREATE TABLE item_uid (
       owner    TEXT NOT NULL CHECK (owner IN ('document', 'note', 'highlight', 'collection')),
       uid      TEXT NOT NULL CHECK (length(uid) BETWEEN 8 AND 64),
       owner_id INTEGER NOT NULL,
       PRIMARY KEY (owner, uid))",
    "CREATE INDEX item_uid_owner_idx ON item_uid (owner, owner_id)",
    "CREATE TRIGGER item_uid_document AFTER DELETE ON note_document
     BEGIN DELETE FROM item_uid WHERE owner = 'document' AND owner_id = OLD.id; END",
    "CREATE TRIGGER item_uid_note AFTER DELETE ON note
     BEGIN DELETE FROM item_uid WHERE owner = 'note' AND owner_id = OLD.id; END",
    "CREATE TRIGGER item_uid_highlight AFTER DELETE ON highlight
     BEGIN DELETE FROM item_uid WHERE owner = 'highlight' AND owner_id = OLD.id; END",
    "CREATE TRIGGER item_uid_collection AFTER DELETE ON collection
     BEGIN DELETE FROM item_uid WHERE owner = 'collection' AND owner_id = OLD.id; END",
];
/// Step 5: objection trainer (FEATURES N01): SM-2 state per card (`<dossier id>:f|r`), days since
/// 1970-01-01 as in reading plans (`user::drill`).
const V5: &[&str] = &["CREATE TABLE drill_card (
       card_id       TEXT PRIMARY KEY CHECK (length(card_id) BETWEEN 3 AND 80),
       ease          REAL NOT NULL CHECK (ease BETWEEN 1.3 AND 5.0),
       interval_days INTEGER NOT NULL CHECK (interval_days >= 0),
       reps          INTEGER NOT NULL CHECK (reps >= 0),
       lapses        INTEGER NOT NULL CHECK (lapses >= 0),
       due_day       INTEGER NOT NULL,
       last_day      INTEGER NOT NULL,
       last_grade    INTEGER NOT NULL CHECK (last_grade BETWEEN 0 AND 3),
       updated_at    INTEGER NOT NULL)"];

/// The `history` table with ids that are never reused (`AUTOINCREMENT`), so an undo journal entry
/// cannot meet a newer visit under the same id. Used by the F1 rebuild (`bookmarks::MIGRATION`).
pub(super) const HISTORY_AUTOINCREMENT: &str =
    concat!("CREATE TABLE history_new (id INTEGER PRIMARY KEY AUTOINCREMENT, ", anchor_cols!(), ", visited_at INTEGER NOT NULL, ", anchor_check!(), ")");

/// All steps in order; step n (1-based) = `MIGRATIONS[n - 1]`. V6: undo journal (`user::undo`).
pub const MIGRATIONS: &[&[&str]] = &[
    V1, V2, V3, V4, V5,
    super::undo::MIGRATION,         // V6 undo journal (U1)
    super::custom_plans::MIGRATION, // V7 custom reading plans (F7)
    super::prayer::MIGRATION,       // V8 prayer list (F6)
    super::memory::MIGRATION,       // V9 memory verses (F5)
    super::bookmarks::MIGRATION,    // V10 bookmark categories + history AUTOINCREMENT (F1)
    super::highlights::MIGRATION,   // V11 highlight colour names (F2)
    super::searches::MIGRATION,     // V12 saved searches (F10)
    super::bookbuilder::MIGRATION,  // V13 book builder (F17)
    super::links::MIGRATION,        // V14 derived link index of documents (0.4.0, never journaled or synced)
    crate::sync::db::MIGRATION,     // V15 sync mirror and capture (0.4.0)
    super::ranges::MIGRATION,       // V16 named search ranges (0.4.0, V040-ACCORDANCE #4; local, not synced)
    super::preaching::MIGRATION,    // V17 preaching log and stream/presentation session marks (N20, A4; local, not synced)
    super::topicpaths::MIGRATION,   // V18 own topic paths (A7; local, not synced)
    super::illustrations::MIGRATION, // V19 illustration library of the sermon editor (L64; local, not synced)
    super::trainer::MIGRATION,       // V20 vocabulary and parsing trainer (N13; local, not synced)
    super::lists::MIGRATION,         // V21 verse list notes, headings and smart lists (B5; local, not synced)
    super::quiz::MIGRATION,          // V22 Bible quizzes (N25/A9; local, not synced)
    super::crosslinks::MIGRATION,    // V23 own cross references and chains (A1; local, not synced)
    super::reading::MIGRATION,       // V24 reading progress and coverage (A2)
    super::reading::MIGRATION_SYNC,  // V25 readings of other devices (source `sync`, sync format 1.2)
    // 1.0.0 features
    super::audiobooks::MIGRATION,    // V26 audiobook library and listening statistics (AB1; app FORMAT.md steps 8 and 11)
    super::custom_plans::app::MIGRATION, // V27 reading plans of Socinus Bible, synced read-only (PH2, sync format §7.10)
    crate::audiobooks::sync::MIGRATION, // V28 audiobook positions of every device (AB4, sync format §7.11)
];

/// Current schema version.
pub fn current_version() -> i64 {
    MIGRATIONS.len() as i64
}
