//! Native macOS menu bar, built from the shared menu model.
//!
//! The model lives in `src/app/menu/model.ts` and is exported to `src-tauri/menu.json`
//! (`npm run menu:json`; a vitest check fails when the file is stale). It carries every label in
//! DE/EN/PL and the macOS accelerators. The frontend sends the live state with `menu_update`:
//! UI language, hidden/disabled/checked entries and the runtime entries of dynamic submenus
//! (editions, recent documents, layouts …); Rust resolves model + state ([`resolve`]) and builds
//! the menu ([`build`]). Custom items emit their id as the `menu` event to the focused workspace window, where
//! it is mapped to an action. Windows and Linux have no native menu: their undecorated windows
//! show the in-app menu bar of the same model.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use serde::Deserialize;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Emitter, Runtime};

/// The model as exported by `nativeMenuJson()` in `model.ts`.
#[derive(Debug, Deserialize)]
pub struct Model {
    pub menus: Vec<JMenu>,
}

#[derive(Debug, Deserialize)]
pub struct JMenu {
    pub id: String,
    pub label: [String; 3],
    pub items: Vec<JNode>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum JNode {
    Item {
        id: String,
        label: [String; 3],
        accel: Option<String>,
        #[serde(default)]
        check: bool,
        #[serde(default)]
        requires: bool,
    },
    Role {
        id: String,
        label: [String; 3],
        role: String,
        accel: Option<String>,
    },
    Submenu {
        id: String,
        label: [String; 3],
        items: Vec<JNode>,
    },
    Dynamic {
        id: String,
        /// Shown (disabled) when the source has no entries.
        label: [String; 3],
    },
    Sep,
}

/// Live state from the frontend (`NativeMenuState` in `src/app/menu/state.ts`).
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MenuState {
    pub lang: String,
    #[serde(default)]
    pub hidden: Vec<String>,
    #[serde(default)]
    pub disabled: Vec<String>,
    #[serde(default)]
    pub checked: Vec<String>,
    #[serde(default)]
    pub dynamic: HashMap<String, Vec<DynEntry>>,
    /// Labels that replace the model's for this state ("Undo Delete Highlight").
    #[serde(default)]
    pub labels: HashMap<String, String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct DynEntry {
    pub id: String,
    pub label: String,
    pub checked: Option<bool>,
    pub items: Option<Vec<DynEntry>>,
}

/// A resolved entry, ready to become a Tauri menu item.
#[derive(Debug, Clone, PartialEq)]
pub enum RNode {
    Item { id: String, label: String, accel: Option<String>, enabled: bool, checked: Option<bool> },
    Role { role: String, label: String },
    Submenu { id: String, label: String, enabled: bool, items: Vec<RNode> },
    Sep,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RMenu {
    pub id: String,
    pub label: String,
    pub items: Vec<RNode>,
}

pub fn model() -> &'static Model {
    static MODEL: OnceLock<Model> = OnceLock::new();
    MODEL.get_or_init(|| serde_json::from_str(include_str!("../menu.json")).expect("menu.json is valid"))
}

impl MenuState {
    /// State before the frontend has spoken: entries of optional features hidden, nothing checked.
    pub fn initial(lang: &str) -> Self {
        fn requires(nodes: &[JNode], out: &mut Vec<String>) {
            for n in nodes {
                match n {
                    JNode::Item { id, requires: true, .. } => out.push(id.clone()),
                    JNode::Submenu { items, .. } => requires(items, out),
                    _ => {}
                }
            }
        }
        let mut hidden = Vec::new();
        for m in &model().menus {
            requires(&m.items, &mut hidden);
        }
        MenuState { lang: lang.to_string(), hidden, ..Default::default() }
    }
}

fn text(label: &[String; 3], lang: &str) -> String {
    let i = match lang {
        "de" => 0,
        "pl" => 2,
        _ => 1,
    };
    native_label(&strip_mnemonic(&label[i]))
}

/// The label without its `&` mnemonic marker: an `&` right before a letter or digit ("&Datei").
/// Any other `&` is text ("Personen & Geschichte"); `src/app/menu/model.ts` › `labelText` agrees.
fn strip_mnemonic(s: &str) -> String {
    let marker = s.char_indices().find(|&(j, c)| c == '&' && s[j + 1..].chars().next().is_some_and(char::is_alphanumeric));
    match marker {
        Some((j, _)) => format!("{}{}", &s[..j], &s[j + 1..]),
        None => s.to_string(),
    }
}

/// A label as the native menu needs it: muda reads `&` as a mnemonic marker on every platform and
/// shows `&&` as one `&`.
fn native_label(s: &str) -> String {
    s.replace('&', "&&")
}

fn tidy(nodes: Vec<RNode>) -> Vec<RNode> {
    let mut out: Vec<RNode> = Vec::with_capacity(nodes.len());
    for n in nodes {
        if n == RNode::Sep && matches!(out.last(), None | Some(RNode::Sep)) {
            continue;
        }
        out.push(n);
    }
    while out.last() == Some(&RNode::Sep) {
        out.pop();
    }
    out
}

fn dyn_nodes(entries: &[DynEntry]) -> Vec<RNode> {
    entries
        .iter()
        .map(|e| match &e.items {
            Some(items) => RNode::Submenu { id: e.id.clone(), label: e.label.clone(), enabled: !items.is_empty(), items: dyn_nodes(items) },
            None => RNode::Item { id: e.id.clone(), label: e.label.clone(), accel: None, enabled: true, checked: e.checked },
        })
        .collect()
}

struct Sets<'a> {
    hidden: HashSet<&'a str>,
    disabled: HashSet<&'a str>,
    checked: HashSet<&'a str>,
}

fn resolve_nodes(nodes: &[JNode], state: &MenuState, sets: &Sets) -> Vec<RNode> {
    let lang = state.lang.as_str();
    let mut out = Vec::new();
    for n in nodes {
        match n {
            JNode::Sep => out.push(RNode::Sep),
            JNode::Item { id, label, accel, check, .. } => {
                if sets.hidden.contains(id.as_str()) {
                    continue;
                }
                out.push(RNode::Item {
                    id: id.clone(),
                    label: state.labels.get(id).filter(|l| !l.trim().is_empty()).map(|l| native_label(l)).unwrap_or_else(|| text(label, lang)),
                    accel: accel.clone(),
                    enabled: !sets.disabled.contains(id.as_str()),
                    checked: check.then(|| sets.checked.contains(id.as_str())),
                });
            }
            JNode::Role { label, role, .. } => out.push(RNode::Role { role: role.clone(), label: text(label, lang) }),
            JNode::Submenu { id, label, items } => {
                let items = tidy(resolve_nodes(items, state, sets));
                if !items.is_empty() {
                    out.push(RNode::Submenu { id: id.clone(), label: text(label, lang), enabled: !sets.disabled.contains(id.as_str()), items });
                }
            }
            JNode::Dynamic { id, label } => match state.dynamic.get(id) {
                Some(entries) if !entries.is_empty() => out.extend(dyn_nodes(entries)),
                _ => out.push(RNode::Item { id: id.clone(), label: text(label, lang), accel: None, enabled: false, checked: None }),
            },
        }
    }
    out
}

/// The menu bar for a state: labels in its language, hidden entries dropped, separators tidied.
pub fn resolve(model: &Model, state: &MenuState) -> Vec<RMenu> {
    fn set(v: &[String]) -> HashSet<&str> {
        v.iter().map(String::as_str).collect()
    }
    let sets = Sets { hidden: set(&state.hidden), disabled: set(&state.disabled), checked: set(&state.checked) };
    model
        .menus
        .iter()
        .map(|m| RMenu { id: m.id.clone(), label: text(&m.label, &state.lang), items: tidy(resolve_nodes(&m.items, state, &sets)) })
        .filter(|m| !m.items.is_empty())
        .collect()
}

fn predefined<R: Runtime>(app: &AppHandle<R>, role: &str, label: &str) -> tauri::Result<Option<PredefinedMenuItem<R>>> {
    let l = Some(label);
    Ok(Some(match role {
        "undo" => PredefinedMenuItem::undo(app, l)?,
        "redo" => PredefinedMenuItem::redo(app, l)?,
        "cut" => PredefinedMenuItem::cut(app, l)?,
        "copy" => PredefinedMenuItem::copy(app, l)?,
        "paste" => PredefinedMenuItem::paste(app, l)?,
        "selectAll" => PredefinedMenuItem::select_all(app, l)?,
        "services" => PredefinedMenuItem::services(app, l)?,
        "hide" => PredefinedMenuItem::hide(app, l)?,
        "hideOthers" => PredefinedMenuItem::hide_others(app, l)?,
        "showAll" => PredefinedMenuItem::show_all(app, l)?,
        "quit" => PredefinedMenuItem::quit(app, l)?,
        "minimize" => PredefinedMenuItem::minimize(app, l)?,
        "zoom" => PredefinedMenuItem::maximize(app, l)?,
        "fullscreen" => PredefinedMenuItem::fullscreen(app, l)?,
        "bringAllToFront" => PredefinedMenuItem::bring_all_to_front(app, l)?,
        _ => return Ok(None),
    }))
}

fn fill<R: Runtime>(app: &AppHandle<R>, parent: &Submenu<R>, nodes: &[RNode]) -> tauri::Result<()> {
    for n in nodes {
        match n {
            RNode::Sep => parent.append(&PredefinedMenuItem::separator(app)?)?,
            RNode::Item { id, label, accel, enabled, checked: Some(c) } => {
                parent.append(&CheckMenuItem::with_id(app, id.as_str(), label, *enabled, *c, accel.as_deref())?)?
            }
            RNode::Item { id, label, accel, enabled, checked: None } => parent.append(&MenuItem::with_id(app, id.as_str(), label, *enabled, accel.as_deref())?)?,
            RNode::Role { role, label } => {
                if let Some(item) = predefined(app, role, label)? {
                    parent.append(&item)?;
                }
            }
            RNode::Submenu { id, label, enabled, items } => {
                let sub = Submenu::with_id(app, id.as_str(), label, *enabled)?;
                fill(app, &sub, items)?;
                parent.append(&sub)?;
            }
        }
    }
    Ok(())
}

/// Builds the menu bar for a state.
pub fn build<R: Runtime>(app: &AppHandle<R>, state: &MenuState) -> tauri::Result<Menu<R>> {
    let menu = Menu::new(app)?;
    for m in resolve(model(), state) {
        let sub = Submenu::with_id(app, format!("menu-{}", m.id), &m.label, true)?;
        fill(app, &sub, &m.items)?;
        menu.append(&sub)?;
        #[cfg(target_os = "macos")]
        match m.id.as_str() {
            "window" => sub.set_as_windows_menu_for_nsapp()?,
            "help" => sub.set_as_help_menu_for_nsapp()?,
            _ => {}
        }
    }
    Ok(menu)
}

/// Forwards a menu item as `menu` event (payload: the item id) to the focused workspace window.
/// "New Window" also works without any window (macOS keeps running without one).
pub fn forward<R: Runtime>(app: &AppHandle<R>, id: &str) {
    // Context menus built by the frontend (`src/app/contextmenu/native.ts`) handle their own clicks.
    if id.starts_with("ctx.") {
        return;
    }
    match crate::windows::menu_target(app) {
        Some(label) => {
            let _ = app.emit_to(label.as_str(), "menu", id.to_string());
        }
        None if id == "new-window" => crate::windows::reopen(app),
        None => {}
    }
}

/// Stores the calling window's menu state; the native menu shows the state of the focused window
/// (no-op without a native menu bar).
#[tauri::command]
pub fn menu_update(app: AppHandle, webview: tauri::Webview, state: MenuState) -> Result<(), String> {
    if !cfg!(target_os = "macos") || !crate::windows::is_workspace_label(webview.label()) {
        return Ok(());
    }
    crate::windows::update_menu(&app, webview.label(), state);
    Ok(())
}

/// The fixed links of the Help menu; the frontend can only name one of them.
pub fn link_url(link: &str) -> Option<&'static str> {
    match link {
        "website-de" => Some("https://sozinianismus.de/"),
        "website-en" => Some("https://socinianism.com/"),
        "website-pl" => Some("https://socynianizm.pl/"),
        "report" => Some("https://github.com/mapodev/socinus-studio/issues/new"),
        _ => None,
    }
}

/// Opens one of the fixed links in the system browser.
#[tauri::command]
pub fn menu_open_link(app: AppHandle, link: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let url = link_url(&link).ok_or_else(|| format!("unknown link {link}"))?;
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn walk<'a>(nodes: &'a [JNode], out: &mut Vec<&'a JNode>) {
        for n in nodes {
            out.push(n);
            if let JNode::Submenu { items, .. } = n {
                walk(items, out);
            }
        }
    }

    fn all() -> Vec<&'static JNode> {
        let mut out = Vec::new();
        for m in &model().menus {
            walk(&m.items, &mut out);
        }
        out
    }

    fn rwalk<'a>(nodes: &'a [RNode], out: &mut Vec<&'a RNode>) {
        for n in nodes {
            out.push(n);
            if let RNode::Submenu { items, .. } = n {
                rwalk(items, out);
            }
        }
    }

    #[test]
    fn a_literal_ampersand_stays_text_and_only_a_letter_after_it_is_a_mnemonic() {
        let l = |de: &str| [de.to_string(), "x".to_string(), "y".to_string()];
        assert_eq!(text(&l("&Datei"), "de"), "Datei");
        assert_eq!(text(&l("Personen & Geschichte"), "de"), "Personen && Geschichte", "muda shows && as one &");
        assert_eq!(text(&l("&Ansicht & Fenster"), "de"), "Ansicht && Fenster");
        assert_eq!(strip_mnemonic("Personen & Geschichte"), "Personen & Geschichte");
        assert!(include_str!("../menu.json").contains("\"Personen & Geschichte\""), "the menu has a literal &");
    }

    #[test]
    fn model_parses_with_the_expected_menus() {
        let ids: Vec<&str> = model().menus.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, ["app", "file", "edit", "view", "go", "bible", "study", "tools", "library", "window", "help"]);
        assert!(all().len() > 120, "a rich menu: {}", all().len());
    }

    #[test]
    fn ids_are_unique() {
        let mut seen = HashSet::new();
        for n in all() {
            let id = match n {
                JNode::Item { id, .. } | JNode::Role { id, .. } | JNode::Submenu { id, .. } | JNode::Dynamic { id, .. } => id,
                JNode::Sep => continue,
            };
            assert!(seen.insert(id.as_str()), "duplicate id {id}");
        }
    }

    #[test]
    fn accelerators_are_unique() {
        let mut seen = HashSet::new();
        for n in all() {
            if let JNode::Item { accel: Some(a), .. } | JNode::Role { accel: Some(a), .. } = n {
                assert!(seen.insert(a.as_str()), "duplicate accelerator {a}");
            }
        }
        assert!(seen.len() > 40);
    }

    #[test]
    fn every_label_exists_in_all_languages() {
        for m in &model().menus {
            assert!(m.label.iter().all(|l| !l.trim().is_empty()), "{}", m.id);
        }
        for n in all() {
            if let JNode::Item { label, .. } | JNode::Role { label, .. } | JNode::Submenu { label, .. } | JNode::Dynamic { label, .. } = n {
                assert!(label.iter().all(|l| !l.trim().is_empty()), "{label:?}");
            }
        }
    }

    /// German and Polish labels are translations, not English copies (0.8; the frontend's
    /// `src/app/i18n.test.ts` checks the same model with its full allow-list).
    #[test]
    fn labels_are_translated() {
        // Language names in their own language, and words German/Polish share with English.
        const SAME: [&str; 8] = ["Socinus Studio", "Deutsch", "English", "Polski", "Layouts", "Parallel", "Interlinear", "Website socinianism.com"];
        let clean = |s: &str| s.replacen('&', "", 1).trim_end_matches('…').trim().to_string();
        let mut labels: Vec<&[String; 3]> = model().menus.iter().map(|m| &m.label).collect();
        for n in all() {
            if let JNode::Item { label, .. } | JNode::Role { label, .. } | JNode::Submenu { label, .. } | JNode::Dynamic { label, .. } = n {
                labels.push(label);
            }
        }
        for l in labels {
            let en = clean(&l[1]);
            if en.chars().filter(|c| c.is_alphabetic()).count() <= 3 || SAME.contains(&en.as_str()) {
                continue;
            }
            assert_ne!(clean(&l[0]), en, "German label is English: {l:?}");
            assert_ne!(clean(&l[2]), en, "Polish label is English: {l:?}");
        }
    }

    #[test]
    fn roles_are_known() {
        let app = ["undo", "redo", "cut", "copy", "paste", "selectAll", "services", "hide", "hideOthers", "showAll", "quit", "minimize", "zoom", "fullscreen", "bringAllToFront"];
        for n in all() {
            if let JNode::Role { role, .. } = n {
                assert!(app.contains(&role.as_str()), "{role}");
            }
        }
    }

    /// The menu in each UI language: localized titles, initial state hides optional features.
    #[test]
    fn resolves_per_language() {
        for (lang, file, edit, view) in [("de", "Datei", "Bearbeiten", "Ansicht"), ("en", "File", "Edit", "View"), ("pl", "Plik", "Edycja", "Widok")] {
            let menus = resolve(model(), &MenuState::initial(lang));
            let titles: Vec<&str> = menus.iter().map(|m| m.label.as_str()).collect();
            assert_eq!(&titles[1..4], [file, edit, view], "{lang}");
            let mut nodes = Vec::new();
            for m in &menus {
                rwalk(&m.items, &mut nodes);
            }
            for n in &nodes {
                if let RNode::Item { label, .. } | RNode::Role { label, .. } | RNode::Submenu { label, .. } = n {
                    assert!(!label.is_empty() && !label.contains('&'), "{lang}: {label:?}");
                }
            }
            // `requires` entries (module manager …) stay hidden until the frontend reports their panel.
            assert!(!nodes.iter().any(|n| matches!(n, RNode::Item { id, .. } if id == "module-manager")));
            for m in &menus {
                assert_ne!(m.items.first(), Some(&RNode::Sep));
                assert_ne!(m.items.last(), Some(&RNode::Sep));
            }
        }
    }

    #[test]
    fn state_sets_checks_disables_and_fills_dynamic_entries() {
        let mut state = MenuState::initial("de");
        state.hidden.retain(|id| id != "module-manager");
        state.checked.push("theme-dark".into());
        state.disabled.push("prev-chapter".into());
        state.dynamic.insert(
            "edition-list".into(),
            vec![DynEntry {
                id: "edition-group:de".into(),
                label: "Deutsch".into(),
                checked: None,
                items: Some(vec![DynEntry { id: "edition:LUT1912".into(), label: "Luther 1912".into(), checked: Some(true), items: None }]),
            }],
        );
        let menus = resolve(model(), &state);
        let mut nodes = Vec::new();
        for m in &menus {
            rwalk(&m.items, &mut nodes);
        }
        let find = |want: &str| nodes.iter().find(|n| matches!(n, RNode::Item { id, .. } | RNode::Submenu { id, .. } if id == want)).copied();
        assert!(matches!(find("theme-dark"), Some(RNode::Item { checked: Some(true), .. })));
        assert!(matches!(find("theme-light"), Some(RNode::Item { checked: Some(false), .. })));
        // The cream evening scheme and the time-of-day mode are radio items like the others.
        assert!(matches!(find("theme-cream"), Some(RNode::Item { checked: Some(false), label, .. }) if label == "Creme (Abend)"));
        assert!(matches!(find("theme-evening"), Some(RNode::Item { checked: Some(false), .. })));
        assert!(matches!(find("prev-chapter"), Some(RNode::Item { enabled: false, .. })));
        assert!(matches!(find("module-manager"), Some(RNode::Item { label, .. }) if label == "Module verwalten"));
        assert!(matches!(find("edition:LUT1912"), Some(RNode::Item { checked: Some(true), .. })));
        // An empty dynamic source shows its disabled placeholder.
        assert!(matches!(find("recent-docs"), Some(RNode::Item { enabled: false, .. })));
    }

    /// Undo/Redo carry the action's name ("Undo Delete Highlight") and are disabled when empty.
    #[test]
    fn labels_override_the_model() {
        let mut state = MenuState::initial("en");
        state.labels.insert("undo".into(), "Undo Delete Highlight".into());
        state.disabled.push("redo".into());
        let menus = resolve(model(), &state);
        let edit = menus.iter().find(|m| m.id == "edit").unwrap();
        assert!(edit.items.iter().any(|n| matches!(n, RNode::Item { id, label, accel: Some(a), enabled: true, .. }
            if id == "undo" && label == "Undo Delete Highlight" && a == "CmdOrCtrl+Z")));
        assert!(edit.items.iter().any(|n| matches!(n, RNode::Item { id, label, enabled: false, .. } if id == "redo" && label == "Redo")));
    }

    #[test]
    fn links_are_a_fixed_list() {
        assert_eq!(link_url("website-en"), Some("https://socinianism.com/"));
        assert!(link_url("report").unwrap().starts_with("https://"));
        assert_eq!(link_url("file:///etc/passwd"), None);
    }
}
