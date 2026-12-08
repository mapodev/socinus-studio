//! Commands of the quick lookup (`crate::quick`, FEATURES N44).
//!
//! The popup (`quick`) may only call `quick_lookup`, `quick_model`, `quick_hide` and `quick_open`;
//! the workspace windows manage the settings, send the tray contents and take pending targets.
//! Previews are bounded: one passage of at most `MAX_VERSES` verses (protected editions: one
//! chapter, `MAX_PROTECTED_VERSES`, counted as an RNT chapter by the read throttle, like the
//! reader), a few lexicon
//! entries and verse hits. Copying protected text goes through the guard (`share_protected`).

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State, Webview};

use crate::commands::bible::{is_free_bible, is_protected, locate_version, strong_entry_in};
use crate::commands::guide::{verses_in, PassageVerse};
use crate::commands::search::{bible_search, strong_entries, Alt, AltKind, Scope, SearchQuery, Seg};
use crate::commands::today::default_version;
use crate::commands::wordstudy::text::{lang_of, LText};
use crate::content::{ContentError, ContentStore, Result};
use crate::guard::{self, ReadKind};
use crate::quick::{self, tray::TrayModel, QuickSettings, QuickStatus, QuickTarget, POPUP_LABEL};
use crate::AppState;

/// Most verses of a free edition in one preview.
pub const MAX_VERSES: usize = 40;
/// Most verses of a protected edition in one preview (one chapter).
pub const MAX_PROTECTED_VERSES: usize = 12;
/// Lexicon entries and verse hits for a word.
pub const MAX_WORD_ENTRIES: i64 = 5;
pub const MAX_WORD_HITS: i64 = 5;
/// Longest definition sent (characters of lexicon markup; the popup shows the start of it).
pub const MAX_DEF_CHARS: usize = 4000;

fn workspace_only(webview: &Webview) -> std::result::Result<(), String> {
    if crate::windows::is_workspace_label(webview.label()) {
        Ok(())
    } else {
        Err("command only allowed in a workspace window".into())
    }
}

fn popup_or_workspace(webview: &Webview) -> std::result::Result<(), String> {
    if webview.label() == POPUP_LABEL || crate::windows::is_workspace_label(webview.label()) {
        Ok(())
    } else {
        Err("command not allowed in this window".into())
    }
}

fn popup_only(webview: &Webview) -> std::result::Result<(), String> {
    if webview.label() == POPUP_LABEL {
        Ok(())
    } else {
        Err("command only allowed in the quick-lookup window".into())
    }
}

// ---------------------------------------------------------------------------------------------
// Preview

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum LookupRequest {
    Passage { version: String, from: i64, to: i64 },
    Strong { testament: String, number: i64 },
    Word { version: String, text: String },
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickStrong {
    pub testament: String,
    pub number: i64,
    pub lemma: Option<String>,
    pub translit: Option<String>,
    pub gloss: Option<LText>,
    pub def: Option<LText>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickHit {
    pub canon_id: i64,
    pub segs: Vec<Seg>,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickPreview {
    /// The edition the verses are from (the requested one, or the language default when the
    /// requested one cannot be shown here).
    pub version: Option<String>,
    pub protected: bool,
    pub verses: Vec<PassageVerse>,
    /// The passage has more verses than shown.
    pub more: bool,
    pub strongs: Vec<QuickStrong>,
    pub hits: Vec<QuickHit>,
}

/// The edition a preview reads: the requested one when it is a free Bible or the Racovian NT,
/// else the free default of the UI language (imported modules are not previewed here).
pub fn preview_version(requested: &str, lang: &str) -> String {
    if !requested.is_empty() && (is_free_bible(requested) || is_protected(requested)) {
        requested.to_string()
    } else {
        default_version(lang).to_string()
    }
}

fn shorten(t: LText, max: usize) -> LText {
    if t.text.chars().count() <= max {
        return t;
    }
    let mut text: String = t.text.chars().take(max).collect();
    if let Some(cut) = text.rfind(' ') {
        text.truncate(cut);
    }
    text.push('…');
    LText { text, ..t }
}

/// A preview of the protected edition costs what the reader pays for opening the chapter: the
/// popup must not be a cheaper way through the Racovian NT than the reader.
fn charge_protected_preview() -> Result<()> {
    guard::check_read(ReadKind::RntChapter, 1)
}

fn passage_preview(store: &ContentStore, requested: &str, lang: &str, from: i64, to: i64) -> Result<QuickPreview> {
    if !(QuickTarget::Passage { from, to }).is_valid() {
        return Err(ContentError::Other("invalid passage".into()));
    }
    let mut version = preview_version(requested, lang);
    if is_protected(&version) {
        // One chapter of the protected edition, counted against the read throttle.
        let chapter_end = (from / 1000) * 1000 + 999;
        charge_protected_preview()?;
        let mut verses = store.with(locate_version(&version), |c| verses_in(c, &version, from, to.min(chapter_end), MAX_PROTECTED_VERSES + 1))?;
        let more = verses.len() > MAX_PROTECTED_VERSES || to > chapter_end;
        verses.truncate(MAX_PROTECTED_VERSES);
        return Ok(QuickPreview { version: Some(version), protected: true, verses, more, ..Default::default() });
    }
    let read = |v: &str| store.with(locate_version(v), |c| verses_in(c, v, from, to, MAX_VERSES + 1));
    let mut verses = match read(&version) {
        Ok(v) => v,
        // An optional edition that is not installed: the default of the language.
        Err(_) if version != default_version(lang) => {
            version = default_version(lang).to_string();
            read(&version)?
        }
        Err(e) => return Err(e),
    };
    let more = verses.len() > MAX_VERSES;
    verses.truncate(MAX_VERSES);
    Ok(QuickPreview { version: Some(version), protected: false, verses, more, ..Default::default() })
}

fn strong_preview(store: &ContentStore, testament: &str, number: i64, lang: &str) -> Result<QuickPreview> {
    if !(QuickTarget::Strong { testament: testament.into(), number }).is_valid() {
        return Err(ContentError::Other("invalid Strong number".into()));
    }
    let entry = strong_entry_in(store, testament, number, lang_of(lang))?;
    let strongs = entry
        .map(|e| QuickStrong {
            testament: e.testament,
            number: e.number,
            lemma: e.lemma,
            translit: e.translit,
            gloss: e.gloss,
            def: e.def.map(|d| shorten(d, MAX_DEF_CHARS)),
        })
        .into_iter()
        .collect();
    Ok(QuickPreview { strongs, ..Default::default() })
}

fn word_preview(store: &ContentStore, requested: &str, text: &str, lang: &str) -> Result<QuickPreview> {
    if !(QuickTarget::Word { text: text.into() }).is_valid() {
        return Ok(QuickPreview::default());
    }
    let strongs = strong_entries(store, text, MAX_WORD_ENTRIES, lang_of(lang))?
        .into_iter()
        .map(|h| QuickStrong { testament: h.testament, number: h.number, lemma: h.lemma, translit: h.translit, gloss: h.gloss, def: None })
        .collect();
    // Verse hits only in free editions (no protected reads while typing).
    let version = match preview_version(requested, lang) {
        v if is_protected(&v) => default_version(lang).to_string(),
        v => v,
    };
    let query = SearchQuery { all: vec![vec![Alt { kind: AltKind::Term, text: text.trim().to_string() }]], ..Default::default() };
    let hits = bible_search(store, &version, &query, &Scope::default(), 0, MAX_WORD_HITS, false)
        .map(|page| page.hits.into_iter().map(|h| QuickHit { canon_id: h.canon_id, segs: h.segs }).collect())
        .unwrap_or_default();
    Ok(QuickPreview { version: Some(version), strongs, hits, ..Default::default() })
}

pub fn lookup_in(store: &ContentStore, request: &LookupRequest, lang: &str) -> Result<QuickPreview> {
    match request {
        LookupRequest::Passage { version, from, to } => passage_preview(store, version, lang, *from, *to),
        LookupRequest::Strong { testament, number } => strong_preview(store, testament, *number, lang),
        LookupRequest::Word { version, text } => word_preview(store, version, text, lang),
    }
}

/// Preview for the popup: verses, lexicon entries or verse hits.
#[tauri::command]
pub async fn quick_lookup(state: State<'_, AppState>, webview: Webview, request: LookupRequest, lang: String) -> Result<QuickPreview> {
    popup_or_workspace(&webview).map_err(ContentError::Other)?;
    lookup_in(&*state.store()?, &request, &lang)
}

// ---------------------------------------------------------------------------------------------
// Popup, tray and settings

/// The last tray contents (verse of the day, recent passages) for the empty popup.
#[tauri::command]
pub fn quick_model(app: AppHandle, webview: Webview) -> std::result::Result<TrayModel, String> {
    popup_or_workspace(&webview)?;
    Ok(app.state::<quick::Quick>().model.lock().clone())
}

/// Hides the popup; `give_back` returns the focus to the app the user came from.
#[tauri::command]
pub async fn quick_hide(app: AppHandle, webview: Webview, give_back: bool) -> std::result::Result<(), String> {
    popup_only(&webview)?;
    // AppKit (returning the focus to another app) wants the main thread.
    let handle = app.clone();
    app.run_on_main_thread(move || quick::hide_popup(&handle, give_back)).map_err(|e| e.to_string())
}

/// Opens a target in a workspace window (⌘/Ctrl+Enter in the popup).
#[tauri::command]
pub async fn quick_open(app: AppHandle, webview: Webview, target: QuickTarget) -> std::result::Result<(), String> {
    popup_only(&webview)?;
    if !target.is_valid() {
        return Err("invalid target".into());
    }
    let handle = app.clone();
    app.run_on_main_thread(move || quick::open_target(&handle, target)).map_err(|e| e.to_string())
}

/// Shows the popup (menu action in a workspace window).
#[tauri::command]
pub async fn quick_show(app: AppHandle, webview: Webview) -> std::result::Result<(), String> {
    workspace_only(&webview)?;
    let handle = app.clone();
    app.run_on_main_thread(move || quick::show_popup(&handle)).map_err(|e| e.to_string())
}

/// The target a lookup or tray entry left for a workspace window (taken once).
#[tauri::command]
pub fn quick_take_pending(app: AppHandle, webview: Webview) -> std::result::Result<Option<QuickTarget>, String> {
    workspace_only(&webview)?;
    Ok(app.state::<quick::Quick>().take_pending())
}

/// Tray contents in the UI language, sent by the workspace windows.
#[tauri::command]
pub fn quick_tray_update(app: AppHandle, webview: Webview, model: TrayModel) -> std::result::Result<(), String> {
    workspace_only(&webview)?;
    let model = model.sanitized();
    {
        let q = app.state::<quick::Quick>();
        let mut current = q.model.lock();
        if *current == model {
            return Ok(());
        }
        *current = model;
    }
    quick::tray::refresh(&app);
    Ok(())
}

#[tauri::command]
pub fn quick_status(app: AppHandle, webview: Webview) -> std::result::Result<QuickStatus, String> {
    workspace_only(&webview)?;
    Ok(quick::status(&app))
}

/// Saves and applies the settings; an unusable hotkey is reported and not saved.
#[tauri::command]
pub async fn quick_set(app: AppHandle, webview: Webview, settings: QuickSettings) -> std::result::Result<QuickStatus, String> {
    workspace_only(&webview)?;
    let handle = app.clone();
    // Hotkey and tray changes run on the main thread (required by the OS APIs).
    let (tx, rx) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(quick::update(&handle, settings));
    })
    .map_err(|e| e.to_string())?;
    let status = rx.recv().map_err(|e| e.to_string())?;
    let _ = tauri::Emitter::emit(&app, quick::SETTINGS_EVENT, ());
    Ok(status)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// RNT previews draw on the reader's RNT budget (40 chapters a minute), not the large excerpt
    /// pot (600 a minute).
    #[test]
    fn protected_previews_use_the_rnt_chapter_budget() {
        for _ in 0..40 {
            charge_protected_preview().unwrap();
        }
        assert!(charge_protected_preview().unwrap_err().to_string().starts_with("[read-pause:"));
        assert!(guard::check_read(ReadKind::RntChapter, 1).is_err(), "the reader shares the pause");
        assert!(guard::check_read(ReadKind::Excerpt, 1).is_ok());
    }

    #[test]
    fn previews_read_free_or_protected_bibles_only() {
        assert_eq!(preview_version("KJV", "en"), "KJV");
        assert_eq!(preview_version("RNT1630", "de"), "RNT1630");
        // Imported modules and unknown codes fall back to the free default of the language.
        assert_eq!(preview_version("U_ABC", "de"), "LUT1912");
        assert_eq!(preview_version("", "pl"), "PLBG");
        assert_eq!(preview_version("M_LXXG", "en"), "BSB");
    }

    #[test]
    fn long_definitions_are_cut_at_a_word() {
        let t = LText { text: "alpha beta gamma delta".into(), lang: "en", fallback: false };
        assert_eq!(shorten(t, 12).text, "alpha beta…");
        let short = LText { text: "love".into(), lang: "en", fallback: false };
        assert_eq!(shorten(short, 12).text, "love");
    }

    #[test]
    fn requests_parse_from_the_popup() {
        let r: LookupRequest = serde_json::from_str(r#"{"kind":"passage","version":"KJV","from":43003016,"to":43003016}"#).unwrap();
        assert!(matches!(r, LookupRequest::Passage { from: 43_003_016, .. }));
        let r: LookupRequest = serde_json::from_str(r#"{"kind":"strong","testament":"NT","number":26}"#).unwrap();
        assert!(matches!(r, LookupRequest::Strong { number: 26, .. }));
        let r: LookupRequest = serde_json::from_str(r#"{"kind":"word","version":"LUT1912","text":"Gnade"}"#).unwrap();
        assert!(matches!(r, LookupRequest::Word { .. }));
    }
}

#[cfg(all(test, has_material))]
mod content_tests {
    use super::*;
    use std::path::PathBuf;

    fn store() -> Option<ContentStore> {
        let dir = std::env::var("SOZZINI_CONTENT_DIR").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../content"));
        dir.join("bible.szdb").exists().then(|| ContentStore::open(&dir).expect("open content"))
    }

    #[test]
    fn passage_preview_is_bounded() {
        let Some(store) = store() else { return };
        let p = lookup_in(&store, &LookupRequest::Passage { version: "KJV".into(), from: 43_003_016, to: 43_003_016 }, "en").unwrap();
        assert_eq!(p.version.as_deref(), Some("KJV"));
        assert_eq!(p.verses.len(), 1);
        assert!(p.verses[0].text.contains("God so loved"));
        // A whole book is cut to MAX_VERSES.
        let p = lookup_in(&store, &LookupRequest::Passage { version: "LUT1912".into(), from: 1_001_000, to: 1_050_999 }, "de").unwrap();
        assert_eq!(p.verses.len(), MAX_VERSES);
        assert!(p.more);
    }

    #[test]
    fn protected_preview_stays_in_one_chapter() {
        let Some(store) = store() else { return };
        let p = lookup_in(&store, &LookupRequest::Passage { version: "RNT1630".into(), from: 43_003_001, to: 43_004_054 }, "de").unwrap();
        assert!(p.protected);
        assert!(p.verses.len() <= MAX_PROTECTED_VERSES);
        assert!(p.verses.iter().all(|v| v.chapter == 3));
        assert!(p.more);
    }

    #[test]
    fn strong_and_word_previews() {
        let Some(store) = store() else { return };
        let p = lookup_in(&store, &LookupRequest::Strong { testament: "NT".into(), number: 26 }, "de").unwrap();
        assert_eq!(p.strongs.len(), 1);
        assert!(p.strongs[0].gloss.is_some());
        let p = lookup_in(&store, &LookupRequest::Word { version: "KJV".into(), text: "grace".into() }, "en").unwrap();
        assert!(!p.strongs.is_empty() && p.strongs.len() <= MAX_WORD_ENTRIES as usize);
        assert!(!p.hits.is_empty() && p.hits.len() <= MAX_WORD_HITS as usize);
    }
}
