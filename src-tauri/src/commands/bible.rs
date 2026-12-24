//! Bibeltexte: Ausgaben, Bücher, Kapitel, Strong-Einträge.

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use tauri::State;

use crate::commands::wordstudy::text::{strong_text, LText, Lang, WordText};
use crate::commands::blocking;
use crate::content::{ContentError, ContentStore, Db, Result};
use crate::AppState;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentStatus {
    pub ok: bool,
    pub error: Option<String>,
    pub build_id: Option<String>,
    pub files: Vec<Db>,
    /// The open data package (ADR 0006): "available", "pending" (being checked), "unavailable"
    /// (missing or refused; reason in `open_data_error`) or "absent" (an old Bible without one).
    pub open_data: &'static str,
    pub open_data_error: Option<String>,
}

/// Emitted to every window when the background check of the open data package is done (payload:
/// available or not); panels reading open data load again.
pub const OPEN_DATA_EVENT: &str = "open-data-changed";

#[tauri::command]
pub fn content_status(state: State<'_, AppState>) -> ContentStatus {
    match state.content.read().as_ref() {
        Some(store) => {
            let open_data_error = store.open_data_error();
            ContentStatus {
                ok: true,
                error: None,
                build_id: crate::keys::build_id().map(str::to_string),
                files: store.loaded(),
                open_data: if store.open_data() {
                    "available"
                } else if store.open_data_pending() {
                    "pending"
                } else if open_data_error.is_some() {
                    "unavailable"
                } else {
                    "absent"
                },
                open_data_error,
            }
        }
        None => ContentStatus { ok: false, error: state.content_error.read().clone(), build_id: None, files: vec![], open_data: "absent", open_data_error: None },
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct VersionInfo {
    pub code: String,
    pub lang: String,
    pub title: String,
    pub license: String,
    pub attribution: String,
    /// Protected text (export rule with limits). Always `false` since 2026-12-14: the Racovian NT
    /// is free; the field stays for the serialized shape.
    pub protected: bool,
    pub testaments: Vec<String>,
    /// Imported by the user (module manager); `short` is its label in version lists.
    pub module: bool,
    pub short: String,
}

/// Wo eine Ausgabe liegt: Datei und `version.id`.
pub fn locate_version(code: &str) -> Db {
    match code {
        "RNT1630" => Db::Library,
        "M_LXXG" => Db::LxxGrc,
        "M_LXXE" => Db::LxxEn,
        // Imported Bibles; unknown or disabled codes resolve to a slot that reports "not installed".
        c if crate::modules::is_module_code(c) => Db::Module(crate::modules::bible_slot(c).unwrap_or(0)),
        _ if crate::content::editions::edition(code).is_some() => Db::Bibles,
        _ => Db::Bible,
    }
}

/// Free full Bible (not a module): the editions of `bible.szdb` and `bibles.szdb` and the Racovian
/// NT 1630 (which lives in `library.szdb`).
pub fn is_free_bible(code: &str) -> bool {
    matches!(locate_version(code), Db::Bible | Db::Bibles | Db::Library)
}

/// Files that hold Bible editions, in the order of the version list.
pub const VERSION_DBS: [Db; 5] = [Db::Bible, Db::Library, Db::LxxGrc, Db::LxxEn, Db::Bibles];

pub fn version_id(conn: &Connection, code: &str) -> Result<i64> {
    conn.query_row("SELECT id FROM version WHERE code = ?1", [code], |r| r.get(0))
        .optional()?
        .ok_or_else(|| ContentError::Other(format!("Ausgabe {code} unbekannt")))
}

#[tauri::command]
pub async fn list_versions(state: State<'_, AppState>) -> Result<Vec<VersionInfo>> {
    let store = state.store()?;
    blocking(move || versions_in(&store)).await
}

/// All Bible editions of the opened packages, in file order.
pub fn versions_in(store: &ContentStore) -> Result<Vec<VersionInfo>> {
    let mut out = Vec::new();
    for db in VERSION_DBS {
        if !store.has(db) {
            continue;
        }
        store.with(db, |c| {
            let mut stmt = c.prepare(
                "SELECT v.code, v.lang, v.title, v.license_text, v.attribution,
                        (SELECT group_concat(DISTINCT b.testament) FROM verse x JOIN book b ON b.id = x.local_book
                          WHERE x.version_id = v.id AND x.local_chapter = 1 AND x.local_verse = 1)
                   FROM version v ORDER BY v.id",
            )?;
            let rows = stmt.query_map([], |r| {
                let code: String = r.get(0)?;
                let t: Option<String> = r.get(5)?;
                Ok(VersionInfo {
                    protected: false,
                    code,
                    lang: r.get(1)?,
                    title: r.get(2)?,
                    license: r.get(3)?,
                    attribution: r.get(4)?,
                    testaments: t.unwrap_or_default().split(',').filter(|s| !s.is_empty()).map(str::to_string).collect(),
                    module: false,
                    short: String::new(),
                })
            })?;
            for row in rows {
                out.push(row?);
            }
            Ok(())
        })?;
    }
    for m in crate::modules::enabled_bibles() {
        out.push(VersionInfo {
            code: m.code,
            lang: m.lang,
            title: m.title,
            license: m.license,
            attribution: m.author,
            protected: false,
            testaments: m.stats.testaments,
            module: true,
            short: m.short,
        });
    }
    Ok(out)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookInfo {
    pub book: i64,
    pub osis: String,
    pub testament: String,
    pub name_de: String,
    pub name_en: String,
    pub abbr_de: String,
    pub abbr_en: String,
    /// Name in der Sprache der Ausgabe, falls die Datei eigene Buchnamen führt (Biblia Gdańska).
    pub name_local: Option<String>,
    /// The edition's own short form (MyBible `short_name`), if it differs from `name_local`.
    pub abbr_local: Option<String>,
    pub chapter_count: i64,
}

fn has_table(c: &Connection, name: &str) -> bool {
    c.query_row("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1", [name], |_| Ok(()))
        .optional()
        .ok()
        .flatten()
        .is_some()
}

#[tauri::command]
pub async fn list_books(state: State<'_, AppState>, version: String) -> Result<Vec<BookInfo>> {
    let store = state.store()?;
    blocking(move || {
        store.with(locate_version(&version), |c| {
            let vid = version_id(c, &version)?;
            let (local, local_abbr) = if has_table(c, "book_name") {
                (
                    "(SELECT n.name FROM book_name n WHERE n.book_id = b.id AND n.lang = (SELECT lang FROM version WHERE id = ?1))",
                    "(SELECT NULLIF(trim(n.abbr), trim(n.name)) FROM book_name n WHERE n.book_id = b.id AND n.lang = (SELECT lang FROM version WHERE id = ?1))",
                )
            } else {
                ("NULL", "NULL")
            };
            let sql = format!(
                "SELECT b.id, b.osis, b.testament, b.name_de, b.name_en, b.abbr_de, b.abbr_en, {local},
                        (SELECT max(v.local_chapter) FROM verse v WHERE v.version_id = ?1 AND v.local_book = b.id), {local_abbr}
                   FROM book b
                  WHERE EXISTS (SELECT 1 FROM verse v WHERE v.version_id = ?1 AND v.local_book = b.id)
                  ORDER BY b.id"
            );
            let mut stmt = c.prepare(&sql)?;
            let rows = stmt.query_map([vid], |r| {
                let book: i64 = r.get(0)?;
                let (abbr_de, abbr_en) = match crate::modules::canon::display_abbr(book) {
                    Some((de, en)) => (de.to_string(), en.to_string()),
                    None => (r.get(5)?, r.get(6)?),
                };
                Ok(BookInfo {
                    book,
                    osis: r.get(1)?,
                    testament: r.get(2)?,
                    name_de: r.get(3)?,
                    name_en: r.get(4)?,
                    abbr_de,
                    abbr_en,
                    name_local: r.get(7).ok().flatten(),
                    abbr_local: r.get::<_, Option<String>>(9).ok().flatten().filter(|a| !a.is_empty()),
                    chapter_count: r.get(8)?,
                })
            })?;
            Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
        })
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerseRow {
    pub book: i64,
    pub chapter: i64,
    pub verse: i64,
    pub canon_id: i64,
    pub text: String,
    /// Kompakte Token-Kodierung (ADR 0004 der App), dekodiert in `src/core/tokens.ts`.
    pub tokens_json: String,
}

#[tauri::command]
pub async fn get_chapter(state: State<'_, AppState>, webview: tauri::Webview, version: String, book: i64, chapter: i64) -> Result<Vec<VerseRow>> {
    // The Live Studio puts what it reads on air: only free editions there (QA1 I6).
    crate::live::bridge::check_chapter_read(webview.label(), &version)?;
    let store = state.store()?;
    blocking(move || {
        store.with(locate_version(&version), |c| {
            let vid = version_id(c, &version)?;
            let mut stmt = c.prepare_cached(
                "SELECT local_book, local_chapter, local_verse, canon_id, text, tokens_json
                   FROM verse WHERE version_id = ?1 AND local_book = ?2 AND local_chapter = ?3
                  ORDER BY local_verse",
            )?;
            let rows = stmt.query_map(params![vid, book, chapter], |r| {
                Ok(VerseRow {
                    book: r.get(0)?,
                    chapter: r.get(1)?,
                    verse: r.get(2)?,
                    canon_id: r.get(3)?,
                    text: r.get(4)?,
                    tokens_json: r.get(5)?,
                })
            })?;
            Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
        })
    })
    .await
}


#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StrongEntry {
    pub testament: String,
    pub number: i64,
    pub lemma: Option<String>,
    pub translit: Option<String>,
    pub pronunciation: Option<String>,
    pub gloss_en: Option<String>,
    pub def_en: Option<String>,
    pub gloss_de: Option<String>,
    pub def_de: Option<String>,
    pub stats_json: Option<String>,
    /// Gloss and definition in the requested language, field by field with fallback flag.
    pub gloss: Option<LText>,
    pub def: Option<LText>,
}

pub fn strong_entry_in(store: &ContentStore, testament: &str, number: i64, lang: Lang) -> Result<Option<StrongEntry>> {
    store.with(Db::Bible, |c| {
        let entry = c
            .query_row(
                "SELECT testament, number, lemma, translit, pronunciation, gloss_en, def_en, gloss_de, def_de, stats_json
                   FROM strong WHERE testament = ?1 AND number = ?2",
                params![testament, number],
                |r| {
                    Ok(StrongEntry {
                        testament: r.get(0)?,
                        number: r.get(1)?,
                        lemma: r.get(2)?,
                        translit: r.get(3)?,
                        pronunciation: r.get(4)?,
                        gloss_en: r.get(5)?,
                        def_en: r.get(6)?,
                        gloss_de: r.get(7)?,
                        def_de: r.get(8)?,
                        stats_json: r.get(9)?,
                        gloss: None,
                        def: None,
                    })
                },
            )
            .optional()?;
        let Some(mut e) = entry else { return Ok(None) };
        (e.gloss, e.def) = strong_text(c, lang, testament, number)?;
        Ok(Some(e))
    })
}

#[tauri::command]
pub async fn get_strong(state: State<'_, AppState>, testament: String, number: i64, lang: Option<Lang>) -> Result<Option<StrongEntry>> {
    let store = state.store()?;
    blocking(move || strong_entry_in(&store, &testament, number, lang.unwrap_or(Lang::En))).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SrcWord {
    pub id: i64,
    pub testament: String,
    pub canon_id: i64,
    pub ordinal: i64,
    pub surface: String,
    pub strong: Option<i64>,
    pub morph: Option<String>,
    pub gloss_en: Option<String>,
    /// Context gloss and morphology label in the requested language (fallback flagged).
    pub gloss: Option<LText>,
    pub morph_label: Option<LText>,
}

pub fn src_words_in(store: &ContentStore, ids: &[i64], lang: Lang) -> Result<Vec<SrcWord>> {
    if ids.len() > 2000 {
        return Err(ContentError::Other("zu viele Wörter je Aufruf".into()));
    }
    store.with(Db::Bible, |c| {
        let mut words = WordText::new(c, lang);
        let mut stmt = c.prepare_cached(
            "SELECT id, testament, canon_id, ordinal, surface, strong, morph, gloss_en FROM src_word WHERE id = ?1",
        )?;
        let mut out = Vec::with_capacity(ids.len());
        for id in ids {
            if let Some(mut w) = stmt
                .query_row([id], |r| {
                    Ok(SrcWord {
                        id: r.get(0)?,
                        testament: r.get(1)?,
                        canon_id: r.get(2)?,
                        ordinal: r.get(3)?,
                        surface: r.get(4)?,
                        strong: r.get(5)?,
                        morph: r.get(6)?,
                        gloss_en: r.get(7)?,
                        gloss: None,
                        morph_label: None,
                    })
                })
                .optional()?
            {
                w.gloss = words.word_gloss(&w.testament, w.strong, w.gloss_en.as_deref(), w.morph.as_deref())?;
                w.morph_label = match &w.morph {
                    Some(m) => words.morph(&w.testament, m)?,
                    None => None,
                };
                out.push(w);
            }
        }
        Ok(out)
    })
}

/// Grundtextwörter zu `src_word.id` (aus den Tokens eines Verses). Höchstens 2000 je Aufruf.
#[tauri::command]
pub async fn get_src_words(state: State<'_, AppState>, ids: Vec<i64>, lang: Option<Lang>) -> Result<Vec<SrcWord>> {
    let store = state.store()?;
    blocking(move || src_words_in(&store, &ids, lang.unwrap_or(Lang::En))).await
}
