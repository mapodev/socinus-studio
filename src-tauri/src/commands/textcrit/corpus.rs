//! The Greek New Testament of `src_word` in memory: every TAGNT word (NA and TR) with its decoded
//! morphology and witness, grouped by verse. Loaded once (≈ 142,000 rows, well under a second) and
//! shared by the witness view and the construction finder.

use std::collections::HashMap;
use std::sync::Arc;

use super::witness::Witness;
use crate::commands::wordstudy::morph;
use crate::content::{ContentStore, Db, OpenDataCache, Result};

/// Decoded morphology of one word (Robinson/TAGNT code, main part).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Morph {
    pub pos: &'static str,
    pub case: Option<char>,
    pub number: Option<char>,
    pub gender: Option<char>,
    pub person: Option<u8>,
    pub tense: Option<&'static str>,
    pub mood: Option<&'static str>,
    /// `-T` title (θεός, κύριος, Χριστός …).
    pub title: bool,
    /// `-P`/`-L`/indeclinable proper name.
    pub proper: bool,
}

impl Morph {
    pub fn decode(code: &str) -> Morph {
        let p = morph::parse(code, "NT");
        let m = p.main();
        let first = |s: Option<&str>| s.and_then(|v| v.chars().next()).map(|c| c.to_ascii_uppercase());
        Morph {
            pos: m.pos,
            case: first(m.case),
            number: first(m.number),
            gender: first(m.gender),
            person: m.person,
            tense: m.tense,
            mood: m.mood,
            title: m.extras.contains(&"title"),
            proper: m.extras.iter().any(|e| matches!(*e, "person-name" | "location" | "proper-name")),
        }
    }

    pub fn is(&self, pos: &str) -> bool {
        self.pos == pos
    }

    /// Same case, number and gender (all known).
    pub fn agrees(&self, o: &Morph) -> bool {
        self.case.is_some() && self.case == o.case && self.number == o.number && self.gender == o.gender
    }
}

#[derive(Debug, Clone)]
pub struct Word {
    pub id: i64,
    pub canon: i64,
    pub ordinal: i64,
    pub surface: String,
    pub strong: Option<i64>,
    pub morph_code: Option<String>,
    pub m: Morph,
    pub code: String,
    pub w: Witness,
}

impl Word {
    /// Ends a sentence or clause by its punctuation (`.`, `·`, `;`, `¶`).
    pub fn ends_clause(&self) -> bool {
        self.surface.trim_end().ends_with(['.', '\u{00B7}', '\u{0387}', ';', '\u{037E}', '¶'])
    }

    pub fn has_strong(&self, n: i64) -> bool {
        self.strong == Some(n)
    }
}

pub struct Corpus {
    pub words: Vec<Word>,
    /// Verse ranges into `words`, ascending by canon ID.
    pub verses: Vec<(i64, std::ops::Range<usize>)>,
}

impl Corpus {
    pub fn load(store: &ContentStore) -> Result<Corpus> {
        store.with(Db::Bible, |c| {
            let mut stmt = c.prepare(
                "SELECT id, canon_id, ordinal, surface, strong, morph, text_witness FROM src_word
                  WHERE testament = 'NT' ORDER BY canon_id, ordinal",
            )?;
            let mut cache: HashMap<String, Morph> = HashMap::new();
            let mut words = Vec::with_capacity(150_000);
            let mut rows = stmt.query([])?;
            while let Some(r) = rows.next()? {
                let morph_code: Option<String> = r.get(5)?;
                let m = match &morph_code {
                    Some(code) => *cache.entry(code.clone()).or_insert_with(|| Morph::decode(code)),
                    None => Morph::default(),
                };
                let code: String = r.get::<_, Option<String>>(6)?.unwrap_or_default();
                words.push(Word {
                    id: r.get(0)?,
                    canon: r.get(1)?,
                    ordinal: r.get(2)?,
                    surface: r.get(3)?,
                    strong: r.get(4)?,
                    morph_code,
                    m,
                    w: Witness::parse(&code),
                    code,
                });
            }
            Ok(Corpus::from_words(words))
        })
    }

    pub fn from_words(words: Vec<Word>) -> Corpus {
        let mut verses = Vec::new();
        let mut start = 0;
        for i in 1..=words.len() {
            if i == words.len() || words[i].canon != words[start].canon {
                if i > start {
                    verses.push((words[start].canon, start..i));
                }
                start = i;
            }
        }
        Corpus { words, verses }
    }

    pub fn verse(&self, canon: i64) -> &[Word] {
        match self.verses.binary_search_by_key(&canon, |(c, _)| *c) {
            Ok(i) => &self.words[self.verses[i].1.clone()],
            Err(_) => &[],
        }
    }

    /// Verses with canon IDs in `from..=to`.
    pub fn verses_in(&self, from: i64, to: i64) -> impl Iterator<Item = (i64, &[Word])> {
        let lo = self.verses.partition_point(|(c, _)| *c < from);
        self.verses[lo..].iter().take_while(move |(c, _)| *c <= to).map(|(c, r)| (*c, &self.words[r.clone()]))
    }
}

static CORPUS: OpenDataCache<Corpus> = OpenDataCache::new();

/// The shared corpus, loaded on first use and again once the open data package of a first start is
/// attached (before that `src_word` has no rows).
pub fn get(store: &ContentStore) -> Result<Arc<Corpus>> {
    CORPUS.get_or_load(store, || Corpus::load(store))
}

#[cfg(test)]
pub mod testing {
    //! Hand-built words for engine tests.
    use super::*;

    /// `spec`: `surface/strong/morph/witness`, words separated by spaces.
    pub fn verse(canon: i64, spec: &str) -> Vec<Word> {
        spec.split_whitespace()
            .enumerate()
            .map(|(i, part)| {
                let f: Vec<&str> = part.split('/').collect();
                let code = f.get(3).copied().unwrap_or("NKO").to_string();
                let morph_code = f.get(2).map(|s| s.to_string());
                Word {
                    id: canon * 100 + i as i64,
                    canon,
                    ordinal: i as i64 + 1,
                    surface: f[0].to_string(),
                    strong: f.get(1).and_then(|s| s.parse().ok()),
                    m: morph_code.as_deref().map(Morph::decode).unwrap_or_default(),
                    morph_code,
                    w: Witness::parse(&code),
                    code,
                }
            })
            .collect()
    }

    pub fn corpus(verses: &[(i64, &str)]) -> Corpus {
        Corpus::from_words(verses.iter().flat_map(|(c, s)| verse(*c, s)).collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_titles_and_names() {
        let m = Morph::decode("N-GSM-T");
        assert_eq!((m.pos, m.case, m.number, m.gender, m.title, m.proper), ("noun", Some('G'), Some('S'), Some('M'), true, false));
        let m = Morph::decode("N-GSM-P");
        assert!(m.proper && !m.title);
        let m = Morph::decode("V-PAI-1S");
        assert_eq!((m.pos, m.person, m.number, m.mood), ("verb", Some(1), Some('S'), Some("indicative")));
        let m = Morph::decode("T-NSM");
        assert!(m.agrees(&Morph::decode("N-NSM")) && !m.agrees(&Morph::decode("N-GSM")));
    }

    #[test]
    fn verse_lookup() {
        let c = testing::corpus(&[(43001001, "Ἐν/1722/PREP ἀρχῇ/746/N-DSF"), (43001002, "οὗτος/3778/D-NSM")]);
        assert_eq!(c.verse(43001001).len(), 2);
        assert_eq!(c.verse(43001003).len(), 0);
        assert_eq!(c.verses_in(43001000, 43001999).count(), 2);
    }
}
