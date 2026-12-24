//! Edition titles in the interface languages (DE, EN, PL).
//!
//! The content packages store one title per edition, partly German ("Biblia Gdańska (1632, Ausgabe
//! 1881)", "Elberfelder Übersetzung 1905 (unrevidiert)") and English for the original-language
//! texts. The table `src/core/editionTitles.json` is shared with the interface (`editionTitle` in
//! `src/core/originalText.ts`), so the PDF export names an edition as the app does. Editions without
//! an entry (the further editions of `bibles.szdb`, imported modules) keep their stored title, which
//! is in their own language.

use std::collections::HashMap;
use std::sync::OnceLock;

type Titles = HashMap<String, HashMap<String, String>>;

fn table() -> &'static Titles {
    static TABLE: OnceLock<Titles> = OnceLock::new();
    TABLE.get_or_init(|| serde_json::from_str(include_str!("../../../src/core/editionTitles.json")).unwrap_or_default())
}

/// Title of edition `code` in the interface language `lang` (`de`, `en`, `pl`); `stored` (the title
/// of the package) when the table has no entry. An unknown language takes the English title.
pub fn edition_title(code: &str, stored: &str, lang: &str) -> String {
    match table().get(code) {
        Some(t) => t.get(lang).or_else(|| t.get("en")).cloned().unwrap_or_else(|| stored.to_string()),
        None => stored.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_shared_table_parses_and_has_every_language() {
        let t = table();
        assert!(t.len() >= 16, "{} entries", t.len());
        for (code, titles) in t {
            for lang in ["de", "en", "pl"] {
                assert!(titles.get(lang).is_some_and(|s| !s.trim().is_empty()), "{code} has no {lang} title");
            }
        }
    }

    #[test]
    fn german_words_stay_out_of_english_and_polish_titles() {
        assert_eq!(edition_title("PLBG", "Biblia Gdańska (1632, Ausgabe 1881)", "pl"), "Biblia Gdańska (1632, wydanie z 1881 r.)");
        assert_eq!(edition_title("PLBG", "Biblia Gdańska (1632, Ausgabe 1881)", "en"), "Biblia Gdańska (1632, 1881 edition)");
        assert_eq!(edition_title("PLBG", "Biblia Gdańska (1632, Ausgabe 1881)", "de"), "Biblia Gdańska (1632, Ausgabe 1881)");
        for (code, titles) in table() {
            for lang in ["en", "pl"] {
                let s = &titles[lang];
                for word in ["Ausgabe", "Übersetzung", "unrevidiert", "griechisch", "englisch", "Das Neue"] {
                    assert!(!s.contains(word), "{code} {lang}: {s}");
                }
            }
        }
    }

    #[test]
    fn editions_without_an_entry_keep_their_stored_title() {
        assert_eq!(edition_title("LSG", "Louis Segond 1910", "pl"), "Louis Segond 1910");
        assert_eq!(edition_title("PLBG", "x", "fr"), "Biblia Gdańska (1632, 1881 edition)");
    }
}
