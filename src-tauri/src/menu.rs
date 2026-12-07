//! Native menu (App/File/Edit/View/Window/Help). Custom items only emit their id as the `menu`
//! event to the main window; the frontend maps ids to actions (`src/app/actions.ts`). Standard
//! items (copy, paste, minimize, …) are the platform's own. Labels follow the UI language: the
//! frontend calls `menu_set_lang` at start and whenever the language changes.

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Emitter, Runtime};

/// Custom items: (id, accelerator). The id is also the action id in the frontend.
pub const ITEMS: &[(&str, Option<&str>)] = &[
    ("settings", Some("CmdOrCtrl+,")),
    ("about", None),
    ("new-note", Some("CmdOrCtrl+N")),
    ("new-deck", Some("CmdOrCtrl+Shift+N")),
    ("share", None),
    ("close-panel", Some("CmdOrCtrl+W")),
    ("palette", Some("CmdOrCtrl+K")),
    ("search", Some("CmdOrCtrl+F")),
    ("context-rail", Some("CmdOrCtrl+\\")),
    ("home", Some("CmdOrCtrl+Shift+H")),
    ("layout-study", Some("CmdOrCtrl+1")),
    ("layout-parallel", Some("CmdOrCtrl+2")),
    ("layout-reset", None),
    ("close-all", Some("CmdOrCtrl+Shift+W")),
    ("zoom-in", Some("CmdOrCtrl+=")),
    ("zoom-out", Some("CmdOrCtrl+-")),
    ("zoom-reset", Some("CmdOrCtrl+0")),
    ("font-bigger", Some("CmdOrCtrl+Alt+=")),
    ("font-smaller", Some("CmdOrCtrl+Alt+-")),
    ("font-reset", Some("CmdOrCtrl+Alt+0")),
    ("theme-next", Some("CmdOrCtrl+Shift+L")),
    ("shortcuts", Some("CmdOrCtrl+/")),
    ("hints", None),
];

/// Menu label for an id or a submenu key in `lang` (de, en, pl; English otherwise).
pub fn label(lang: &str, key: &str) -> &'static str {
    let (de, en, pl) = match key {
        "m.file" => ("Ablage", "File", "Plik"),
        "m.edit" => ("Bearbeiten", "Edit", "Edycja"),
        "m.view" => ("Darstellung", "View", "Widok"),
        "m.window" => ("Fenster", "Window", "Okno"),
        "m.help" => ("Hilfe", "Help", "Pomoc"),
        "settings" => ("Einstellungen …", "Settings…", "Ustawienia…"),
        "about" => ("Über Sozzini Studio", "About Socinus Studio", "O Socinus Studio"),
        "new-note" => ("Neue Notiz", "New Note", "Nowa notatka"),
        "new-deck" => ("Neue Präsentation", "New Slide Deck", "Nowa prezentacja"),
        "share" => ("Stelle teilen …", "Share Passage…", "Udostępnij fragment…"),
        "close-panel" => ("Panel schließen", "Close Panel", "Zamknij panel"),
        "palette" => ("Befehlsfeld …", "Command Box…", "Pole poleceń…"),
        "search" => ("Suchen", "Search", "Szukaj"),
        "context-rail" => ("Kontextleiste", "Context Rail", "Panel kontekstu"),
        "home" => ("Startseite", "Home", "Strona startowa"),
        "layout-study" => ("Layout: Studium", "Layout: Study", "Układ: Studium"),
        "layout-parallel" => ("Layout: Parallel", "Layout: Parallel", "Układ: Równolegle"),
        "layout-reset" => ("Layout zurücksetzen", "Reset Layout", "Resetuj układ"),
        "close-all" => ("Alle Panels schließen", "Close All Panels", "Zamknij wszystkie panele"),
        "zoom-in" => ("Oberfläche vergrößern", "Zoom In", "Powiększ interfejs"),
        "zoom-out" => ("Oberfläche verkleinern", "Zoom Out", "Pomniejsz interfejs"),
        "zoom-reset" => ("Tatsächliche Größe", "Actual Zoom", "Rzeczywisty rozmiar"),
        "font-bigger" => ("Schrift größer", "Bigger Text", "Większy tekst"),
        "font-smaller" => ("Schrift kleiner", "Smaller Text", "Mniejszy tekst"),
        "font-reset" => ("Normale Schriftgröße", "Actual Size", "Normalny rozmiar"),
        "theme-next" => ("Darstellung wechseln", "Switch Appearance", "Zmień wygląd"),
        "shortcuts" => ("Tastenkürzel", "Keyboard Shortcuts", "Skróty klawiszowe"),
        "hints" => ("Erste Schritte zeigen", "Show First Steps", "Pokaż pierwsze kroki"),
        _ => ("?", "?", "?"),
    };
    match lang {
        "de" => de,
        "pl" => pl,
        _ => en,
    }
}

fn item<R: Runtime>(app: &AppHandle<R>, lang: &str, id: &str) -> tauri::Result<MenuItem<R>> {
    let accel = ITEMS.iter().find(|(i, _)| *i == id).and_then(|(_, a)| *a);
    MenuItem::with_id(app, id, label(lang, id), true, accel)
}

/// Builds the whole menu bar in `lang`.
pub fn build<R: Runtime>(app: &AppHandle<R>, lang: &str) -> tauri::Result<Menu<R>> {
    let sep = || PredefinedMenuItem::separator(app);
    let it = |id: &str| item(app, lang, id);

    #[cfg(target_os = "macos")]
    let app_menu = Submenu::with_items(
        app,
        "Socinus Studio",
        true,
        &[
            &it("about")?,
            &sep()?,
            &it("settings")?,
            &sep()?,
            &PredefinedMenuItem::services(app, None)?,
            &sep()?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &sep()?,
            &PredefinedMenuItem::quit(app, None)?,
        ],
    )?;

    let file = Submenu::with_items(
        app,
        label(lang, "m.file"),
        true,
        &[&it("new-note")?, &it("new-deck")?, &sep()?, &it("share")?, &sep()?, &it("close-panel")?, &it("close-all")?],
    )?;
    #[cfg(not(target_os = "macos"))]
    {
        file.append(&sep()?)?;
        file.append(&it("settings")?)?;
        file.append(&PredefinedMenuItem::quit(app, None)?)?;
    }

    let edit = Submenu::with_items(
        app,
        label(lang, "m.edit"),
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &sep()?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
            &sep()?,
            &it("search")?,
        ],
    )?;

    let view = Submenu::with_items(
        app,
        label(lang, "m.view"),
        true,
        &[
            &it("palette")?,
            &it("home")?,
            &it("context-rail")?,
            &sep()?,
            &it("layout-study")?,
            &it("layout-parallel")?,
            &it("layout-reset")?,
            &sep()?,
            &it("zoom-in")?,
            &it("zoom-out")?,
            &it("zoom-reset")?,
            &sep()?,
            &it("font-bigger")?,
            &it("font-smaller")?,
            &it("font-reset")?,
            &it("theme-next")?,
            &sep()?,
            &PredefinedMenuItem::fullscreen(app, None)?,
        ],
    )?;

    let window = Submenu::with_items(
        app,
        label(lang, "m.window"),
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
        ],
    )?;

    let help = Submenu::with_items(app, label(lang, "m.help"), true, &[&it("shortcuts")?, &it("hints")?])?;
    #[cfg(not(target_os = "macos"))]
    help.append(&it("about")?)?;

    #[cfg(target_os = "macos")]
    return Menu::with_items(app, &[&app_menu, &file, &edit, &view, &window, &help]);
    #[cfg(not(target_os = "macos"))]
    Menu::with_items(app, &[&file, &edit, &view, &window, &help])
}

/// Forwards a custom menu item to the main window as `menu` event (payload: the item id).
pub fn forward<R: Runtime>(app: &AppHandle<R>, id: &str) {
    if ITEMS.iter().any(|(i, _)| *i == id) {
        let _ = app.emit_to("main", "menu", id.to_string());
    }
}

/// Rebuilds the menu in the UI language.
#[tauri::command]
pub fn menu_set_lang(app: AppHandle, lang: String) -> Result<(), String> {
    let menu = build(&app, &lang).map_err(|e| e.to_string())?;
    app.set_menu(menu).map(|_| ()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_item_has_labels_in_all_languages() {
        for (id, _) in ITEMS {
            for lang in ["de", "en", "pl"] {
                assert_ne!(label(lang, id), "?", "{id} {lang}");
            }
        }
        for key in ["m.file", "m.edit", "m.view", "m.window", "m.help"] {
            assert_ne!(label("pl", key), "?");
        }
    }

    #[test]
    fn accelerators_are_unique() {
        let mut keys: Vec<&str> = ITEMS.iter().filter_map(|(_, a)| *a).collect();
        let n = keys.len();
        keys.sort_unstable();
        keys.dedup();
        assert_eq!(keys.len(), n);
    }
}
