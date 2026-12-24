//! Localised fixed texts of the PDF documents (DE/EN/PL) and the document date.

use serde::Deserialize;
use serde_json::Value;

/// Language of a document: UI labels, hyphenation patterns and book names.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum Lang {
    #[default]
    De,
    En,
    Pl,
}

impl Lang {
    pub fn code(self) -> &'static str {
        match self {
            Lang::De => "de",
            Lang::En => "en",
            Lang::Pl => "pl",
        }
    }

    /// Separator between chapter and verse.
    pub fn cv_sep(self) -> &'static str {
        match self {
            Lang::En => ":",
            _ => ",",
        }
    }

    /// Default Bible version of this language (free text).
    pub fn default_version(self) -> &'static str {
        match self {
            Lang::De => "LUT1912",
            Lang::En => "KJV",
            Lang::Pl => "PLBG",
        }
    }
}

/// Picks the text of `lang` from a `[de, en, pl]` triple.
fn pick<'a>(lang: Lang, t: [&'a str; 3]) -> &'a str {
    match lang {
        Lang::De => t[0],
        Lang::En => t[1],
        Lang::Pl => t[2],
    }
}

/// All fixed texts a template may use, as a JSON object (`doc.labels` in Typst).
pub fn labels(lang: Lang) -> Value {
    let l = |t: [&str; 3]| Value::String(pick(lang, t).to_string());
    // A plain map: the label list outgrew the recursion limit of `json!`.
    let entries = [
        ("studyFolder", l(["Studienmappe", "Study Folder", "Teczka studyjna"])),
        ("comparison", l(["Vergleichstabelle", "Comparison Table", "Tabela porównawcza"])),
        ("interlinear", l(["Interlinearblatt", "Interlinear Sheet", "Arkusz interlinearny"])),
        ("wordStudy", l(["Wortstudie", "Word Study", "Studium słowa"])),
        ("handout", l(["Bibelarbeit", "Bible Study", "Studium biblijne"])),
        ("sermon", l(["Predigtentwurf", "Sermon Outline", "Szkic kazania"])),
        ("readerEdition", l(["Leseausgabe", "Reader’s Edition", "Wydanie do czytania"])),
        ("book", l(["Buch", "Book", "Książka"])),
        ("bookMissing", l(["Ausgabe nicht installiert", "Edition not installed", "Wydanie niezainstalowane"])),
        ("bookProtectedRef", l([
            "Geschützter Text: nur als Verweis; in Socinus Studio nachlesen.",
            "Protected text: reference only; read it in Socinus Studio.",
            "Tekst chroniony: tylko odnośnik; przeczytaj w Socinus Studio.",
        ])),
        ("bookCut", l([
            "Gekürzt: Die Höchstzahl an Versen dieses Buchs ist erreicht.",
            "Shortened: this book has reached its maximum number of verses.",
            "Skrócono: osiągnięto maksymalną liczbę wersetów tej książki.",
        ])),
        ("bookFreeOnly", l([
            "Diese Fassung enthält nur gemeinfreie Texte; geschützte Texte (Werke) stehen als Verweis mit Werk und Abschnitt.",
            "This copy holds only public-domain texts; protected texts (works) appear as references with work and section.",
            "Ta wersja zawiera tylko teksty z domeny publicznej; teksty chronione (dzieła) pojawiają się jako odnośniki z dziełem i rozdziałem.",
        ])),
        ("bookPreviewCut", l([
            "Vorschau: nur der Anfang des Buchs; das PDF enthält alles.",
            "Preview: only the beginning of the book; the PDF holds everything.",
            "Podgląd: tylko początek książki; PDF zawiera całość.",
        ])),
        ("readerNT", l(["Griechisches Neues Testament", "Greek New Testament", "Grecki Nowy Testament"])),
        ("readerOT", l(["Hebräisches Altes Testament", "Hebrew Old Testament", "Hebrajski Stary Testament"])),
        ("readerRule", l([
            "Glossiert ist jedes Wort, dessen Grundform im {t} seltener als {n}-mal vorkommt; die Zahl nach der Glosse nennt die Vorkommen.",
            "Every word whose lexical form occurs fewer than {n} times in the {t} is glossed; the number after the gloss gives its occurrences.",
            "Objaśniono każde słowo, którego forma podstawowa występuje w {t} rzadziej niż {n} razy; liczba po glosie podaje liczbę wystąpień.",
        ])),
        ("readerNTShort", l(["Neuen Testament", "New Testament", "Nowym Testamencie"])),
        ("readerOTShort", l(["Alten Testament", "Old Testament", "Starym Testamencie"])),
        ("readerOnce", l([
            "Innerhalb eines Kapitels wird ein Wort nur beim ersten Vorkommen glossiert.",
            "Within a chapter a word is glossed only at its first occurrence.",
            "W obrębie rozdziału słowo jest objaśniane tylko przy pierwszym wystąpieniu.",
        ])),
        ("glossFallback", l([
            "EN = noch keine deutsche Glosse; die englische ist angegeben.",
            "EN = English gloss shown.",
            "EN = brak jeszcze polskiej glosy; podano angielską.",
        ])),
        ("readerPreview", l([
            "Vorschau: nur die ersten Verse; die gespeicherte Ausgabe enthält den ganzen Umfang.",
            "Preview: only the first verses; the saved edition contains the whole range.",
            "Podgląd: tylko pierwsze wersety; zapisane wydanie zawiera cały zakres.",
        ])),
        ("chapter", l(["Kapitel", "Chapter", "Rozdział"])),
        ("superscription", l(["Üb.", "Title", "Tyt."])),
        ("contents", l(["Inhalt", "Contents", "Spis treści"])),
        ("notes", l(["Notizen", "Notes", "Notatki"])),
        ("crossRefs", l(["Querverweise", "Cross References", "Odnośniki"])),
        ("quotes", l(["Aus den Werken", "From the Works", "Z dzieł"])),
        ("sources", l(["Quellen und Lizenzen", "Sources and Licences", "Źródła i licencje"])),
        ("page", l(["Seite", "Page", "Strona"])),
        ("outline", l(["Gliederung", "Outline", "Konspekt"])),
        ("questions", l(["Fragen zum Gespräch", "Questions for Discussion", "Pytania do rozmowy"])),
        ("noteSpace", l(["Eigene Notizen", "Your Notes", "Własne notatki"])),
        ("occurrences", l(["Vorkommen", "Occurrences", "Wystąpienia"])),
        ("verses", l(["Verse", "Verses", "Wersety"])),
        ("books", l(["Bücher", "Books", "Księgi"])),
        ("forms", l(["Formen", "Forms", "Formy"])),
        ("distribution", l(["Verteilung im Kanon", "Distribution in the Canon", "Rozkład w kanonie"])),
        ("renderings", l(["Wiedergabe in den Ausgaben", "Renderings in the Versions", "Oddanie w przekładach"])),
        ("concordance", l(["Konkordanz", "Concordance", "Konkordancja"])),
        ("definition", l(["Bedeutung", "Definition", "Znaczenie"])),
        ("frequentForms", l(["Häufigste Formen", "Most Frequent Forms", "Najczęstsze formy"])),
        ("renderingShares", l([
            "Anteile der häufigsten Wiedergaben je Ausgabe",
            "Share of the most frequent renderings per version",
            "Udział najczęstszych oddań w każdym przekładzie",
        ])),
        ("otherRenderings", l(["Übrige", "Other", "Pozostałe"])),
        ("worksIndex", l(["Bei den Sozinianern", "Among the Socinians", "U socynian"])),
        ("worksSummary", l(["Verweise in Werken auf Verse mit diesem Wort", "references in works to verses with this word", "odnośników w dziełach do wersetów z tym słowem"])),
        ("moreWorks", l(["weitere Werke", "more works", "dalszych dzieł"])),
        ("moreSections", l(["weitere Abschnitte", "more sections", "dalszych rozdziałów"])),
        ("mainText", l(["Predigttext", "Sermon Text", "Tekst kazania"])),
        ("document", l(["Notiz", "Note", "Notatka"])),
        ("leaderVersion", l(["Ausgabe für die Leitung", "Leader's Copy", "Wersja dla prowadzącego"])),
        ("participantVersion", l(["Ausgabe für Teilnehmende", "Participant's Copy", "Wersja dla uczestników"])),
        ("leaderNotes", l(["Hinweise für die Leitung", "Notes for the Leader", "Wskazówki dla prowadzącego"])),
        ("answer", l(["Antwort / Notiz", "Answer / Note", "Odpowiedź / notatka"])),
        ("socinianQuotes", l(["Stimmen der Sozinianer", "Socinian Voices", "Głosy socynian"])),
        ("referenceOnly", l([
            "Nur als Verweis: Die Ausgaberegel begrenzt geschützten Text je Dokument; diese Stelle bitte in Socinus Studio nachlesen.",
            "Reference only: the export rule limits protected text per document; please read this passage in Socinus Studio.",
            "Tylko odnośnik: zasada eksportu ogranicza chroniony tekst w dokumencie; ten fragment przeczytaj w Socinus Studio.",
        ])),
        ("illustration", l(["Illustration", "Illustration", "Ilustracja"])),
        ("speakerNote", l(["Notiz", "Note", "Notatka"])),
        ("text", l(["Text", "Text", "Tekst"])),
        ("of", l(["von", "of", "z"])),
        ("verseAbbr", l(["V.", "v.", "w."])),
        ("lexicon", l(["Lexikon", "Lexicon", "Leksykon"])),
        ("version", l(["Ausgabe", "Version", "Przekład"])),
        ("noText", l(["(in dieser Ausgabe nicht vorhanden)", "(not in this version)", "(brak w tym przekładzie)"])),
        ("truncated", l([
            "Gekürzt: Nach der Ausgaberegel für geschützte Texte ist nicht der ganze gewählte Umfang enthalten.",
            "Shortened: under the export rule for protected texts, not all of the selected text is included.",
            "Skrócono: zgodnie z zasadą eksportu tekstów chronionych nie cały wybrany zakres został uwzględniony.",
        ])),
        ("limited", l([
            "Gekürzt: Ein Dokument enthält höchstens eine begrenzte Zahl von Versen; weitere Stellen sind ausgelassen.",
            "Shortened: a document holds a limited number of verses; further passages are left out.",
            "Skrócono: dokument zawiera ograniczoną liczbę wersetów; dalsze fragmenty pominięto.",
        ])),
        ("contentRights", l([
            "Texte aus den Werken: © mapodev, alle Rechte vorbehalten. Zitiert mit Quellenangabe nach der Ausgaberegel von Socinus Studio.",
            "Texts from the works: © mapodev, all rights reserved. Quoted with attribution under the export rule of Socinus Studio.",
            "Teksty z dzieł: © mapodev, wszelkie prawa zastrzeżone. Cytowane ze wskazaniem źródła według zasady eksportu Socinus Studio.",
        ])),
        ("tsk", l([
            "Querverweise: Treasury of Scripture Knowledge, bearbeitet von CrossReferences.org (CC BY 4.0).",
            "Cross references: Treasury of Scripture Knowledge, edited by CrossReferences.org (CC BY 4.0).",
            "Odnośniki: Treasury of Scripture Knowledge, opracowane przez CrossReferences.org (CC BY 4.0).",
        ])),
        ("step", l([
            "Grundtext, Morphologie und englische Glossen: STEPBible TAGNT/TAHOT (www.STEPBible.org, CC BY 4.0); deutsche und polnische Glossen maschinell übersetzt und geprüft (siehe Programminfo).",
            "Source text, morphology and glosses: STEPBible TAGNT/TAHOT (www.STEPBible.org, CC BY 4.0).",
            "Tekst oryginalny, morfologia i glosy angielskie: STEPBible TAGNT/TAHOT (www.STEPBible.org, CC BY 4.0); glosy polskie przetłumaczone maszynowo i sprawdzone (zob. informacje o programie).",
        ])),
        ("lexiconSource", l([
            "Lexikon: Strong’s Dictionary, Abbott-Smith bzw. BDB und STEPBible TBESG/TBESH (gemeinfrei bzw. CC BY 4.0); deutsche Fassung maschinell übersetzt und geprüft.",
            "Lexicon: Strong’s Dictionary, Abbott-Smith or BDB and STEPBible TBESG/TBESH (public domain or CC BY 4.0).",
            "Leksykon: Strong’s Dictionary, Abbott-Smith lub BDB oraz STEPBible TBESG/TBESH (domena publiczna lub CC BY 4.0); wersja polska przetłumaczona maszynowo i sprawdzona.",
        ])),
    ];
    Value::Object(entries.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

const MONTHS: [[&str; 12]; 3] = [
    ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"],
    ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
    ["stycznia", "lutego", "marca", "kwietnia", "maja", "czerwca", "lipca", "sierpnia", "września", "października", "listopada", "grudnia"],
];

/// Civil date (year, month 1–12, day) from days since 1970-01-01 (H. Hinnant's algorithm).
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

/// Today's date (UTC), written out in the document language.
pub fn today(lang: Lang) -> String {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    format_date(lang, civil_from_days(secs.div_euclid(86_400)))
}

fn format_date(lang: Lang, (y, m, d): (i64, u32, u32)) -> String {
    let month = |i: usize| MONTHS[i][(m - 1) as usize];
    match lang {
        Lang::De => format!("{d}. {} {y}", month(0)),
        Lang::En => format!("{d} {} {y}", month(1)),
        Lang::Pl => format!("{d} {} {y}", month(2)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates() {
        assert_eq!(civil_from_days(0), (1970, 1, 1));
        assert_eq!(civil_from_days(20_794), (2026, 12, 7));
        assert_eq!(format_date(Lang::De, (2026, 12, 7)), "7. Dezember 2026");
        assert_eq!(format_date(Lang::Pl, (2026, 12, 7)), "7 grudnia 2026");
    }

    #[test]
    fn the_product_is_socinus_studio_in_every_language() {
        for lang in [Lang::De, Lang::En, Lang::Pl] {
            let text = labels(lang).to_string();
            assert!(!text.contains("Sozzini Studio"), "{lang:?}");
            assert!(text.contains("Socinus Studio"), "{lang:?}");
        }
    }
}
