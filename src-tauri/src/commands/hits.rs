//! Hit analysis of a search result (V040-ACCORDANCE #6): every verse of a Bible, Strong or grammar
//! search as references, the words per chapter of the searched text (for "per 1,000 words"), and
//! the matched word forms with counts (Strong: the edition's renderings and the original-language
//! forms; grammar: the matched surface forms).
//!
//! Only references, numbers and single word forms leave this module, never verse text, so the
//! protection model is unchanged; every list is bounded ([`MAX_REFS`], [`MAX_FORMS`]).

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Instant;

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use tauri::State;
use unicode_normalization::UnicodeNormalization;

use crate::commands::bible::{locate_version, version_id};
use crate::commands::grammar::{engine, index};
use crate::commands::search::{bible_refs, chapter_words, strong_refs, RefList, Scope, SearchQuery, VerseRef};
use crate::commands::xref_anchor::{decode_tokens, MIN_CONFIDENCE};
use crate::content::{ContentError, ContentStore, Result};
use crate::AppState;

/// Most verses of one analysis (the whole Bible with deuterocanon has fewer).
pub const MAX_REFS: usize = 50_000;
/// Most word forms per table.
pub const MAX_FORMS: usize = 300;

/// What to analyse: the same inputs as the search commands.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum HitSource {
    Bible {
        version: String,
        query: SearchQuery,
        #[serde(default)]
        scope: Scope,
    },
    Strong {
        version: String,
        testament: String,
        number: i64,
        #[serde(default)]
        scope: Scope,
    },
    Grammar {
        query: engine::GrammarQuery,
    },
}

/// One word form with its number of occurrences and the hit verses it occurs in.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FormCount {
    pub form: String,
    pub count: u32,
    /// Indices into [`HitAnalysis::refs`], ascending.
    pub verses: Vec<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HitAnalysis {
    /// `[canon ID, book, chapter]` of every hit verse in search order.
    pub refs: Vec<VerseRef>,
    pub truncated: bool,
    /// `[book, chapter, words]` of the searched text (all chapters).
    pub words: Vec<(i64, i64, u32)>,
    /// Strong: renderings in the edition; grammar: matched forms; text search: empty.
    pub forms: Vec<FormCount>,
    /// Strong: original-language forms in the hit verses; otherwise empty.
    pub originals: Vec<FormCount>,
    pub ms: u64,
}

/// Greek grave accent as acute (θεὸς = θεός), NFC; trailing punctuation removed.
pub fn norm_form(s: &str) -> String {
    let t = s.trim_matches(|c: char| !c.is_alphanumeric() && !unicode_normalization::char::is_combining_mark(c));
    t.nfd().map(|c| if c == '\u{300}' { '\u{301}' } else { c }).nfc().collect()
}

/// Groups `(verse index, form)` occurrences: most frequent first, ties by form; at most [`MAX_FORMS`].
pub fn group_forms(occ: impl IntoIterator<Item = (u32, String)>) -> Vec<FormCount> {
    let mut map: HashMap<String, (u32, Vec<u32>)> = HashMap::new();
    for (v, f) in occ {
        if f.is_empty() {
            continue;
        }
        let e = map.entry(f).or_default();
        e.0 += 1;
        if e.1.last() != Some(&v) {
            e.1.push(v);
        }
    }
    let mut out: Vec<FormCount> = map
        .into_iter()
        .map(|(form, (count, mut verses))| {
            verses.sort_unstable();
            verses.dedup();
            FormCount { form, count, verses }
        })
        .collect();
    out.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.form.cmp(&b.form)));
    out.truncate(MAX_FORMS);
    out
}

/// Words per chapter of an edition, cached for the process (counting one edition reads every verse).
fn cached_words(store: &ContentStore, version: &str) -> Result<Arc<Vec<(i64, i64, u32)>>> {
    static CACHE: OnceLock<Mutex<HashMap<String, Arc<Vec<(i64, i64, u32)>>>>> = OnceLock::new();
    let cache = CACHE.get_or_init(Default::default);
    if let Some(w) = cache.lock().map_err(|_| ContentError::Other("cache".into()))?.get(version) {
        return Ok(w.clone());
    }
    let w = Arc::new(chapter_words(store, version)?);
    cache.lock().map_err(|_| ContentError::Other("cache".into()))?.insert(version.to_string(), w.clone());
    Ok(w)
}

fn has_table(c: &Connection, name: &str) -> bool {
    c.query_row("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1", [name], |_| Ok(())).is_ok()
}

/// Hit verses per `IN (…)` query (well below SQLite's bound-parameter limit).
const VERSE_CHUNK: usize = 500;

/// Renderings of Strong number `number` in the hit verses of `version`, plus the original-language
/// forms (`src_word`) in those verses.
fn strong_forms(store: &ContentStore, version: &str, testament: &str, number: i64, refs: &[VerseRef]) -> Result<(Vec<FormCount>, Vec<FormCount>)> {
    let testament = if testament == "OT" { "OT" } else { "NT" };
    let at: HashMap<i64, u32> = refs.iter().enumerate().map(|(i, r)| (r.0, i as u32)).collect();
    let module = crate::modules::is_module_code(version);
    store.with(locate_version(version), |c| {
        let vid = version_id(c, version)?;
        // Original-language words with the number (bundled editions only; modules have none).
        let mut src_ids: HashSet<i64> = HashSet::new();
        let mut originals: Vec<(u32, String)> = Vec::new();
        if !module {
            let mut stmt = c.prepare("SELECT id, canon_id, surface FROM src_word WHERE testament = ?1 AND strong = ?2")?;
            let mut rows = stmt.query(params![testament, number])?;
            while let Some(r) = rows.next()? {
                src_ids.insert(r.get(0)?);
                if let Some(&i) = at.get(&r.get::<_, i64>(1)?) {
                    originals.push((i, norm_form(&r.get::<_, String>(2)?)));
                }
            }
        }
        // The edition's own tags: (canon ID, token index).
        let mut tagged: HashSet<(i64, i64)> = HashSet::new();
        let own = if version == "KJV" {
            Some("SELECT canon_id, token_index FROM kjv_token_strong WHERE testament = ?1 AND strong = ?2 AND ?3 = ?3")
        } else if has_table(c, "token_strong") {
            Some("SELECT canon_id, token_index FROM token_strong WHERE testament = ?1 AND strong = ?2 AND version_id = ?3")
        } else {
            None
        };
        if let Some(sql) = own {
            let mut stmt = c.prepare(sql)?;
            let mut rows = stmt.query(params![testament, number, vid])?;
            while let Some(r) = rows.next()? {
                tagged.insert((r.get(0)?, r.get(1)?));
            }
        }
        // Only the hit verses, through the (version_id, canon_id) index: a rare number no longer
        // reads the text and tokens of the whole edition.
        let mut renderings: Vec<(u32, String)> = Vec::new();
        let mut hits: Vec<i64> = at.keys().copied().collect();
        hits.sort_unstable();
        for chunk in hits.chunks(VERSE_CHUNK) {
            let marks = vec!["?"; chunk.len()].join(",");
            let mut stmt = c.prepare_cached(&format!("SELECT canon_id, text, tokens_json FROM verse WHERE version_id = ? AND canon_id IN ({marks})"))?;
            let mut rows = stmt.query(rusqlite::params_from_iter(std::iter::once(vid).chain(chunk.iter().copied())))?;
            while let Some(r) = rows.next()? {
                let canon: i64 = r.get(0)?;
                let Some(&i) = at.get(&canon) else { continue };
                let text: String = r.get(1)?;
                let json: String = r.get(2)?;
                renderings.extend(rendered_words(&text, &json, &src_ids, |t| tagged.contains(&(canon, t as i64))).into_iter().map(|w| (i, w)));
            }
        }
        Ok((group_forms(renderings), group_forms(originals)))
    })
}

/// Words of a verse whose token is linked to one of `src_ids` (with enough confidence) or tagged
/// by the edition itself (`own(token index)`), lowercased.
pub fn rendered_words(text: &str, tokens_json: &str, src_ids: &HashSet<i64>, own: impl Fn(usize) -> bool) -> Vec<String> {
    let units: Vec<u16> = text.encode_utf16().collect();
    let mut out = Vec::new();
    for (i, t) in decode_tokens(tokens_json).iter().enumerate() {
        let sure = t.confidence.is_none_or(|c| c >= MIN_CONFIDENCE);
        if (sure && t.words.iter().any(|w| src_ids.contains(w))) || own(i) {
            let (a, b) = (t.start.min(units.len()), t.end.min(units.len()));
            let w = norm_form(&String::from_utf16_lossy(&units[a..b]).to_lowercase());
            if !w.is_empty() {
                out.push(w);
            }
        }
    }
    out
}

/// Grammar search: every matching verse, words per chapter of the text basis, the matched forms.
fn grammar_analysis(ix: &index::Index, q: &engine::GrammarQuery) -> Result<(RefList, Vec<(i64, i64, u32)>, Vec<FormCount>)> {
    let compiled = engine::compile(ix, q).map_err(|e| ContentError::Other(format!("[grammar:{}]", e.0)))?;
    let basis = compiled.basis_flag();
    let all = engine::run(ix, &compiled, None);
    let mut list = RefList { truncated: all.len() > MAX_REFS, ..Default::default() };
    let mut occ: Vec<(u32, String)> = Vec::new();
    for (i, m) in all.iter().take(MAX_REFS).enumerate() {
        let (canon, start, _) = ix.verses[m.verse];
        let canon = i64::from(canon);
        list.refs.push(VerseRef(canon, canon / 1_000_000, canon / 1000 % 1000));
        for &k in &m.marks {
            let w = &ix.words[(start + k) as usize];
            occ.push((i as u32, norm_form(ix.surface(w))));
        }
    }
    let mut words: Vec<(i64, i64, u32)> = Vec::new();
    for &(canon, start, end) in &ix.verses {
        let (b, ch) = (i64::from(canon / 1_000_000), i64::from(canon / 1000 % 1000));
        let n = ix.words[start as usize..end as usize].iter().filter(|w| w.flags & basis != 0).count() as u32;
        match words.last_mut() {
            Some(x) if x.0 == b && x.1 == ch => x.2 += n,
            _ => words.push((b, ch, n)),
        }
    }
    Ok((list, words, group_forms(occ)))
}

pub fn analyse(store: &ContentStore, source: &HitSource) -> Result<HitAnalysis> {
    let t0 = Instant::now();
    let (list, words, forms, originals) = match source {
        HitSource::Bible { version, query, scope } => {
            let list = bible_refs(store, version, query, scope, MAX_REFS)?;
            (list, cached_words(store, version)?.as_ref().clone(), Vec::new(), Vec::new())
        }
        HitSource::Strong { version, testament, number, scope } => {
            let list = strong_refs(store, version, testament, *number, scope, MAX_REFS)?;
            let (forms, originals) = strong_forms(store, version, testament, *number, &list.refs)?;
            (list, cached_words(store, version)?.as_ref().clone(), forms, originals)
        }
        HitSource::Grammar { query } => {
            let ix = index::get(store, if query.testament == "OT" { "OT" } else { "NT" })?;
            let (list, words, forms) = grammar_analysis(&ix, query)?;
            (list, words, forms, Vec::new())
        }
    };
    Ok(HitAnalysis { refs: list.refs, truncated: list.truncated, words, forms, originals, ms: t0.elapsed().as_millis() as u64 })
}

#[tauri::command]
pub async fn search_hit_analysis(state: State<'_, AppState>, source: HitSource) -> Result<HitAnalysis> {
    let store = state.store()?;
    tauri::async_runtime::spawn_blocking(move || analyse(&store, &source)).await.map_err(|e| ContentError::Other(e.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn forms_are_normalised_and_grouped() {
        assert_eq!(norm_form("θεὸς,"), norm_form("θεός"));
        assert_eq!(norm_form("(God)"), "God");
        let g = group_forms([(0, "god".into()), (0, "god".into()), (1, "god".into()), (1, "lord".into()), (2, String::new())]);
        assert_eq!(g[0], FormCount { form: "god".into(), count: 3, verses: vec![0, 1] });
        assert_eq!(g[1], FormCount { form: "lord".into(), count: 1, verses: vec![1] });
        assert_eq!(g.len(), 2);
        // Ties sort by form; the table is bounded.
        let many = group_forms((0..(MAX_FORMS as u32 + 50)).map(|i| (i, format!("w{i:04}"))));
        assert_eq!(many.len(), MAX_FORMS);
        assert_eq!(many[0].form, "w0000");
    }

    #[test]
    fn rendered_words_follow_links_and_own_tags() {
        // "For God so loved the world": token 0 → word 0, token 1 → word 1, token 3 → word 4.
        let json = "[[0,3,1],[1,3,2],[1,2,0],[1,5,4]]";
        let ids: HashSet<i64> = [1].into_iter().collect();
        assert_eq!(rendered_words("For God so loved the world", json, &ids, |_| false), vec!["god"]);
        assert_eq!(rendered_words("For God so loved the world", json, &HashSet::new(), |i| i == 3), vec!["loved"]);
        assert!(rendered_words("For God so loved", "not json", &ids, |_| false).is_empty());
    }

    #[test]
    fn grammar_analysis_counts_forms_and_words() {
        use crate::commands::grammar::index::testing;
        let ix = testing::index(
            "NT",
            &[
                (43_001_001, "Ἐν/1722/PREP ἀρχῇ/746/N-DSF ἦν/1510/V-IAI-3S ὁ/3588/T-NSM λόγος/3056/N-NSM"),
                (43_001_002, "οὗτος/3778/D-NSM ἦν/1510/V-IAI-3S ἐν/1722/PREP ἀρχῇ/746/N-DSF"),
                (43_002_001, "καὶ/2532/CONJ ἦν/1510/V-IAI-3S"),
            ],
            &[(746, "ἀρχή")],
        );
        let q = engine::GrammarQuery {
            testament: "NT".into(),
            slots: vec![engine::Slot { strongs: vec![746], ..Default::default() }],
            ..Default::default()
        };
        let (list, words, forms) = grammar_analysis(&ix, &q).unwrap();
        assert_eq!(list.refs, vec![VerseRef(43_001_001, 43, 1), VerseRef(43_001_002, 43, 1)]);
        assert_eq!(words, vec![(43, 1, 9), (43, 2, 2)]);
        assert_eq!(forms, vec![FormCount { form: "ἀρχῇ".into(), count: 2, verses: vec![0, 1] }]);
    }
}

#[cfg(all(test, has_material))]
mod real {
    use super::*;
    use crate::commands::search::{Alt, AltKind};
    use std::path::PathBuf;

    fn store() -> Option<ContentStore> {
        let dir = std::env::var("SOZZINI_CONTENT_DIR").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../content"));
        if !dir.join("bible.szdb").exists() {
            return None;
        }
        Some(ContentStore::open(&dir).expect("open package"))
    }

    #[test]
    fn bible_and_strong_analysis_match_the_search() {
        let Some(s) = store() else { return };
        let q = SearchQuery { all: vec![vec![Alt { kind: AltKind::Term, text: "Liebe".into() }]], ..Default::default() };
        let page = crate::commands::search::bible_search(&s, "LUT1912", &q, &Scope::default(), 0, 10, true).unwrap();
        let a = analyse(&s, &HitSource::Bible { version: "LUT1912".into(), query: q.clone(), scope: Scope::default() }).unwrap();
        assert_eq!(a.refs.len() as i64, page.total);
        assert_eq!(a.refs[0].0, page.hits[0].canon_id);
        assert!(a.words.len() > 1000 && a.words.iter().all(|w| w.2 > 0), "{}", a.words.len());
        // Racovian NT (free): searched like every edition.
        let r = analyse(&s, &HitSource::Bible { version: "RNT1630".into(), query: q, scope: Scope::default() }).unwrap();
        assert!(r.refs.iter().all(|v| v.1 >= 40));
        // θεός in the KJV: "god" is the main rendering, θεός/θεοῦ among the original forms.
        let g = analyse(&s, &HitSource::Strong { version: "KJV".into(), testament: "NT".into(), number: 2316, scope: Scope::default() }).unwrap();
        assert!(g.refs.len() > 1000, "{}", g.refs.len());
        assert_eq!(g.forms.first().map(|f| f.form.as_str()), Some("god"), "{:?}", &g.forms[..g.forms.len().min(5)]);
        assert!(g.originals.iter().any(|f| f.form == norm_form("θεοῦ")), "{:?}", &g.originals[..g.originals.len().min(5)]);
        assert!(g.forms.iter().all(|f| f.verses.iter().all(|&i| (i as usize) < g.refs.len())));
        // Renderings come from more than one chunk of hit verses: every verse with a rendering
        // is a hit, and verses past the first chunk contribute too.
        let used: HashSet<u32> = g.forms.iter().flat_map(|f| f.verses.iter().copied()).collect();
        assert!(used.iter().any(|&i| i as usize >= VERSE_CHUNK), "no rendering from the second chunk");
    }

    /// A rare number reads just its verses and still finds its rendering (G3, Abaddon, Rev 9:11).
    #[test]
    fn rare_strong_number_reads_its_verses() {
        let Some(s) = store() else { return };
        let a = analyse(&s, &HitSource::Strong { version: "KJV".into(), testament: "NT".into(), number: 3, scope: Scope::default() }).unwrap();
        assert_eq!(a.refs.len(), 1, "{:?}", a.refs);
        assert_eq!(a.forms.first().map(|f| (f.form.as_str(), f.verses.as_slice())), Some(("abaddon", &[0u32][..])), "{:?}", a.forms);
    }
}
