//! The About section of the settings: the link to the privacy policy (App Store guideline
//! 5.1.1(i): the link must be inside the app too). The URL is fixed here; the frontend cannot pass
//! one.

use tauri::AppHandle;

/// The privacy policy of Socinus Studio (one page for every edition and language).
pub const PRIVACY_POLICY: &str = "https://studio.socinianism.com/privacy/";

/// Opens the privacy policy in the system browser.
#[tauri::command]
pub fn about_open_privacy(app: AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    app.opener().open_url(PRIVACY_POLICY, None::<&str>).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_privacy_policy_is_the_studio_page_over_https() {
        assert_eq!(PRIVACY_POLICY, "https://studio.socinianism.com/privacy/");
        // The frontend shows the same address (src/ipc/core.ts `PRIVACY_POLICY_URL`).
        assert!(include_str!("../../../src/ipc/core.ts").contains(&format!("'{PRIVACY_POLICY}'")));
    }
}
