//! STEPBible TAGNT witness codes (`src_word.text_witness`) and the witness class of a word.
//!
//! TAGNT names the editions that contain a word: `N` Nestle-Aland 27/28, `K` the Greek text behind
//! the KJV (Scrivener 1894, Textus Receptus), `O` other major editions. A lower-case letter marks a
//! difference "too minor to entail a different translation"; a letter in brackets marks a variant:
//! that edition reads something else at this place (e.g. `N(K)O` at 1 Tim 3:16: NA ὅς, the TR has
//! θεός). `src_word` holds only words of NA or TR, never the variant word behind a bracket.
//!
//! Classes: `both` (in NA and TR), `tr` (TR/KJV only), `na` (NA only, the TR has nothing here),
//! `diff` (NA word, the TR reads differently here), `other` (neither, e.g. `(k)O`).

use serde::Serialize;

/// Presence of one edition family in a code.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Presence {
    #[default]
    Absent,
    /// Contains the word; `minor` for a lower-case letter.
    In { minor: bool },
    /// Reads differently at this place (letter in brackets).
    Variant { minor: bool },
}

impl Presence {
    pub fn is_in(self) -> bool {
        matches!(self, Presence::In { .. })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Witness {
    pub na: Presence,
    pub tr: Presence,
    pub other: Presence,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Class {
    Both,
    Tr,
    Na,
    Diff,
    Other,
}

impl Class {
    pub fn key(self) -> &'static str {
        match self {
            Class::Both => "both",
            Class::Tr => "tr",
            Class::Na => "na",
            Class::Diff => "diff",
            Class::Other => "other",
        }
    }
}

impl Witness {
    /// Parses a TAGNT word type such as `NKO`, `N(k)O`, `K(o)`, `(k)O`. Unknown characters are ignored.
    pub fn parse(code: &str) -> Witness {
        let mut w = Witness::default();
        let mut bracket = false;
        for c in code.chars() {
            match c {
                '(' => bracket = true,
                ')' => bracket = false,
                _ => {
                    let minor = c.is_ascii_lowercase();
                    let p = if bracket { Presence::Variant { minor } } else { Presence::In { minor } };
                    let slot = match c.to_ascii_uppercase() {
                        'N' => &mut w.na,
                        'K' => &mut w.tr,
                        'O' => &mut w.other,
                        _ => continue,
                    };
                    // An unbracketed letter wins over a bracketed one of the same family.
                    if !slot.is_in() {
                        *slot = p;
                    }
                }
            }
        }
        w
    }

    pub fn class(self) -> Class {
        match (self.na, self.tr) {
            (Presence::In { .. }, Presence::In { .. }) => Class::Both,
            (_, Presence::In { .. }) => Class::Tr,
            (Presence::In { .. }, Presence::Variant { .. }) => Class::Diff,
            (Presence::In { .. }, Presence::Absent) => Class::Na,
            _ => Class::Other,
        }
    }

    /// The difference affects the translation (upper-case deciding letter). `both` is never major.
    pub fn major(self) -> bool {
        let up = |p: Presence| matches!(p, Presence::In { minor: false } | Presence::Variant { minor: false });
        match self.class() {
            Class::Both => false,
            Class::Tr => up(self.tr),
            Class::Na => up(self.na),
            Class::Diff => up(self.tr),
            Class::Other => up(self.other) || up(self.tr) || up(self.na),
        }
    }

    pub fn in_na(self) -> bool {
        self.na.is_in()
    }

    pub fn in_tr(self) -> bool {
        self.tr.is_in()
    }

    /// NA word standing in for a TR form that differs only in a minor way (`N(k)`): usable in a TR
    /// reading, flagged as approximate.
    pub fn tr_stand_in(self) -> bool {
        self.na.is_in() && self.tr == Presence::Variant { minor: true }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cls(code: &str) -> (Class, bool) {
        let w = Witness::parse(code);
        (w.class(), w.major())
    }

    #[test]
    fn classes_of_all_codes_in_the_package() {
        assert_eq!(cls("NKO"), (Class::Both, false));
        assert_eq!(cls("NK"), (Class::Both, false));
        assert_eq!(cls("NK(O)"), (Class::Both, false));
        assert_eq!(cls("NK(o)"), (Class::Both, false));
        assert_eq!(cls("K"), (Class::Tr, true));
        assert_eq!(cls("KO"), (Class::Tr, true));
        assert_eq!(cls("K(o)"), (Class::Tr, true));
        assert_eq!(cls("K(O)"), (Class::Tr, true));
        assert_eq!(cls("k"), (Class::Tr, false));
        assert_eq!(cls("ko"), (Class::Tr, false));
        assert_eq!(cls("k(o)"), (Class::Tr, false));
        assert_eq!(cls("N"), (Class::Na, true));
        assert_eq!(cls("NO"), (Class::Na, true));
        assert_eq!(cls("N(O)"), (Class::Na, true));
        assert_eq!(cls("N(o)"), (Class::Na, true));
        assert_eq!(cls("N(K)O"), (Class::Diff, true));
        assert_eq!(cls("N(K)(o)"), (Class::Diff, true));
        assert_eq!(cls("N(K)(O)"), (Class::Diff, true));
        assert_eq!(cls("N(K)"), (Class::Diff, true));
        assert_eq!(cls("N(k)O"), (Class::Diff, false));
        assert_eq!(cls("N(k)(o)"), (Class::Diff, false));
        assert_eq!(cls("N(k)"), (Class::Diff, false));
        assert_eq!(cls("(k)O"), (Class::Other, true));
    }

    #[test]
    fn text_membership() {
        let w = Witness::parse("N(k)O");
        assert!(w.in_na() && !w.in_tr() && w.tr_stand_in());
        let w = Witness::parse("N(K)O");
        assert!(w.in_na() && !w.in_tr() && !w.tr_stand_in());
        let w = Witness::parse("ko");
        assert!(!w.in_na() && w.in_tr());
        assert!(Witness::parse("NKO").in_tr());
        assert_eq!(Witness::parse(""), Witness::default());
    }
}
