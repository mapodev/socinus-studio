//! Bible references typed by people or AI clients ("Joh 3,16", "John 3:16-18", "1 Kor 13",
//! "J 3,16; 4,2", "John.3.16") in German, English and Polish, resolved to canon IDs.
//!
//! The German and English book aliases and the book table come from the TypeScript package
//! (`src/core/bibleref/aliases.*.ts`, `books.ts`), read at compile time so both sides share one
//! source. Polish names and the usual Polish abbreviations (Biblia Tysiąclecia) live here; the
//! TypeScript parser has no Polish table. This is the query variant only (one passage list per
//! input), not the running-text scanner of `parser.ts`.

use std::collections::HashMap;
use std::sync::LazyLock;

use unicode_normalization::UnicodeNormalization;

/// Interface languages of the reference syntax.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lang {
    De,
    En,
    Pl,
}

impl Lang {
    pub fn parse(code: &str) -> Lang {
        match code.trim().to_ascii_lowercase().as_str() {
            "de" | "deu" | "ger" | "german" | "deutsch" => Lang::De,
            "pl" | "pol" | "polish" | "polski" => Lang::Pl,
            _ => Lang::En,
        }
    }

    pub fn code(self) -> &'static str {
        match self {
            Lang::De => "de",
            Lang::En => "en",
            Lang::Pl => "pl",
        }
    }
}

/// One entry of the book table (books 1–66, chapter counts in the KJV tradition).
#[derive(Debug, Clone)]
pub struct Book {
    pub id: i64,
    pub osis: String,
    pub chapters: i64,
    pub name_de: String,
    pub name_en: String,
}

/// Polish book names (short form used in citations) and abbreviations, books 1–66.
const PL_NAMES: [&str; 66] = [
    "Rodzaju", "Wyjścia", "Kapłańska", "Liczb", "Powtórzonego Prawa", "Jozuego", "Sędziów", "Rut", "1 Samuela", "2 Samuela",
    "1 Królewska", "2 Królewska", "1 Kronik", "2 Kronik", "Ezdrasza", "Nehemiasza", "Estery", "Hioba", "Psalmów", "Przysłów",
    "Koheleta", "Pieśń nad Pieśniami", "Izajasza", "Jeremiasza", "Lamentacje", "Ezechiela", "Daniela", "Ozeasza", "Joela", "Amosa",
    "Abdiasza", "Jonasza", "Micheasza", "Nahuma", "Habakuka", "Sofoniasza", "Aggeusza", "Zachariasza", "Malachiasza", "Mateusza",
    "Marka", "Łukasza", "Jana", "Dzieje Apostolskie", "Rzymian", "1 Koryntian", "2 Koryntian", "Galatów", "Efezjan", "Filipian",
    "Kolosan", "1 Tesaloniczan", "2 Tesaloniczan", "1 Tymoteusza", "2 Tymoteusza", "Tytusa", "Filemona", "Hebrajczyków", "Jakuba", "1 Piotra",
    "2 Piotra", "1 Jana", "2 Jana", "3 Jana", "Judy", "Apokalipsa",
];
const PL_ABBR: [&str; 66] = [
    "Rdz", "Wj", "Kpł", "Lb", "Pwt", "Joz", "Sdz", "Rt", "1 Sm", "2 Sm", "1 Krl", "2 Krl", "1 Krn", "2 Krn", "Ezd", "Ne", "Est", "Hi", "Ps",
    "Prz", "Koh", "Pnp", "Iz", "Jr", "Lm", "Ez", "Dn", "Oz", "Jl", "Am", "Ab", "Jon", "Mi", "Na", "Ha", "So", "Ag", "Za", "Ml", "Mt", "Mk",
    "Łk", "J", "Dz", "Rz", "1 Kor", "2 Kor", "Ga", "Ef", "Flp", "Kol", "1 Tes", "2 Tes", "1 Tm", "2 Tm", "Tt", "Flm", "Hbr", "Jk", "1 P",
    "2 P", "1 J", "2 J", "3 J", "Jud", "Ap",
];
/// Further Polish spellings (older translations such as the Biblia Gdańska).
const PL_EXTRA: [(&str, i64); 14] = [
    ("Księga Rodzaju", 1),
    ("Psalm", 19),
    ("Psalmy", 19),
    ("Przypowieści", 20),
    ("Kaznodziei", 21),
    ("Kzn", 21),
    ("Treny", 25),
    ("Dzieje", 44),
    ("Żydów", 58),
    ("Objawienie", 66),
    ("Objawienie Jana", 66),
    ("Joba", 18),
    ("Ijoba", 18),
    ("Pieśń", 22),
];
const PL_EXTRA_ORDINAL: [(&str, [i64; 2]); 1] = [("Królów", [11, 12])];

/// Filler words in front of a book name ("Evangelium nach", "List do", "Gospel of", "Księga").
const FILLERS: [&str; 24] = [
    "ksiega", "ks", "ewangelia", "wedlug", "wg", "sw", "list", "do", "evangelium", "nach", "brief", "an", "die", "der", "des", "das", "gospel",
    "of", "according", "to", "st", "saint", "epistle", "the",
];

/// Ordinal words before a book name.
const ORDINAL_WORDS: [(&str, u8); 30] = [
    ("erste", 1), ("erster", 1), ("ersten", 1), ("erstes", 1), ("zweite", 2), ("zweiter", 2), ("zweiten", 2), ("zweites", 2),
    ("dritte", 3), ("dritter", 3), ("dritten", 3), ("drittes", 3), ("first", 1), ("second", 2), ("third", 3), ("1st", 1),
    ("2nd", 2), ("3rd", 3), ("pierwszy", 1), ("pierwsza", 1), ("pierwsze", 1), ("drugi", 2), ("druga", 2), ("drugie", 2),
    ("trzeci", 3), ("trzecia", 3), ("trzecie", 3), ("iii", 3), ("ii", 2), ("i", 1),
];

/// Folds a book name for lookup like `foldForLookup` in `normalize.ts` (plus ł → l).
pub fn fold(input: &str) -> String {
    let lower = input.to_lowercase().replace('ä', "ae").replace('ö', "oe").replace('ü', "ue").replace('ß', "ss").replace('ł', "l");
    lower
        .nfd()
        .filter(|c| !unicode_normalization::char::is_combining_mark(*c))
        .filter(|c| !matches!(c, '.' | '·' | '\'' | '’' | '`' | '-') && !c.is_whitespace())
        .collect()
}

/// Value of `key: '…'` or `key: 123` in one line of a TypeScript table.
fn ts_field<'a>(line: &'a str, key: &str) -> Option<&'a str> {
    let at = line.find(&format!("{key}: "))? + key.len() + 2;
    let rest = &line[at..];
    if let Some(quoted) = rest.strip_prefix('\'') {
        return quoted.find('\'').map(|end| &quoted[..end]);
    }
    let end = rest.find(|c: char| !c.is_ascii_digit()).unwrap_or(rest.len());
    (end > 0).then(|| &rest[..end])
}

pub static BOOKS: LazyLock<Vec<Book>> = LazyLock::new(|| {
    let books: Vec<Book> = include_str!("../../../src/core/bibleref/books.ts")
        .lines()
        .filter(|l| l.trim_start().starts_with("{ id:"))
        .filter_map(|l| {
            Some(Book {
                id: ts_field(l, "id")?.parse().ok()?,
                osis: ts_field(l, "osis")?.to_string(),
                chapters: ts_field(l, "chapterCount")?.parse().ok()?,
                name_de: ts_field(l, "nameDe")?.to_string(),
                name_en: ts_field(l, "nameEn")?.to_string(),
            })
        })
        .collect();
    assert_eq!(books.len(), 66, "books.ts must list 66 books");
    books
});

pub fn book(id: i64) -> Option<&'static Book> {
    BOOKS.get(usize::try_from(id - 1).ok()?)
}

/// A book name without ordinal: the book it names alone and per ordinal number.
#[derive(Debug, Default, Clone)]
struct Stem {
    plain: Option<i64>,
    ordinals: [Option<i64>; 6],
}

type AliasMap = HashMap<String, Stem>;

/// Alias table of a TypeScript file (`{ stem: 'Joh', plain: 43, ordinals: { 1: 62, 2: 63 } }`).
fn ts_aliases(source: &str, until: &str) -> AliasMap {
    let mut map = AliasMap::new();
    let body = source.split(until).next().unwrap_or(source);
    for line in body.lines().filter(|l| l.contains("{ stem: '")) {
        let Some(stem) = ts_field(line, "stem") else { continue };
        let entry = map.entry(fold(stem)).or_default();
        if let Some(p) = ts_field(line, "plain").and_then(|p| p.parse().ok()) {
            entry.plain = Some(p);
        }
        if let Some(at) = line.find("ordinals: {") {
            let inner = &line[at + 11..];
            let inner = &inner[..inner.find('}').unwrap_or(inner.len())];
            for pair in inner.split(',') {
                let mut it = pair.split(':').map(str::trim);
                if let (Some(Ok(o)), Some(Ok(b))) = (it.next().map(str::parse::<usize>), it.next().map(str::parse::<i64>)) {
                    if o < 6 {
                        entry.ordinals[o] = Some(b);
                    }
                }
            }
        }
    }
    map
}

fn add_name(map: &mut AliasMap, name: &str, book: i64) {
    let (ordinal, stem) = match name.split_once(' ') {
        Some((o, rest)) if o.len() == 1 && o.as_bytes()[0].is_ascii_digit() => (o.parse::<usize>().ok(), rest),
        _ => (None, name),
    };
    let entry = map.entry(fold(stem)).or_default();
    match ordinal {
        Some(o) => entry.ordinals[o] = Some(book),
        None => entry.plain = Some(book),
    }
}

fn polish_aliases() -> AliasMap {
    let mut map = AliasMap::new();
    for (i, (name, abbr)) in PL_NAMES.iter().zip(PL_ABBR).enumerate() {
        add_name(&mut map, name, i as i64 + 1);
        add_name(&mut map, abbr, i as i64 + 1);
    }
    for (name, book) in PL_EXTRA {
        add_name(&mut map, name, book);
    }
    for (name, books) in PL_EXTRA_ORDINAL {
        let e = map.entry(fold(name)).or_default();
        e.ordinals[1] = Some(books[0]);
        e.ordinals[2] = Some(books[1]);
    }
    map
}

/// Alias tables. The query parser ([`parse`]) consults them all (the caller's language first); the
/// running-text scanner of the reference auditor (`crate::audit`) picks the tables per document.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Table {
    De,
    En,
    Pl,
    /// Latin forms of 16th–17th-century works (`data/bibleref-latin.tsv`).
    La,
}

impl Table {
    pub const ALL: [Table; 4] = [Table::De, Table::En, Table::Pl, Table::La];

    fn of(lang: Lang) -> Table {
        match lang {
            Lang::De => Table::De,
            Lang::En => Table::En,
            Lang::Pl => Table::Pl,
        }
    }

    pub fn code(self) -> &'static str {
        match self {
            Table::De => "de",
            Table::En => "en",
            Table::Pl => "pl",
            Table::La => "la",
        }
    }
}

/// Latin table: book per form and ordinal, second readings of ambiguous forms, risky forms.
struct Latin {
    map: AliasMap,
    alternatives: HashMap<(String, u8), Vec<i64>>,
    risky: Vec<String>,
}

/// Forms spelt with initial I + vowel also match with J ("Ioan" = "Joan").
fn ij_variants(form: &str) -> Vec<String> {
    let mut out = vec![form.to_string()];
    let mut chars = form.chars();
    if let (Some('I'), Some(second)) = (chars.next(), chars.next()) {
        if "aeiou".contains(second) {
            out.push(format!("J{}", &form[1..]));
        }
    }
    out
}

static LATIN: LazyLock<Latin> = LazyLock::new(|| {
    let mut latin = Latin { map: AliasMap::new(), alternatives: HashMap::new(), risky: Vec::new() };
    for line in include_str!("../../data/bibleref-latin.tsv").lines() {
        if line.starts_with('#') || line.trim().is_empty() {
            continue;
        }
        let cols: Vec<&str> = line.split('\t').collect();
        let form = cols[0].trim();
        let plain = cols.get(1).and_then(|b| b.trim().parse::<i64>().ok());
        let ordinals = cols.get(2).copied().unwrap_or("").trim();
        let risky = cols.get(3).is_some_and(|f| f.contains("risky"));
        for variant in ij_variants(form) {
            let key = fold(&variant);
            let entry = latin.map.entry(key.clone()).or_default();
            if plain.is_some() {
                entry.plain = plain;
            }
            for pair in ordinals.split(',').filter(|p| !p.is_empty()) {
                let Some((o, books)) = pair.split_once('=') else { continue };
                let Ok(o) = o.trim().parse::<u8>() else { continue };
                let books: Vec<i64> = books.split('|').filter_map(|b| b.trim().parse().ok()).collect();
                if let (Some(&first), true) = (books.first(), (o as usize) < 6) {
                    entry.ordinals[o as usize] = Some(first);
                    if books.len() > 1 {
                        latin.alternatives.insert((key.clone(), o), books[1..].to_vec());
                    }
                }
            }
            if risky {
                latin.risky.push(key);
            }
        }
    }
    latin
});

/// The strings of a TypeScript `readonly string[]` constant (`RISKY_ALIASES_DE = ['am', …]`).
fn ts_strings(source: &str, name: &str) -> Vec<String> {
    let head = format!("{name}: readonly string[] = [");
    let Some(at) = source.find(&head) else { return Vec::new() };
    let body = &source[at + head.len()..];
    let body = &body[..body.find("];").unwrap_or(body.len())];
    body.split(',').map(|s| s.trim().trim_matches('\'')).filter(|s| !s.is_empty()).map(fold).collect()
}

static ALIASES: LazyLock<[(Table, AliasMap); 3]> = LazyLock::new(|| {
    [
        (Table::De, ts_aliases(include_str!("../../../src/core/bibleref/aliases.de.ts"), "RISKY_ALIASES_DE")),
        (Table::En, ts_aliases(include_str!("../../../src/core/bibleref/aliases.en.ts"), "RISKY_ALIASES_EN")),
        (Table::Pl, polish_aliases()),
    ]
});

/// Short forms that are also common words (`RISKY_ALIASES_*` of the TypeScript tables, the "risky"
/// rows of the Latin table).
static RISKY: LazyLock<HashMap<Table, Vec<String>>> = LazyLock::new(|| {
    HashMap::from([
        (Table::De, ts_strings(include_str!("../../../src/core/bibleref/aliases.de.ts"), "RISKY_ALIASES_DE")),
        (Table::En, ts_strings(include_str!("../../../src/core/bibleref/aliases.en.ts"), "RISKY_ALIASES_EN")),
        // Short forms that are also common words ("na 5 sposobów", "za 5 lat", "mi", "ne").
        (Table::Pl, ["na", "za", "so", "ab", "ha", "mi", "ne", "oz", "am"].map(String::from).to_vec()),
        (Table::La, LATIN.risky.clone()),
    ])
});

fn table_map(table: Table) -> &'static AliasMap {
    match table {
        Table::La => &LATIN.map,
        t => &ALIASES.iter().find(|(x, _)| *x == t).expect("three vernacular tables").1,
    }
}

/// OSIS codes ("1John", "Gen") for links and machine input.
static OSIS: LazyLock<HashMap<String, i64>> = LazyLock::new(|| BOOKS.iter().map(|b| (fold(&b.osis), b.id)).collect());

/// Book of a name in one table. The Latin table also answers 0 for deuterocanonical books
/// ("Sap.", "Eccli.", "2 Macc."), which lie outside the canon IDs.
pub fn lookup_table(table: Table, ordinal: Option<u8>, name: &str) -> Option<i64> {
    let stem = table_map(table).get(&fold(name))?;
    match ordinal {
        Some(o) => stem.ordinals.get(o as usize).copied().flatten(),
        None => stem.plain,
    }
}

/// Further readings of an ambiguous Latin form ("1 Reg." = 1 Kings, also 1 Samuel).
pub fn latin_alternatives(ordinal: Option<u8>, name: &str) -> Vec<i64> {
    ordinal.and_then(|o| LATIN.alternatives.get(&(fold(name), o)).cloned()).unwrap_or_default()
}

/// A short form that is also a common word ("Am", "Es", "Mal"): accepted in running text only
/// with chapter and verse.
pub fn is_risky(table: Table, name: &str) -> bool {
    let key = fold(name);
    RISKY.get(&table).is_some_and(|r| r.contains(&key))
}

/// Polish citation abbreviation of a book ("J", "1 Kor").
pub fn pl_abbr(book: i64) -> Option<&'static str> {
    PL_ABBR.get(usize::try_from(book - 1).ok()?).copied()
}

/// Polish short book name ("Jana", "1 Koryntian").
pub fn pl_name(book: i64) -> Option<&'static str> {
    PL_NAMES.get(usize::try_from(book - 1).ok()?).copied()
}

/// Resolves a book name with optional ordinal, preferring the aliases of `lang` (then German,
/// English, Polish, Latin).
fn lookup(ordinal: Option<u8>, name: &str, lang: Lang) -> Option<i64> {
    let key = fold(name);
    if key.is_empty() {
        return None;
    }
    let with_ordinal = format!("{}{key}", ordinal.map(|o| o.to_string()).unwrap_or_default());
    if let Some(&id) = OSIS.get(&with_ordinal) {
        return Some(id);
    }
    let first = Table::of(lang);
    let order = std::iter::once(first).chain(Table::ALL.into_iter().filter(|t| *t != first));
    for table in order {
        if let Some(found) = lookup_table(table, ordinal, name).filter(|b| *b > 0) {
            return Some(found);
        }
    }
    None
}

/// A passage: one verse, a verse range (possibly across chapters), a chapter or chapter range.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Passage {
    pub book: i64,
    pub chapter_from: i64,
    /// `None`: from the start of the chapter.
    pub verse_from: Option<i64>,
    pub chapter_to: i64,
    /// `None`: to the end of the chapter.
    pub verse_to: Option<i64>,
}

const LAST_VERSE: i64 = 999;

impl Passage {
    pub fn canon_from(&self) -> i64 {
        self.book * 1_000_000 + self.chapter_from * 1000 + self.verse_from.unwrap_or(0)
    }

    pub fn canon_to(&self) -> i64 {
        self.book * 1_000_000 + self.chapter_to * 1000 + self.verse_to.unwrap_or(LAST_VERSE)
    }

    /// Number of chapters the passage touches.
    pub fn chapter_count(&self) -> i64 {
        self.chapter_to - self.chapter_from + 1
    }

    fn whole_chapters(&self) -> bool {
        self.verse_from.is_none() && self.verse_to.is_none()
    }

    /// Readable reference in the conventions of `lang` ("Johannes 3,16–18", "John 3:16–18", "J 3,16–18").
    pub fn label(&self, lang: Lang) -> String {
        let book = book(self.book);
        let name = match (lang, book) {
            (Lang::De, Some(b)) => b.name_de.clone(),
            (Lang::En, Some(b)) => b.name_en.clone(),
            (Lang::Pl, _) => PL_ABBR.get((self.book - 1) as usize).map(|s| s.to_string()).unwrap_or_default(),
            (_, None) => format!("Book {}", self.book),
        };
        let sep = if lang == Lang::En { ':' } else { ',' };
        let single_chapter_book = book.is_some_and(|b| b.chapters == 1);
        let tail = if self.whole_chapters() {
            if self.chapter_from == self.chapter_to {
                if single_chapter_book { String::new() } else { self.chapter_from.to_string() }
            } else {
                format!("{}–{}", self.chapter_from, self.chapter_to)
            }
        } else {
            let vf = self.verse_from.unwrap_or(1);
            let start = if single_chapter_book { vf.to_string() } else { format!("{}{sep}{vf}", self.chapter_from) };
            match (self.chapter_to == self.chapter_from, self.verse_to) {
                (true, Some(vt)) if vt == vf => start,
                (true, Some(vt)) => format!("{start}–{vt}"),
                (true, None) => format!("{start}ff"),
                (false, Some(vt)) => format!("{start}–{}{sep}{vt}", self.chapter_to),
                (false, None) => format!("{start}–{}", self.chapter_to),
            }
        };
        if tail.is_empty() { name } else { format!("{name} {tail}") }
    }

    /// OSIS reference ("John.3.16-John.3.18") for `socinusstudio://ref/…` links.
    pub fn osis(&self) -> String {
        let osis = book(self.book).map(|b| b.osis.as_str()).unwrap_or("?");
        let start = match self.verse_from {
            Some(v) => format!("{osis}.{}.{v}", self.chapter_from),
            None => format!("{osis}.{}", self.chapter_from),
        };
        let end = match self.verse_to {
            Some(v) => format!("{osis}.{}.{v}", self.chapter_to),
            None => format!("{osis}.{}", self.chapter_to),
        };
        if start == end { start } else { format!("{start}-{end}") }
    }

    /// Deep link into Socinus Studio (FEATURES N45).
    pub fn link(&self) -> String {
        format!("socinusstudio://ref/{}", self.osis())
    }
}

/// The passage containing one canon ID (one verse).
pub fn from_canon(canon_id: i64) -> Passage {
    let (book, chapter, verse) = (canon_id / 1_000_000, (canon_id / 1000) % 1000, canon_id % 1000);
    Passage { book, chapter_from: chapter, verse_from: Some(verse), chapter_to: chapter, verse_to: Some(verse) }
}

/// The passage of a canon range as stored in data files (verse 0 and 999 stand for whole chapters).
pub fn from_canon_range(from: i64, to: i64) -> Passage {
    let a = from_canon(from);
    let b = from_canon(to);
    Passage {
        book: a.book,
        chapter_from: a.chapter_from,
        verse_from: a.verse_from.filter(|v| *v > 0),
        chapter_to: b.chapter_to,
        verse_to: b.verse_to.filter(|v| *v < LAST_VERSE),
    }
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum RefError {
    #[error("empty reference")]
    Empty,
    #[error("unknown book in \"{0}\"")]
    UnknownBook(String),
    #[error("cannot read \"{0}\" as chapter and verse")]
    Syntax(String),
    #[error("{book} has {max} chapters, not {chapter}")]
    Chapter { book: String, max: i64, chapter: i64 },
}

/// Splits `"1. Kor 13,4"` into ordinal, book name and the numeric rest.
fn split_book(text: &str) -> (Option<u8>, String, String) {
    let t = text.trim();
    let mut ordinal = None;
    let mut rest = t;
    // Digit ordinal ("1 Kor", "1. Kor", "1Kor").
    let bytes = t.as_bytes();
    if bytes.len() > 1 && (b'1'..=b'5').contains(&bytes[0]) {
        let after = t[1..].trim_start_matches('.').trim_start();
        if after.chars().next().is_some_and(char::is_alphabetic) {
            ordinal = Some(bytes[0] - b'0');
            rest = after;
        }
    }
    // Ordinal words and Roman numerals ("Erster Korinther", "II Cor", "Pierwszy list do Koryntian").
    if ordinal.is_none() {
        if let Some((first, after)) = t.split_once(|c: char| c.is_whitespace() || c == '.') {
            let key = first.to_lowercase();
            let roman_ok = !matches!(key.as_str(), "i" | "ii" | "iii") || first.chars().all(|c| c.is_ascii_uppercase());
            if let Some((_, n)) = ORDINAL_WORDS.iter().find(|(w, _)| *w == key) {
                if roman_ok && after.trim_start().chars().next().is_some_and(char::is_alphabetic) {
                    ordinal = Some(*n);
                    rest = after.trim_start();
                }
            }
        }
    }
    // The name ends before the first digit that starts the chapter.
    let cut = rest.char_indices().find(|(_, c)| c.is_ascii_digit()).map(|(i, _)| i).unwrap_or(rest.len());
    let name = rest[..cut].trim().trim_end_matches('.').trim().to_string();
    (ordinal, name, rest[cut..].trim().to_string())
}

/// Resolves the book part, dropping filler words ("Evangelium nach Johannes", "List do Rzymian").
fn resolve_book(ordinal: Option<u8>, name: &str, lang: Lang) -> Option<i64> {
    if let Some(id) = lookup(ordinal, name, lang) {
        return Some(id);
    }
    let words: Vec<&str> = name.split_whitespace().collect();
    let skip = words.iter().take_while(|w| FILLERS.contains(&fold(w).as_str())).count();
    if skip > 0 && skip < words.len() {
        return lookup(ordinal, &words[skip..].join(" "), lang);
    }
    None
}

/// Numbers and separators of the chapter/verse part.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Tok {
    Num(i64),
    Sep(char),
    Dash,
    Follow(bool),
}

fn tokens(text: &str) -> Option<Vec<Tok>> {
    let mut out = Vec::new();
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c.is_ascii_digit() {
            let start = i;
            while i < chars.len() && chars[i].is_ascii_digit() {
                i += 1;
            }
            let s: String = chars[start..i].iter().collect();
            if s.len() > 3 {
                return None;
            }
            out.push(Tok::Num(s.parse().ok()?));
            continue;
        }
        match c {
            ':' | ',' | '.' => out.push(Tok::Sep(c)),
            '-' | '–' | '—' | '‒' => out.push(Tok::Dash),
            'f' | 'F' => {
                let double = chars.get(i + 1).is_some_and(|n| *n == 'f' || *n == 'F');
                if double {
                    i += 1;
                }
                out.push(Tok::Follow(double));
            }
            c if c.is_whitespace() => {}
            // "v." / "vv." verse markers carry no information here.
            'v' | 'V' => {}
            _ => return None,
        }
        i += 1;
    }
    // A trailing dot after "f." or a number is punctuation, not a separator.
    while matches!(out.last(), Some(Tok::Sep('.'))) {
        out.pop();
    }
    Some(out)
}

/// Parses the chapter/verse part of one reference with a known book.
fn parse_numbers(book: i64, text: &str, raw: &str) -> Result<Vec<Passage>, RefError> {
    let out = parse_numbers_unchecked(book, text, raw)?;
    let chapters = self::book(book).map(|b| b.chapters).unwrap_or(150);
    for p in &out {
        for c in [p.chapter_from, p.chapter_to] {
            if c < 1 || c > chapters {
                let name = self::book(book).map(|b| b.name_en.clone()).unwrap_or_default();
                return Err(RefError::Chapter { book: name, max: chapters, chapter: c });
            }
        }
    }
    Ok(out)
}

/// Chapter/verse part of a reference to `book` ("3:16, 18; 4:2", "5-7", "3:16ff"): ':' between
/// chapter and verse, ',' between verses, ';' between chapters. Chapter numbers are not checked
/// against the book: the reference auditor (`crate::audit`) checks them per versification.
pub fn parse_chapter_verse(book: i64, text: &str) -> Result<Vec<Passage>, RefError> {
    let mut out = Vec::new();
    for part in text.split(';').map(str::trim).filter(|p| !p.is_empty()) {
        out.extend(parse_numbers_unchecked(book, part, text)?);
    }
    if out.is_empty() {
        return Err(RefError::Empty);
    }
    Ok(out)
}

fn parse_numbers_unchecked(book: i64, text: &str, raw: &str) -> Result<Vec<Passage>, RefError> {
    let syntax = || RefError::Syntax(raw.to_string());
    let chapters = self::book(book).map(|b| b.chapters).unwrap_or(150);
    let toks = tokens(text).ok_or_else(syntax)?;
    if toks.is_empty() {
        return if chapters == 1 {
            Ok(vec![Passage { book, chapter_from: 1, verse_from: None, chapter_to: 1, verse_to: None }])
        } else {
            Err(syntax())
        };
    }
    // Chapter/verse separator: ':' when present; else ',' (German/Polish); else '.' (OSIS "3.16").
    let has = |c: char| toks.contains(&Tok::Sep(c));
    let cv = if has(':') {
        ':'
    } else if has(',') {
        ','
    } else if has('.') {
        '.'
    } else {
        ' '
    };
    let list = match cv {
        ':' => ',',
        ',' => '.',
        _ => ';',
    };
    // Groups separated by the list separator; a group with a chapter/verse separator opens a chapter.
    let mut out = Vec::new();
    let mut chapter: Option<i64> = None;
    let one_chapter = chapters == 1;
    for group in toks.split(|t| *t == Tok::Sep(list)) {
        let p = parse_group(group, cv, chapter, one_chapter).ok_or_else(syntax)?;
        chapter = Some(p.chapter_to);
        out.push(Passage { book, ..p });
    }
    for p in &out {
        if p.chapter_from < 1 || p.canon_to() < p.canon_from() {
            return Err(syntax());
        }
    }
    Ok(out)
}

/// One group: `C`, `C-C`, `CsV`, `CsV-V`, `CsV-CsV`, `CsVf`, or (after a chapter) `V`, `V-V`.
fn parse_group(group: &[Tok], cv: char, chapter: Option<i64>, one_chapter: bool) -> Option<Passage> {
    let mut it = group.iter().copied().peekable();
    let first = match it.next()? {
        Tok::Num(n) => n,
        _ => return None,
    };
    let mut p = Passage { book: 0, chapter_from: first, verse_from: None, chapter_to: first, verse_to: None };
    let explicit_verse = it.peek() == Some(&Tok::Sep(cv));
    if explicit_verse {
        it.next();
        let Tok::Num(v) = it.next()? else { return None };
        p.verse_from = Some(v);
        p.verse_to = Some(v);
    } else if let Some(c) = chapter {
        // A bare number after a verse list belongs to the same chapter ("3,16.18" → 3,18).
        p = Passage { book: 0, chapter_from: c, verse_from: Some(first), chapter_to: c, verse_to: Some(first) };
    } else if one_chapter {
        p = Passage { book: 0, chapter_from: 1, verse_from: Some(first), chapter_to: 1, verse_to: Some(first) };
    }
    match it.next() {
        None => {}
        Some(Tok::Follow(double)) => {
            if p.verse_from.is_none() {
                return None;
            }
            p.verse_to = if double { None } else { p.verse_from.map(|v| v + 1) };
        }
        Some(Tok::Dash) => {
            let Tok::Num(a) = it.next()? else { return None };
            if it.peek() == Some(&Tok::Sep(cv)) {
                it.next();
                let Tok::Num(b) = it.next()? else { return None };
                p.chapter_to = a;
                p.verse_to = Some(b);
                if p.verse_from.is_none() {
                    p.verse_from = Some(1);
                }
            } else if p.verse_from.is_some() {
                p.verse_to = Some(a);
            } else {
                p.chapter_to = a;
            }
        }
        Some(_) => return None,
    }
    it.next().is_none().then_some(p)
}

/// Parses one or more references separated by ";" (a part without a book keeps the previous book).
pub fn parse(input: &str, lang: Lang) -> Result<Vec<Passage>, RefError> {
    let mut out = Vec::new();
    let mut last_book: Option<i64> = None;
    for part in input.split([';', '\n']).map(str::trim).filter(|p| !p.is_empty()) {
        let (ordinal, name, numbers) = split_book(part);
        let book = if name.is_empty() && ordinal.is_none() {
            last_book.ok_or_else(|| RefError::UnknownBook(part.to_string()))?
        } else {
            resolve_book(ordinal, &name, lang).ok_or_else(|| RefError::UnknownBook(part.to_string()))?
        };
        out.extend(parse_numbers(book, &numbers, part)?);
        last_book = Some(book);
    }
    if out.is_empty() {
        return Err(RefError::Empty);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn one(input: &str, lang: Lang) -> (i64, i64) {
        let p = parse(input, lang).unwrap_or_else(|e| panic!("{input}: {e}"));
        assert_eq!(p.len(), 1, "{input}: {p:?}");
        (p[0].canon_from(), p[0].canon_to())
    }

    #[test]
    fn book_table_comes_from_typescript() {
        assert_eq!(BOOKS.len(), 66);
        assert_eq!(book(43).unwrap().osis, "John");
        assert_eq!(book(19).unwrap().chapters, 150);
        assert_eq!(book(62).unwrap().name_en, "1 John");
    }

    #[test]
    fn german_references() {
        assert_eq!(one("Joh 3,16", Lang::De), (43_003_016, 43_003_016));
        assert_eq!(one("Johannes 3,16-18", Lang::De), (43_003_016, 43_003_018));
        assert_eq!(one("1. Kor 13", Lang::De), (46_013_000, 46_013_999));
        assert_eq!(one("1Kor 13,4–7", Lang::De), (46_013_004, 46_013_007));
        assert_eq!(one("1. Mose 1,1", Lang::De), (1_001_001, 1_001_001));
        assert_eq!(one("Röm 3,21-4,8", Lang::De), (45_003_021, 45_004_008));
        assert_eq!(one("Ps 23", Lang::De), (19_023_000, 19_023_999));
        assert_eq!(one("Joh 1-3", Lang::De), (43_001_000, 43_003_999));
        assert_eq!(one("Joh 3,16f", Lang::De), (43_003_016, 43_003_017));
        assert_eq!(one("Evangelium nach Johannes 1,1", Lang::De), (43_001_001, 43_001_001));
        let list = parse("Joh 3,16.18", Lang::De).unwrap();
        assert_eq!(list.iter().map(|p| p.canon_from()).collect::<Vec<_>>(), vec![43_003_016, 43_003_018]);
    }

    #[test]
    fn english_references() {
        assert_eq!(one("John 3:16", Lang::En), (43_003_016, 43_003_016));
        assert_eq!(one("1 John 4:8", Lang::En), (62_004_008, 62_004_008));
        assert_eq!(one("I Cor 13:4-7", Lang::En), (46_013_004, 46_013_007));
        assert_eq!(one("First Corinthians 15", Lang::En), (46_015_000, 46_015_999));
        assert_eq!(one("Song of Solomon 2:1", Lang::En), (22_002_001, 22_002_001));
        assert_eq!(one("Jude 5", Lang::En), (65_001_005, 65_001_005));
        assert_eq!(one("Philemon", Lang::En), (57_001_000, 57_001_999));
        assert_eq!(one("John.3.16", Lang::En), (43_003_016, 43_003_016));
        assert_eq!(one("Isa 53", Lang::En), (23_053_000, 23_053_999));
        let list = parse("John 3:16, 18; 4:2", Lang::En).unwrap();
        assert_eq!(list.iter().map(|p| p.canon_from()).collect::<Vec<_>>(), vec![43_003_016, 43_003_018, 43_004_002]);
    }

    #[test]
    fn polish_references() {
        assert_eq!(one("J 3,16", Lang::Pl), (43_003_016, 43_003_016));
        assert_eq!(one("1 J 4,8", Lang::Pl), (62_004_008, 62_004_008));
        assert_eq!(one("Rz 3,21-26", Lang::Pl), (45_003_021, 45_003_026));
        assert_eq!(one("Łk 2", Lang::Pl), (42_002_000, 42_002_999));
        assert_eq!(one("Ewangelia według Jana 1,14", Lang::Pl), (43_001_014, 43_001_014));
        assert_eq!(one("Pierwszy list do Koryntian 13,4", Lang::Pl), (46_013_004, 46_013_004));
        assert_eq!(one("Rdz 1,1", Lang::Pl), (1_001_001, 1_001_001));
        assert_eq!(one("Dz 2,38", Lang::Pl), (44_002_038, 44_002_038));
        // Without a language hint the other tables still answer.
        assert_eq!(one("Hebrajczyków 1,8", Lang::En), (58_001_008, 58_001_008));
    }

    #[test]
    fn rejects_nonsense() {
        assert!(matches!(parse("Foo 3,16", Lang::De), Err(RefError::UnknownBook(_))));
        assert!(matches!(parse("Joh 30,1", Lang::De), Err(RefError::Chapter { .. })));
        assert!(matches!(parse("Joh", Lang::De), Err(RefError::Syntax(_))));
        assert!(matches!(parse("Joh 3,x", Lang::De), Err(RefError::Syntax(_))));
        assert!(matches!(parse("", Lang::De), Err(RefError::Empty)));
        assert!(matches!(parse("Joh 3,18-16", Lang::De), Err(RefError::Syntax(_))));
    }

    #[test]
    fn labels_and_links() {
        let p = parse("Joh 3,16-18", Lang::De).unwrap()[0];
        assert_eq!(p.label(Lang::De), "Johannes 3,16–18");
        assert_eq!(p.label(Lang::En), "John 3:16–18");
        assert_eq!(p.label(Lang::Pl), "J 3,16–18");
        assert_eq!(p.link(), "socinusstudio://ref/John.3.16-John.3.18");
        assert_eq!(parse("Ps 23", Lang::De).unwrap()[0].label(Lang::En), "Psalm 23");
        assert_eq!(from_canon_range(43_001_000, 43_001_999).label(Lang::En), "John 1");
        assert_eq!(from_canon(65_001_005).label(Lang::En), "Jude 5");
    }
}
