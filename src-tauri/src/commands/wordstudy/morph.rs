//! Decoding of the morphology codes (`src_word.morph`) for `studio.szdb.morph_parse`.
//!
//! Same rules and keys as `src/panels/lexicon/morph.ts` (UI); both check the table
//! `src/panels/lexicon/morph.fixtures.json`. NT: Robinson/TAGNT (`V-2AAI-3S`, crasis
//! `CONJ + G1565=D-APM`); OT: TAHOT (`HR/Ncfsa`, `Hc/Vqw3ms`, two words with `//`).
//! Unknown input yields `pos = "unknown"`, never a guessed grammar.

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Segment {
    pub role: &'static str,
    pub pos: &'static str,
    pub subtype: Option<&'static str>,
    pub stem: Option<&'static str>,
    pub form: Option<&'static str>,
    pub tense: Option<&'static str>,
    pub second: bool,
    pub voice: Option<&'static str>,
    pub mood: Option<&'static str>,
    pub person: Option<u8>,
    pub case: Option<&'static str>,
    pub number: Option<&'static str>,
    pub gender: Option<&'static str>,
    pub state: Option<&'static str>,
    pub possessor: Option<&'static str>,
    pub extras: Vec<&'static str>,
    pub strong: Option<i64>,
}

#[derive(Debug, Clone)]
pub struct Parse {
    pub lang: &'static str,
    pub words: Vec<Vec<Segment>>,
}

impl Parse {
    /// Main part of the first word.
    pub fn main(&self) -> Segment {
        let word = self.words.first();
        word.and_then(|w| w.iter().find(|s| s.role == "main").or(w.first()))
            .cloned()
            .unwrap_or_else(|| unknown("main"))
    }

    /// Prefixes of the first word, e.g. `conjunction+preposition`.
    pub fn prefixes(&self) -> Option<String> {
        let w = self.words.first()?;
        let p: Vec<&str> = w.iter().filter(|s| s.role == "prefix").map(|s| s.pos).collect();
        (!p.is_empty()).then(|| p.join("+"))
    }

    /// Suffixes of the first word, e.g. `pronominal`.
    pub fn suffixes(&self) -> Option<String> {
        let w = self.words.first()?;
        let p: Vec<&str> = w.iter().filter(|s| s.role == "suffix").map(|s| s.subtype.unwrap_or(s.pos)).collect();
        (!p.is_empty()).then(|| p.join("+"))
    }
}

fn unknown(role: &'static str) -> Segment {
    Segment { role, pos: "unknown", ..Default::default() }
}

fn ch(s: &str, i: usize) -> Option<char> {
    s.chars().nth(i)
}

// --- New Testament -----------------------------------------------------------------------------

fn nt_pos(head: &str) -> Option<&'static str> {
    Some(match head {
        "N" => "noun",
        "A" => "adjective",
        "T" => "article",
        "V" => "verb",
        "P" => "personal-pronoun",
        "R" => "relative-pronoun",
        "C" => "reciprocal-pronoun",
        "D" => "demonstrative-pronoun",
        "K" => "correlative-pronoun",
        "I" => "interrogative-pronoun",
        "X" => "indefinite-pronoun",
        "Q" => "correlative-interrogative-pronoun",
        "F" => "reflexive-pronoun",
        "S" => "possessive-pronoun",
        "ADV" => "adverb",
        "CONJ" => "conjunction",
        "COND" => "conditional",
        "PRT" => "particle",
        "PREP" => "preposition",
        "INJ" => "interjection",
        "ARAM" => "aramaic-word",
        "HEB" => "hebrew-word",
        _ => return None,
    })
}

fn nt_case(c: char) -> Option<&'static str> {
    Some(match c {
        'N' => "nominative",
        'G' => "genitive",
        'D' => "dative",
        'A' => "accusative",
        'V' => "vocative",
        _ => return None,
    })
}

fn nt_number(c: char) -> Option<&'static str> {
    Some(match c {
        'S' => "singular",
        'P' => "plural",
        _ => return None,
    })
}

fn nt_gender(c: char) -> Option<&'static str> {
    Some(match c {
        'M' => "masculine",
        'F' => "feminine",
        'N' => "neuter",
        _ => return None,
    })
}

fn nt_extras(part: &str) -> Option<&'static [&'static str]> {
    Some(match part {
        "C" => &["comparative"],
        "S" => &["superlative"],
        "N" => &["negative"],
        "I" => &["interrogative"],
        "L" => &["location"],
        "LG" => &["location", "gentilic"],
        "P" => &["person-name"],
        "PG" => &["person-name", "gentilic"],
        "G" => &["gentilic"],
        "T" => &["title"],
        "LI" => &["letter", "indeclinable"],
        "NUI" => &["numeral", "indeclinable"],
        "PRI" => &["proper-name", "indeclinable"],
        "OI" => &["indeclinable"],
        "HEB" => &["hebrew"],
        "ARAM" => &["aramaic"],
        "ATT" => &["attic"],
        "ABB" => &["abbreviated"],
        _ => return None,
    })
}

fn cng(seg: &mut Segment, t: &str) -> bool {
    if t.chars().count() != 3 {
        return false;
    }
    match (ch(t, 0).and_then(nt_case), ch(t, 1).and_then(nt_number), ch(t, 2).and_then(nt_gender)) {
        (Some(c), Some(n), Some(g)) => {
            seg.case = Some(c);
            seg.number = Some(n);
            seg.gender = Some(g);
            true
        }
        _ => false,
    }
}

fn add_extras(seg: &mut Segment, parts: &[&str]) -> bool {
    for p in parts {
        match nt_extras(p) {
            Some(e) => seg.extras.extend_from_slice(e),
            None => return false,
        }
    }
    true
}

fn person_digit(c: Option<char>) -> Option<u8> {
    match c {
        Some(d @ '1'..='3') => Some(d as u8 - b'0'),
        _ => None,
    }
}

fn parse_nt_unit(code: &str, role: &'static str) -> Segment {
    // Codes are ASCII; anything else is unknown (and keeps the byte slicing below safe).
    if !code.is_ascii() {
        return unknown(role);
    }
    let parts: Vec<&str> = code.trim().split('-').collect();
    let head = parts[0];
    let Some(pos) = nt_pos(head) else { return unknown(role) };
    let mut seg = Segment { role, pos, ..Default::default() };
    let mut rest: &[&str] = &parts[1..];
    let first = rest.first().copied().unwrap_or("");

    let ok = match head {
        "V" => {
            let mut t = first;
            if let Some(stripped) = t.strip_prefix('2') {
                seg.second = true;
                t = stripped;
            }
            if t.chars().count() != 3 {
                return unknown(role);
            }
            let tense = match ch(t, 0) {
                Some('P') => "present",
                Some('I') => "imperfect",
                Some('F') => "future",
                Some('A') => "aorist",
                Some('R') => "perfect",
                Some('L') => "pluperfect",
                Some('X') => "none",
                _ => return unknown(role),
            };
            let voice = match ch(t, 1) {
                Some('A') => "active",
                Some('M') => "middle",
                Some('P') => "passive",
                Some('E') => "middle-passive",
                Some('D') => "middle-deponent",
                Some('O') => "passive-deponent",
                Some('N') => "middle-passive-deponent",
                Some('Q') => "impersonal-active",
                Some('X') => "none",
                _ => return unknown(role),
            };
            let mood_c = ch(t, 2);
            let mood = match mood_c {
                Some('I') => "indicative",
                Some('S') => "subjunctive",
                Some('O') => "optative",
                Some('M') => "imperative",
                Some('N') => "infinitive",
                Some('P') => "participle",
                Some('R') => "imperative-participle",
                _ => return unknown(role),
            };
            seg.tense = Some(tense);
            seg.voice = Some(voice);
            seg.mood = Some(mood);
            rest = &rest[1..];
            match mood_c {
                Some('P') | Some('R') => {
                    if !cng(&mut seg, rest.first().copied().unwrap_or("")) {
                        return unknown(role);
                    }
                    rest = &rest[1..];
                }
                Some('N') => {}
                _ => {
                    let pn = rest.first().copied().unwrap_or("");
                    match (pn.chars().count(), person_digit(ch(pn, 0)), ch(pn, 1).and_then(nt_number)) {
                        (2, Some(p), Some(n)) => {
                            seg.person = Some(p);
                            seg.number = Some(n);
                        }
                        _ => return unknown(role),
                    }
                    rest = &rest[1..];
                }
            }
            true
        }
        "P" | "F" => {
            let n = first.chars().count();
            if head == "P" && n == 3 && person_digit(ch(first, 0)).is_some() {
                match (ch(first, 1).and_then(nt_case), ch(first, 2).and_then(nt_number)) {
                    (Some(c), Some(num)) => {
                        seg.person = person_digit(ch(first, 0));
                        seg.case = Some(c);
                        seg.number = Some(num);
                    }
                    _ => return unknown(role),
                }
                rest = &rest[1..];
            } else if n == 4 && person_digit(ch(first, 0)).is_some() && cng(&mut seg, &first[1..]) {
                seg.person = person_digit(ch(first, 0));
                rest = &rest[1..];
            } else if cng(&mut seg, first) {
                rest = &rest[1..];
            } else {
                return unknown(role);
            }
            true
        }
        "S" => {
            if first.chars().count() != 5 || !cng(&mut seg, &first[2..]) {
                return unknown(role);
            }
            match (person_digit(ch(first, 0)), ch(first, 1).and_then(nt_number)) {
                (Some(p), Some(n)) => {
                    seg.person = Some(p);
                    seg.possessor = Some(n);
                }
                _ => return unknown(role),
            }
            rest = &rest[1..];
            true
        }
        "N" | "A" | "T" | "R" | "C" | "D" | "K" | "I" | "X" | "Q" => {
            if !rest.is_empty() && cng(&mut seg, first) {
                rest = &rest[1..];
            }
            true
        }
        _ => true,
    };
    if ok && add_extras(&mut seg, rest) {
        seg
    } else {
        unknown(role)
    }
}

fn parse_nt(code: &str) -> Parse {
    let mut pieces = code.split(" + ");
    let mut word = vec![parse_nt_unit(pieces.next().unwrap_or(""), "main")];
    for part in pieces {
        let part = part.trim();
        let seg = part
            .strip_prefix('G')
            .and_then(|p| p.split_once('='))
            .and_then(|(num, c)| num.parse::<i64>().ok().map(|n| (n, c)))
            .map(|(n, c)| {
                let mut s = parse_nt_unit(c, "krasis");
                s.strong = Some(n);
                s
            })
            .unwrap_or_else(|| unknown("krasis"));
        word.push(seg);
    }
    Parse { lang: "greek", words: vec![word] }
}

// --- Old Testament -----------------------------------------------------------------------------

fn ot_gender(c: char) -> Option<&'static str> {
    Some(match c {
        'm' => "masculine",
        'f' => "feminine",
        'c' => "common",
        'b' => "both",
        _ => return None,
    })
}

fn ot_number(c: char) -> Option<&'static str> {
    Some(match c {
        's' => "singular",
        'p' => "plural",
        'd' => "dual",
        _ => return None,
    })
}

fn ot_state(c: char) -> Option<&'static str> {
    Some(match c {
        'a' => "absolute",
        'c' => "construct",
        'd' => "determined",
        _ => return None,
    })
}

fn stem_hebrew(c: char) -> Option<&'static str> {
    Some(match c {
        'q' => "qal",
        'N' => "niphal",
        'p' => "piel",
        'P' => "pual",
        'h' => "hiphil",
        'H' => "hophal",
        't' => "hithpael",
        'o' => "polel",
        'O' => "polal",
        'r' => "hithpolel",
        'm' => "poel",
        'M' => "poal",
        'k' => "palel",
        'K' => "pulal",
        'Q' => "qal-passive",
        'l' => "pilpel",
        'L' => "polpal",
        'f' => "hithpalpel",
        'D' => "nithpael",
        'j' => "pealal",
        'i' => "pilel",
        'u' => "hothpaal",
        'c' => "tiphil",
        'v' => "hishtaphel",
        'w' => "nithpalel",
        'y' => "nithpoel",
        'z' => "hithpoel",
        _ => return None,
    })
}

fn stem_aramaic(c: char) -> Option<&'static str> {
    Some(match c {
        'q' => "peal",
        'Q' => "peil",
        'u' => "hitpael",
        'i' | 'P' => "hitpeel",
        'p' => "pael",
        'M' => "hitpaal",
        'a' => "aphel",
        'h' => "haphel",
        's' => "saphel",
        'e' => "shaphel",
        'H' => "hophal",
        't' => "hishtaphel",
        'v' => "ishtaphel",
        'w' => "hithaphel",
        'o' => "polel",
        'z' => "ithpoel",
        'r' => "hithpolel",
        'f' => "hithpalpel",
        'b' => "hephal",
        'c' => "tiphel",
        'm' => "poel",
        'l' => "palpel",
        'L' => "ithpalpel",
        'O' => "ithpolel",
        'G' => "ittaphal",
        _ => return None,
    })
}

/// Person, gender, number (`3ms`).
fn pgn(seg: &mut Segment, t: &str) -> bool {
    if t.chars().count() != 3 {
        return false;
    }
    match (person_digit(ch(t, 0)), ch(t, 1).and_then(ot_gender), ch(t, 2).and_then(ot_number)) {
        (Some(p), Some(g), Some(n)) => {
            seg.person = Some(p);
            seg.gender = Some(g);
            seg.number = Some(n);
            true
        }
        _ => false,
    }
}

/// Gender, number, optional state (`msa`, `ms`).
fn gns(seg: &mut Segment, t: &str) -> bool {
    let n = t.chars().count();
    if !(2..=3).contains(&n) {
        return false;
    }
    let state = if n == 3 { ch(t, 2).and_then(ot_state).map(Some) } else { Some(None) };
    match (ch(t, 0).and_then(ot_gender), ch(t, 1).and_then(ot_number), state) {
        (Some(g), Some(num), Some(st)) => {
            seg.gender = Some(g);
            seg.number = Some(num);
            seg.state = st;
            true
        }
        _ => false,
    }
}

fn parse_ot_segment(text: &str, aramaic: bool, role: &'static str) -> Segment {
    let mut seg = Segment { role, ..Default::default() };
    let ty = ch(text, 0);
    let sub = ch(text, 1);
    let rest: String = text.chars().skip(2).collect();
    let len = text.chars().count();
    let ok = match ty {
        Some('C') => {
            seg.pos = "conjunction";
            len == 1
        }
        Some('c') => {
            seg.pos = "conjunction";
            seg.subtype = Some("consecutive");
            len == 1
        }
        Some('D') => {
            seg.pos = "adverb";
            len == 1
        }
        Some('R') => {
            seg.pos = "preposition";
            if sub == Some('d') {
                seg.subtype = Some("article");
            }
            len == 1 || text == "Rd"
        }
        Some('T') => {
            seg.pos = "particle";
            seg.subtype = match sub {
                Some('a') if aramaic => Some("article"),
                Some('a') => Some("affirmation"),
                Some('d') => Some("article"),
                Some('e') => Some("exhortation"),
                Some('i') => Some("interrogative"),
                Some('j') => Some("interjection"),
                Some('m') => Some("demonstrative"),
                Some('n') => Some("negative"),
                Some('o') => Some("object-marker"),
                Some('r') => Some("relative"),
                Some('c') => Some("conditional"),
                _ => None,
            };
            seg.subtype.is_some() && len == 2
        }
        Some('P') => {
            seg.pos = "pronoun";
            seg.subtype = match sub {
                Some('d') => Some("demonstrative"),
                Some('f') => Some("indefinite"),
                Some('i') => Some("interrogative"),
                Some('p') => Some("personal"),
                Some('r') => Some("relative"),
                _ => None,
            };
            seg.subtype.is_some() && (rest.is_empty() || pgn(&mut seg, &rest) || gns(&mut seg, &rest))
        }
        Some('S') => {
            seg.pos = "suffix";
            seg.subtype = match sub {
                Some('d') => Some("directional"),
                Some('h') => Some("paragogic-he"),
                Some('n') => Some("paragogic-nun"),
                Some('p') => Some("pronominal"),
                _ => None,
            };
            seg.subtype.is_some() && if sub == Some('p') { pgn(&mut seg, &rest) } else { rest.is_empty() }
        }
        Some('N') => {
            seg.pos = "noun";
            seg.subtype = match sub {
                Some('c') => Some("common"),
                Some('g') => Some("gentilic"),
                Some('p') => Some("proper"),
                Some('t') => Some("title"),
                _ => None,
            };
            if seg.subtype.is_none() {
                false
            } else if sub == Some('p') {
                match rest.as_str() {
                    "m" | "f" => {
                        seg.gender = ch(&rest, 0).and_then(ot_gender);
                        seg.extras.push("person-name");
                        true
                    }
                    "l" => {
                        seg.extras.push("location");
                        true
                    }
                    "t" => {
                        seg.extras.push("title");
                        true
                    }
                    "" => true,
                    _ => false,
                }
            } else {
                gns(&mut seg, &rest)
            }
        }
        Some('A') => {
            seg.pos = "adjective";
            seg.subtype = match sub {
                Some('a') => Some("adjective"),
                Some('c') => Some("cardinal"),
                Some('g') => Some("gentilic"),
                Some('o') => Some("ordinal"),
                _ => None,
            };
            seg.subtype.is_some() && gns(&mut seg, &rest)
        }
        Some('V') => {
            seg.pos = "verb";
            seg.stem = sub.and_then(if aramaic { stem_aramaic } else { stem_hebrew });
            let form_c = ch(&rest, 0);
            let after: String = rest.chars().skip(1).collect();
            let after_is_pgn = person_digit(ch(&after, 0)).is_some();
            if seg.stem.is_none() {
                false
            } else if matches!(form_c, Some('r') | Some('s')) {
                seg.form = Some(if form_c == Some('r') { "participle" } else { "participle-passive" });
                gns(&mut seg, &after)
            } else if form_c == Some('a') || (form_c == Some('c') && !after_is_pgn) {
                seg.form = Some(if form_c == Some('a') { "infinitive-absolute" } else { "infinitive-construct" });
                if after.is_empty() {
                    true
                } else {
                    seg.state = ch(&after, 0).and_then(ot_state);
                    seg.state.is_some() && after.chars().count() == 1
                }
            } else {
                let form = match form_c {
                    Some('p') => Some("perfect"),
                    Some('q') => Some("weqatal"),
                    Some('i') | Some('n') => Some("imperfect"),
                    Some('w') => Some("wayyiqtol"),
                    Some('u') => Some("conjunctive-imperfect"),
                    Some('j') if after.starts_with('1') => Some("cohortative"),
                    Some('j') => Some("jussive"),
                    Some('h') | Some('c') => Some("cohortative"),
                    Some('v') => Some("imperative"),
                    _ => None,
                };
                seg.form = form;
                form.is_some() && pgn(&mut seg, &after)
            }
        }
        _ => false,
    };
    if ok {
        seg
    } else {
        unknown(role)
    }
}

fn parse_ot_word(text: &str, aramaic: bool) -> Vec<Segment> {
    let segs: Vec<&str> = text.split('/').filter(|s| !s.is_empty()).collect();
    if segs.is_empty() {
        return vec![unknown("main")];
    }
    let is_ending = |s: &str| s.starts_with('S') || (aramaic && s == "Ta");
    let mut main = segs.len() - 1;
    while main > 0 && is_ending(segs[main]) {
        main -= 1;
    }
    segs.iter()
        .enumerate()
        .map(|(i, s)| {
            let role = if i < main {
                "prefix"
            } else if i == main {
                "main"
            } else {
                "suffix"
            };
            parse_ot_segment(s, aramaic, role)
        })
        .collect()
}

/// Parses a code; `testament` is `OT` or `NT`.
pub fn parse(code: &str, testament: &str) -> Parse {
    let code = code.trim();
    if testament == "NT" {
        return parse_nt(code);
    }
    let aramaic = code.starts_with('A');
    if !(aramaic || code.starts_with('H')) {
        return Parse { lang: "hebrew", words: vec![vec![unknown("main")]] };
    }
    Parse {
        lang: if aramaic { "aramaic" } else { "hebrew" },
        words: code[1..].split("//").map(|w| parse_ot_word(w, aramaic)).collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Same table as `morph.test.ts`: UI and packer decode alike.
    #[test]
    fn matches_shared_fixtures() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../src/panels/lexicon/morph.fixtures.json");
        let text = std::fs::read_to_string(path).expect("morph.fixtures.json");
        let rows: Vec<serde_json::Value> = serde_json::from_str(&text).unwrap();
        assert!(rows.len() > 60);
        for row in rows {
            let code = row["code"].as_str().unwrap();
            let parse = parse(code, row["testament"].as_str().unwrap());
            let roles: Vec<&str> = parse.words.iter().flatten().map(|s| s.role).collect();
            let want_roles: Vec<&str> = row["roles"].as_array().unwrap().iter().map(|v| v.as_str().unwrap()).collect();
            assert_eq!(roles, want_roles, "{code}: Rollen");
            let m = parse.main();
            let mut got = serde_json::Map::new();
            got.insert("pos".into(), m.pos.into());
            let opt = |got: &mut serde_json::Map<String, serde_json::Value>, k: &str, v: Option<&str>| {
                if let Some(v) = v {
                    got.insert(k.into(), v.into());
                }
            };
            opt(&mut got, "subtype", m.subtype);
            opt(&mut got, "stem", m.stem);
            opt(&mut got, "form", m.form);
            opt(&mut got, "tense", m.tense);
            if m.second {
                got.insert("second".into(), true.into());
            }
            opt(&mut got, "voice", m.voice);
            opt(&mut got, "mood", m.mood);
            if let Some(p) = m.person {
                got.insert("person".into(), p.into());
            }
            opt(&mut got, "case", m.case);
            opt(&mut got, "number", m.number);
            opt(&mut got, "gender", m.gender);
            opt(&mut got, "state", m.state);
            opt(&mut got, "possessor", m.possessor);
            if !m.extras.is_empty() {
                got.insert("extras".into(), m.extras.clone().into());
            }
            assert_eq!(serde_json::Value::Object(got), row["main"], "{code}");
        }
    }

    #[test]
    fn prefixes_and_suffixes() {
        let p = parse("HC/R/Ncmpc/Sp1cs", "OT");
        assert_eq!(p.prefixes().as_deref(), Some("conjunction+preposition"));
        assert_eq!(p.suffixes().as_deref(), Some("pronominal"));
        let k = parse("CONJ + G1565=D-APM", "NT");
        assert_eq!(k.words[0][1].strong, Some(1565));
        assert_eq!(k.words[0][1].pos, "demonstrative-pronoun");
        assert_eq!(parse("ANcbsd/Ta", "OT").suffixes().as_deref(), Some("article"));
    }
}
