//! Native confirmation before destructive steps (`src/app/confirm.ts`).
//!
//! `window.confirm` does not work in the app: the dialog plugin's init script replaces it with an
//! async function, and its Promise is always truthy, so `if (window.confirm(…))` went ahead without
//! asking (QA 0.4.0 round 4). The webview has no confirm panel of its own either.

use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult};
use tokio::sync::oneshot;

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
///
/// Non-blocking: the dialog runs on the main thread and answers through a oneshot channel, so no
/// Tokio worker waits on it. If the main thread cannot show it (the app is quitting), the callback
/// is dropped with its sender and the answer is false instead of a panic and a never-settled Promise.
#[tauri::command]
pub async fn confirm_dialog(window: tauri::Window, message: String, ok: String, cancel: String) -> bool {
    // Same label on both buttons: the result cannot tell them apart, "Cancel" would confirm.
    if ok == cancel {
        return false;
    }
    let (tx, rx) = oneshot::channel();
    window
        .dialog()
        .message(message)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(ok.clone(), cancel))
        .parent(&window)
        .show_with_result(move |result| {
            let _ = tx.send(result);
        });
    answer(rx, &ok).await
}

/// The dialog's answer; false when it never comes (sender dropped).
async fn answer(rx: oneshot::Receiver<MessageDialogResult>, ok: &str) -> bool {
    rx.await.map(|result| confirmed(&result, ok)).unwrap_or(false)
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

    #[tokio::test]
    async fn a_dialog_that_never_answers_is_no() {
        let (tx, rx) = oneshot::channel::<MessageDialogResult>();
        drop(tx);
        assert!(!answer(rx, "Löschen").await);
    }

    #[tokio::test]
    async fn the_answer_arrives_through_the_channel() {
        let (tx, rx) = oneshot::channel();
        std::thread::spawn(move || tx.send(MessageDialogResult::Custom("Löschen".into())).unwrap());
        assert!(answer(rx, "Löschen").await);
        let (tx, rx) = oneshot::channel();
        tx.send(MessageDialogResult::Custom("Abbrechen".into())).unwrap();
        assert!(!answer(rx, "Löschen").await);
    }
}
