//! Paradigm explorer (V040-ACCORDANCE #10): every attested form of one lemma (Strong number),
//! grouped by its decoded morphology, with counts and the surface forms that carry it. Reads the
//! in-memory grammar index (`index.rs`, STEPBible TAGNT/TAHOT from the open package), so a
//! paradigm costs one pass over the testament's words and no extra data.
//!
//! Bounded output: at most [`MAX_CELLS`] parsings per lemma and [`MAX_FORMS`] surface forms per
//! parsing (the rest counted in `more_forms`).

use std::collections::HashMap;

use serde::Serialize;
use unicode_normalization::UnicodeNormalization;

use super::index::{Feats, Index, DIMS, IN_NA, IN_TR, NO_MORPH};

pub const MAX_CELLS: usize = 400;
pub const MAX_FORMS: usize = 8;

/// One parsing of the lemma: its morphology values, how often it occurs and in which spellings.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ParadigmCell {
    /// Dimension → value, only the dimensions the parsing fills (keys of [`DIMS`]).
    pub feats: Vec<(String, String)>,
    pub count: u32,
    /// Surface forms (accent-normalised, see [`form_key`]) with counts, most frequent first.
    pub forms: Vec<(String, u32)>,
    /// Further distinct forms not listed in `forms`.
    pub more_forms: u32,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Paradigm {
    pub testament: String,
    pub strong: u32,
    /// Occurrences in the chosen text basis.
    pub total: u32,
    /// Distinct surface forms over all parsings.
    pub form_count: u32,
    /// Parsings, most frequent first.
    pub cells: Vec<ParadigmCell>,
    /// More parsings than [`MAX_CELLS`] existed (none known in TAGNT/TAHOT).
    pub truncated: bool,
}

/// Spelling of a form for grouping and display: lower case, grave accent written as acute (Greek
/// running text turns ὁ λόγὸς' final acute into a grave), Hebrew cantillation, meteg and verse
/// marks removed (vowel points stay), punctuation and Hebrew paragraph marks (a following ס / פ) trimmed.
pub fn form_key(surface: &str) -> String {
    let word = surface.split_whitespace().next().unwrap_or("");
    let decomposed: String = word
        .nfd()
        .filter_map(|c| match c {
            '\u{0300}' => Some('\u{0301}'),
            '\u{0591}'..='\u{05AF}' | '\u{05BD}' | '\u{05C0}' | '\u{05C3}' => None,
            _ => Some(c),
        })
        .collect();
    let lower: String = decomposed.nfc().collect::<String>().to_lowercase();
    lower.trim_matches(|c: char| !c.is_alphanumeric() && !is_mark(c)).to_string()
}

fn is_mark(c: char) -> bool {
    matches!(c, '\u{0300}'..='\u{036F}' | '\u{0591}'..='\u{05C7}')
}

/// Text basis flag of a request (`"na"`, `"tr"`, anything else = all words); OT words carry both.
pub fn basis_flag(testament: &str, basis: &str) -> u8 {
    match (testament, basis) {
        ("NT", "na") => IN_NA,
        ("NT", "tr") => IN_TR,
        _ => IN_NA | IN_TR,
    }
}

/// The paradigm of `strong` in one index (testament), counted over words of `basis` (see [`basis_flag`]).
pub fn paradigm(ix: &Index, strong: u32, basis: u8) -> Paradigm {
    struct Acc {
        feats: Feats,
        count: u32,
        forms: HashMap<String, u32>,
    }
    // Several codes can decode to the same parsing (suffix variants), so group by the features.
    let mut cells: HashMap<Feats, Acc> = HashMap::new();
    let mut all_forms: HashMap<String, ()> = HashMap::new();
    let mut total = 0u32;
    if strong != 0 {
        for w in ix.words.iter().filter(|w| w.strong == strong && w.flags & basis != 0) {
            total += 1;
            let feats: Feats = if w.morph == NO_MORPH { [None; 11] } else { ix.feats(w).copied().unwrap_or([None; 11]) };
            let key = form_key(ix.surface(w));
            let acc = cells.entry(feats).or_insert_with(|| Acc { feats, count: 0, forms: HashMap::new() });
            acc.count += 1;
            *acc.forms.entry(key.clone()).or_default() += 1;
            all_forms.insert(key, ());
        }
    }
    let mut list: Vec<Acc> = cells.into_values().collect();
    list.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.feats.cmp(&b.feats)));
    let truncated = list.len() > MAX_CELLS;
    list.truncate(MAX_CELLS);
    let cells = list
        .into_iter()
        .map(|acc| {
            let mut forms: Vec<(String, u32)> = acc.forms.into_iter().collect();
            forms.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
            let more_forms = forms.len().saturating_sub(MAX_FORMS) as u32;
            forms.truncate(MAX_FORMS);
            let feats = DIMS
                .iter()
                .zip(acc.feats.iter())
                .filter_map(|(d, v)| v.map(|v| (d.to_string(), v.to_string())))
                .collect();
            ParadigmCell { feats, count: acc.count, forms, more_forms }
        })
        .collect();
    Paradigm { testament: ix.testament.to_string(), strong, total, form_count: all_forms.len() as u32, cells, truncated }
}

#[cfg(test)]
mod tests {
    use super::super::index::testing::index;
    use super::*;

    fn feat<'a>(c: &'a ParadigmCell, dim: &str) -> Option<&'a str> {
        c.feats.iter().find(|(d, _)| d == dim).map(|(_, v)| v.as_str())
    }

    #[test]
    fn groups_by_parsing_with_counts_and_forms() {
        let ix = index(
            "NT",
            &[
                (43001001, "λόγος/3056/N-NSM λόγος/3056/N-NSM θεὸν/2316/N-ASM λόγος/3056/N-NSM"),
                (43001014, "Λόγος/3056/N-NSM λόγου/3056/N-GSM"),
                (43001015, "λόγον/3056/N-ASM λόγοι/3056/N-NPM"),
            ],
            &[],
        );
        let p = paradigm(&ix, 3056, IN_NA | IN_TR);
        assert_eq!(p.total, 7);
        assert_eq!(p.cells.len(), 4);
        let nom = &p.cells[0];
        assert_eq!((feat(nom, "case"), feat(nom, "number"), feat(nom, "gender")), (Some("nominative"), Some("singular"), Some("masculine")));
        assert_eq!(nom.count, 4);
        // Capitalised "Λόγος" folds into "λόγος".
        assert_eq!(nom.forms, vec![("λόγος".to_string(), 4)]);
        assert_eq!(p.form_count, 4);
        assert_eq!(p.cells.iter().map(|c| c.count).sum::<u32>(), p.total);
        // Other lemmas and unknown numbers stay out.
        assert_eq!(paradigm(&ix, 2316, IN_NA).total, 1);
        assert_eq!(paradigm(&ix, 9999, IN_NA).cells.len(), 0);
        assert_eq!(paradigm(&ix, 0, IN_NA).total, 0);
    }

    #[test]
    fn verbs_keep_tense_voice_mood_person() {
        let ix = index("NT", &[(43001001, "ἦν/1510/V-IAI-3S ἦν/1510/V-IAI-3S ἐστιν/1510/V-PAI-3S εἰμι/1510/V-PAI-1S ὤν/1510/V-PAP-NSM")], &[]);
        let p = paradigm(&ix, 1510, IN_NA);
        assert_eq!(p.cells.len(), 4);
        let impf = &p.cells[0];
        assert_eq!((feat(impf, "tense"), feat(impf, "mood"), feat(impf, "person"), feat(impf, "number")), (Some("imperfect"), Some("indicative"), Some("3"), Some("singular")));
        assert_eq!(impf.count, 2);
        let ptc = p.cells.iter().find(|c| feat(c, "mood") == Some("participle")).unwrap();
        assert_eq!((feat(ptc, "case"), feat(ptc, "person")), (Some("nominative"), None));
    }

    #[test]
    fn text_basis_filters_words() {
        let ix = index("NT", &[(54003016, "θεὸς/2316/N-NSM/K(N) θεός/2316/N-NSM/NKO")], &[]);
        assert_eq!(paradigm(&ix, 2316, basis_flag("NT", "na")).total, 1);
        assert_eq!(paradigm(&ix, 2316, basis_flag("NT", "tr")).total, 2);
        // Grave and acute are one form.
        assert_eq!(paradigm(&ix, 2316, basis_flag("NT", "all")).cells[0].forms, vec![("θεός".to_string(), 2)]);
        assert_eq!(basis_flag("OT", "na"), IN_NA | IN_TR);
    }

    #[test]
    fn caps_forms_per_cell() {
        let spec: Vec<String> = (0..12).map(|i| format!("x{i}/5/N-NSM")).collect();
        let ix = index("NT", &[(40001001, &spec.join(" "))], &[]);
        let p = paradigm(&ix, 5, IN_NA);
        assert_eq!(p.cells[0].forms.len(), MAX_FORMS);
        assert_eq!(p.cells[0].more_forms, 12 - MAX_FORMS as u32);
        assert_eq!(p.form_count, 12);
    }

    #[test]
    fn hebrew_forms_drop_cantillation() {
        assert_eq!(form_key("בָּרָ֣א"), "בָּרָא");
        assert_eq!(form_key("Λόγος,"), "λόγος");
        assert_eq!(form_key("λόγὸς"), "λόγός");
        assert_eq!(form_key("בְּרָאתִ֑יו ס"), "בְּרָאתִיו");
        let ix = Index::build(
            "OT",
            vec![(1001001u32, "בָּרָ֣א", Some(1254i64), Some("HVqp3ms"), None), (1002003, "בָּרָ֖א", Some(1254), Some("HVqp3ms"), None), (1005001, "בְּרֹ֤א", Some(1254), Some("HVqc"), None)],
            Vec::new(),
        );
        let p = paradigm(&ix, 1254, basis_flag("OT", "all"));
        assert_eq!(p.total, 3);
        assert_eq!(p.cells[0].forms, vec![("בָּרָא".to_string(), 2)]);
        assert_eq!((feat(&p.cells[0], "stem"), feat(&p.cells[0], "form"), feat(&p.cells[0], "person")), (Some("qal"), Some("perfect"), Some("3")));
    }
}
