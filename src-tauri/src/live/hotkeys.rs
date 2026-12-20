//! Global hotkeys of the Live Studio (1.0.0 package L, `src/live/hotkeys.ts`,
//! `docs/livestream/STUDIO.md` "Hotkeys").
//!
//! The window keeps its hotkey map itself and handles every key while it has the focus. A binding
//! marked global is registered here with the OS through the global-shortcut plugin, so it also
//! works while another app is in front (a presentation, a browser with the chat). Pressing one
//! sends its action id to the Live Studio as [`EV_HOTKEY`]; nothing else happens in Rust.
//!
//! - Global hotkeys need ⌘/Win, Ctrl or Alt (no bare keys, no bare F-keys: they would take the key
//!   from every other app), must not be reserved by the system (`quick::check_hotkey`) and must
//!   not be the quick lookup's hotkey.
//! - At most [`MAX_GLOBAL`]; every call replaces the previous set. A registration the OS refuses
//!   is reported as `in-use` and the window handles that key while it has the focus.
//! - When the Live Studio window is destroyed, every one of them is unregistered
//!   (`commands::live_hotkeys`), so no key stays taken from other apps.

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Runtime};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

use crate::quick::{check_hotkey, HotkeyProblem, Os};

use super::WINDOW_LABEL;

/// Event to the Live Studio: a global hotkey was pressed (payload: the action id).
pub const EV_HOTKEY: &str = "live:hotkey";
/// Most global hotkeys at once.
pub const MAX_GLOBAL: usize = 32;
/// Longest action id (`[a-z0-9-]`).
const MAX_ACTION_LEN: usize = 40;

/// One global binding as the window sends it: an action id and an accelerator in the
/// global-shortcut format ("Control+Shift+Digit1").
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobalBinding {
    pub action: String,
    pub key: String,
}

/// What became of one binding.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobalAnswer {
    pub action: String,
    pub key: String,
    pub registered: bool,
    /// `invalid`, `no-modifier`, `reserved:<what>`, `duplicate`, `in-use`, `off` (screenshot mode).
    pub problem: Option<String>,
}

/// The shortcuts registered for the Live Studio and their action ids.
static REGISTERED: Mutex<Vec<(Shortcut, String)>> = parking_lot::const_mutex(Vec::new());

/// An action id the window may name: 1–40 of `a-z`, `0-9` and `-`.
pub fn valid_action(id: &str) -> bool {
    !id.is_empty() && id.len() <= MAX_ACTION_LEN && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// Checks the bindings (pure): the shortcut to register for each, or why it cannot be one.
/// `taken`: shortcuts of the app that are not the Live Studio's (the quick lookup's hotkey).
pub fn check(list: &[GlobalBinding], os: Os, taken: &[Shortcut]) -> Vec<Result<Shortcut, String>> {
    let mut seen: Vec<u32> = Vec::new();
    list.iter()
        .map(|b| {
            if !valid_action(&b.action) {
                return Err(HotkeyProblem::Invalid.code());
            }
            let shortcut = check_hotkey(&b.key, os).map_err(|p| p.code())?;
            // Unlike the quick lookup, a bare F-key is no global hotkey here: it would be taken
            // from every other app for as long as the Live Studio is open.
            if !shortcut.mods.intersects(Modifiers::ALT | Modifiers::CONTROL | Modifiers::SUPER) {
                return Err(HotkeyProblem::NoModifier.code());
            }
            if taken.iter().any(|t| t.id() == shortcut.id()) {
                return Err(HotkeyProblem::Reserved("quick-lookup").code());
            }
            if seen.contains(&shortcut.id()) {
                return Err("duplicate".into());
            }
            seen.push(shortcut.id());
            Ok(shortcut)
        })
        .collect()
}

/// The quick lookup's hotkey while it is registered (a live binding must not take it).
fn quick_hotkey<R: Runtime>(app: &AppHandle<R>) -> Vec<Shortcut> {
    use tauri::Manager;
    if app.try_state::<crate::quick::Quick>().is_none() {
        return Vec::new();
    }
    let status = crate::quick::status(app);
    if !status.hotkey_active {
        return Vec::new();
    }
    check_hotkey(&status.settings.hotkey, Os::current()).ok().into_iter().collect()
}

/// Replaces the Live Studio's global hotkeys with `list` (main thread: the OS APIs need it).
pub fn apply<R: Runtime>(app: &AppHandle<R>, list: &[GlobalBinding]) -> Vec<GlobalAnswer> {
    clear(app);
    let answer = |b: &GlobalBinding, problem: Option<String>| GlobalAnswer { action: b.action.clone(), key: b.key.clone(), registered: problem.is_none(), problem };
    // Screenshot mode: no system-wide hotkeys on the shared desktop (as for the quick lookup).
    if crate::shots::enabled() {
        return list.iter().map(|b| answer(b, Some("off".into()))).collect();
    }
    let checked = check(list, Os::current(), &quick_hotkey(app));
    let gs = app.global_shortcut();
    let mut registered = REGISTERED.lock();
    list.iter()
        .zip(checked)
        .map(|(b, c)| match c {
            Err(problem) => answer(b, Some(problem)),
            Ok(shortcut) => match gs.register(shortcut) {
                Ok(()) => {
                    registered.push((shortcut, b.action.clone()));
                    answer(b, None)
                }
                Err(e) => {
                    log::info!("live: global hotkey {} not registered: {e}", b.key);
                    answer(b, Some(HotkeyProblem::InUse.code()))
                }
            },
        })
        .collect()
}

/// Unregisters every global hotkey of the Live Studio (it closed, or a new set comes).
pub fn clear<R: Runtime>(app: &AppHandle<R>) {
    let old = std::mem::take(&mut *REGISTERED.lock());
    if old.is_empty() {
        return;
    }
    let gs = app.global_shortcut();
    for (shortcut, _) in old {
        if let Err(e) = gs.unregister(shortcut) {
            log::warn!("live: global hotkey not unregistered: {e}");
        }
    }
}

/// The action of a registered shortcut.
fn action_of(shortcut: &Shortcut) -> Option<String> {
    REGISTERED.lock().iter().find(|(s, _)| s.id() == shortcut.id()).map(|(_, a)| a.clone())
}

/// The global-shortcut plugin's handler: a Live Studio hotkey sends its action to the window.
pub fn on_shortcut<R: Runtime>(app: &AppHandle<R>, shortcut: &Shortcut, state: ShortcutState) {
    if state != ShortcutState::Pressed {
        return;
    }
    if let Some(action) = action_of(shortcut) {
        let _ = app.emit_to(WINDOW_LABEL, EV_HOTKEY, action);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::str::FromStr;

    fn b(action: &str, key: &str) -> GlobalBinding {
        GlobalBinding { action: action.into(), key: key.into() }
    }

    #[test]
    fn global_hotkeys_need_a_real_modifier_and_a_free_key() {
        let quick = Shortcut::from_str("Alt+Space").unwrap();
        let list = [
            b("panic", "Super+Shift+KeyP"),
            b("scene-1", "Control+Alt+Digit1"),
            b("run-next", "PageDown"),
            b("run-prev", "F5"),
            b("transition", "Shift+KeyT"),
            b("cut", "Alt+Space"),
            b("record-start", "Super+KeyQ"),
            b("record-stop", "Control+Alt+Digit1"),
            b("Bad Id", "Control+KeyB"),
            b("stream-start", "Control+Nonsense"),
        ];
        let got: Vec<Result<(), String>> = check(&list, Os::Mac, &[quick]).into_iter().map(|r| r.map(|_| ())).collect();
        assert_eq!(
            got,
            vec![
                Ok(()),
                Ok(()),
                Err("no-modifier".into()),
                Err("no-modifier".into()),
                Err("no-modifier".into()),
                Err("reserved:quick-lookup".into()),
                Err("reserved:quit".into()),
                Err("duplicate".into()),
                Err("invalid".into()),
                Err("invalid".into()),
            ]
        );
    }

    #[test]
    fn reserved_keys_follow_the_system() {
        let got = check(&[b("panic", "Alt+F4"), b("cut", "Control+Shift+KeyP")], Os::Windows, &[]);
        assert_eq!(got[0], Err("reserved:close".into()));
        assert!(got[1].is_ok());
    }

    #[test]
    fn action_ids_are_bounded() {
        assert!(valid_action("scene-9") && valid_action("mute-1") && valid_action("presenter-blank"));
        assert!(!valid_action("") && !valid_action("Scene") && !valid_action("a.b") && !valid_action(&"a".repeat(41)));
    }
}
