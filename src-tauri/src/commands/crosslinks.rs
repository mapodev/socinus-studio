//! Own cross references and chains (A1, `user::crosslinks`). Every user-initiated change is one
//! undoable action (area `crosslinks`); label args carry only references and the user's own titles.
//! Reads are bounded (`MAX_AT` links and `MAX_HITS` chain places per passage, `MAX_CHAINS` chains,
//! `MAX_MEMBERS` members each); no command takes SQL or returns text of an edition or a work.
//!
//! Chain share files (`.szchain`): export writes the chain (references and own text only) to a file
//! chosen in the system save dialog; import reads a file chosen in the open dialog (at most
//! `MAX_FILE_BYTES`, every field checked, unknown fields refused) and adds it as a new chain. Both
//! only from workspace windows; no file path ever comes from the UI.

use std::path::PathBuf;

use serde_json::json;
use tauri::{AppHandle, Manager, Webview};
use tauri_plugin_dialog::DialogExt;

use crate::commands::undo::undoable;
use crate::commands::user::blocking;
use crate::user::crosslinks::{self as xl, Chain, ChainHit, ChainInput, ChainSummary, Created, CrossLink, LinkInput, LinksAt, MemberInput};
use crate::user::undo::Act;
use crate::user::{Result, UserError, UserStore};

const AREA: &str = "crosslinks";

async fn on_store<T: Send + 'static>(app: AppHandle, f: impl FnOnce(&AppHandle, &UserStore) -> Result<T> + Send + 'static) -> Result<T> {
    blocking(move || f(&app, &app.state::<UserStore>())).await
}

fn require_workspace(webview: &Webview) -> Result<()> {
    if crate::windows::is_workspace_label(webview.label()) {
        Ok(())
    } else {
        Err(UserError::Invalid("only workspace windows may share chains".into()))
    }
}

/// Label arg: the user's own title, shortened.
fn short(s: &str) -> String {
    let s = s.trim();
    if s.chars().count() <= 60 {
        s.to_string()
    } else {
        format!("{}…", s.chars().take(59).collect::<String>())
    }
}

/// Label arg `anchor`: a passage as Bible anchor (the UI formats it in its language).
fn range_arg(r: [i64; 2]) -> serde_json::Value {
    json!({ "type": "bible", "canonFrom": r[0], "canonTo": r[1] })
}

fn chain_title(store: &UserStore, id: i64) -> Result<String> {
    Ok(short(&store.with(|c| xl::get_chain(c, id))?.title))
}

fn chain_title_of_member(store: &UserStore, member_id: i64) -> Result<String> {
    let chain_id: i64 = store.with(|c| {
        use rusqlite::OptionalExtension;
        c.query_row("SELECT chain_id FROM chain_member WHERE id = ?1", [member_id], |r| r.get(0)).optional()?.ok_or(UserError::NotFound)
    })?;
    chain_title(store, chain_id)
}

// ---- own cross references -----------------------------------------------------------------------

/// Own links whose start or target touches the passage `[from, to]` (a verse, range or chapter).
#[tauri::command]
pub async fn crosslink_at(app: AppHandle, from: i64, to: i64) -> Result<LinksAt> {
    on_store(app, move |_, store| store.with(|c| xl::links_at(c, from, to))).await
}

#[tauri::command]
pub async fn crosslink_get(app: AppHandle, id: i64) -> Result<CrossLink> {
    on_store(app, move |_, store| store.with(|c| xl::get_link(c, id))).await
}

/// A new link (one undo step); the same link in either direction is returned with `created: false`
/// and nothing is journaled.
#[tauri::command]
pub async fn crosslink_create(app: AppHandle, input: LinkInput) -> Result<Created> {
    on_store(app, move |app, store| {
        let act = Act::new("undo.crosslink.create").arg("anchor", range_arg(input.from));
        undoable(app, store, AREA, act, |tx| xl::create_link(tx, &input))
    })
    .await
}

#[tauri::command]
pub async fn crosslink_update(app: AppHandle, id: i64, input: LinkInput) -> Result<CrossLink> {
    on_store(app, move |app, store| {
        let act = Act::new("undo.crosslink.edit").arg("anchor", range_arg(input.from));
        undoable(app, store, AREA, act, |tx| xl::update_link(tx, id, &input))
    })
    .await
}

#[tauri::command]
pub async fn crosslink_delete(app: AppHandle, id: i64) -> Result<()> {
    on_store(app, move |app, store| {
        let l = store.with(|c| xl::get_link(c, id))?;
        let act = Act::new("undo.crosslink.delete").arg("anchor", range_arg(l.from));
        undoable(app, store, AREA, act, |tx| xl::delete_link(tx, id))
    })
    .await
}

// ---- chains -------------------------------------------------------------------------------------

#[tauri::command]
pub async fn chain_list(app: AppHandle) -> Result<Vec<ChainSummary>> {
    on_store(app, |_, store| store.with(|c| xl::list_chains(c))).await
}

#[tauri::command]
pub async fn chain_get(app: AppHandle, id: i64) -> Result<Chain> {
    on_store(app, move |_, store| store.with(|c| xl::get_chain(c, id))).await
}

/// Chains a passage belongs to, with its place in each (`index` of `total`).
#[tauri::command]
pub async fn chain_at(app: AppHandle, from: i64, to: i64) -> Result<Vec<ChainHit>> {
    on_store(app, move |_, store| store.with(|c| xl::chains_at(c, from, to))).await
}

#[tauri::command]
pub async fn chain_create(app: AppHandle, input: ChainInput) -> Result<Chain> {
    on_store(app, move |app, store| {
        let act = Act::new("undo.chain.create").arg("title", short(&input.title));
        undoable(app, store, AREA, act, |tx| xl::create_chain(tx, &input))
    })
    .await
}

#[tauri::command]
pub async fn chain_update(app: AppHandle, id: i64, title: String, intro: String) -> Result<Chain> {
    on_store(app, move |app, store| {
        let act = Act::new("undo.chain.edit").arg("title", chain_title(store, id)?);
        undoable(app, store, AREA, act, |tx| xl::update_chain(tx, id, &title, &intro))
    })
    .await
}

#[tauri::command]
pub async fn chain_delete(app: AppHandle, id: i64) -> Result<()> {
    on_store(app, move |app, store| {
        let act = Act::new("undo.chain.delete").arg("title", chain_title(store, id)?);
        undoable(app, store, AREA, act, |tx| xl::delete_chain(tx, id))
    })
    .await
}

/// Adds a passage at `at` (end when absent).
#[tauri::command]
pub async fn chain_member_add(app: AppHandle, chain_id: i64, member: MemberInput, at: Option<usize>) -> Result<Chain> {
    on_store(app, move |app, store| {
        let act = Act::new("undo.chain.add").arg("title", chain_title(store, chain_id)?).arg("anchor", range_arg(member.range));
        undoable(app, store, AREA, act, |tx| xl::add_member(tx, chain_id, &member, at))
    })
    .await
}

#[tauri::command]
pub async fn chain_member_update(app: AppHandle, member_id: i64, member: MemberInput) -> Result<Chain> {
    on_store(app, move |app, store| {
        let act = Act::new("undo.chain.editMember").arg("title", chain_title_of_member(store, member_id)?);
        undoable(app, store, AREA, act, |tx| xl::update_member(tx, member_id, &member))
    })
    .await
}

#[tauri::command]
pub async fn chain_member_delete(app: AppHandle, member_id: i64) -> Result<Chain> {
    on_store(app, move |app, store| {
        let act = Act::new("undo.chain.remove").arg("title", chain_title_of_member(store, member_id)?);
        undoable(app, store, AREA, act, |tx| xl::delete_member(tx, member_id))
    })
    .await
}

/// New order of the passages (`ids` = every member of the chain once).
#[tauri::command]
pub async fn chain_reorder(app: AppHandle, chain_id: i64, ids: Vec<i64>) -> Result<Chain> {
    on_store(app, move |app, store| {
        let act = Act::new("undo.chain.reorder").arg("title", chain_title(store, chain_id)?);
        undoable(app, store, AREA, act, |tx| xl::reorder_members(tx, chain_id, &ids))
    })
    .await
}

fn file_name(title: &str) -> String {
    let clean: String = title.chars().map(|c| if c.is_alphanumeric() || c == ' ' || c == '-' { c } else { '_' }).take(80).collect();
    let clean = clean.trim();
    format!("{}.{}", if clean.is_empty() { "Chain" } else { clean }, xl::EXTENSION)
}

/// Writes the chain as a share file; returns the file path, or `None` when the dialog was cancelled.
#[tauri::command]
pub async fn chain_export(app: AppHandle, webview: Webview, id: i64) -> Result<Option<String>> {
    require_workspace(&webview)?;
    on_store(app, move |app, store| {
        let generator = format!("Socinus Studio {}", env!("CARGO_PKG_VERSION"));
        let (title, bytes) = store.with(|c| Ok((xl::get_chain(c, id)?.title, xl::to_file(c, id, &generator)?)))?;
        let Some(path) = app.dialog().file().add_filter("Socinus Studio chain", &[xl::EXTENSION]).set_file_name(file_name(&title)).blocking_save_file() else {
            return Ok(None);
        };
        let path: PathBuf = path.into_path().map_err(|e| UserError::Invalid(e.to_string()))?;
        // Never over a file the dialog did not confirm (audit F9, `approved::write_dialog_file`).
        let path = crate::commands::approved::write_dialog_file(path, xl::EXTENSION, &bytes).map_err(UserError::Invalid)?;
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await
}

/// Imports a share file chosen in the open dialog as a new chain (one undo step); `None` = cancelled.
#[tauri::command]
pub async fn chain_import(app: AppHandle, webview: Webview) -> Result<Option<Chain>> {
    require_workspace(&webview)?;
    on_store(app, move |app, store| {
        let Some(picked) = app.dialog().file().add_filter("Socinus Studio chain", &[xl::EXTENSION]).blocking_pick_file() else {
            return Ok(None);
        };
        let path = picked.into_path().map_err(|e| UserError::Invalid(e.to_string()))?;
        let bytes = crate::fileio::read_capped(&path, xl::MAX_FILE_BYTES).map_err(|e| {
            if crate::fileio::is_too_large(&e) {
                UserError::Invalid("the chain file is too large".into())
            } else {
                UserError::Io(e)
            }
        })?;
        let input = xl::parse_file(&bytes)?;
        let act = Act::new("undo.chain.import").arg("title", short(&input.title));
        undoable(app, store, AREA, act, |tx| xl::from_file(tx, &bytes)).map(Some)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_names_keep_letters_only() {
        assert_eq!(file_name("Christ & the Father: 1/2"), "Christ _ the Father_ 1_2.szchain");
        assert_eq!(file_name("   "), "Chain.szchain");
        assert_eq!(file_name("../x"), "___x.szchain");
        assert_eq!(file_name(&"x".repeat(200)).len(), 80 + ".szchain".len());
    }

    #[test]
    fn label_args_carry_references_and_short_titles_only() {
        assert_eq!(range_arg([43_003_016, 43_003_018]), json!({"type": "bible", "canonFrom": 43_003_016, "canonTo": 43_003_018}));
        assert_eq!(short(&"t".repeat(100)).chars().count(), 60);
    }
}
