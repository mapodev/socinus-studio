//! Study packs (`.sstudy`, FEATURES N53, `user::pack`) and the uids behind `socinusstudio://note/…`
//! links (N45).
//!
//! Export: the frontend names the items (local ids, deck ids); Rust builds the pack, sanitizes
//! documents and decks again and writes it to a file chosen in the system dialog.
//! Import: a file from the open dialog, the OS (double-click, `deeplink` inbox) or a drop on the
//! window (only `.sstudy` paths are read) is parsed and compared with the local data; the preview
//! stays in Rust until the user confirms, then it is applied in one transaction.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use parking_lot::Mutex;
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager, State, Webview};
use tauri_plugin_dialog::DialogExt;

use crate::commands::slides::{decks_dir, list_decks_in, sanitize_deck, save_deck_in, valid_deck_id, DeckMeta};
use crate::user::model::{self, DocumentFilter};
use crate::user::pack::{self, Applied, Choice, Entry, Pack, PackDeck, Selection};
use crate::user::{Anchor, Result, UserError, UserStore};

/// The pack shown in the import preview (one at a time; a new preview replaces it).
static PENDING: Mutex<Option<Pack>> = Mutex::new(None);

fn require_workspace(webview: &Webview) -> Result<()> {
    if crate::windows::is_workspace_label(webview.label()) {
        Ok(())
    } else {
        Err(UserError::Invalid("only workspace windows may use study packs".into()))
    }
}

fn generator() -> String {
    format!("Socinus Studio {}", env!("CARGO_PKG_VERSION"))
}

/// A saved deck, sanitized (work quotes and protected verses lose their text).
fn load_deck(dir: &Path, id: &str) -> Result<Value> {
    if !valid_deck_id(id) {
        return Err(UserError::Invalid("invalid deck id".into()));
    }
    let path = dir.join(format!("{id}.json"));
    let bytes = crate::fileio::read_capped(&path, 4 * 1024 * 1024).map_err(|e| if crate::fileio::is_too_large(&e) { UserError::Invalid("deck too large".into()) } else { e.into() })?;
    let mut deck: Value = serde_json::from_slice(&bytes).map_err(|e| UserError::Invalid(e.to_string()))?;
    sanitize_deck(&mut deck)?;
    Ok(deck)
}

/// Builds the pack for a selection: user data from `c`, decks from `decks_dir` (sanitized here).
pub fn assemble(c: &rusqlite::Connection, sel: &Selection, decks_dir: &Path) -> Result<Pack> {
    let mut decks = Vec::with_capacity(sel.decks.len());
    for id in &sel.decks {
        if !pack::valid_uid(id) {
            return Err(UserError::Invalid("deck id not usable in a study pack".into()));
        }
        decks.push(PackDeck { uid: id.clone(), deck: load_deck(decks_dir, id)? });
    }
    pack::build(c, sel, decks, &generator())
}

/// Reads a pack file and makes its decks safe (sanitized, usable ids).
pub fn read_pack(path: &Path) -> Result<Pack> {
    let bytes = crate::fileio::read_capped(path, pack::MAX_FILE_BYTES).map_err(|e| {
        if crate::fileio::is_too_large(&e) {
            UserError::Invalid("study pack too large".into())
        } else {
            e.into()
        }
    })?;
    let mut p = pack::parse(&bytes)?;
    for d in &mut p.decks {
        if !valid_deck_id(&d.uid) || !d.deck.is_object() {
            return Err(UserError::Invalid("study pack has an invalid slide deck".into()));
        }
        sanitize_deck(&mut d.deck)?;
        if let Some(obj) = d.deck.as_object_mut() {
            obj.insert("id".into(), Value::String(d.uid.clone()));
        }
    }
    Ok(p)
}

/// The saved decks that a pack's decks would meet (by id).
fn local_decks(dir: &Path, p: &Pack) -> HashMap<String, Value> {
    p.decks.iter().filter_map(|d| load_deck(dir, &d.uid).ok().map(|v| (d.uid.clone(), v))).collect()
}

// ---------------------------------------------------------------------------------------------
// Export

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogDocument {
    pub id: i64,
    pub title: String,
    pub kind: String,
    pub updated_at: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogMark {
    pub id: i64,
    pub anchor: Anchor,
    /// Note: beginning of the body; highlight: colour.
    pub text: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogList {
    pub id: i64,
    pub name: String,
    pub item_count: i64,
}

/// Everything that can go into a pack (for the export dialog).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Catalog {
    pub documents: Vec<CatalogDocument>,
    pub notes: Vec<CatalogMark>,
    pub highlights: Vec<CatalogMark>,
    pub collections: Vec<CatalogList>,
    pub decks: Vec<DeckMeta>,
}

fn short(s: &str) -> String {
    let flat = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() > 90 {
        format!("{} …", flat.chars().take(90).collect::<String>())
    } else {
        flat
    }
}

#[tauri::command]
pub fn pack_catalog(app: AppHandle, webview: Webview, store: State<'_, UserStore>) -> Result<Catalog> {
    require_workspace(&webview)?;
    let decks = decks_dir(&app).map(|d| list_decks_in(&d)).unwrap_or_default().into_iter().filter(|d| pack::valid_uid(&d.id)).collect();
    store.with(|c| {
        Ok(Catalog {
            documents: model::list_documents(c, &DocumentFilter::default())?
                .into_iter()
                .map(|d| CatalogDocument { id: d.id, title: d.title, kind: d.kind, updated_at: d.updated_at })
                .collect(),
            notes: model::all_notes(c)?.into_iter().map(|n| CatalogMark { id: n.id, anchor: n.anchor, text: short(&n.body) }).collect(),
            highlights: model::all_highlights(c)?.into_iter().map(|h| CatalogMark { id: h.id, anchor: h.anchor, text: h.color }).collect(),
            collections: model::list_collections(c)?.into_iter().map(|l| CatalogList { id: l.id, name: l.name, item_count: l.item_count }).collect(),
            decks,
        })
    })
}

fn file_name(title: &str) -> String {
    let clean: String = title.chars().filter(|c| !matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')).collect();
    let clean = clean.trim();
    format!("{}.{}", if clean.is_empty() { "Study pack" } else { clean }, pack::EXTENSION)
}

/// Writes the chosen items as a pack; returns the path, or `None` when the dialog was cancelled.
#[tauri::command]
pub async fn pack_export(app: AppHandle, webview: Webview, selection: Selection) -> Result<Option<String>> {
    require_workspace(&webview)?;
    // the store waits for its mutex and the dialog for the user: both off the async worker
    crate::commands::user::blocking(move || export_pack(&app, &selection)).await
}

fn export_pack(app: &AppHandle, selection: &Selection) -> Result<Option<String>> {
    let store = app.state::<UserStore>();
    let dir = decks_dir(app)?;
    let p = store.with(|c| assemble(c, selection, &dir))?;
    if p.item_count() == 0 {
        return Err(UserError::Invalid("nothing selected".into()));
    }
    let bytes = pack::to_bytes(&p)?;
    let Some(path) = app
        .dialog()
        .file()
        .add_filter("Socinus Studio study pack", &[pack::EXTENSION])
        .set_file_name(file_name(&p.title))
        .blocking_save_file()
    else {
        return Ok(None);
    };
    let path: PathBuf = path.into_path().map_err(|e| UserError::Invalid(e.to_string()))?;
    // Never over a file the dialog did not confirm (`approved::write_dialog_file`).
    let path = crate::commands::approved::write_dialog_file(path, pack::EXTENSION, &bytes).map_err(UserError::Invalid)?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

// ---------------------------------------------------------------------------------------------
// Import

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    /// File name.
    pub name: String,
    pub title: String,
    pub generator: String,
    pub created_at: i64,
    pub entries: Vec<Entry>,
}

fn is_pack(p: &std::path::Path) -> bool {
    p.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case(pack::EXTENSION))
}

/// The approved study pack `path` names: one the OS opened with the app, the user dropped onto a
/// window or chose in the dialog in this run (`commands::approved`, ADR 0009; QA 0.4.0 R2-N7).
fn approved_pack(path: &str) -> Result<PathBuf> {
    if !is_pack(std::path::Path::new(path)) {
        return Err(UserError::Invalid("not a study pack (.sstudy)".into()));
    }
    crate::commands::approved::lookup(path, is_pack).ok_or_else(|| UserError::Invalid("[pack-unapproved] open the study pack again".into()))
}

/// Opens a pack and compares it with the local data. `path`: a file the OS opened or the user
/// dropped (approved in Rust, must end in `.sstudy`); without it the open dialog asks, opened at
/// `hint` (a pack to open again) when given. `None` = cancelled.
#[tauri::command]
pub async fn pack_preview(app: AppHandle, webview: Webview, path: Option<String>, hint: Option<String>) -> Result<Option<Preview>> {
    require_workspace(&webview)?;
    crate::commands::user::blocking(move || preview_pack(&app, path, hint)).await
}

fn preview_pack(app: &AppHandle, path: Option<String>, hint: Option<String>) -> Result<Option<Preview>> {
    let store = app.state::<UserStore>();
    let path: PathBuf = match path {
        Some(p) => approved_pack(&p)?,
        None => {
            let dialog = app.dialog().file().add_filter("Socinus Studio study pack", &[pack::EXTENSION]);
            let Some(picked) = crate::commands::approved::start_at(dialog, hint.as_deref(), is_pack).blocking_pick_file() else {
                return Ok(None);
            };
            picked.into_path().map_err(|e| UserError::Invalid(e.to_string()))?
        }
    };
    let p = read_pack(&path)?;
    let dir = decks_dir(app)?;
    let entries = store.with(|c| pack::plan(c, &p, &local_decks(&dir, &p)))?;
    let preview = Preview {
        name: path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
        title: p.title.clone(),
        generator: p.generator.clone(),
        created_at: p.created_at,
        entries,
    };
    *PENDING.lock() = Some(p);
    Ok(Some(preview))
}

/// Imports the previewed pack with the user's choices (`<section>:<uid>` → choice).
#[tauri::command]
pub async fn pack_import(app: AppHandle, webview: Webview, choices: HashMap<String, Choice>) -> Result<Applied> {
    require_workspace(&webview)?;
    crate::commands::user::blocking(move || import_pack(&app, &choices)).await
}

fn import_pack(app: &AppHandle, choices: &HashMap<String, Choice>) -> Result<Applied> {
    let store = app.state::<UserStore>();
    let p = PENDING.lock().clone().ok_or_else(|| UserError::Invalid("no study pack opened".into()))?;
    let dir = decks_dir(app)?;
    // Compare again: the data may have changed since the preview.
    // One undoable action (deck files written below are not part of it).
    let act = crate::user::undo::Act::new("undo.pack.import").arg("title", p.title.as_str());
    let (applied, decks) = crate::commands::undo::undoable_mut(app, &store, "all", act, |c| {
        let plan = pack::plan(c, &p, &local_decks(&dir, &p))?;
        pack::apply(c, &p, &plan, choices)
    })?;
    for d in decks {
        save_deck_in(&dir, &d.id, d.deck)?;
    }
    *PENDING.lock() = None;
    Ok(applied)
}

/// Forgets the previewed pack (dialog closed).
#[tauri::command]
pub fn pack_cancel() {
    *PENDING.lock() = None;
}

// ---------------------------------------------------------------------------------------------
// Note links

/// The stable id of a document (for `socinusstudio://note/<uid>`).
#[tauri::command]
pub fn user_document_uid(store: State<'_, UserStore>, id: i64) -> Result<String> {
    store.with(|c| {
        model::get_document(c, id)?;
        pack::ensure_uid(c, pack::OWNER_DOCUMENT, id)
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentRef {
    pub id: i64,
    pub kind: String,
    pub title: String,
}

/// The local document behind a note link, if this installation has it.
#[tauri::command]
pub fn user_document_by_uid(store: State<'_, UserStore>, uid: String) -> Result<Option<DocumentRef>> {
    if !pack::valid_uid(&uid) {
        return Ok(None);
    }
    store.with(|c| match pack::find_uid(c, pack::OWNER_DOCUMENT, &uid)? {
        Some(id) => {
            let d = model::get_document(c, id)?;
            Ok(Some(DocumentRef { id, kind: d.kind, title: d.title }))
        }
        None => Ok(None),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// QA 0.4.0 R2-N7: the preview reads only packs the OS handed over or the user dropped.
    #[test]
    fn only_approved_packs_are_previewed() {
        let dir = std::env::temp_dir().join(format!("pack-approve-{}", std::process::id()));
        let dropped = dir.join("Kurs.sstudy");
        let named = dir.join("Other.sstudy");
        assert!(approved_pack(dropped.to_str().unwrap()).is_err(), "not approved yet");
        crate::commands::approved::approve(&[dropped.clone(), dir.join("notes.md")]);
        assert_eq!(approved_pack(dropped.to_str().unwrap()).unwrap(), dropped);
        assert!(approved_pack(named.to_str().unwrap()).unwrap_err().to_string().contains("[pack-unapproved]"));
        assert!(approved_pack(dir.join("notes.md").to_str().unwrap()).is_err());
        // A pack opened with the app (deep link / file association) is approved on arrival.
        let opened = dir.join("Geöffnet.sstudy");
        crate::deeplink::Inbox::default().push([crate::deeplink::Incoming::Pack { path: opened.to_string_lossy().into_owned() }]);
        assert!(approved_pack(opened.to_str().unwrap()).is_ok());
    }
    use crate::user::open_memory;
    use serde_json::json;

    /// QA 0.4.0 R2-N6: a pack path that is a FIFO fails at once instead of blocking the import.
    #[cfg(unix)]
    #[test]
    fn a_fifo_as_pack_file_fails_without_blocking() {
        let p = crate::fileio::test_support::fifo("pack");
        assert_eq!(crate::fileio::test_support::within_2s(move || read_pack(&p).is_err()), Some(true));
    }

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sozzini-pack-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A deck file as an older or tampered build could have written it: with quote text.
    fn write_raw_deck(dir: &Path, id: &str) {
        let deck = json!({"version":1,"id":id,"title":"Sozzini","style":"paper","format":"16:9","createdAt":1,"updatedAt":2,"slides":[
            {"id":"a","kind":"quote","notes":"","text":"GEHEIMES WERKZITAT","source":{"workId":3,"blockId":7}},
            {"id":"b","kind":"verse","protected":true,"notes":"","text":"RNT-GEHEIM","reference":"Joh 3,16"},
            {"id":"c","kind":"compare","notes":"","reference":"Joh 1,1","columns":[{"version":"RNT1630","protected":true,"text":"RNT-SPALTE-GEHEIM","source":{}},{"version":"KJV","protected":false,"text":"In the beginning","source":{}}]},
            {"id":"d","kind":"verse","notes":"","text":"Also hat Gott die Welt geliebt","reference":"Joh 3,16"}]});
        std::fs::write(dir.join(format!("{id}.json")), serde_json::to_vec(&deck).unwrap()).unwrap();
    }

    #[test]
    fn exported_pack_contains_no_protected_text() {
        let dir = temp_dir("export");
        write_raw_deck(&dir, "deck-geheim-01");
        let c = open_memory().unwrap();
        c.execute(
            "INSERT INTO note_document (title, kind, doc_json, plain_text, created_at, updated_at) VALUES ('Zitat', 'note', ?1, 'GEHEIM', 1, 1)",
            [json!({"type":"doc","content":[{"type":"verseEmbed","attrs":{"anchor":{"type":"work","workSlug":"k","lang":"de","blockId":1,"charStart":0,"charEnd":9},"quote":"GEHEIM-ATTR"},"content":[{"type":"text","text":"GEHEIMER WERKTEXT"}]}]}).to_string()],
        )
        .unwrap();
        let doc_id = c.last_insert_rowid();
        let sel = Selection { title: "Kurs".into(), documents: vec![doc_id], decks: vec!["deck-geheim-01".into()], ..Selection::default() };
        let p = assemble(&c, &sel, &dir).unwrap();
        let text = String::from_utf8(pack::to_bytes(&p).unwrap()).unwrap();
        assert!(!text.contains("GEHEIM"), "{text}");
        // Free texts and references stay.
        assert!(text.contains("Also hat Gott die Welt geliebt"));
        assert!(text.contains("In the beginning"));
        assert!(text.contains("\"blockId\": 7"));
    }

    #[test]
    fn imported_decks_are_sanitized_and_round_trip() {
        let dir = temp_dir("import");
        write_raw_deck(&dir, "deck-geheim-02");
        let c = open_memory().unwrap();
        let sel = Selection { decks: vec!["deck-geheim-02".into()], ..Selection::default() };
        let mut p = assemble(&c, &sel, &dir).unwrap();
        // A forged pack puts the text back in.
        p.decks[0].deck["slides"][0]["text"] = json!("GEHEIMES WERKZITAT");
        let file = dir.join("kurs.sstudy");
        std::fs::write(&file, pack::to_bytes(&p).unwrap()).unwrap();
        let read = read_pack(&file).unwrap();
        assert!(!serde_json::to_string(&read).unwrap().contains("GEHEIM"));

        // Into a second installation: the deck is new, then the same.
        let other = temp_dir("import-other");
        let mut c2 = open_memory().unwrap();
        let plan = pack::plan(&c2, &read, &local_decks(&other, &read)).unwrap();
        assert_eq!(plan[0].status, pack::Status::New);
        let (_, decks) = pack::apply(&mut c2, &read, &plan, &HashMap::new()).unwrap();
        for d in decks {
            save_deck_in(&other, &d.id, d.deck).unwrap();
        }
        let again = pack::plan(&c2, &read, &local_decks(&other, &read)).unwrap();
        assert_eq!(again[0].status, pack::Status::Same);
    }

    /// The whole flow without dialogs: export to a file in one installation, read and preview it
    /// in another, import, then import the same file again.
    #[test]
    fn file_round_trip_between_two_installations() {
        let author_decks = temp_dir("author");
        write_raw_deck(&author_decks, "deck-kurs-0001");
        let mut author = open_memory().unwrap();
        let doc = model::create_document(
            &mut author,
            "note",
            None,
            "Römer 8",
            &json!({"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Gedanken"}]}]}),
            &[],
        )
        .unwrap();
        let list = model::create_collection(&author, "Der eine Gott", "").unwrap();
        let anchor = Anchor::Bible { version: None, canon_from: 46_008_006, canon_to: 46_008_006, word_from: None, word_to: None };
        model::add_item(&author, list.id, &anchor, "").unwrap();
        let sel = Selection { title: "Kurs".into(), documents: vec![doc.id], collections: vec![list.id], decks: vec!["deck-kurs-0001".into()], ..Selection::default() };
        let file = author_decks.join("Kurs.sstudy");
        std::fs::write(&file, pack::to_bytes(&assemble(&author, &sel, &author_decks).unwrap()).unwrap()).unwrap();

        let reader_decks = temp_dir("reader");
        let mut reader = open_memory().unwrap();
        let p = read_pack(&file).unwrap();
        assert_eq!(p.title, "Kurs");
        let plan = pack::plan(&reader, &p, &local_decks(&reader_decks, &p)).unwrap();
        assert!(plan.iter().all(|e| e.status == pack::Status::New));
        let (n, decks) = pack::apply(&mut reader, &p, &plan, &HashMap::new()).unwrap();
        for d in decks {
            save_deck_in(&reader_decks, &d.id, d.deck).unwrap();
        }
        assert_eq!(n.added, 3);
        assert_eq!(model::list_items(&reader, model::list_collections(&reader).unwrap()[0].id).unwrap().len(), 1);
        assert!(reader_decks.join("deck-kurs-0001.json").exists());
        assert!(!std::fs::read_to_string(reader_decks.join("deck-kurs-0001.json")).unwrap().contains("GEHEIM"));

        let again = pack::plan(&reader, &read_pack(&file).unwrap(), &local_decks(&reader_decks, &p)).unwrap();
        assert!(again.iter().all(|e| e.status == pack::Status::Same), "{again:?}");
    }

    #[test]
    fn file_names_are_safe() {
        assert_eq!(file_name("Hauskreis: Röm 8/1"), "Hauskreis Röm 81.sstudy");
        assert_eq!(file_name("  "), "Study pack.sstudy");
    }
}
