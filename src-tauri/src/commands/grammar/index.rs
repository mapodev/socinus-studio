//! In-memory index of the tagged original-language words (`src_word`, STEPBible TAGNT/TAHOT, CC BY)
//! for the grammar search: one compact row per word (Strong number, morphology id, text basis),
//! the decoded morphology of every distinct code once, and the folded lemmas of the lexicon.
//! Loaded per testament on first use (NT ≈ 142,000 words, OT ≈ 305,000) and kept for the process.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use crate::commands::search::{index_fold, Fold};
use crate::commands::textcrit::witness::Witness;
use crate::commands::wordstudy::morph;
use crate::content::{ContentStore, Db, OpenDataCache, Result};

/// Morphology dimensions a slot can constrain (same keys as `src/panels/lexicon/morphLabels.ts`).
pub const DIMS: [&str; 11] = ["pos", "stem", "form", "tense", "voice", "mood", "case", "number", "gender", "person", "state"];

/// Decoded main part of one morphology code, one value per dimension of [`DIMS`].
pub type Feats = [Option<&'static str>; 11];

pub fn dim_index(dim: &str) -> Option<usize> {
    DIMS.iter().position(|d| *d == dim)
}

/// Decodes a code with the shared parser (`wordstudy::morph`): main part of the first word.
pub fn feats_of(code: &str, testament: &str) -> Feats {
    let m = morph::parse(code, testament).main();
    let person = m.person.and_then(|p| ["1", "2", "3"].get(usize::from(p).wrapping_sub(1)).copied());
    [Some(m.pos), m.stem, m.form, m.tense, m.voice, m.mood, m.case, m.number, m.gender, person, m.state]
}

/// No morphology code (`morph` of a word).
pub const NO_MORPH: u16 = u16::MAX;
/// Word belongs to the NA text (NT) / to the TR text (NT, incl. TR stand-ins); OT words carry both.
pub const IN_NA: u8 = 1;
pub const IN_TR: u8 = 2;

#[derive(Debug, Clone, Copy)]
pub struct GWord {
    /// Strong number, 0 = none.
    pub strong: u32,
    pub morph: u16,
    pub flags: u8,
    surf_start: u32,
    surf_len: u16,
}

pub struct Index {
    pub testament: &'static str,
    pub words: Vec<GWord>,
    /// Verses ascending by canon ID: (canon ID, first word, end word).
    pub verses: Vec<(u32, u32, u32)>,
    /// Morphology id → decoded features.
    pub morphs: Vec<Feats>,
    /// Folded lemma → Strong numbers.
    pub lemmas: HashMap<String, Vec<u32>>,
    /// Strong numbers that occur in the text (an unknown one is reported instead of "0 hits").
    pub strongs: HashSet<u32>,
    surfaces: String,
}

/// Raw row for building an index: canon ID, surface, Strong, morphology code, witness code.
pub type RawWord<'a> = (u32, &'a str, Option<i64>, Option<&'a str>, Option<&'a str>);

/// Folded form of a lemma for lookups (accents, breathings and points removed, final sigma folded).
pub fn fold_lemma(s: &str) -> String {
    index_fold(s.trim(), Fold::Module)
}

impl Index {
    pub fn build<'a>(testament: &'static str, rows: impl IntoIterator<Item = RawWord<'a>>, lemmas: impl IntoIterator<Item = (u32, String)>) -> Index {
        let mut codes: HashMap<String, u16> = HashMap::new();
        let mut morphs: Vec<Feats> = Vec::new();
        let mut words = Vec::with_capacity(if testament == "NT" { 145_000 } else { 310_000 });
        let mut verses: Vec<(u32, u32, u32)> = Vec::new();
        let mut surfaces = String::with_capacity(if testament == "NT" { 1_600_000 } else { 4_000_000 });
        for (canon, surface, strong, code, witness) in rows {
            let morph = match code.map(str::trim).filter(|c| !c.is_empty()) {
                Some(c) => match codes.get(c) {
                    Some(id) => *id,
                    None if morphs.len() < usize::from(NO_MORPH) => {
                        let id = morphs.len() as u16;
                        morphs.push(feats_of(c, testament));
                        codes.insert(c.to_string(), id);
                        id
                    }
                    None => NO_MORPH,
                },
                None => NO_MORPH,
            };
            let flags = if testament == "NT" {
                let w = Witness::parse(witness.unwrap_or(""));
                (if w.in_na() { IN_NA } else { 0 }) | (if w.in_tr() || w.tr_stand_in() { IN_TR } else { 0 })
            } else {
                IN_NA | IN_TR
            };
            // Hebrew surfaces separate prefixes and suffixes with `/`; the reader shows the word whole.
            let shown: String = surface.chars().filter(|c| *c != '/' && *c != '\\').collect();
            let surf_start = surfaces.len() as u32;
            surfaces.push_str(&shown);
            let idx = words.len() as u32;
            words.push(GWord {
                strong: strong.and_then(|s| u32::try_from(s).ok()).unwrap_or(0),
                morph,
                flags,
                surf_start,
                surf_len: shown.len().min(usize::from(u16::MAX)) as u16,
            });
            match verses.last_mut() {
                Some(v) if v.0 == canon => v.2 = idx + 1,
                _ => verses.push((canon, idx, idx + 1)),
            }
        }
        let mut lemma_map: HashMap<String, Vec<u32>> = HashMap::new();
        for (n, lemma) in lemmas {
            let f = fold_lemma(&lemma);
            if !f.is_empty() {
                lemma_map.entry(f).or_default().push(n);
            }
        }
        let strongs = words.iter().map(|w| w.strong).filter(|n| *n != 0).collect();
        Index { testament, words, verses, morphs, lemmas: lemma_map, strongs, surfaces }
    }

    pub fn surface(&self, w: &GWord) -> &str {
        let s = w.surf_start as usize;
        &self.surfaces[s..s + usize::from(w.surf_len)]
    }

    pub fn feats(&self, w: &GWord) -> Option<&Feats> {
        self.morphs.get(usize::from(w.morph))
    }

    fn load(store: &ContentStore, testament: &'static str) -> Result<Index> {
        store.with(Db::Bible, |c| {
            let mut stmt = c.prepare(
                // `id` breaks ties, so `chapter.rs` pairs positions with ids in the same order.
                "SELECT canon_id, surface, strong, morph, text_witness FROM src_word WHERE testament = ?1 ORDER BY canon_id, ordinal, id",
            )?;
            let mut raw: Vec<(u32, String, Option<i64>, Option<String>, Option<String>)> = Vec::new();
            let mut rows = stmt.query([testament])?;
            while let Some(r) = rows.next()? {
                let canon: i64 = r.get(0)?;
                raw.push((u32::try_from(canon).unwrap_or(0), r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?));
            }
            let mut stmt = c.prepare("SELECT number, lemma FROM strong WHERE testament = ?1 AND lemma IS NOT NULL")?;
            let lemmas = stmt
                .query_map([testament], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            Ok(Index::build(
                testament,
                raw.iter().map(|(c, s, n, m, w)| (*c, s.as_str(), *n, m.as_deref(), w.as_deref())),
                lemmas.into_iter().filter_map(|(n, l)| u32::try_from(n).ok().map(|n| (n, l))),
            ))
        })
    }
}

static NT: OpenDataCache<Index> = OpenDataCache::new();
static OT: OpenDataCache<Index> = OpenDataCache::new();

/// The index of one testament (`"NT"` or `"OT"`), loaded on first use and again once the open data
/// package of a first start is attached (before that `src_word` has no rows).
pub fn get(store: &ContentStore, testament: &str) -> Result<Arc<Index>> {
    let (cache, t) = if testament == "OT" { (&OT, "OT") } else { (&NT, "NT") };
    cache.get_or_load(store, || Index::load(store, t))
}

#[cfg(test)]
pub mod testing {
    use super::*;

    /// `verses`: (canon ID, words as `surface/strong/morph[/witness]` separated by spaces).
    pub fn index(testament: &'static str, verses: &[(u32, &str)], lemmas: &[(u32, &str)]) -> Index {
        let rows: Vec<(u32, String, Option<i64>, Option<String>, Option<String>)> = verses
            .iter()
            .flat_map(|(c, spec)| {
                spec.split_whitespace().map(move |part| {
                    let f: Vec<&str> = part.split('/').collect();
                    (*c, f[0].to_string(), f.get(1).and_then(|s| s.parse().ok()), f.get(2).map(|s| s.to_string()), Some(f.get(3).copied().unwrap_or("NKO").to_string()))
                })
            })
            .collect();
        Index::build(
            testament,
            rows.iter().map(|(c, s, n, m, w)| (*c, s.as_str(), *n, m.as_deref(), w.as_deref())),
            lemmas.iter().map(|(n, l)| (*n, l.to_string())),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_dimensions_once_per_code() {
        let i = testing::index("NT", &[(43001001, "Ἐν/1722/PREP ἀρχῇ/746/N-DSF ἦν/1510/V-IAI-3S"), (43001002, "ἀρχῇ/746/N-DSF")], &[(746, "ἀρχή")]);
        assert_eq!(i.words.len(), 4);
        assert_eq!(i.morphs.len(), 3);
        assert_eq!(i.verses, vec![(43001001, 0, 3), (43001002, 3, 4)]);
        let f = i.feats(&i.words[2]).unwrap();
        assert_eq!((f[0], f[3], f[4], f[5], f[9], f[7]), (Some("verb"), Some("imperfect"), Some("active"), Some("indicative"), Some("3"), Some("singular")));
        assert_eq!(i.feats(&i.words[1]).unwrap()[6], Some("dative"));
        assert_eq!(i.surface(&i.words[1]), "ἀρχῇ");
        assert_eq!(i.lemmas.get(&fold_lemma("αρχη")), Some(&vec![746]));
    }

    #[test]
    fn hebrew_surface_and_stem() {
        // Hebrew surfaces and codes contain '/', so this one is built by hand.
        let i =Index::build("OT", vec![(1001001u32, "בְּ/רֵאשִׁ֖ית", Some(7225i64), Some("HR/Ncfsa"), Some("L")), (1001001, "בָּרָ֣א", Some(1254), Some("HVqp3ms"), None)], Vec::new());
        assert_eq!(i.surface(&i.words[0]), "בְּרֵאשִׁ֖ית");
        let f = i.feats(&i.words[1]).unwrap();
        assert_eq!((f[0], f[1], f[2], f[9], f[8], f[7]), (Some("verb"), Some("qal"), Some("perfect"), Some("3"), Some("masculine"), Some("singular")));
        assert_eq!(i.words[0].flags, IN_NA | IN_TR);
    }

    #[test]
    fn witness_flags() {
        let i = testing::index("NT", &[(54003016, "ὅς/3739/R-NSM/N(K)O θεὸς/2316/N-NSM-T/K(N)")], &[]);
        assert_eq!(i.words[0].flags & IN_NA, IN_NA);
        assert_eq!(i.words[1].flags & IN_NA, 0);
        assert_eq!(i.words[1].flags & IN_TR, IN_TR);
    }
}
