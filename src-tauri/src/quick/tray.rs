//! Menu-bar (macOS) / tray (Windows, Linux) item of the quick lookup.
//!
//! The workspace windows send the menu contents (`TrayModel`: labels in the UI language, verse of
//! the day, recent passages, reading-plan status) with `quick_tray_update`; Rust keeps the last one,
//! so the menu still works when every window is closed. Presentation controls appear while the
//! presentation window is open and send the presenter keys to the window that runs it. The menu is
//! rebuilt when the model changes, when a presentation starts or ends, and when the pointer enters
//! the icon (so it is current when clicked).

use serde::{Deserialize, Serialize};
use tauri::menu::{CheckMenuItem, IsMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, Runtime};

use super::{QuickTarget, Quick};

pub const TRAY_ID: &str = "quick-tray";
/// Most recent passages / plan lines shown.
pub const MAX_RECENT: usize = 8;
pub const MAX_PLANS: usize = 6;
/// Longest label (characters); longer ones end with "…".
pub const MAX_LABEL: usize = 72;

/// Menu texts in the UI language (English until a window sends them).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TrayLabels {
    pub open: String,
    pub lookup: String,
    pub verse_of_day: String,
    pub recent: String,
    pub plans: String,
    pub presentation: String,
    pub next_slide: String,
    pub prev_slide: String,
    pub end_presentation: String,
    pub keep_running: String,
    pub quit: String,
}

impl Default for TrayLabels {
    fn default() -> Self {
        TrayLabels {
            open: "Open Socinus Studio".into(),
            lookup: "Quick Lookup…".into(),
            verse_of_day: "Verse of the Day".into(),
            recent: "Recent Passages".into(),
            plans: "Reading Plans".into(),
            presentation: "Presentation".into(),
            next_slide: "Next Slide".into(),
            prev_slide: "Previous Slide".into(),
            end_presentation: "End Presentation".into(),
            keep_running: "Keep Running in the Menu Bar".into(),
            quit: "Quit Socinus Studio".into(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrayEntry {
    pub label: String,
    pub target: QuickTarget,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TrayModel {
    pub labels: TrayLabels,
    pub verse: Option<TrayEntry>,
    pub recent: Vec<TrayEntry>,
    pub plans: Vec<TrayEntry>,
}

/// One line of menu text: no control characters, at most `MAX_LABEL` characters.
pub fn clean_label(s: &str) -> String {
    let flat: String = s.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let flat = flat.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() <= MAX_LABEL {
        return flat;
    }
    let mut cut: String = flat.chars().take(MAX_LABEL - 1).collect();
    // At a word end when one is near.
    if let Some(space) = cut.rfind(' ').filter(|&i| cut[..i].chars().count() >= MAX_LABEL - 16) {
        cut.truncate(space);
    }
    let mut cut = cut.trim_end().to_string();
    cut.push('…');
    cut
}

fn clean_entry(e: TrayEntry) -> Option<TrayEntry> {
    let label = clean_label(&e.label);
    (!label.is_empty() && e.target.is_valid()).then_some(TrayEntry { label, target: e.target })
}

impl TrayModel {
    /// Bounded and cleaned copy of a model sent by a window.
    pub fn sanitized(self) -> TrayModel {
        let l = self.labels;
        let d = TrayLabels::default();
        let pick = |s: String, fallback: String| {
            let c = clean_label(&s);
            if c.is_empty() {
                fallback
            } else {
                c
            }
        };
        TrayModel {
            labels: TrayLabels {
                open: pick(l.open, d.open),
                lookup: pick(l.lookup, d.lookup),
                verse_of_day: pick(l.verse_of_day, d.verse_of_day),
                recent: pick(l.recent, d.recent),
                plans: pick(l.plans, d.plans),
                presentation: pick(l.presentation, d.presentation),
                next_slide: pick(l.next_slide, d.next_slide),
                prev_slide: pick(l.prev_slide, d.prev_slide),
                end_presentation: pick(l.end_presentation, d.end_presentation),
                keep_running: pick(l.keep_running, d.keep_running),
                quit: pick(l.quit, d.quit),
            },
            verse: self.verse.and_then(clean_entry),
            recent: self.recent.into_iter().filter_map(clean_entry).take(MAX_RECENT).collect(),
            plans: self.plans.into_iter().filter_map(clean_entry).take(MAX_PLANS).collect(),
        }
    }
}

/// What a menu id stands for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TrayAction {
    Open,
    Lookup,
    Verse,
    Recent(usize),
    Plan(usize),
    Slide(&'static str),
    KeepRunning,
    Quit,
}

pub fn action_of(id: &str) -> Option<TrayAction> {
    let rest = id.strip_prefix("tray:")?;
    Some(match rest {
        "open" => TrayAction::Open,
        "lookup" => TrayAction::Lookup,
        "verse" => TrayAction::Verse,
        "slide-next" => TrayAction::Slide("ArrowRight"),
        "slide-prev" => TrayAction::Slide("ArrowLeft"),
        "slide-end" => TrayAction::Slide("Escape"),
        "keep" => TrayAction::KeepRunning,
        "quit" => TrayAction::Quit,
        _ => {
            if let Some(n) = rest.strip_prefix("recent:") {
                TrayAction::Recent(n.parse().ok()?)
            } else if let Some(n) = rest.strip_prefix("plan:") {
                TrayAction::Plan(n.parse().ok()?)
            } else {
                return None;
            }
        }
    })
}

/// Ids of the tray menu (the app-wide menu handler leaves them alone).
pub fn is_tray_id(id: &str) -> bool {
    id.starts_with("tray:")
}

fn accelerator_label<R: Runtime>(app: &AppHandle<R>) -> Option<String> {
    let q = app.try_state::<Quick>()?;
    let s = q.settings();
    // Shown only; the hotkey itself is registered globally.
    (s.hotkey_enabled && q.registered.lock().is_some()).then_some(s.hotkey)
}

fn build_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let q = app.state::<Quick>();
    let model = q.model.lock().clone();
    let settings = q.settings();
    let l = &model.labels;
    let sep = || PredefinedMenuItem::separator(app);
    let mut items: Vec<Box<dyn IsMenuItem<R>>> = Vec::new();
    items.push(Box::new(MenuItem::with_id(app, "tray:open", &l.open, true, None::<&str>)?));
    let lookup = MenuItem::with_id(app, "tray:lookup", &l.lookup, true, accelerator_label(app).as_deref())
        .or_else(|_| MenuItem::with_id(app, "tray:lookup", &l.lookup, true, None::<&str>))?;
    items.push(Box::new(lookup));
    if let Some(v) = &model.verse {
        items.push(Box::new(sep()?));
        items.push(Box::new(MenuItem::with_id(app, "tray:verse-head", &l.verse_of_day, false, None::<&str>)?));
        items.push(Box::new(MenuItem::with_id(app, "tray:verse", &v.label, true, None::<&str>)?));
    }
    if !model.recent.is_empty() || !model.plans.is_empty() {
        items.push(Box::new(sep()?));
    }
    if !model.recent.is_empty() {
        let entries: Vec<MenuItem<R>> = model
            .recent
            .iter()
            .enumerate()
            .map(|(i, e)| MenuItem::with_id(app, format!("tray:recent:{i}"), &e.label, true, None::<&str>))
            .collect::<tauri::Result<_>>()?;
        let refs: Vec<&dyn IsMenuItem<R>> = entries.iter().map(|e| e as &dyn IsMenuItem<R>).collect();
        items.push(Box::new(Submenu::with_id_and_items(app, "tray:recent", &l.recent, true, &refs)?));
    }
    if !model.plans.is_empty() {
        let entries: Vec<MenuItem<R>> = model
            .plans
            .iter()
            .enumerate()
            .map(|(i, e)| MenuItem::with_id(app, format!("tray:plan:{i}"), &e.label, true, None::<&str>))
            .collect::<tauri::Result<_>>()?;
        let refs: Vec<&dyn IsMenuItem<R>> = entries.iter().map(|e| e as &dyn IsMenuItem<R>).collect();
        items.push(Box::new(Submenu::with_id_and_items(app, "tray:plans", &l.plans, true, &refs)?));
    }
    if crate::commands::slides::presentation_owner(app).is_some() {
        items.push(Box::new(sep()?));
        items.push(Box::new(MenuItem::with_id(app, "tray:present-head", &l.presentation, false, None::<&str>)?));
        items.push(Box::new(MenuItem::with_id(app, "tray:slide-next", &l.next_slide, true, None::<&str>)?));
        items.push(Box::new(MenuItem::with_id(app, "tray:slide-prev", &l.prev_slide, true, None::<&str>)?));
        items.push(Box::new(MenuItem::with_id(app, "tray:slide-end", &l.end_presentation, true, None::<&str>)?));
    }
    items.push(Box::new(sep()?));
    items.push(Box::new(CheckMenuItem::with_id(app, "tray:keep", &l.keep_running, true, settings.keep_running, None::<&str>)?));
    items.push(Box::new(MenuItem::with_id(app, "tray:quit", &l.quit, true, None::<&str>)?));
    let refs: Vec<&dyn IsMenuItem<R>> = items.iter().map(|b| b.as_ref()).collect();
    Menu::with_items(app, &refs)
}

/// Rebuilds the menu of the tray item (no-op without one).
pub fn refresh<R: Runtime>(app: &AppHandle<R>) {
    let Some(tray) = app.tray_by_id(TRAY_ID) else { return };
    match build_menu(app) {
        Ok(menu) => {
            let _ = tray.set_menu(Some(menu));
        }
        Err(e) => log::warn!("tray menu not built: {e}"),
    }
}

/// Creates or removes the tray item.
pub fn apply<R: Runtime>(app: &AppHandle<R>, enabled: bool) {
    let exists = app.tray_by_id(TRAY_ID).is_some();
    if !enabled {
        if exists {
            let _ = app.remove_tray_by_id(TRAY_ID);
        }
        super::set_tray_problem(app, None);
        return;
    }
    if exists {
        refresh(app);
        return;
    }
    let result = build_menu(app).and_then(|menu| {
        let builder = TrayIconBuilder::with_id(TRAY_ID).menu(&menu).tooltip("Socinus Studio").show_menu_on_left_click(true);
        #[cfg(target_os = "macos")]
        let builder = builder.icon_templated(tauri::include_image!("icons/tray-template.png"));
        #[cfg(not(target_os = "macos"))]
        let builder = match app.default_window_icon() {
            Some(icon) => builder.icon(icon.clone()),
            None => builder,
        };
        builder
            .on_menu_event(|app, event: MenuEvent| on_menu(app, event.id().as_ref()))
            .on_tray_icon_event(|tray, event| {
                if matches!(event, TrayIconEvent::Enter { .. }) {
                    refresh(tray.app_handle());
                }
            })
            .build(app)
    });
    match result {
        Ok(_) => super::set_tray_problem(app, None),
        Err(e) => {
            log::warn!("tray item not created: {e}");
            super::set_tray_problem(app, Some(e.to_string()));
        }
    }
}

fn on_menu<R: Runtime>(app: &AppHandle<R>, id: &str) {
    let Some(action) = action_of(id) else { return };
    let model = app.state::<Quick>().model.lock().clone();
    match action {
        TrayAction::Open => {
            super::on_workspace_opened(app);
            #[cfg(target_os = "macos")]
            let _ = app.show();
            crate::windows::focus_any(app);
        }
        TrayAction::Lookup => super::show_popup(app),
        TrayAction::Verse => {
            if let Some(v) = model.verse {
                super::open_target(app, v.target);
            }
        }
        TrayAction::Recent(i) => {
            if let Some(e) = model.recent.into_iter().nth(i) {
                super::open_target(app, e.target);
            }
        }
        TrayAction::Plan(i) => {
            if let Some(e) = model.plans.into_iter().nth(i) {
                super::open_target(app, e.target);
            }
        }
        TrayAction::Slide(key) => {
            if let Some(owner) = crate::commands::slides::presentation_owner(app) {
                let _ = app.emit_to(owner.as_str(), crate::commands::slides::PRESENT_KEY_EVENT, key);
            }
        }
        TrayAction::KeepRunning => {
            let q = app.state::<Quick>();
            let next = super::QuickSettings { keep_running: !q.settings().keep_running, ..q.settings() };
            super::update(app, next);
            let _ = app.emit(super::SETTINGS_EVENT, ());
        }
        TrayAction::Quit => crate::windows::quit(app),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn labels_are_single_lines_and_bounded() {
        assert_eq!(clean_label("  Joh 3,16 –\n„Denn also“  "), "Joh 3,16 – „Denn also“");
        let long = clean_label(&"Wort ".repeat(40));
        assert!(long.chars().count() <= MAX_LABEL);
        assert!(long.ends_with("Wort…"), "cut at a word end: {long}");
        let unbroken = clean_label(&"x".repeat(100));
        assert_eq!(unbroken.chars().count(), MAX_LABEL);
        assert_eq!(clean_label("\u{7}"), "");
    }

    #[test]
    fn models_from_windows_are_sanitized() {
        let entry = |label: &str, from: i64| TrayEntry { label: label.into(), target: QuickTarget::Passage { from, to: from } };
        let model = TrayModel {
            labels: TrayLabels { open: "Öffnen".into(), quit: "  ".into(), ..TrayLabels::default() },
            verse: Some(entry("Joh 3,16", 43_003_016)),
            recent: (0..20).map(|i| entry(&format!("Röm {i}"), 45_001_001 + i * 1000)).chain([entry("bad", 99)]).collect(),
            plans: vec![TrayEntry { label: "Plan".into(), target: QuickTarget::Plans }, entry("", 43_003_016)],
        }
        .sanitized();
        assert_eq!(model.labels.open, "Öffnen");
        assert_eq!(model.labels.quit, TrayLabels::default().quit, "empty labels fall back");
        assert_eq!(model.recent.len(), MAX_RECENT);
        assert!(model.recent.iter().all(|e| e.target.is_valid()));
        assert_eq!(model.plans.len(), 1, "entries without a label are dropped");
        assert!(model.verse.is_some());
    }

    #[test]
    fn menu_ids_map_to_actions() {
        assert_eq!(action_of("tray:open"), Some(TrayAction::Open));
        assert_eq!(action_of("tray:recent:3"), Some(TrayAction::Recent(3)));
        assert_eq!(action_of("tray:plan:0"), Some(TrayAction::Plan(0)));
        assert_eq!(action_of("tray:slide-next"), Some(TrayAction::Slide("ArrowRight")));
        assert_eq!(action_of("tray:slide-end"), Some(TrayAction::Slide("Escape")));
        assert_eq!(action_of("tray:recent:x"), None);
        assert_eq!(action_of("tray:verse-head"), None, "headers do nothing");
        assert_eq!(action_of("new-window"), None);
        assert!(is_tray_id("tray:quit") && !is_tray_id("quit"));
    }
}
