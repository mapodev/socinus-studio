//! Further public-domain Bible editions (`bibles.szdb`), taken from the Bible reader of the websites
//! (sozinianismus.de /bibel, socinianism.com /<l>/bible, socynianizm.pl /biblia).
//!
//! Source: the cleaned per-chapter JSON of the website repository (`com/public/bibel-leser/<id>/<book>/<n>.json`,
//! built there by `gemeinsam/bibel-leser/bau_weitere.py` from eBible.org USFM, scrollmapper/bible_databases
//! and CrossWire OSIS). Editions already in `bible.szdb` (LUT1912, KJV, BSB, ELB1905, PLBG = Biblia Gdańska) and
//! the Racovian NT are not repeated. Editions the website excluded on purpose (Chinese Union Version,
//! Korean 1910, Almeida, Luther 1545, the Károli section headings) are not taken either.
//!
//! Verse numbers: the website maps each edition's verses to the Hebrew (OT) / Elzevir (NT) numbering
//! (`<id>/versmap.json`, deviations only). The BSB numbering is our canon (book·1e6 + chapter·1e3 + verse,
//! psalm titles as verse 0), and the website's `bsb/versmap.json` maps BSB → Hebrew. A canon ID is
//! therefore `edition → Hebrew/Elzevir → BSB` (inverse of the BSB map). Checked against the pipeline:
//! the website's KJV gives exactly the canon IDs of `bible.db`.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::{params, Connection};
use serde::Deserialize;
use sha2::{Digest, Sha256};

/// One edition of `bibles.szdb`.
#[derive(Debug, Clone, Copy)]
pub struct Edition {
    /// Version code in Socinus Studio.
    pub code: &'static str,
    /// Directory (edition id) in the website's `bibel-leser`.
    pub source_id: &'static str,
    pub lang: &'static str,
    pub title: &'static str,
    /// Public-domain basis as checked at import (stored as `version.license_text`).
    pub license: &'static str,
    /// Full title, translators, text source and changes (stored as `version.attribution`).
    pub attribution: &'static str,
    /// Where the per-chapter JSON comes from.
    pub origin: Origin,
}

/// Input directory of an edition.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Origin {
    /// The website's Bible reader (`--website`).
    Website,
    /// The original-language texts converted by `scripts/source-texts/build.py` (`--source-texts`);
    /// sources, checksums and licences in its `manifest.json`.
    SourceTexts,
}

impl Edition {
    /// Greek or Hebrew original-language text: search folds accents, breathings and points.
    pub fn is_original_language(&self) -> bool {
        matches!(self.lang, "grc" | "hbo")
    }

    /// Folding of the search index and of queries.
    pub fn fold(&self) -> crate::commands::search::Fold {
        if self.is_original_language() {
            crate::commands::search::Fold::Module
        } else {
            crate::commands::search::Fold::Bible
        }
    }
}

macro_rules! edition {
    ($code:literal, $src:literal, $lang:literal, $title:literal, $license:literal, $attr:literal) => {
        Edition { code: $code, source_id: $src, lang: $lang, title: $title, license: $license, attribution: $attr, origin: Origin::Website }
    };
    (source $code:literal, $src:literal, $lang:literal, $title:literal, $license:literal, $attr:literal) => {
        Edition { code: $code, source_id: $src, lang: $lang, title: $title, license: $license, attribution: $attr, origin: Origin::SourceTexts }
    };
}

/// All editions of `bibles.szdb`, grouped by language (order = order in the version list).
pub const EDITIONS: &[Edition] = &[
    edition!("TB1906", "textbibel", "de", "Textbibel von Kautzsch und Weizsäcker",
        "Public Domain. eBible.org deutkw: “This Public Domain Bible text is provided to you courtesy of eBible.org”; edition 1906, editors E. Kautzsch († 1910) and C. Weizsäcker († 1899).",
        "Textbibel des Alten und Neuen Testaments, Old Testament ed. by Emil Kautzsch, New Testament translated by Carl Weizsäcker, edition 1906, with its section headings. Text: eBible.org deutkw (digitised by Textbibel.de)."),
    edition!("ASV", "asv", "en", "American Standard Version",
        "Public Domain. eBible.org eng-asv: “Public Domain”; published 1901.",
        "The Holy Bible, American Standard Version (1901), with its footnotes. Text: eBible.org eng-asv."),
    edition!("WEB", "web", "en", "World English Bible",
        "Public Domain. eBible.org engwebp: “The World English Bible is in the Public Domain. That means that it is not copyrighted.” “World English Bible” is a trademark of eBible.org; the text is unchanged.",
        "World English Bible (2020 stable text, 66 books), with its footnotes. Text: eBible.org engwebp."),
    edition!("YLT", "ylt", "en", "Young's Literal Translation",
        "Public Domain. eBible.org engylt: “public domain”; 3rd edition 1898, Robert Young († 1888).",
        "The Holy Bible, Young's Literal Translation by Robert Young, 3rd edition 1898. Text: eBible.org engylt."),
    edition!("DARBY", "darby", "en", "Darby Translation",
        "Public Domain. eBible.org engDBY: “public domain”; J. N. Darby († 1882), NT 1884, OT 1890.",
        "The Holy Scriptures, a New Translation from the Original Languages by J. N. Darby (NT 1884, OT 1890), with Darby's notes. Text: eBible.org engDBY."),
    edition!("GNV1599", "geneva", "en", "Geneva Bible 1599",
        "Public Domain. eBible.org enggnv: “public domain”; printed 1599.",
        "The Bible, that is, the Holy Scriptures conteined in the Olde and Newe Testament (Geneva Bible, 1599), original spelling. Text: eBible.org enggnv."),
    edition!("DRB", "drb", "en", "Douay-Rheims Bible",
        "Public Domain. eBible.org engDRA: “public domain”; American edition 1899 of the Challoner revision.",
        "The Holy Bible, Douay-Rheims Version (Challoner revision, American edition 1899); the 66 books only, psalms in Vulgate numbering. Text: eBible.org engDRA."),
    edition!("TYNDALE", "tyndale", "en", "Tyndale New Testament",
        "Public Domain. eBible.org engtnt: “public domain”; William Tyndale († 1536), edition 1534.",
        "The Newe Testament translated by William Tyndale, edition 1534. Text: eBible.org engtnt."),
    edition!("VULG", "vulgata", "la", "Vulgata Clementina",
        "Public Domain. eBible.org latVUC: “public domain”; Clementine edition 1592/1598.",
        "Biblia Sacra Vulgatae Editionis (Sixti V et Clementis VIII auctoritate edita); the 66 books only, psalms in Vulgate numbering, without the Glossa ordinaria. Text: eBible.org latVUC."),
    edition!("LSG", "segond", "fr", "Louis Segond 1910",
        "Public Domain. eBible.org fraLSG: “This Bible is in the Public Domain. It is not copyrighted.” (incl. the section headings of the 1910 edition).",
        "La Sainte Bible, traduction de Louis Segond, édition 1910, with its section headings. Text: eBible.org fraLSG."),
    edition!("OST", "ostervald", "fr", "Bible Ostervald",
        "Public Domain. eBible.org fra_fob (SWORD fraFOB1744eb): “public domain”; J.-F. Ostervald († 1747).",
        "La Sainte Bible, traduction de Jean-Frédéric Ostervald (1744), in a later text form. Text: eBible.org fra_fob."),
    edition!("JND", "darbyfr", "fr", "Bible J.N. Darby",
        "Public Domain. eBible.org frajnd: “Texte dans le domaine public”; 2024 revision placed in the public domain by its publisher Bibles et Publications Chrétiennes.",
        "La Sainte Bible, traduction J.N. Darby (1885), revised edition of Bibles et Publications Chrétiennes (JND v2.0, 2024), Hebrew verse numbering, with Darby's notes. Text: eBible.org frajnd."),
    edition!("RV1909", "rv1909", "es", "Reina-Valera 1909",
        "Public Domain. eBible.org spaRV1909: “public domain”; revision of 1909.",
        "Santa Biblia, Reina-Valera, revision of 1909. Text: eBible.org spaRV1909."),
    edition!("RIV1927", "riveduta", "it", "Riveduta 1927",
        "Public Domain. eBible.org ita1927: “public domain”; Giovanni Luzzi († 1948), edition 1927.",
        "La Sacra Bibbia, versione Riveduta by Giovanni Luzzi, edition 1927. Text: eBible.org ita1927."),
    edition!("DIO1885", "diodati", "it", "Diodati 1885",
        "Public Domain. eBible.org ita1885: “Public Domain” (contributor: United Bible Societies); edition 1885, incl. its headings and notes.",
        "La Sacra Bibbia, translation by Giovanni Diodati (1641, revised 1821), edition 1885, with its chapter summaries and notes. Text: eBible.org ita1885."),
    edition!("SVV", "statenvertaling", "nl", "Statenvertaling",
        "Public Domain. CrossWire SWORD module DutSVV 2.1.1: DistributionLicense=Public Domain; Statenvertaling 1637.",
        "Biblia, dat is De gantsche Heylige Schrifture (Statenvertaling, 1637) in later spelling; surplus psalm verses of the source are joined to the last verse. Text: scrollmapper/bible_databases DutSVV (from CrossWire)."),
    edition!("SV1917", "sv1917", "sv", "Bibeln 1917",
        "Public Domain. CrossWire SWORD module Swe1917 2.0.1: DistributionLicense=Public Domain; Church Bible of 1917.",
        "Bibeln eller den Heliga Skrift (1917 års kyrkobibel); notes and cross references of the source removed. Text: scrollmapper/bible_databases Swe1917 (from CrossWire)."),
    edition!("BKR", "kralicka", "cs", "Bible kralická",
        "Public Domain. eBible.org ces1613: “public domain”; Kralice edition 1613.",
        "Bible svatá aneb všechna svatá písma Starého i Nového zákona (Bible kralická), after the last Kralice edition of 1613. Text: eBible.org ces1613."),
    edition!("RUSV", "synodal", "ru", "Синодальный перевод",
        "Public Domain. eBible.org russyn: “public domain”; Synodal translation, complete 1876.",
        "Библия. Книги Священного Писания Ветхого и Нового Завета (Синодальный перевод, 1876); psalms in Septuagint numbering. Text: eBible.org russyn."),
    edition!("KULISH", "kulisch", "uk", "Біблія в перекладі П. Куліша та І. Пулюя",
        "Public Domain. eBible.org ukr1871: “public domain”; P. Kulish († 1897), I. Puluj († 1918), I. Nechuy-Levytsky († 1918), complete 1903/1905.",
        "Святе Письмо Старого і Нового Завіту, translated by Panteleimon Kulish, Ivan Puluj and Ivan Nechuy-Levytsky (NT 1871, complete 1903/1905), with its notes. Text: eBible.org ukr1871."),
    edition!("KAR1908", "karoli", "hu", "Revideált Károli Biblia",
        "Public Domain. CrossWire SWORD module HunKar 2.0: DistributionLicense=Public Domain; revision of 1908. The section headings of the source are not included.",
        "Szent Biblia (Károli Gáspár fordítása, revideált kiadás 1908), without the section headings of the source. Text: OSIS of the CrossWire module HunKar (github.com/krisek/HunKar)."),
    // Original-language editions (`scripts/source-texts/build.py`, `manifest.json` there: pinned URLs, SHA-256,
    // verbatim licence quotes). Greek NT in Elzevir/KJV verse numbering of the canon, Hebrew in Hebrew numbering.
    edition!(source "TR1550", "tr1550", "grc", "Textus Receptus (Stephanus 1550)",
        "Public Domain. Robert Estienne, Paris 1550; transcription by Maurice A. Robinson (github.com/byztxt/greektext-stephens): “This work is licensed to the Public Domain.”",
        "Novum Testamentum Graece, Editio Regia of Robert Estienne (Stephanus), Paris 1550. Text: Maurice A. Robinson's unaccented transcription (byztxt/greektext-stephens @ 4314af2). Accents, breathings, capitals and punctuation added by machine from the public-domain texts Robinson-Pierpont 2018, Nestle 1904 and Tischendorf 8 (word alignment per verse; the letters of the edition are unchanged; about 300 words such as rare names stay unaccented). Matthew 23:13/14 in the order of the edition."),
    edition!(source "ELZ1624", "elz1624", "grc", "Textus Receptus (Elzevir 1624)",
        "Public Domain. Bonaventura and Abraham Elzevir, Leiden 1624; transcription by Maurice A. Robinson (github.com/byztxt/greektext-elzevir): “Public Domain. Copy freely.”",
        "Ἡ Καινὴ Διαθήκη, Novum Testamentum, Elzevir edition, Leiden 1624 (the Textus Receptus behind the Racovian NT of 1630; the 1633 reprint differs only in minor details). Text: Maurice A. Robinson's unaccented transcription (byztxt/greektext-elzevir @ 94f31e2). Accents, breathings, capitals and punctuation added by machine from Robinson-Pierpont 2018, Nestle 1904 and Tischendorf 8 (letters unchanged; about 300 words stay unaccented)."),
    edition!(source "SCR1894", "scr1894", "grc", "Textus Receptus (Scrivener 1894)",
        "Public Domain. F. H. A. Scrivener, Cambridge 1894 († 1891); transcription by Maurice A. Robinson (github.com/byztxt/greektext-scrivener): “Public Domain. Copy freely.”",
        "Ἡ Καινὴ Διαθήκη, The New Testament in the Original Greek according to the text followed in the Authorised Version, ed. F. H. A. Scrivener (Cambridge 1894). Text: Maurice A. Robinson's unaccented transcription (byztxt/greektext-scrivener @ 6049a43). Accents, breathings, capitals and punctuation added by machine from Robinson-Pierpont 2018, Nestle 1904 and Tischendorf 8 (letters unchanged; about 300 words stay unaccented)."),
    edition!(source "RP2018", "rp2018", "grc", "Byzantine Textform (Robinson-Pierpont 2018)",
        "Public Domain. github.com/byztxt/byzantine-majority-text LICENSE: “THIS REPOSITORY, INCLUDING CODE AND TEXTUAL CONTENTS, IS IN THE PUBLIC DOMAIN.” (CC0 1.0); print edition: “Anyone is permitted to copy and distribute this text or any portion of this text.”",
        "The New Testament in the Original Greek: Byzantine Textform 2018, compiled and arranged by Maurice A. Robinson and William G. Pierpont (Chilton Book Publishing, 2018). Text: byztxt/byzantine-majority-text @ ec71074 (editions/rp2018, accented, without variants). The doxology Romans 14:24-26 is shown at Romans 16:25-27 of the canon; Matthew 23:13/14 in the order of the edition."),
    edition!(source "TISCH8", "tisch8", "grc", "Tischendorf, Editio octava critica maior",
        "Public Domain. github.com/morphgnt/tischendorf-data (2.8): “The text and its analysis are in the Public Domain. Copy freely.”",
        "Novum Testamentum Graece, ed. Constantin von Tischendorf, editio octava critica maior (Leipzig 1869-1872). Text: Clint Yale's digitisation, edited by Ulrik Sandborg-Petersen (morphgnt/tischendorf-data @ 795f2f4, version 2.8, corrected forms); John 7:53-8:11 in the accented form of the source."),
    edition!(source "WH1881", "wh1881", "grc", "Westcott-Hort 1881",
        "Public Domain. B. F. Westcott († 1901), F. J. A. Hort († 1892); transcription by Maurice A. Robinson (github.com/byztxt/greektext-westcott-hort): “Public Domain. Copy freely.”",
        "The New Testament in the Original Greek, ed. Brooke Foss Westcott and Fenton John Anthony Hort (Cambridge 1881), with its brackets [ ] and [[ ]]. Text: Maurice A. Robinson's unaccented transcription (byztxt/greektext-westcott-hort @ 9147389), verse numbers as in the KJV. Accents, breathings, capitals and punctuation added by machine from Nestle 1904, Tischendorf 8 and Robinson-Pierpont 2018 (letters unchanged; about 130 words stay unaccented)."),
    edition!(source "NES1904", "nestle1904", "grc", "Nestle 1904",
        "Public Domain. Eberhard Nestle († 1913); digitisation by Diego Renato dos Santos, biblicalhumanities/Nestle1904 xhtml/README.md: “Copyright: The site declares that its content is public domain.” (only the base text is used, not the CC BY-SA XML markup).",
        "Ἡ Καινὴ Διαθήκη, Text with critical apparatus, ed. Eberhard Nestle (British and Foreign Bible Society, London 1904). Text: Diego Renato dos Santos's digitisation, text column of biblicalhumanities/Nestle1904 morph/Nestle1904.csv @ 713f28a; the shorter ending of Mark (printed after 16:20) follows Mark 16:20."),
    edition!(source "WLC", "wlc", "hbo", "Westminster Leningrad Codex",
        "Public Domain. Westminster Leningrad Codex 4.20 (J. Alan Groves Center): <rights>Public Domain</rights>; github.com/openscriptures/morphhb LICENSE.md: “This work is based on The Westminster Leningrad Codex, which is in the public domain.” Taken from the Open Scriptures Hebrew Bible, whose own data is CC BY 4.0: “Original work of the Open Scriptures Hebrew Bible available at https://github.com/openscriptures/morphhb”.",
        "Biblia Hebraica: the Masoretic text of the Leningrad Codex (B19a, 1008) in the Westminster Leningrad Codex 4.20, with vowel points and cantillation marks, Hebrew verse numbering (e.g. Malachi 3:19-24 = 4:1-6). Ketiv in the text, the pointed qere after it in brackets. Text: openscriptures/morphhb @ db6c5c9 (wlc/*.xml), only the text of the WLC — without the OSHB morphology, the petuhah/setumah markers and the textual notes."),
];

/// The edition with `code`, if it lives in `bibles.szdb`.
pub fn edition(code: &str) -> Option<&'static Edition> {
    EDITIONS.iter().find(|e| e.code == code)
}

/// Website book codes in canonical order (book id = index + 1).
pub const BOOK_CODES: [&str; 66] = [
    "gen", "exo", "lev", "num", "deu", "jos", "jdg", "rut", "1sa", "2sa", "1ki", "2ki", "1ch", "2ch", "ezr", "neh", "est",
    "job", "psa", "pro", "ecc", "sng", "isa", "jer", "lam", "ezk", "dan", "hos", "jol", "amo", "oba", "jon", "mic", "nam",
    "hab", "zep", "hag", "zec", "mal", "mat", "mrk", "luk", "jhn", "act", "rom", "1co", "2co", "gal", "eph", "php", "col",
    "1th", "2th", "1ti", "2ti", "tit", "phm", "heb", "jas", "1pe", "2pe", "1jn", "2jn", "3jn", "jud", "rev",
];

/// First `version.id` in `bibles.szdb` (kept apart from the IDs of `bible.szdb` for readability).
pub const FIRST_VERSION_ID: i64 = 101;

// ---------------------------------------------------------------------------------------------
// Verse mapping

/// "chapter:verse" → numbers.
fn parse_cv(s: &str) -> Option<(i64, i64)> {
    let (c, v) = s.split_once(':')?;
    Some((c.parse().ok()?, v.parse().ok()?))
}

/// Per book: deviations "c:v" → ["c:v", …] (website `versmap.json`).
pub type VersMap = HashMap<String, HashMap<String, Vec<String>>>;

/// Maps the Hebrew/Elzevir numbering back to the BSB = canon numbering.
pub struct CanonMapper {
    /// BSB deviations (BSB verse → Hebrew verses).
    bsb: VersMap,
    /// Inverse: (book, Hebrew "c:v") → BSB verses ("c:v"), in BSB order.
    inverse: HashMap<(String, String), Vec<String>>,
    /// All BSB verses ("book c:v").
    bsb_verses: HashSet<(String, String)>,
}

impl CanonMapper {
    pub fn new(bsb: VersMap, bsb_verses: HashSet<(String, String)>) -> CanonMapper {
        let mut inverse: HashMap<(String, String), Vec<String>> = HashMap::new();
        for (book, map) in &bsb {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort_by_key(|k| parse_cv(k));
            for local in keys {
                for target in &map[local] {
                    inverse.entry((book.clone(), target.clone())).or_default().push(local.clone());
                }
            }
        }
        CanonMapper { bsb, inverse, bsb_verses }
    }

    /// Canon IDs of verse `chapter:verse` of an edition whose deviations are `map`; the first one is the
    /// primary ID (`verse.canon_id`). Empty if the edition marks the verse as having no original (`[]`).
    pub fn canon_ids(&self, map: &VersMap, book_index: usize, chapter: i64, verse: i64) -> Vec<i64> {
        let book = BOOK_CODES[book_index];
        let key = format!("{chapter}:{verse}");
        let targets: Vec<String> = match map.get(book).and_then(|m| m.get(&key)) {
            Some(t) => t.clone(),
            None => vec![key.clone()],
        };
        let bsb_book = self.bsb.get(book);
        let mut refs: Vec<String> = Vec::new();
        for t in &targets {
            // BSB verse with the same number that is not remapped: same verse in both numberings.
            let identity = bsb_book.map_or(true, |m| !m.contains_key(t)) && self.bsb_verses.contains(&(book.to_string(), t.clone()));
            let back = self.inverse.get(&(book.to_string(), t.clone()));
            if identity {
                refs.push(t.clone());
            }
            if let Some(back) = back {
                refs.extend(back.iter().cloned());
            }
            if !identity && back.is_none() {
                refs.push(t.clone());
            }
        }
        let base = (book_index as i64 + 1) * 1_000_000;
        let mut ids: Vec<i64> = Vec::new();
        for r in refs {
            if let Some((c, v)) = parse_cv(&r) {
                let id = base + c * 1000 + v;
                if !ids.contains(&id) {
                    ids.push(id);
                }
            }
        }
        // A psalm title (verse 0) is primary only if nothing else is left.
        if ids.first().is_some_and(|id| id % 1000 == 0) && ids.iter().any(|id| id % 1000 != 0) {
            let (titles, rest): (Vec<i64>, Vec<i64>) = ids.iter().partition(|id| *id % 1000 == 0);
            ids = rest.into_iter().chain(titles).collect();
        }
        // The edition's own number wins where it is among the candidates.
        let own = base + chapter * 1000 + verse;
        if let Some(pos) = ids.iter().position(|id| *id == own) {
            ids.remove(pos);
            ids.insert(0, own);
        }
        ids
    }
}

// ---------------------------------------------------------------------------------------------
// Website data

#[derive(Deserialize)]
struct SourceBook {
    code: String,
    kapitel: i64,
}

#[derive(Deserialize)]
struct SourceEdition {
    id: String,
    sprache: String,
    lizenz: String,
    buecher: Vec<SourceBook>,
}

#[derive(Deserialize)]
struct SourceVerse {
    v: i64,
    t: String,
    #[serde(default)]
    u: Option<String>,
    #[serde(default)]
    n: Option<Vec<(Option<i64>, String)>>,
}

#[derive(Deserialize)]
struct BookNames {
    namen: HashMap<String, HashMap<String, String>>,
}

/// Paths of a website checkout, and optionally of the converted original-language texts.
pub struct WebsiteSource {
    pub root: PathBuf,
    /// Output directory of `scripts/source-texts/build.py` (same per-chapter JSON layout as the
    /// website, plus `manifest.json`). Without it the `Origin::SourceTexts` editions are skipped.
    pub source_texts: Option<PathBuf>,
}

impl WebsiteSource {
    pub fn reader_dir(&self) -> PathBuf {
        self.root.join("com/public/bibel-leser")
    }
    pub fn book_names(&self) -> PathBuf {
        self.root.join("gemeinsam/rakower-nt/leser/buchnamen.json")
    }
}

/// Counts per edition after the import.
#[derive(Debug, Clone)]
pub struct EditionReport {
    pub code: &'static str,
    pub verses: usize,
    pub headings: usize,
    pub notes: usize,
    /// Verses without an original-language counterpart (attached to the preceding verse).
    pub unmapped: usize,
}

/// Input hash over everything read (ausgaben.json, BSB data, buchnamen.json, edition files).
struct Hasher(Sha256);

impl Hasher {
    fn read(&mut self, path: &Path) -> Result<Vec<u8>, String> {
        let bytes = fs::read(path).map_err(|e| format!("{}: {e}", path.display()))?;
        self.0.update(path.file_name().map(|n| n.as_encoded_bytes()).unwrap_or_default());
        self.0.update((bytes.len() as u64).to_le_bytes());
        self.0.update(&bytes);
        Ok(bytes)
    }
    fn json<T: for<'de> Deserialize<'de>>(&mut self, path: &Path) -> Result<T, String> {
        let bytes = self.read(path)?;
        serde_json::from_slice(&bytes).map_err(|e| format!("{}: {e}", path.display()))
    }
}

const EXTRA_BOOK_NAMES: &str = include_str!("book_names.json");

const SCHEMA: &str = "
CREATE TABLE version (
  id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, lang TEXT NOT NULL, title TEXT NOT NULL,
  license_text TEXT NOT NULL, attribution TEXT NOT NULL);
CREATE TABLE book (
  id INTEGER PRIMARY KEY, osis TEXT NOT NULL UNIQUE, name_de TEXT NOT NULL, name_en TEXT NOT NULL,
  abbr_de TEXT NOT NULL, abbr_en TEXT NOT NULL, testament TEXT NOT NULL CHECK (testament IN ('OT', 'NT')),
  chapter_count INTEGER NOT NULL);
CREATE TABLE book_name (
  book_id INTEGER NOT NULL REFERENCES book(id), lang TEXT NOT NULL, name TEXT NOT NULL, abbr TEXT NOT NULL,
  PRIMARY KEY (book_id, lang)) WITHOUT ROWID;
CREATE TABLE verse (
  version_id INTEGER NOT NULL REFERENCES version(id), local_book INTEGER NOT NULL REFERENCES book(id),
  local_chapter INTEGER NOT NULL, local_verse INTEGER NOT NULL, canon_id INTEGER NOT NULL,
  text TEXT NOT NULL, tokens_json TEXT NOT NULL,
  PRIMARY KEY (version_id, local_book, local_chapter, local_verse));
CREATE TABLE verse_map (
  version_id INTEGER NOT NULL REFERENCES version(id), local_book INTEGER NOT NULL REFERENCES book(id),
  local_chapter INTEGER NOT NULL, local_verse INTEGER NOT NULL, canon_id INTEGER NOT NULL,
  relation TEXT NOT NULL CHECK (relation IN ('1:1', '1:n', 'n:1')),
  PRIMARY KEY (version_id, local_book, local_chapter, local_verse, canon_id));
CREATE TABLE verse_heading (
  version_id INTEGER NOT NULL REFERENCES version(id), local_book INTEGER NOT NULL REFERENCES book(id),
  local_chapter INTEGER NOT NULL, local_verse INTEGER NOT NULL, ordinal INTEGER NOT NULL CHECK (ordinal >= 1),
  kind TEXT NOT NULL CHECK (kind IN ('ms', 'd', 's1', 's2', 'qa', 'r')), char_offset INTEGER NOT NULL CHECK (char_offset >= 0),
  text TEXT NOT NULL, refs_json TEXT,
  PRIMARY KEY (version_id, local_book, local_chapter, local_verse, ordinal)) WITHOUT ROWID;
CREATE TABLE verse_note (
  version_id INTEGER NOT NULL REFERENCES version(id), local_book INTEGER NOT NULL REFERENCES book(id),
  local_chapter INTEGER NOT NULL, local_verse INTEGER NOT NULL, ordinal INTEGER NOT NULL CHECK (ordinal >= 1),
  char_offset INTEGER CHECK (char_offset IS NULL OR char_offset >= 0), kind TEXT NOT NULL, text TEXT NOT NULL,
  refs_json TEXT, kinds INTEGER NOT NULL DEFAULT 0, spans_json TEXT,
  PRIMARY KEY (version_id, local_book, local_chapter, local_verse, ordinal),
  CHECK ((kind = 'ohne') = (char_offset IS NULL)));
";

struct Row {
    book: i64,
    chapter: i64,
    verse: i64,
    canon: Vec<i64>,
    text: String,
    headings: Vec<String>,
    notes: Vec<(Option<i64>, String)>,
}

/// Builds the tables of `bibles.szdb` into `conn` (already keyed). `bible_db` is the plaintext
/// `bible.db` of the pipeline (book table). Returns the counts per edition and the input hash.
pub fn build(conn: &Connection, website: &WebsiteSource, bible_db: &Path) -> Result<(Vec<EditionReport>, String), String> {
    let sql = |e: rusqlite::Error| e.to_string();
    let dir = website.reader_dir();
    let mut hash = Hasher(Sha256::new());
    let catalogue: Vec<SourceEdition> = hash.json(&dir.join("ausgaben.json"))?;
    let by_id: HashMap<&str, &SourceEdition> = catalogue.iter().map(|e| (e.id.as_str(), e)).collect();

    // BSB numbering (= canon) and its deviations from the Hebrew/Elzevir numbering.
    let bsb_src = by_id.get("bsb").ok_or("ausgaben.json: bsb missing")?;
    let bsb_map: VersMap = hash.json(&dir.join("bsb/versmap.json"))?;
    let mut bsb_verses = HashSet::new();
    for b in &bsb_src.buecher {
        for c in 1..=b.kapitel {
            let verses: Vec<SourceVerse> = hash.json(&dir.join(format!("bsb/{}/{c}.json", b.code)))?;
            for v in verses {
                bsb_verses.insert((b.code.clone(), format!("{c}:{}", v.v)));
            }
        }
    }
    let mapper = CanonMapper::new(bsb_map, bsb_verses);

    conn.execute_batch(SCHEMA).map_err(sql)?;
    // Book table of the pipeline (plaintext, read on its own connection: the caller may hold a transaction).
    {
        let src = Connection::open_with_flags(bible_db, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(sql)?;
        let mut read = src.prepare("SELECT id, osis, name_de, name_en, abbr_de, abbr_en, testament, chapter_count FROM book ORDER BY id").map_err(sql)?;
        let mut ins = conn.prepare("INSERT INTO book VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)").map_err(sql)?;
        let mut rows = read.query([]).map_err(sql)?;
        while let Some(r) = rows.next().map_err(sql)? {
            let v: [rusqlite::types::Value; 8] = std::array::from_fn(|i| r.get(i).unwrap_or(rusqlite::types::Value::Null));
            ins.execute(rusqlite::params_from_iter(v)).map_err(sql)?;
        }
    }
    let books: i64 = conn.query_row("SELECT count(*) FROM book", [], |r| r.get(0)).map_err(sql)?;
    if books != 66 {
        return Err(format!("bible.db: {books} books, expected 66"));
    }

    // Book names in the languages of the editions (de/en live in the book table itself).
    let website_names: BookNames = hash.json(&website.book_names())?;
    let extra: HashMap<String, serde_json::Value> = serde_json::from_str(EXTRA_BOOK_NAMES).map_err(|e| e.to_string())?;
    let langs: Vec<&str> = {
        // Greek and Hebrew editions keep the book names of the interface language (as NA/BHS do).
        let mut l: Vec<&str> = EDITIONS.iter().filter(|e| !e.is_original_language()).map(|e| e.lang).filter(|l| *l != "de" && *l != "en").collect();
        l.dedup();
        l
    };
    {
        let mut ins = conn.prepare("INSERT INTO book_name (book_id, lang, name, abbr) VALUES (?1, ?2, ?3, ?3)").map_err(sql)?;
        for lang in &langs {
            for (i, code) in BOOK_CODES.iter().enumerate() {
                let name = match website_names.namen.get(*lang) {
                    Some(m) => m.get(*code).cloned(),
                    None => extra.get(*lang).and_then(|v| v.get(i)).and_then(|v| v.as_str()).map(str::to_string),
                }
                .ok_or_else(|| format!("book name {code} missing for {lang}"))?;
                ins.execute(params![i as i64 + 1, lang, name]).map_err(sql)?;
            }
        }
    }

    // Converted original-language texts (optional): same layout, own catalogue and manifest.
    let source_catalogue: Vec<SourceEdition> = match &website.source_texts {
        Some(d) => {
            // The manifest (URLs, checksums, licences) is part of the input hash.
            hash.read(&d.join("manifest.json"))?;
            hash.json(&d.join("ausgaben.json"))?
        }
        None => Vec::new(),
    };
    let source_by_id: HashMap<&str, &SourceEdition> = source_catalogue.iter().map(|e| (e.id.as_str(), e)).collect();

    let mut reports = Vec::new();
    for (i, ed) in EDITIONS.iter().enumerate() {
        let (dir, src) = match ed.origin {
            Origin::Website => {
                let src = by_id.get(ed.source_id).ok_or_else(|| format!("ausgaben.json: {} missing", ed.source_id))?;
                if src.lizenz != "Public Domain" {
                    return Err(format!("{}: licence on the website is “{}”, not Public Domain", ed.source_id, src.lizenz));
                }
                (dir.clone(), *src)
            }
            Origin::SourceTexts => {
                let Some(root) = &website.source_texts else { continue };
                let src = source_by_id.get(ed.source_id).ok_or_else(|| format!("source texts: {} missing in ausgaben.json", ed.source_id))?;
                // The manifest's licence must be the one the catalogue states (PD or CC BY).
                if !ed.license.starts_with(&format!("{}.", src.lizenz)) {
                    return Err(format!("{}: licence “{}” of the source texts ≠ catalogue “{}”", ed.source_id, src.lizenz, ed.license));
                }
                (root.clone(), *src)
            }
        };
        if src.sprache != ed.lang {
            return Err(format!("{}: language {} ≠ {}", ed.source_id, src.sprache, ed.lang));
        }
        let vid = FIRST_VERSION_ID + i as i64;
        let attribution = match ed.origin {
            Origin::Website => format!("{} Cleaned for the Bible reader of sozinianismus.de / socinianism.com.", ed.attribution),
            Origin::SourceTexts => ed.attribution.to_string(),
        };
        conn.execute(
            "INSERT INTO version (id, code, lang, title, license_text, attribution) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![vid, ed.code, ed.lang, ed.title, ed.license, attribution],
        )
        .map_err(sql)?;
        let map_path = dir.join(ed.source_id).join("versmap.json");
        let map: VersMap = if map_path.exists() { hash.json(&map_path)? } else { VersMap::new() };

        let mut rows: Vec<Row> = Vec::new();
        for b in &src.buecher {
            let book_index = BOOK_CODES.iter().position(|c| *c == b.code).ok_or_else(|| format!("{}: unknown book {}", ed.source_id, b.code))?;
            for c in 1..=b.kapitel {
                let path = dir.join(format!("{}/{}/{c}.json", ed.source_id, b.code));
                let verses: Vec<SourceVerse> = hash.json(&path)?;
                for v in verses {
                    rows.push(Row {
                        book: book_index as i64 + 1,
                        chapter: c,
                        verse: v.v,
                        canon: mapper.canon_ids(&map, book_index, c, v.v),
                        text: v.t,
                        headings: v.u.map(|u| u.split('\n').map(str::trim).filter(|s| !s.is_empty()).map(str::to_string).collect()).unwrap_or_default(),
                        notes: v.n.unwrap_or_default(),
                    });
                }
            }
        }
        let report = insert_edition(conn, ed, vid, &rows).map_err(sql)?;
        reports.push(report);
    }
    conn.execute_batch("CREATE INDEX verse_canon_idx ON verse (version_id, canon_id); CREATE INDEX verse_map_canon_idx ON verse_map (version_id, canon_id);")
        .map_err(sql)?;
    Ok((reports, hex::encode(hash.0.finalize())))
}

fn insert_edition(conn: &Connection, ed: &Edition, vid: i64, rows: &[Row]) -> rusqlite::Result<EditionReport> {
    let table = format!("fts_bible_{}", ed.code.to_lowercase());
    conn.execute_batch(&format!(
        "CREATE VIRTUAL TABLE {table} USING fts5(text, text_norm, content='', detail=full, tokenize='unicode61 remove_diacritics 2');"
    ))?;
    // How many verses of this edition share a canon ID (n:1).
    let mut shared: HashMap<i64, usize> = HashMap::new();
    for r in rows {
        for id in &r.canon {
            *shared.entry(*id).or_default() += 1;
        }
    }
    let mut verse = conn.prepare(
        "INSERT INTO verse (version_id, local_book, local_chapter, local_verse, canon_id, text, tokens_json) VALUES (?1, ?2, ?3, ?4, ?5, ?6, '[]')",
    )?;
    let mut vmap = conn.prepare("INSERT INTO verse_map (version_id, local_book, local_chapter, local_verse, canon_id, relation) VALUES (?1, ?2, ?3, ?4, ?5, ?6)")?;
    let mut heading = conn.prepare(
        "INSERT INTO verse_heading (version_id, local_book, local_chapter, local_verse, ordinal, kind, char_offset, text) VALUES (?1, ?2, ?3, ?4, ?5, 's1', 0, ?6)",
    )?;
    let mut note = conn.prepare(
        "INSERT INTO verse_note (version_id, local_book, local_chapter, local_verse, ordinal, char_offset, kind, text) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
    )?;
    let mut fts = conn.prepare(&format!("INSERT INTO {table} (rowid, text, text_norm) VALUES (?1, NULL, ?2)"))?;
    let (mut headings, mut notes, mut unmapped) = (0, 0, 0);
    // Last primary canon ID per chapter: verses without original attach to it.
    let mut last: BTreeMap<(i64, i64), i64> = BTreeMap::new();
    for (idx, r) in rows.iter().enumerate() {
        let canon = match r.canon.first() {
            Some(id) => *id,
            None => {
                unmapped += 1;
                last.get(&(r.book, r.chapter))
                    .copied()
                    .or_else(|| rows[idx..].iter().find(|x| x.book == r.book && x.chapter == r.chapter).and_then(|x| x.canon.first().copied()))
                    .unwrap_or(r.book * 1_000_000 + r.chapter * 1000 + r.verse)
            }
        };
        last.insert((r.book, r.chapter), canon);
        verse.execute(params![vid, r.book, r.chapter, r.verse, canon, r.text])?;
        let rowid = conn.last_insert_rowid();
        let norm = if ed.is_original_language() {
            crate::commands::search::fold_for_index(&r.text, ed.fold())
        } else {
            crate::commands::search::index_fold(&r.text, crate::commands::search::Fold::Bible)
        };
        fts.execute(params![rowid, norm])?;
        for id in &r.canon {
            let relation = if r.canon.len() > 1 {
                "1:n"
            } else if shared[id] > 1 {
                "n:1"
            } else {
                "1:1"
            };
            vmap.execute(params![vid, r.book, r.chapter, r.verse, id, relation])?;
        }
        for (o, h) in r.headings.iter().enumerate() {
            heading.execute(params![vid, r.book, r.chapter, r.verse, o as i64 + 1, h])?;
            headings += 1;
        }
        for (o, (pos, text)) in r.notes.iter().enumerate() {
            let kind = if pos.is_some() { "text" } else { "ohne" };
            note.execute(params![vid, r.book, r.chapter, r.verse, o as i64 + 1, pos, kind, text])?;
            notes += 1;
        }
    }
    conn.execute(&format!("INSERT INTO {table} ({table}) VALUES ('optimize')"), [])?;
    Ok(EditionReport { code: ed.code, verses: rows.len(), headings, notes, unmapped })
}

/// Against the real package (`content/bibles.szdb`, built by `studio-pack --website`).
#[cfg(all(test, has_material))]
mod package_tests {
    use super::*;
    use crate::commands::bible::{locate_version, version_id};
    use crate::commands::{reader, search};
    use crate::content::{ContentStore, Db};

    fn store() -> Option<ContentStore> {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../content");
        if !dir.join("bibles.szdb").exists() {
            eprintln!("no bibles.szdb, skipped");
            return None;
        }
        Some(ContentStore::open(&dir).expect("open package"))
    }

    const JOHN_3_16: i64 = 43_003_016;
    const GEN_1_1: i64 = 1_001_001;

    /// Editions of the catalogue the package holds (the original-language ones need `--source-texts`).
    fn packed(store: &ContentStore) -> Vec<&'static Edition> {
        EDITIONS
            .iter()
            .filter(|e| store.with(Db::Bibles, |c| Ok(version_id(c, e.code).is_ok())).unwrap())
            .collect()
    }

    /// Verse text by canon ID (primary ID of the verse).
    fn verse(store: &ContentStore, code: &str, canon: i64) -> Option<String> {
        store
            .with(Db::Bibles, |c| {
                let vid = version_id(c, code)?;
                Ok(c.query_row("SELECT text FROM verse WHERE version_id = ?1 AND canon_id = ?2", params![vid, canon], |r| r.get(0)).ok())
            })
            .unwrap()
    }

    #[test]
    fn every_edition_has_its_key_verses_and_counts() {
        let Some(store) = store() else { return };
        assert!(store.has(Db::Bibles));
        let bsb: HashSet<i64> = store
            .with(Db::Bible, |c| {
                let vid = version_id(c, "BSB")?;
                let mut s = c.prepare("SELECT canon_id FROM verse WHERE version_id = ?1")?;
                let ids = s.query_map([vid], |r| r.get(0))?.collect::<std::result::Result<HashSet<i64>, _>>()?;
                Ok(ids)
            })
            .unwrap();
        for ed in packed(&store) {
            assert_eq!(locate_version(ed.code), Db::Bibles);
            let (verses, books, headings, notes): (i64, i64, i64, i64) = store
                .with(Db::Bibles, |c| {
                    let vid = version_id(c, ed.code)?;
                    Ok(c.query_row(
                        "SELECT (SELECT count(*) FROM verse WHERE version_id = ?1),
                                (SELECT count(DISTINCT local_book) FROM verse WHERE version_id = ?1),
                                (SELECT count(*) FROM verse_heading WHERE version_id = ?1),
                                (SELECT count(*) FROM verse_note WHERE version_id = ?1)",
                        [vid],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                    )?)
                })
                .unwrap();
            // Share of the canon (BSB verses of the books the edition has) reached through `verse_map`.
            let mapped: HashSet<i64> = store
                .with(Db::Bibles, |c| {
                    let vid = version_id(c, ed.code)?;
                    let mut s = c.prepare("SELECT DISTINCT canon_id FROM verse_map WHERE version_id = ?1")?;
                    let ids = s.query_map([vid], |r| r.get(0))?.collect::<std::result::Result<HashSet<i64>, _>>()?;
                    Ok(ids)
                })
                .unwrap();
            let canon_books: HashSet<i64> = mapped.iter().map(|id| id / 1_000_000).collect();
            let covered = bsb.iter().filter(|id| canon_books.contains(&(*id / 1_000_000))).filter(|id| mapped.contains(id)).count();
            let total = bsb.iter().filter(|id| canon_books.contains(&(*id / 1_000_000))).count();
            let share = covered as f64 / total as f64;
            eprintln!(
                "{:<8} {:<3} {:>6} verses {:>2} books {:>5} headings {:>5} notes, canon coverage {:.2} %",
                ed.code, ed.lang, verses, books, headings, notes, share * 100.0
            );
            assert!(share > 0.99, "{}: only {:.2} % of the canon reached", ed.code, share * 100.0);
            if ed.lang == "hbo" {
                assert_eq!((books, verses), (39, 23_213), "{}", ed.code);
                assert!(verse(&store, ed.code, GEN_1_1).is_some());
                continue;
            }
            let john = verse(&store, ed.code, JOHN_3_16).unwrap_or_else(|| panic!("{}: John 3:16 missing", ed.code));
            assert!(john.chars().count() > 40, "{}: {john}", ed.code);
            if ed.code == "TYNDALE" || ed.lang == "grc" {
                assert_eq!(books, 27);
                assert!(verses > 7_900);
            } else {
                assert_eq!(books, 66, "{}", ed.code);
                assert!(verses > 31_000, "{}: {verses}", ed.code);
                assert!(verse(&store, ed.code, GEN_1_1).is_some(), "{}: Gen 1:1 missing", ed.code);
            }
            if ed.code == "KAR1908" {
                assert_eq!(headings, 0, "the Károli headings are excluded");
            }
        }
        assert!(verse(&store, "LSG", JOHN_3_16).unwrap().starts_with("Car Dieu a tant aimé le monde"));
        assert!(verse(&store, "VULG", GEN_1_1).unwrap().starts_with("In principio creavit Deus"));
        assert!(verse(&store, "RUSV", JOHN_3_16).unwrap().starts_with("Ибо так возлюбил Бог мир"));
    }

    #[test]
    fn book_names_follow_the_edition_language() {
        let Some(store) = store() else { return };
        let name = |code: &str, book: i64| -> Option<String> {
            store
                .with(Db::Bibles, |c| {
                    Ok(c
                        .query_row(
                            "SELECT n.name FROM book_name n JOIN version v ON v.lang = n.lang WHERE v.code = ?1 AND n.book_id = ?2",
                            params![code, book],
                            |r| r.get(0),
                        )
                        .ok())
                })
                .unwrap()
        };
        for (code, gen, john) in [
            ("LSG", "Genèse", "Jean"),
            ("RV1909", "Génesis", "Juan"),
            ("RIV1927", "Genesi", "Giovanni"),
            ("SVV", "Genesis", "Johannes"),
            ("SV1917", "1 Moseboken", "Johannes"),
            ("VULG", "Genesis", "Ioannes"),
            ("BKR", "1 Mojžíšova", "Jan"),
            ("RUSV", "Бытие", "Евангелие от Иоанна"),
            ("KULISH", "1 Мойсея", "Йоана"),
            ("KAR1908", "1 Mózes", "János"),
        ] {
            assert_eq!(name(code, 1).as_deref(), Some(gen), "{code}");
            assert_eq!(name(code, 43).as_deref(), Some(john), "{code}");
        }
        // German and English editions use the names of the book table (no local names).
        assert_eq!(name("TB1906", 1), None);
        assert_eq!(name("ASV", 1), None);
    }

    #[test]
    fn search_finds_john_3_16_in_every_edition() {
        let Some(store) = store() else { return };
        for ed in packed(&store) {
            let (canon, book) = if ed.lang == "hbo" { (GEN_1_1, 1) } else { (JOHN_3_16, 43) };
            let text = verse(&store, ed.code, canon).unwrap();
            // Longest word of the verse as search term (Hebrew points and Greek accents belong to the word).
            let word = text
                .split(|c: char| !c.is_alphanumeric() && !unicode_normalization::char::is_combining_mark(c))
                .max_by_key(|w| w.chars().count())
                .unwrap()
                .to_string();
            let query: search::SearchQuery = serde_json::from_value(serde_json::json!({ "all": [[{ "kind": "term", "text": word }]] })).unwrap();
            let scope = search::Scope { book_from: Some(book), book_to: Some(book), ..Default::default() };
            let page = search::bible_search(&store, ed.code, &query, &scope, 0, 100, true).unwrap();
            assert!(page.hits.iter().any(|h| h.canon_id == canon), "{}: “{word}” not found in {canon}", ed.code);
            assert!(page.hits.iter().all(|h| h.segs.iter().any(|s| s.h)), "{}: hit without highlight", ed.code);
        }
    }

    #[test]
    fn parallel_and_compare_align_over_canon_ids() {
        let Some(store) = store() else { return };
        // Psalm 23 (canon) is Psalm 22 in Vulgate and Synodal numbering.
        let cols = reader::load_parallel(&store, &["KJV".into(), "VULG".into(), "RUSV".into(), "DRB".into()], 19, 23).unwrap();
        for col in &cols {
            let first = col.verses.iter().find(|v| v.canon_ids.contains(&19_023_001)).unwrap_or_else(|| panic!("{}: Ps 23:1 missing", col.version));
            if col.version != "KJV" {
                assert_eq!(first.chapter, 22, "{}", col.version);
            }
        }
        assert!(cols[1].verses.iter().any(|v| v.text.contains("Dominus regit me")));
        // Malachi 4:1 (canon) is Malachi 3:19 in Hebrew numbering (Darby français, Synodal keeps 4).
        let jnd = reader::load_parallel(&store, &["JND".into()], 39, 3).unwrap();
        assert!(jnd[0].verses.iter().any(|v| v.chapter == 3 && v.verse == 19 && v.canon_ids == vec![39_004_001]));
        // Compare lists every edition that has the verse.
        let all = reader::load_compare(&store, JOHN_3_16, JOHN_3_16).unwrap();
        for ed in packed(&store).into_iter().filter(|e| e.lang != "hbo") {
            assert!(all.iter().any(|c| c.version == ed.code), "{} missing in compare", ed.code);
        }
    }

    #[test]
    fn original_language_editions() {
        let Some(store) = store() else { return };
        if !packed(&store).iter().any(|e| e.code == "WLC") {
            eprintln!("bibles.szdb without --source-texts, skipped");
            return;
        }
        // 1 John 5:7: the Johannine Comma in the Textus Receptus editions, not in the critical and Byzantine texts.
        const COMMA: i64 = 62_005_007;
        for code in ["TR1550", "ELZ1624", "SCR1894"] {
            let v = verse(&store, code, COMMA).unwrap();
            assert!(v.contains("ἐν τῷ οὐρανῷ") && v.contains("ὁ πατὴρ ὁ λόγος") && v.contains("ἕν εἰσιν"), "{code}: {v}");
        }
        for code in ["NES1904", "TISCH8", "WH1881", "RP2018"] {
            let v = verse(&store, code, COMMA).unwrap();
            assert!(!v.contains("οὐρανῷ"), "{code}: {v}");
            assert!(v.contains("μαρτυροῦντες"), "{code}: {v}");
        }
        // Acts 8:37 only in the TR; Mark 16:9-20 and John 7:53-8:11 bracketed in Westcott-Hort.
        assert!(verse(&store, "TR1550", 44_008_037).is_some());
        assert!(verse(&store, "NES1904", 44_008_037).is_none());
        assert!(verse(&store, "WH1881", 41_016_009).unwrap().starts_with("[["));
        assert!(verse(&store, "WH1881", 43_007_053).unwrap().starts_with("[["));
        // Greek verse ranges onto the canon: RP Rom 14:24-26 = 16:25-27, critical 3 John 1:15 = 1:14, Rev 12:18 = 13:1.
        let rp = reader::load_parallel(&store, &["KJV".into(), "RP2018".into()], 45, 16).unwrap();
        let doxology = rp[1].verses.iter().find(|v| v.canon_ids.contains(&45_016_025)).expect("RP doxology at Rom 16:25");
        assert_eq!((doxology.chapter, doxology.verse), (14, 24));
        let na = reader::load_parallel(&store, &["NES1904".into()], 64, 1).unwrap();
        assert!(na[0].verses.iter().any(|v| v.verse == 15 && v.canon_ids == vec![64_001_014]));
        let na = reader::load_parallel(&store, &["NES1904".into()], 66, 12).unwrap();
        assert!(na[0].verses.iter().any(|v| v.chapter == 12 && v.verse == 18 && v.canon_ids == vec![66_013_001]));
        // Tischendorf numbers John 1:39-52 one higher than the KJV.
        let tis = reader::load_parallel(&store, &["TISCH8".into()], 43, 1).unwrap();
        assert!(tis[0].verses.iter().any(|v| v.verse == 52 && v.canon_ids == vec![43_001_051]));

        // Hebrew: WLC Genesis 1:1 with points and accents; Hebrew numbering Mal 3:19 = canon Mal 4:1.
        // (The WLC keeps its own mark order, e.g. dagesh before shewa; compare canonically.)
        use unicode_normalization::UnicodeNormalization;
        let gen: String = verse(&store, "WLC", GEN_1_1).unwrap().nfc().collect();
        assert_eq!(gen, "בְּרֵאשִׁ֖ית בָּרָ֣א אֱלֹהִ֑ים אֵ֥ת הַשָּׁמַ֖יִם וְאֵ֥ת הָאָֽרֶץ׃".nfc().collect::<String>());
        let mal = reader::load_parallel(&store, &["KJV".into(), "WLC".into()], 39, 4).unwrap();
        let hebrew = mal[1].verses.iter().find(|v| v.canon_ids.contains(&39_004_001)).expect("Mal 4:1 in WLC");
        assert_eq!((hebrew.chapter, hebrew.verse), (3, 19));
        assert!(hebrew.text.nfc().collect::<String>().starts_with(&"כִּֽי־הִנֵּ֤ה".nfc().collect::<String>()), "{}", hebrew.text);
        let ch = reader::load_chapter(&store, "WLC", 39, 3, crate::pdf::labels::Lang::De).unwrap();
        assert_eq!(ch.verses.len(), 24);

        // Search ignores accents, breathings and Hebrew points; book names stay those of the interface.
        let find = |code: &str, word: &str, book: i64| {
            let q: search::SearchQuery = serde_json::from_value(serde_json::json!({ "all": [[{ "kind": "term", "text": word }]] })).unwrap();
            let scope = search::Scope { book_from: Some(book), book_to: Some(book), ..Default::default() };
            search::bible_search(&store, code, &q, &scope, 0, 200, false).unwrap()
        };
        assert!(find("NES1904", "λογος", 43).hits.iter().any(|h| h.canon_id == 43_001_001));
        assert!(find("TR1550", "ΛΟΓΟΣ", 43).hits.iter().any(|h| h.canon_id == 43_001_001));
        let elohim = find("WLC", "אלהים", 1);
        assert!(elohim.hits.iter().any(|h| h.canon_id == GEN_1_1 && h.segs.iter().any(|s| s.h && s.t == "אֱלֹהִ֑ים")));
        let names: i64 = store.with(Db::Bibles, |c| Ok(c.query_row("SELECT count(*) FROM book_name WHERE lang IN ('grc', 'hbo')", [], |r| r.get(0))?)).unwrap();
        assert_eq!(names, 0);
        // Free editions: export without limits.
        for code in ["TR1550", "NES1904", "WLC"] {
            assert!(crate::commands::bible::is_free_bible(code), "{code}");
        }
    }

    #[test]
    fn headings_and_notes_reach_the_reader() {
        let Some(store) = store() else { return };
        let lsg = reader::load_chapter(&store, "LSG", 43, 3, crate::pdf::labels::Lang::En).unwrap();
        assert!(lsg.headings.iter().any(|h| h.verse == 1 && h.text.contains("Nicodème")));
        let darby = reader::load_chapter(&store, "DARBY", 1, 1, crate::pdf::labels::Lang::En).unwrap();
        assert!(darby.notes.iter().any(|n| n.text == "Elohim"));
        assert!(darby.verses[0].tokens_json == "[]");
        let licence: String = store.with(Db::Bibles, |c| Ok(c.query_row("SELECT license_text FROM version WHERE code = 'WEB'", [], |r| r.get(0))?)).unwrap();
        assert!(licence.starts_with("Public Domain."));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mapper() -> CanonMapper {
        // BSB: psalm 3 title is verse 0 (Hebrew 3:1); Malachi 4 = Hebrew 3:19–24; 1 Kings 20:2 spans Hebrew 20:2–3.
        let bsb: VersMap = serde_json::from_str(
            r#"{"psa":{"3:0":["3:1"],"3:1":["3:2"],"3:2":["3:3"],"16:0":["16:1"]},
                "mal":{"4:1":["3:19"],"4:2":["3:20"]},
                "1ki":{"20:2":["20:2","20:3"]}}"#,
        )
        .unwrap();
        let mut verses = HashSet::new();
        for (b, cv) in [("psa", "3:0"), ("psa", "3:1"), ("psa", "3:2"), ("psa", "16:0"), ("psa", "16:1"), ("psa", "16:2"), ("mal", "3:18"), ("mal", "4:1"), ("mal", "4:2"), ("1ki", "20:2"), ("1ki", "20:3"), ("jhn", "3:16")] {
            verses.insert((b.to_string(), cv.to_string()));
        }
        CanonMapper::new(bsb, verses)
    }

    const PSA: usize = 18;
    const MAL: usize = 38;

    #[test]
    fn identity_without_deviation() {
        assert_eq!(mapper().canon_ids(&VersMap::new(), 42, 3, 16), vec![43_003_016]);
    }

    #[test]
    fn hebrew_numbering_maps_back_to_canon() {
        let m = mapper();
        // An edition in Hebrew numbering (no own deviations): Mal 3:19 → canon Mal 4:1; Ps 3:1 (title) → 3:0.
        assert_eq!(m.canon_ids(&VersMap::new(), MAL, 3, 19), vec![39_004_001]);
        assert_eq!(m.canon_ids(&VersMap::new(), PSA, 3, 1), vec![19_003_000]);
        assert_eq!(m.canon_ids(&VersMap::new(), PSA, 3, 2), vec![19_003_001]);
    }

    #[test]
    fn psalm_title_inside_verse_one_prefers_the_verse() {
        // Hebrew Ps 16:1 holds title and first verse: BSB 16:1 (identity) before BSB 16:0.
        assert_eq!(mapper().canon_ids(&VersMap::new(), PSA, 16, 1), vec![19_016_001, 19_016_000]);
    }

    #[test]
    fn own_number_wins_among_candidates() {
        let m = mapper();
        let ed: VersMap = serde_json::from_str(r#"{"1ki":{"20:2":["20:2","20:3"]}}"#).unwrap();
        assert_eq!(m.canon_ids(&ed, 10, 20, 2), vec![11_020_002, 11_020_003]);
        assert_eq!(m.canon_ids(&ed, 10, 20, 3), vec![11_020_003, 11_020_002]);
    }

    #[test]
    fn verse_without_original_is_empty() {
        let ed: VersMap = serde_json::from_str(r#"{"est":{"10:4":[]}}"#).unwrap();
        assert!(mapper().canon_ids(&ed, 16, 10, 4).is_empty());
    }

    #[test]
    fn catalogue_is_consistent() {
        let mut codes = HashSet::new();
        for e in EDITIONS {
            assert!(codes.insert(e.code), "duplicate {}", e.code);
            assert!(e.code.chars().all(|c| c.is_ascii_alphanumeric()), "{} must be usable as FTS table name", e.code);
            assert!(e.license.starts_with("Public Domain."), "{}", e.code);
            assert!(!["LUT1912", "KJV", "BSB", "ELB1905", "PLBG", "RNT1630"].contains(&e.code));
            assert_eq!(e.is_original_language(), e.origin == Origin::SourceTexts, "{}", e.code);
        }
        let extra: HashMap<String, serde_json::Value> = serde_json::from_str(EXTRA_BOOK_NAMES).unwrap();
        for lang in ["la", "cs", "ru", "uk", "hu"] {
            assert_eq!(extra[lang].as_array().map(Vec::len), Some(66), "{lang}");
        }
    }
}
