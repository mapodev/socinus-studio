//! Native confirmation before destructive steps (`src/app/confirm.ts`).
//!
//! `window.confirm` does not work in the app: the dialog plugin's init script replaces it with an
//! async function, and its Promise is always truthy, so `if (window.confirm(…))` went ahead without
//! asking (QA 0.4.0 round 4). The webview has no confirm panel of its own either.

use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult};

/// Whether the dialog result means the confirming button (`ok` is its label).
fn confirmed(result: &MessageDialogResult, ok: &str) -> bool {
    match result {
        MessageDialogResult::Ok | MessageDialogResult::Yes => true,
        MessageDialogResult::Custom(label) => label == ok,
        _ => false,
    }
}

/// Shows `message` with the buttons `ok` and `cancel` (translated by the caller) attached to the
/// asking window; true only if the user chose `ok`.
#[tauri::command]
pub async fn confirm_dialog(window: tauri::Window, message: String, ok: String, cancel: String) -> bool {
    let result = window
        .dialog()
        .message(message)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(ok.clone(), cancel))
        .parent(&window)
        .blocking_show_with_result();
    confirmed(&result, &ok)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_confirming_button_confirms() {
        assert!(confirmed(&MessageDialogResult::Custom("Löschen".into()), "Löschen"));
        assert!(!confirmed(&MessageDialogResult::Custom("Abbrechen".into()), "Löschen"));
        assert!(!confirmed(&MessageDialogResult::Cancel, "Löschen"));
        assert!(confirmed(&MessageDialogResult::Ok, "Löschen"));
    }
}
