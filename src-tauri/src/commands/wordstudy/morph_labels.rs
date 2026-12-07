//! DE/EN/PL plain-language labels of the morphology keys produced by `morph.rs`.
//!
//! Same tables and wording as `src/panels/lexicon/morphLabels.ts` (UI); both check the summaries in
//! `src/panels/lexicon/morph.fixtures.json`. Used where the core hands out finished text: Polish
//! morphology in the reader and interlinear (`morph_code` has no Polish labels) and the PDF output.

use super::morph::{Parse, Segment};
use crate::pdf::labels::Lang;

type Term = [&'static str; 3];
type Table = &'static [(&'static str, Term)];

const POS: Table = &[
    ("noun", ["Substantiv", "noun", "rzeczownik"]),
    ("verb", ["Verb", "verb", "czasownik"]),
    ("adjective", ["Adjektiv", "adjective", "przymiotnik"]),
    ("article", ["bestimmter Artikel", "definite article", "rodzajnik określony"]),
    ("personal-pronoun", ["Personalpronomen", "personal pronoun", "zaimek osobowy"]),
    ("relative-pronoun", ["Relativpronomen", "relative pronoun", "zaimek względny"]),
    ("reciprocal-pronoun", ["Reziprokpronomen", "reciprocal pronoun", "zaimek wzajemny"]),
    ("demonstrative-pronoun", ["Demonstrativpronomen", "demonstrative pronoun", "zaimek wskazujący"]),
    ("correlative-pronoun", ["Korrelativpronomen", "correlative pronoun", "zaimek korelatywny"]),
    ("interrogative-pronoun", ["Interrogativpronomen", "interrogative pronoun", "zaimek pytający"]),
    ("indefinite-pronoun", ["Indefinitpronomen", "indefinite pronoun", "zaimek nieokreślony"]),
    (
        "correlative-interrogative-pronoun",
        ["Korrelativ- oder Interrogativpronomen", "correlative or interrogative pronoun", "zaimek korelatywny lub pytający"],
    ),
    ("reflexive-pronoun", ["Reflexivpronomen", "reflexive pronoun", "zaimek zwrotny"]),
    ("possessive-pronoun", ["Possessivpronomen", "possessive pronoun", "zaimek dzierżawczy"]),
    ("pronoun", ["Pronomen", "pronoun", "zaimek"]),
    ("adverb", ["Adverb", "adverb", "przysłówek"]),
    ("conjunction", ["Konjunktion", "conjunction", "spójnik"]),
    ("conditional", ["konditionale Konjunktion", "conditional conjunction", "spójnik warunkowy"]),
    ("particle", ["Partikel", "particle", "partykuła"]),
    ("preposition", ["Präposition", "preposition", "przyimek"]),
    ("interjection", ["Interjektion", "interjection", "wykrzyknik"]),
    ("suffix", ["Endung", "suffix", "przyrostek"]),
    ("aramaic-word", ["aramäisches Wort", "Aramaic word", "słowo aramejskie"]),
    ("hebrew-word", ["hebräisches Wort", "Hebrew word", "słowo hebrajskie"]),
    ("unknown", ["unbekannte Form", "unknown form", "nieznana forma"]),
];

const SUBTYPE: Table = &[
    ("common", ["Gattungsname", "common noun", "rzeczownik pospolity"]),
    ("proper", ["Eigenname", "proper noun", "nazwa własna"]),
    ("gentilic", ["Herkunftsname", "gentilic", "nazwa pochodzenia"]),
    ("title", ["Titel", "title", "tytuł"]),
    ("cardinal", ["Grundzahl", "cardinal number", "liczebnik główny"]),
    ("ordinal", ["Ordnungszahl", "ordinal number", "liczebnik porządkowy"]),
    ("adjective", ["", "", ""]),
    ("article", ["mit Artikel", "with article", "z rodzajnikiem"]),
    ("consecutive", ["Waw consecutivum", "waw consecutive", "waw konsekutywne"]),
    ("affirmation", ["bekräftigend", "affirmation", "potwierdzająca"]),
    ("exhortation", ["auffordernd", "exhortation", "zachęcająca"]),
    ("interrogative", ["Frage", "interrogative", "pytająca"]),
    ("interjection", ["Ausruf", "interjection", "wykrzyknikowa"]),
    ("demonstrative", ["hinweisend", "demonstrative", "wskazująca"]),
    ("negative", ["Verneinung", "negative", "przecząca"]),
    ("object-marker", ["Objektzeichen (את)", "object marker (את)", "wskaźnik dopełnienia (את)"]),
    ("relative", ["relativ", "relative", "względna"]),
    ("conditional", ["Bedingung", "conditional", "warunkowa"]),
    ("indefinite", ["unbestimmt", "indefinite", "nieokreślony"]),
    ("personal", ["persönlich", "personal", "osobowy"]),
    ("directional", ["Richtungs-He", "directional he", "he kierunkowe"]),
    ("paragogic-he", ["paragogisches He", "paragogic he", "he paragogiczne"]),
    ("paragogic-nun", ["paragogisches Nun", "paragogic nun", "nun paragogiczne"]),
    ("pronominal", ["Pronominalsuffix", "pronominal suffix", "sufiks zaimkowy"]),
];

const STEM_MEANING: Table = &[
    ("qal", ["einfach, aktiv", "simple, active", "prosty, czynny"]),
    ("niphal", ["einfach, passiv/reflexiv", "simple, passive/reflexive", "prosty, bierny/zwrotny"]),
    ("piel", ["intensiv, aktiv", "intensive, active", "intensywny, czynny"]),
    ("pual", ["intensiv, passiv", "intensive, passive", "intensywny, bierny"]),
    ("hiphil", ["kausativ, aktiv", "causative, active", "kauzatywny, czynny"]),
    ("hophal", ["kausativ, passiv", "causative, passive", "kauzatywny, bierny"]),
    ("hithpael", ["intensiv, reflexiv", "intensive, reflexive", "intensywny, zwrotny"]),
    ("qal-passive", ["einfach, passiv", "simple, passive", "prosty, bierny"]),
    ("nithpael", ["intensiv, passiv", "intensive, passive", "intensywny, bierny"]),
    ("hishtaphel", ["kausativ, reflexiv", "causative, reflexive", "kauzatywny, zwrotny"]),
    ("tiphil", ["kausativ, aktiv", "causative, active", "kauzatywny, czynny"]),
    ("hothpaal", ["intensiv, passiv", "intensive, passive", "intensywny, bierny"]),
    ("polel", ["intensiv, aktiv", "intensive, active", "intensywny, czynny"]),
    ("polal", ["intensiv, passiv", "intensive, passive", "intensywny, bierny"]),
    ("hithpolel", ["intensiv, reflexiv", "intensive, reflexive", "intensywny, zwrotny"]),
    ("poel", ["intensiv, aktiv", "intensive, active", "intensywny, czynny"]),
    ("poal", ["intensiv, passiv", "intensive, passive", "intensywny, bierny"]),
    ("pilpel", ["intensiv, aktiv", "intensive, active", "intensywny, czynny"]),
    ("peal", ["einfach, aktiv", "simple, active", "prosty, czynny"]),
    ("peil", ["einfach, passiv", "simple, passive", "prosty, bierny"]),
    ("pael", ["intensiv, aktiv", "intensive, active", "intensywny, czynny"]),
    ("aphel", ["kausativ, aktiv", "causative, active", "kauzatywny, czynny"]),
    ("haphel", ["kausativ, aktiv", "causative, active", "kauzatywny, czynny"]),
    ("shaphel", ["kausativ, aktiv", "causative, active", "kauzatywny, czynny"]),
    ("saphel", ["kausativ, aktiv", "causative, active", "kauzatywny, czynny"]),
    ("hitpeel", ["einfach, reflexiv", "simple, reflexive", "prosty, zwrotny"]),
    ("hitpaal", ["intensiv, reflexiv", "intensive, reflexive", "intensywny, zwrotny"]),
    ("hitpael", ["intensiv, passiv", "intensive, passive", "intensywny, bierny"]),
    ("ishtaphel", ["kausativ, reflexiv", "causative, reflexive", "kauzatywny, zwrotny"]),
];

const FORM: Table = &[
    ("perfect", ["Perfekt (Qatal)", "perfect (qatal)", "perfectum (qatal)"]),
    ("weqatal", ["Perfekt consecutivum (Weqatal)", "consecutive perfect (weqatal)", "perfectum konsekutywne (weqatal)"]),
    ("imperfect", ["Imperfekt (Jiqtol)", "imperfect (yiqtol)", "imperfectum (jiqtol)"]),
    ("wayyiqtol", ["Imperfekt consecutivum (Wajjiqtol)", "consecutive imperfect (wayyiqtol)", "imperfectum konsekutywne (wajjiqtol)"]),
    ("conjunctive-imperfect", ["Imperfekt mit Waw copulativum", "imperfect with waw conjunctive", "imperfectum z waw łączącym"]),
    ("jussive", ["Jussiv", "jussive", "jussiw"]),
    ("cohortative", ["Kohortativ", "cohortative", "kohortatyw"]),
    ("imperative", ["Imperativ", "imperative", "tryb rozkazujący"]),
    ("participle", ["Partizip aktiv", "active participle", "imiesłów czynny"]),
    ("participle-passive", ["Partizip passiv", "passive participle", "imiesłów bierny"]),
    ("infinitive-absolute", ["Infinitiv absolutus", "infinitive absolute", "bezokolicznik absolutny"]),
    ("infinitive-construct", ["Infinitiv constructus", "infinitive construct", "bezokolicznik konstrukcyjny"]),
];

const TENSE: Table = &[
    ("present", ["Präsens", "present", "czas teraźniejszy"]),
    ("imperfect", ["Imperfekt", "imperfect", "imperfectum"]),
    ("future", ["Futur", "future", "czas przyszły"]),
    ("aorist", ["Aorist", "aorist", "aoryst"]),
    ("perfect", ["Perfekt", "perfect", "perfectum"]),
    ("pluperfect", ["Plusquamperfekt", "pluperfect", "plusquamperfectum"]),
    ("none", ["ohne Tempus", "no tense", "bez czasu"]),
];

const VOICE: Table = &[
    ("active", ["Aktiv", "active", "strona czynna"]),
    ("middle", ["Medium", "middle", "strona medialna"]),
    ("passive", ["Passiv", "passive", "strona bierna"]),
    ("middle-passive", ["Medium oder Passiv", "middle or passive", "strona medialna lub bierna"]),
    ("middle-deponent", ["Medium (Deponens)", "middle deponent", "medialne deponens"]),
    ("passive-deponent", ["Passiv (Deponens)", "passive deponent", "bierne deponens"]),
    ("middle-passive-deponent", ["Medium oder Passiv (Deponens)", "middle or passive deponent", "medialne lub bierne deponens"]),
    ("impersonal-active", ["unpersönlich aktiv", "impersonal active", "bezosobowa czynna"]),
    ("none", ["ohne Genus verbi", "no voice", "bez strony"]),
];

const MOOD: Table = &[
    ("indicative", ["Indikativ", "indicative", "tryb oznajmujący"]),
    ("subjunctive", ["Konjunktiv", "subjunctive", "tryb łączący"]),
    ("optative", ["Optativ", "optative", "optatyw"]),
    ("imperative", ["Imperativ", "imperative", "tryb rozkazujący"]),
    ("infinitive", ["Infinitiv", "infinitive", "bezokolicznik"]),
    ("participle", ["Partizip", "participle", "imiesłów"]),
    ("imperative-participle", ["Partizip mit Imperativsinn", "imperatival participle", "imiesłów w znaczeniu rozkazującym"]),
];

const CASE: Table = &[
    ("nominative", ["Nominativ", "nominative", "mianownik"]),
    ("genitive", ["Genitiv", "genitive", "dopełniacz"]),
    ("dative", ["Dativ", "dative", "celownik"]),
    ("accusative", ["Akkusativ", "accusative", "biernik"]),
    ("vocative", ["Vokativ", "vocative", "wołacz"]),
];

const NUMBER: Table = &[
    ("singular", ["Singular", "singular", "liczba pojedyncza"]),
    ("plural", ["Plural", "plural", "liczba mnoga"]),
    ("dual", ["Dual", "dual", "liczba podwójna"]),
];

const GENDER: Table = &[
    ("masculine", ["Maskulinum", "masculine", "rodzaj męski"]),
    ("feminine", ["Femininum", "feminine", "rodzaj żeński"]),
    ("neuter", ["Neutrum", "neuter", "rodzaj nijaki"]),
    ("common", ["Maskulinum oder Femininum", "common gender", "rodzaj wspólny"]),
    ("both", ["Maskulinum oder Femininum", "either gender", "rodzaj męski lub żeński"]),
];

const STATE: Table = &[
    ("absolute", ["Status absolutus", "absolute state", "stan absolutny"]),
    ("construct", ["Status constructus", "construct state", "stan konstrukcyjny"]),
    ("determined", ["Status determinatus", "determined state", "stan określony"]),
];

const EXTRA: Table = &[
    ("comparative", ["Komparativ", "comparative", "stopień wyższy"]),
    ("superlative", ["Superlativ", "superlative", "stopień najwyższy"]),
    ("negative", ["verneint", "negative", "przeczący"]),
    ("interrogative", ["fragend", "interrogative", "pytający"]),
    ("location", ["Ortsname", "place name", "nazwa miejsca"]),
    ("gentilic", ["Herkunftsname", "gentilic", "nazwa pochodzenia"]),
    ("person-name", ["Personenname", "personal name", "imię osoby"]),
    ("proper-name", ["Eigenname", "proper name", "nazwa własna"]),
    ("title", ["Titel", "title", "tytuł"]),
    ("letter", ["Buchstabe", "letter", "litera"]),
    ("numeral", ["Zahlwort", "numeral", "liczebnik"]),
    ("indeclinable", ["undekliniert", "indeclinable", "nieodmienny"]),
    ("hebrew", ["aus dem Hebräischen", "from Hebrew", "z hebrajskiego"]),
    ("aramaic", ["aus dem Aramäischen", "from Aramaic", "z aramejskiego"]),
    ("attic", ["attische Form", "Attic form", "forma attycka"]),
    ("abbreviated", ["abgekürzt", "abbreviated", "skrót"]),
];

fn index(lang: Lang) -> usize {
    match lang {
        Lang::De => 0,
        Lang::En => 1,
        Lang::Pl => 2,
    }
}

fn pick(table: Table, key: &str, lang: Lang) -> Option<&'static str> {
    table.iter().find(|(k, _)| *k == key).map(|(_, t)| t[index(lang)])
}

fn person_label(person: u8, lang: Lang) -> String {
    match lang {
        Lang::En => match person {
            1 => "1st person".into(),
            2 => "2nd person".into(),
            3 => "3rd person".into(),
            p => format!("{p} person"),
        },
        Lang::Pl => format!("{person}. osoba"),
        Lang::De => format!("{person}. Person"),
    }
}

fn stem_label(stem: &str, lang: Lang) -> String {
    let name = if stem == "qal-passive" {
        "Qal passiv".to_string()
    } else {
        let mut c = stem.chars();
        c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
    };
    match pick(STEM_MEANING, stem, lang) {
        Some(meaning) => format!("{name} ({meaning})"),
        None => name,
    }
}

/// One part as a list of terms: part of speech first, then stem/form/tense …, then extras.
/// Greek orders case, number, gender; Hebrew and Aramaic gender, number.
pub fn segment_terms(seg: &Segment, lang: Lang, semitic: bool) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut add = |s: Option<String>| {
        if let Some(s) = s.filter(|s| !s.is_empty()) {
            out.push(s);
        }
    };
    let marker = seg.pos == "particle" && matches!(seg.subtype, Some("article") | Some("object-marker"));
    let pos = match (seg.pos, seg.subtype) {
        ("particle", Some("article")) => pick(POS, "article", lang),
        ("particle", Some("object-marker")) => pick(SUBTYPE, "object-marker", lang),
        _ => pick(POS, seg.pos, lang),
    };
    add(Some(pos.unwrap_or(seg.pos).to_string()));
    if let Some(sub) = seg.subtype.filter(|_| !marker) {
        add(pick(SUBTYPE, sub, lang).map(str::to_string));
    }
    add(seg.stem.map(|s| stem_label(s, lang)));
    add(seg.form.and_then(|f| pick(FORM, f, lang)).map(str::to_string));
    if let Some(tense) = seg.tense.and_then(|t| pick(TENSE, t, lang)) {
        add(Some(if seg.second { format!("{} {tense}", if lang == Lang::En { "2nd" } else { "2." }) } else { tense.to_string() }));
    }
    add(seg.voice.and_then(|v| pick(VOICE, v, lang)).map(str::to_string));
    add(seg.mood.and_then(|m| pick(MOOD, m, lang)).map(str::to_string));
    if let Some(p) = seg.person.filter(|p| *p > 0) {
        let person = person_label(p, lang);
        add(Some(match seg.possessor {
            Some(n) => {
                let owner = match lang {
                    Lang::De => " (Besitzer)",
                    Lang::Pl => " (posiadacz)",
                    Lang::En => " (possessor)",
                };
                format!("{person} {}", pick(NUMBER, n, lang).unwrap_or("")).trim().to_string() + owner
            }
            None => person,
        }));
    }
    add(seg.case.and_then(|c| pick(CASE, c, lang)).map(str::to_string));
    let gender = seg.gender.and_then(|g| pick(GENDER, g, lang)).map(str::to_string);
    if semitic {
        add(gender.clone());
    }
    add(seg.number.and_then(|n| pick(NUMBER, n, lang)).map(str::to_string));
    if !semitic {
        add(gender);
    }
    add(seg.state.and_then(|s| pick(STATE, s, lang)).map(str::to_string));
    for extra in &seg.extras {
        add(pick(EXTRA, extra, lang).map(str::to_string));
    }
    out
}

/// A whole code in plain words, `sep` between the terms of a main part (UI summary: `", "`).
/// Prefixes are short (part of speech and subtype), suffixes omit the word "suffix", parts are joined
/// with `" + "` and two words at one position with `" // "`.
pub fn summary(parse: &Parse, lang: Lang, sep: &str) -> String {
    let semitic = parse.lang != "greek";
    parse
        .words
        .iter()
        .map(|word| {
            word.iter()
                .map(|seg| {
                    let terms = segment_terms(seg, lang, semitic);
                    match seg.role {
                        "prefix" => terms.iter().take(2).cloned().collect::<Vec<_>>().join(" "),
                        "suffix" if terms.len() > 1 => terms[1..].join(" "),
                        "suffix" => terms.join(" "),
                        _ => terms.join(sep),
                    }
                })
                .collect::<Vec<_>>()
                .join(" + ")
        })
        .collect::<Vec<_>>()
        .join(" // ")
}

/// True when every part of the code was understood (no `unknown` part of speech).
pub fn fully_known(parse: &Parse) -> bool {
    parse.words.iter().flatten().all(|s| s.pos != "unknown")
}

#[cfg(test)]
mod tests {
    use super::super::morph::parse;
    use super::*;

    /// Summaries recorded in the shared table (`morph.fixtures.json`, field `summary`), as in `morph.test.ts`.
    #[test]
    fn matches_shared_summaries() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../src/panels/lexicon/morph.fixtures.json");
        let rows: Vec<serde_json::Value> = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        let mut checked = 0;
        for row in rows {
            let Some(want) = row.get("summary") else { continue };
            let p = parse(row["code"].as_str().unwrap(), row["testament"].as_str().unwrap());
            for (key, lang) in [("de", Lang::De), ("en", Lang::En), ("pl", Lang::Pl)] {
                assert_eq!(summary(&p, lang, ", "), want[key].as_str().unwrap(), "{} {key}", row["code"]);
                checked += 1;
            }
        }
        assert!(checked >= 30, "only {checked} summaries in the fixtures");
    }

    #[test]
    fn polish_labels() {
        assert_eq!(summary(&parse("N-NSM", "NT"), Lang::Pl, " · "), "rzeczownik · mianownik · liczba pojedyncza · rodzaj męski");
        assert_eq!(
            summary(&parse("V-2AAI-3S", "NT"), Lang::Pl, ", "),
            "czasownik, 2. aoryst, strona czynna, tryb oznajmujący, 3. osoba, liczba pojedyncza"
        );
        let he = parse("HR/Ncfsa", "OT");
        assert!(fully_known(&he));
        assert_eq!(summary(&he, Lang::Pl, ", "), "przyimek + rzeczownik, rzeczownik pospolity, rodzaj żeński, liczba pojedyncza, stan absolutny");
        assert!(!fully_known(&parse("XYZ", "OT")));
    }
}
