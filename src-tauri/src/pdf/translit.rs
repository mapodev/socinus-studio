//! Transliteration of the source text (Greek, Hebrew) into Latin script for the interlinear sheet.
//!
//! A simplified academic scheme (close to SBL "general purpose"): Greek η/ω as ē/ō, rough
//! breathing as initial h; Hebrew with spirantised begadkefat (v, kh, f), vowel quality marked
//! (ā, ē, ō …), accents and cantillation dropped.

use unicode_normalization::UnicodeNormalization;

/// Transliterates a source word; `hebrew` selects the Hebrew scheme.
pub fn transliterate(surface: &str, hebrew: bool) -> String {
    if hebrew {
        hebrew_word(surface)
    } else {
        greek_word(surface)
    }
}

// ---------------------------------------------------------------- Greek

fn greek_base(c: char) -> Option<&'static str> {
    Some(match c {
        'α' => "a",
        'β' => "b",
        'γ' => "g",
        'δ' => "d",
        'ε' => "e",
        'ζ' => "z",
        'η' => "ē",
        'θ' => "th",
        'ι' => "i",
        'κ' => "k",
        'λ' => "l",
        'μ' => "m",
        'ν' => "n",
        'ξ' => "x",
        'ο' => "o",
        'π' => "p",
        'ρ' => "r",
        'σ' | 'ς' | 'ϲ' => "s",
        'τ' => "t",
        'υ' => "y",
        'φ' => "ph",
        'χ' => "ch",
        'ψ' => "ps",
        'ω' => "ō",
        _ => return None,
    })
}

fn is_greek_vowel(c: char) -> bool {
    matches!(c, 'α' | 'ε' | 'η' | 'ι' | 'ο' | 'υ' | 'ω')
}

fn greek_word(surface: &str) -> String {
    // Decompose: base letters followed by combining marks.
    let decomposed: Vec<char> = surface.nfd().collect();
    let mut letters: Vec<(char, bool, bool, bool)> = Vec::new(); // (lowercase base, upper, rough, iota subscript)
    for c in decomposed {
        match c {
            '\u{0314}' => {
                if let Some(last) = letters.last_mut() {
                    last.2 = true;
                }
            }
            '\u{0345}' => {
                if let Some(last) = letters.last_mut() {
                    last.3 = true;
                }
            }
            // Smooth breathing, accents, diaeresis and other combining marks carry no sound here.
            '\u{0300}'..='\u{036F}' => {}
            _ => {
                let lower = c.to_lowercase().next().unwrap_or(c);
                letters.push((lower, c != lower, false, false));
            }
        }
    }
    let mut out = String::new();
    let rough = letters.iter().take(2).any(|l| l.2);
    let first_upper = letters.first().map(|l| l.1).unwrap_or(false);
    if rough && letters.first().map(|l| is_greek_vowel(l.0) || l.0 == 'ρ').unwrap_or(false) {
        if letters[0].0 == 'ρ' {
            out.push_str("rh");
            letters.remove(0);
        } else {
            out.push('h');
        }
    }
    let mut i = 0;
    while i < letters.len() {
        let (c, _, _, iota) = letters[i];
        let next = letters.get(i + 1).map(|l| l.0);
        // υ after a vowel forms a diphthong and is written u (au, eu, ou, ēu).
        if c == 'υ' && i > 0 && matches!(letters[i - 1].0, 'α' | 'ε' | 'η' | 'ο' | 'ω') {
            out.push('u');
            i += 1;
            continue;
        }
        // Nasal γ before velars.
        if c == 'γ' && matches!(next, Some('γ' | 'κ' | 'ξ' | 'χ')) {
            out.push('n');
            i += 1;
            continue;
        }
        match greek_base(c) {
            Some(s) => out.push_str(s),
            None => out.push(c),
        }
        if iota {
            out.push('i');
        }
        i += 1;
    }
    if first_upper {
        let mut chars = out.chars();
        if let Some(f) = chars.next() {
            return f.to_uppercase().chain(chars).collect();
        }
    }
    out
}

// ---------------------------------------------------------------- Hebrew

const DAGESH: char = '\u{05BC}';
const SHIN_DOT: char = '\u{05C1}';
const SIN_DOT: char = '\u{05C2}';

fn hebrew_vowel(c: char) -> Option<&'static str> {
    Some(match c {
        '\u{05B0}' => "ə", // shewa (written only where vocal, see below)
        '\u{05B1}' => "ĕ",
        '\u{05B2}' => "ă",
        '\u{05B3}' => "ŏ",
        '\u{05B4}' => "i",
        '\u{05B5}' => "ē",
        '\u{05B6}' => "e",
        '\u{05B7}' => "a",
        '\u{05B8}' | '\u{05C7}' => "ā",
        '\u{05B9}' | '\u{05BA}' => "ō",
        '\u{05BB}' => "u",
        _ => return None,
    })
}

struct HebLetter {
    base: char,
    dagesh: bool,
    shin: Option<bool>,
    vowels: Vec<char>,
}

fn hebrew_consonant(l: &HebLetter) -> &'static str {
    match l.base {
        'א' => "ʾ",
        'ב' => {
            if l.dagesh {
                "b"
            } else {
                "v"
            }
        }
        'ג' => "g",
        'ד' => "d",
        'ה' => "h",
        'ו' => "w",
        'ז' => "z",
        'ח' => "ḥ",
        'ט' => "ṭ",
        'י' => "y",
        'כ' | 'ך' => {
            if l.dagesh {
                "k"
            } else {
                "kh"
            }
        }
        'ל' => "l",
        'מ' | 'ם' => "m",
        'נ' | 'ן' => "n",
        'ס' => "s",
        'ע' => "ʿ",
        'פ' | 'ף' => {
            if l.dagesh {
                "p"
            } else {
                "f"
            }
        }
        'צ' | 'ץ' => "ṣ",
        'ק' => "q",
        'ר' => "r",
        'ש' => {
            if l.shin == Some(false) {
                "ś"
            } else {
                "š"
            }
        }
        'ת' => "t",
        _ => "",
    }
}

fn hebrew_word(surface: &str) -> String {
    let mut letters: Vec<HebLetter> = Vec::new();
    let mut out = String::new();
    let flush = |letters: &mut Vec<HebLetter>, out: &mut String| {
        out.push_str(&hebrew_segment(letters));
        letters.clear();
    };
    for c in surface.chars() {
        match c {
            '\u{05D0}'..='\u{05EA}' => letters.push(HebLetter { base: c, dagesh: false, shin: None, vowels: Vec::new() }),
            DAGESH => {
                if let Some(l) = letters.last_mut() {
                    l.dagesh = true;
                }
            }
            SHIN_DOT | SIN_DOT => {
                if let Some(l) = letters.last_mut() {
                    l.shin = Some(c == SHIN_DOT);
                }
            }
            '\u{05B0}'..='\u{05BB}' | '\u{05C7}' => {
                if let Some(l) = letters.last_mut() {
                    l.vowels.push(c);
                }
            }
            // Maqaf joins words; morpheme separators in the source split prefixes.
            '\u{05BE}' => {
                flush(&mut letters, &mut out);
                out.push('-');
            }
            '/' => {
                flush(&mut letters, &mut out);
                out.push('-');
            }
            // Cantillation, meteg, rafe, paseq, sof pasuq and anything else: silent.
            _ => {}
        }
    }
    flush(&mut letters, &mut out);
    out.trim_matches('-').to_string()
}

fn hebrew_segment(letters: &[HebLetter]) -> String {
    let mut out = String::new();
    let n = letters.len();
    let mut i = 0;
    while i < n {
        let l = &letters[i];
        let prev_vowel = i.checked_sub(1).and_then(|p| letters[p].vowels.iter().rev().find_map(|v| hebrew_vowel(*v)));
        // Vav as vowel letter: shureq (וּ without vowel) and holam male (וֹ).
        if l.base == 'ו' && i > 0 {
            if l.dagesh && l.vowels.is_empty() {
                out.push('ū');
                i += 1;
                continue;
            }
            if l.vowels == ['\u{05B9}'] && prev_vowel.is_none() {
                out.push('ō');
                i += 1;
                continue;
            }
        }
        // Yod as vowel letter after hiriq or tsere.
        if l.base == 'י' && l.vowels.is_empty() && !l.dagesh && matches!(prev_vowel, Some("i") | Some("ē")) {
            if prev_vowel == Some("i") {
                out.pop();
                out.push('ī');
            }
            i += 1;
            continue;
        }
        // Final he without vowel after a vowel is a vowel letter.
        if l.base == 'ה' && i + 1 == n && l.vowels.is_empty() && !l.dagesh && prev_vowel.is_some() {
            out.push('h');
            i += 1;
            continue;
        }
        out.push_str(hebrew_consonant(l));
        for v in &l.vowels {
            if let Some(s) = hebrew_vowel(*v) {
                // Shewa is vocal only on the first consonant of a word segment.
                if *v == '\u{05B0}' && i != 0 {
                    continue;
                }
                out.push_str(s);
            }
        }
        i += 1;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn greek_examples() {
        assert_eq!(transliterate("οὕτως", false), "houtōs");
        assert_eq!(transliterate("ἠγάπησεν", false), "ēgapēsen");
        assert_eq!(transliterate("θεὸς", false), "theos");
        assert_eq!(transliterate("ἄγγελος", false), "angelos");
        assert_eq!(transliterate("Ἰησοῦς", false), "Iēsous");
        assert_eq!(transliterate("ῥῆμα", false), "rhēma");
        assert_eq!(transliterate("τῷ", false), "tōi");
        assert_eq!(transliterate("υἱὸς", false), "hyios");
    }

    #[test]
    fn hebrew_examples() {
        assert_eq!(transliterate("בְּ/רֵאשִׁ֖ית", true), "bə-rēʾšīt");
        assert_eq!(transliterate("בָּרָ֣א", true), "bārāʾ");
        assert_eq!(transliterate("אֱלֹהִ֑ים", true), "ʾĕlōhīm");
        assert_eq!(transliterate("אֵ֥ת", true), "ʾēt");
    }
}
