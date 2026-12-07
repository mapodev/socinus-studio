//! Export rule v2 ("many quotes per document", `docs/adr/0001-export-rule-v2.md`; based on
//! `exportPolicy.ts` of the Socinus Bible app).
//!
//! - **Free**: Luther 1912, KJV, BSB, Elberfelder 1905, Biblia Gdańska and the Septuagint — no
//!   limit, no counting. For the Septuagint (a module) the source is still always attached.
//! - **Protected**: the Racovian NT 1630 and the works. One action may take text from up to
//!   [`MAX_FRAMES`] distinct **frames** (one RNT chapter or one work section each). Per frame:
//!   several, also non-contiguous verses or quotes; RNT at most [`RNT_VERSE_LIMIT`] verses and
//!   [`RNT_CHAR_LIMIT`] characters per chapter, works at most [`PROTECTED_QUOTE_LIMIT`] characters
//!   per section. Per action at most [`TOTAL_CHAR_LIMIT`] protected characters, and at most
//!   [`WHOLE_SHARE_PERCENT`] % of any single work (or RNT book), so no single action carries a
//!   large part of a work however many sections it names. Anything beyond is dropped or cut at a
//!   word boundary (`truncated`). The source is always attached: one citation per frame.
//!
//! Sources are taken in request order; the same frame met again (in another source) counts once
//! toward [`MAX_FRAMES`], its characters add up within the frame's limit.
//!
//! Characters are Unicode scalar values (Rust `char`); for text without characters outside the BMP
//! this equals JavaScript string indices.
//!
//! Pure logic without storage: content comes from a [`Lookup`], the rate limit lives in `throttle`.

use std::collections::{HashMap, HashSet};

use super::{ExportGrant, ExportRequest, ExportSource, FrameCitation};
use crate::content::{ContentError, Result};

/// Maximum length of protected quotes from one work section per action.
pub const PROTECTED_QUOTE_LIMIT: usize = 1200;
/// Maximum number of Racovian NT verses per chapter and action.
pub const RNT_VERSE_LIMIT: usize = 12;
/// Maximum number of Racovian NT characters per chapter and action.
pub const RNT_CHAR_LIMIT: usize = 1500;
/// Maximum number of distinct frames (RNT chapters, work sections) per action.
pub const MAX_FRAMES: usize = 40;
/// Maximum number of protected characters per action, all frames together.
pub const TOTAL_CHAR_LIMIT: usize = 30_000;
/// Largest share (percent) of one work's or one RNT book's protected characters per action.
pub const WHOLE_SHARE_PERCENT: usize = 25;
/// A quote that would have to be cut to fewer characters than this is dropped instead.
pub const MIN_CUT_CHARS: usize = 24;
/// Characters per unit of the export rate limit.
pub const EXPORT_UNIT_CHARS: usize = 600;

/// Public-domain / free editions (codes as in `version.code`).
pub const FREE_VERSIONS: [&str; 7] = ["LUT1912", "KJV", "BSB", "ELB1905", "PLBG", "M_LXXG", "M_LXXE"];
/// Protected Bible editions.
pub const PROTECTED_VERSIONS: [&str; 1] = ["RNT1630"];

/// Whether a Bible edition is protected. Unknown codes are an error, never free. Bibles the user
/// imported (`U_…`, served only from the module store) are the user's own data.
pub fn version_protection(code: &str) -> Result<bool> {
    if PROTECTED_VERSIONS.contains(&code) {
        Ok(true)
    } else if FREE_VERSIONS.contains(&code)
        || crate::content::editions::edition(code).is_some()
        || crate::modules::is_module_code(code)
    {
        Ok(false)
    } else {
        Err(ContentError::Other(format!("unknown edition {code}")))
    }
}

/// Modules (Septuagint, imported Bibles) and the further editions of `bibles.szdb`: free, but
/// always cited with title and licence.
fn is_module(code: &str) -> bool {
    code.starts_with("M_") || crate::content::editions::edition(code).is_some() || crate::modules::is_module_code(code)
}

/// A work block as the rule needs it.
#[derive(Debug, Clone)]
pub struct BlockInfo {
    pub section_id: i64,
    pub text: String,
}

/// The unit the share rule ([`WHOLE_SHARE_PERCENT`]) is measured against.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum Whole {
    /// A book of a protected edition (`canon_id / 1_000_000`).
    Book { version: String, book: i64 },
    /// A work (all its blocks).
    Work(i64),
}

/// Content access needed by the rule (`ContentStore` in the app, a fake in tests).
pub trait Lookup {
    /// Length (characters) of a verse of an edition; `None` if it does not exist.
    fn verse_len(&self, version: &str, canon_id: i64) -> Option<usize>;
    /// Block of a work; `None` if it does not exist or belongs to another work.
    fn block(&self, work_id: i64, block_id: i64) -> Option<BlockInfo>;
    /// Citation of a section ("author, title – section").
    fn work_citation(&self, work_id: i64, section_id: i64) -> Option<String>;
    /// Full title of an edition.
    fn version_title(&self, code: &str) -> Option<String>;
    /// Citation of a chapter of an edition ("edition title – Joh 3"); `chapter` is `canon_id / 1000`.
    fn chapter_citation(&self, version: &str, chapter: i64) -> Option<String>;
    /// Total protected characters of a whole work or of a book of an edition; `None` if unknown
    /// (then nothing of it is granted).
    fn whole_len(&self, whole: &Whole) -> Option<usize>;
}

/// Result of the rule before the rate limit.
#[derive(Debug, Clone)]
pub struct Evaluation {
    pub grant: ExportGrant,
    /// Characters of protected text within the granted scope (0: nothing protected).
    pub protected_chars: usize,
    pub has_protected: bool,
}

impl Evaluation {
    /// Rate-limit units: one per started 600 characters, at least one.
    pub fn units(&self) -> u32 {
        if !self.has_protected {
            return 0;
        }
        (self.protected_chars.div_ceil(EXPORT_UNIT_CHARS)).max(1) as u32
    }
}

/// A chapter or section frame an action takes protected text from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum Frame {
    RntChapter(i64),
    Section { work_id: i64, section_id: i64 },
}

/// Shortens `text[start..end)` (chars) to at most `budget` characters, preferably at a word
/// boundary. Returns the new end. Leaves room for " …" so text plus ellipsis stays within the limit.
pub fn cut_at_word(chars: &[char], start: usize, end: usize, budget: usize) -> usize {
    if end - start <= budget {
        return end;
    }
    let room = budget.saturating_sub(2).max(1);
    let hard = start + room;
    // Last whitespace within the room, but not in its first half.
    let mut cut = hard;
    let mut i = hard;
    while i > start + room / 2 {
        if chars[i].is_whitespace() {
            cut = i;
            break;
        }
        i -= 1;
    }
    // Drop trailing whitespace.
    while cut > start + 1 && chars[cut - 1].is_whitespace() {
        cut -= 1;
    }
    cut
}

/// Running totals of one evaluation.
struct Budget<'a> {
    lookup: &'a dyn Lookup,
    /// Granted frames with their used (verses, characters).
    frames: HashMap<Frame, (usize, usize)>,
    /// One citation per granted frame, in the order first granted.
    citations: Vec<FrameCitation>,
    /// Per whole: (used characters, allowed characters).
    wholes: HashMap<Whole, (usize, usize)>,
    total: usize,
    truncated: bool,
}

impl Budget<'_> {
    /// Whether the frame is already open or may still be opened (frame count).
    fn frame_open(&self, frame: Frame) -> bool {
        self.frames.contains_key(&frame) || self.frames.len() < MAX_FRAMES
    }

    fn frame_used(&self, frame: Frame) -> (usize, usize) {
        self.frames.get(&frame).copied().unwrap_or((0, 0))
    }

    /// Characters still allowed for a whole (on first use: its share of the total length).
    fn whole_left(&mut self, whole: &Whole) -> usize {
        if !self.wholes.contains_key(whole) {
            let allowed = self.lookup.whole_len(whole).map_or(0, |n| n * WHOLE_SHARE_PERCENT / 100);
            self.wholes.insert(whole.clone(), (0, allowed));
        }
        let (used, allowed) = self.wholes[whole];
        allowed.saturating_sub(used)
    }

    /// Records one granted verse or quote (`id`: canon id or block id); opens the frame with its
    /// citation on first use.
    fn take(&mut self, frame: Frame, whole: &Whole, id: i64, verses: usize, chars: usize) {
        if !self.frames.contains_key(&frame) {
            self.citations.push(match frame {
                Frame::RntChapter(chapter) => {
                    let version = match whole {
                        Whole::Book { version, .. } => version.clone(),
                        Whole::Work(_) => String::new(),
                    };
                    let citation = self
                        .lookup
                        .chapter_citation(&version, chapter)
                        .unwrap_or_else(|| format!("{version} {}:{}", chapter / 1000, chapter % 1000));
                    FrameCitation::Rnt { version, chapter, canon_ids: Vec::new(), citation }
                }
                Frame::Section { work_id, section_id } => FrameCitation::Work {
                    work_id,
                    section_id,
                    block_ids: Vec::new(),
                    citation: self.lookup.work_citation(work_id, section_id).unwrap_or_else(|| format!("work {work_id}")),
                },
            });
        }
        let used = self.frames.entry(frame).or_insert((0, 0));
        used.0 += verses;
        used.1 += chars;
        if let Some(w) = self.wholes.get_mut(whole) {
            w.0 += chars;
        }
        self.total += chars;
        let ids = self.citations.iter_mut().find_map(|c| match (c, frame) {
            (FrameCitation::Rnt { chapter, canon_ids, .. }, Frame::RntChapter(f)) if *chapter == f => Some(canon_ids),
            (FrameCitation::Work { work_id, section_id, block_ids, .. }, Frame::Section { work_id: w, section_id: s })
                if *work_id == w && *section_id == s =>
            {
                Some(block_ids)
            }
            _ => None,
        });
        if let Some(ids) = ids {
            if !ids.contains(&id) {
                ids.push(id);
            }
        }
    }
}

/// Applies the export rule (without the rate limit).
pub fn evaluate(request: &ExportRequest, lookup: &dyn Lookup) -> Result<Evaluation> {
    if request.sources.is_empty() {
        return Err(ContentError::Other("empty export".into()));
    }
    let mut b = Budget { lookup, frames: HashMap::new(), citations: Vec::new(), wholes: HashMap::new(), total: 0, truncated: false };
    let mut out: Vec<ExportSource> = Vec::new();
    let mut citations: Vec<String> = Vec::new();
    let mut has_protected = false;
    let mut needs_citation = false;
    // Protected verses already granted in this action (a repeat passes without counting again).
    let mut granted_verses: HashSet<(String, i64)> = HashSet::new();

    for source in &request.sources {
        match source {
            ExportSource::Bible { version, canon_ids } => {
                if !version_protection(version)? {
                    if is_module(version) {
                        needs_citation = true;
                        let title = lookup.version_title(version).unwrap_or_else(|| version.clone());
                        if !citations.contains(&title) {
                            citations.push(title);
                        }
                    }
                    out.push(source.clone());
                    continue;
                }
                let mut kept = Vec::new();
                let mut seen = HashSet::new();
                for &id in canon_ids {
                    if !seen.insert(id) {
                        continue;
                    }
                    let len = lookup
                        .verse_len(version, id)
                        .ok_or_else(|| ContentError::Other(format!("verse {id} not found in {version}")))?;
                    if granted_verses.contains(&(version.clone(), id)) {
                        kept.push(id);
                        continue;
                    }
                    let frame = Frame::RntChapter(id / 1000);
                    let whole = Whole::Book { version: version.clone(), book: id / 1_000_000 };
                    let (verses, chars) = b.frame_used(frame);
                    if !b.frame_open(frame)
                        || verses + 1 > RNT_VERSE_LIMIT
                        || chars + len > RNT_CHAR_LIMIT
                        || b.total + len > TOTAL_CHAR_LIMIT
                        || len > b.whole_left(&whole)
                    {
                        b.truncated = true;
                        continue;
                    }
                    b.take(frame, &whole, id, 1, len);
                    granted_verses.insert((version.clone(), id));
                    kept.push(id);
                }
                if !kept.is_empty() {
                    has_protected = true;
                    needs_citation = true;
                    let title = lookup.version_title(version).unwrap_or_else(|| version.clone());
                    if !citations.contains(&title) {
                        citations.push(title);
                    }
                    out.push(ExportSource::Bible { version: version.clone(), canon_ids: kept });
                }
            }
            ExportSource::Work { work_id, blocks } => {
                let mut kept = Vec::new();
                for &(block_id, range) in blocks {
                    let block = lookup
                        .block(*work_id, block_id)
                        .ok_or_else(|| ContentError::Other(format!("block {block_id} does not belong to work {work_id}")))?;
                    let frame = Frame::Section { work_id: *work_id, section_id: block.section_id };
                    let whole = Whole::Work(*work_id);
                    if !b.frame_open(frame) {
                        b.truncated = true;
                        continue;
                    }
                    let chars: Vec<char> = block.text.chars().collect();
                    let len = chars.len();
                    let (start, end) = match range {
                        Some((s, e)) => {
                            let s = (s as usize).min(len);
                            let e = (e as usize).min(len).max(s);
                            (s, e)
                        }
                        None => (0, len),
                    };
                    if start == end {
                        continue;
                    }
                    let budget = PROTECTED_QUOTE_LIMIT
                        .saturating_sub(b.frame_used(frame).1)
                        .min(TOTAL_CHAR_LIMIT.saturating_sub(b.total))
                        .min(b.whole_left(&whole));
                    // Nothing left, or room only for a meaningless fragment.
                    if budget == 0 || (end - start > budget && budget < MIN_CUT_CHARS) {
                        b.truncated = true;
                        continue;
                    }
                    let new_end = cut_at_word(&chars, start, end, budget);
                    if new_end < end {
                        b.truncated = true;
                    }
                    b.take(frame, &whole, block_id, 0, new_end - start);
                    kept.push((block_id, Some((start as u32, new_end as u32))));
                    let c = lookup.work_citation(*work_id, block.section_id).unwrap_or_else(|| format!("work {work_id}"));
                    if !citations.contains(&c) {
                        citations.push(c);
                    }
                }
                if !kept.is_empty() {
                    has_protected = true;
                    needs_citation = true;
                    out.push(ExportSource::Work { work_id: *work_id, blocks: kept });
                }
            }
        }
    }

    if out.is_empty() {
        return Err(ContentError::Other("nothing to export".into()));
    }
    let citation = if needs_citation { Some(citations.join("; ")) } else { None };
    Ok(Evaluation {
        grant: ExportGrant { sources: out, truncated: b.truncated, citation_required: needs_citation, citation, citations: b.citations },
        protected_chars: b.total,
        has_protected,
    })
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::guard::ExportKind;
    use std::collections::HashMap;

    /// Fake: RNT verses of fixed length; work 7 with sections 1 and 2 and the generated sections
    /// 100..150 (one 300-character block each, block id = 1000 + section).
    pub struct Fake {
        pub verse_len: usize,
        pub blocks: HashMap<i64, BlockInfo>,
        /// Total length of work 7 and of every RNT book (share rule).
        pub work_len: usize,
        pub book_len: usize,
    }

    /// A 300-character text of words.
    fn words(seed: i64) -> String {
        let mut t: String = (0..75).map(|i| format!("w{:02} ", (i + seed) % 100)).collect::<String>();
        t.truncate(300);
        t
    }

    impl Fake {
        pub fn new() -> Fake {
            let mut blocks = HashMap::new();
            let long: String = (0..400).map(|i| format!("wort{i} ")).collect();
            blocks.insert(10, BlockInfo { section_id: 1, text: "First paragraph in the first section.".into() });
            blocks.insert(11, BlockInfo { section_id: 1, text: long.clone() });
            blocks.insert(12, BlockInfo { section_id: 1, text: "Third paragraph.".into() });
            blocks.insert(20, BlockInfo { section_id: 2, text: "Other section.".into() });
            for s in 100..150 {
                blocks.insert(1000 + s, BlockInfo { section_id: s, text: words(s) });
                blocks.insert(2000 + s, BlockInfo { section_id: s, text: words(s + 1) });
            }
            Fake { verse_len: 100, blocks, work_len: 10_000_000, book_len: 10_000_000 }
        }
    }

    impl Lookup for Fake {
        fn verse_len(&self, version: &str, canon_id: i64) -> Option<usize> {
            (version == "RNT1630" && canon_id > 40_000_000).then_some(self.verse_len)
        }
        fn block(&self, work_id: i64, block_id: i64) -> Option<BlockInfo> {
            (work_id == 7).then(|| self.blocks.get(&block_id).cloned()).flatten()
        }
        fn work_citation(&self, _work_id: i64, section_id: i64) -> Option<String> {
            Some(format!("Sozzini, Work – section {section_id}"))
        }
        fn version_title(&self, code: &str) -> Option<String> {
            Some(match code {
                "RNT1630" => "Das Neue Testament (Raków 1630)".into(),
                other => other.into(),
            })
        }
        fn chapter_citation(&self, version: &str, chapter: i64) -> Option<String> {
            Some(format!("{} – {} {}", self.version_title(version)?, chapter / 1000, chapter % 1000))
        }
        fn whole_len(&self, whole: &Whole) -> Option<usize> {
            match whole {
                Whole::Work(7) => Some(self.work_len),
                Whole::Work(_) => None,
                Whole::Book { .. } => Some(self.book_len),
            }
        }
    }

    fn req(sources: Vec<ExportSource>) -> ExportRequest {
        ExportRequest { kind: ExportKind::Copy, sources }
    }

    fn rnt(ids: Vec<i64>) -> ExportSource {
        ExportSource::Bible { version: "RNT1630".into(), canon_ids: ids }
    }

    fn work(blocks: Vec<(i64, Option<(u32, u32)>)>) -> ExportSource {
        ExportSource::Work { work_id: 7, blocks }
    }

    /// One 300-character quote from each of `n` distinct sections (100, 101, …).
    fn sections(n: i64) -> Vec<ExportSource> {
        (0..n).map(|i| work(vec![(1100 + i, None)])).collect()
    }

    fn granted_blocks(e: &Evaluation) -> Vec<i64> {
        e.grant
            .sources
            .iter()
            .flat_map(|s| match s {
                ExportSource::Work { blocks, .. } => blocks.iter().map(|(b, _)| *b).collect(),
                _ => vec![],
            })
            .collect()
    }

    fn granted_verses(e: &Evaluation) -> Vec<i64> {
        e.grant
            .sources
            .iter()
            .flat_map(|s| match s {
                ExportSource::Bible { canon_ids, .. } => canon_ids.clone(),
                _ => vec![],
            })
            .collect()
    }

    #[test]
    fn free_bible_is_unlimited_and_uncounted() {
        let ids: Vec<i64> = (1..=176).map(|v| 19_119_000 + v).collect();
        let e = evaluate(&req(vec![ExportSource::Bible { version: "LUT1912".into(), canon_ids: ids.clone() }]), &Fake::new()).unwrap();
        assert!(!e.grant.truncated);
        assert_eq!(e.units(), 0);
        assert!(e.grant.citation.is_none());
        assert!(e.grant.citations.is_empty());
        match &e.grant.sources[0] {
            ExportSource::Bible { canon_ids, .. } => assert_eq!(canon_ids.len(), 176),
            _ => panic!(),
        }
    }

    #[test]
    fn lxx_is_free_but_cited() {
        let e = evaluate(&req(vec![ExportSource::Bible { version: "M_LXXG".into(), canon_ids: vec![1_001_001] }]), &Fake::new()).unwrap();
        assert_eq!(e.units(), 0);
        assert!(e.grant.citation_required);
        assert_eq!(e.grant.citation.as_deref(), Some("M_LXXG"));
    }

    #[test]
    fn imported_bible_is_free_but_cited() {
        let code = "U_0123456789";
        let e = evaluate(&req(vec![ExportSource::Bible { version: code.into(), canon_ids: vec![43_003_016] }]), &Fake::new()).unwrap();
        assert_eq!(e.units(), 0);
        assert!(e.grant.citation_required);
        assert_eq!(e.grant.citation.as_deref(), Some(code));
    }

    #[test]
    fn further_public_domain_editions_are_free_but_cited() {
        assert_eq!(version_protection("LSG").ok(), Some(false));
        let e = evaluate(&req(vec![ExportSource::Bible { version: "RUSV".into(), canon_ids: vec![43_003_016] }]), &Fake::new()).unwrap();
        assert_eq!(e.units(), 0);
        assert!(!e.grant.truncated);
        assert!(e.grant.citation_required);
    }

    #[test]
    fn unknown_version_is_rejected() {
        assert!(evaluate(&req(vec![ExportSource::Bible { version: "XYZ".into(), canon_ids: vec![1] }]), &Fake::new()).is_err());
    }

    #[test]
    fn rnt_noncontiguous_verses_of_one_chapter_pass() {
        let e = evaluate(&req(vec![rnt(vec![43_003_016, 43_003_001, 43_003_036])]), &Fake::new()).unwrap();
        assert!(!e.grant.truncated);
        assert_eq!(e.protected_chars, 300);
        assert_eq!(e.units(), 1);
        assert_eq!(e.grant.citation.as_deref(), Some("Das Neue Testament (Raków 1630)"));
        assert_eq!(
            e.grant.citations,
            vec![FrameCitation::Rnt {
                version: "RNT1630".into(),
                chapter: 43_003,
                canon_ids: vec![43_003_016, 43_003_001, 43_003_036],
                citation: "Das Neue Testament (Raków 1630) – 43 3".into()
            }]
        );
    }

    #[test]
    fn rnt_verse_limit_per_chapter_truncates() {
        let ids: Vec<i64> = (1..=20).map(|v| 43_003_000 + v).collect();
        let e = evaluate(&req(vec![rnt(ids)]), &Fake::new()).unwrap();
        assert!(e.grant.truncated);
        assert_eq!(granted_verses(&e).len(), RNT_VERSE_LIMIT);
    }

    #[test]
    fn rnt_char_limit_per_chapter_truncates() {
        let mut f = Fake::new();
        f.verse_len = 390;
        let ids: Vec<i64> = (1..=6).map(|v| 43_003_000 + v).collect();
        let e = evaluate(&req(vec![rnt(ids)]), &f).unwrap();
        assert!(e.grant.truncated);
        assert_eq!(e.protected_chars, 3 * 390);
    }

    #[test]
    fn rnt_several_chapters_each_within_their_own_limits() {
        // 15 verses from John 3, 2 from John 4, 1 more from John 3 in a second source.
        let mut ids: Vec<i64> = (1..=15).map(|v| 43_003_000 + v).collect();
        ids.extend([43_004_001, 43_004_002]);
        let e = evaluate(&req(vec![rnt(ids), rnt(vec![43_003_020, 43_004_003])]), &Fake::new()).unwrap();
        assert!(e.grant.truncated, "verses 13–15 and 20 of John 3 exceed the chapter limit");
        let all = granted_verses(&e);
        assert_eq!(all.iter().filter(|id| **id / 1000 == 43_003).count(), RNT_VERSE_LIMIT);
        assert_eq!(all.iter().filter(|id| **id / 1000 == 43_004).count(), 3);
        assert_eq!(e.grant.citations.len(), 2, "one citation per chapter");
        assert_eq!(e.grant.citation_for_verse("RNT1630", 43_004_003), Some("Das Neue Testament (Raków 1630) – 43 4"));
        assert_eq!(e.grant.citation_for_verse("RNT1630", 43_003_013), None);
    }

    #[test]
    fn work_quotes_from_several_sections_pass_with_one_citation_each() {
        let e = evaluate(&req(vec![work(vec![(10, Some((0, 6))), (12, None), (20, None)])]), &Fake::new()).unwrap();
        assert!(!e.grant.truncated);
        match &e.grant.sources[0] {
            ExportSource::Work { blocks, .. } => assert_eq!(blocks, &vec![(10, Some((0, 6))), (12, Some((0, 16))), (20, Some((0, 14)))]),
            _ => panic!(),
        }
        assert_eq!(e.grant.citation.as_deref(), Some("Sozzini, Work – section 1; Sozzini, Work – section 2"));
        assert_eq!(e.grant.citations.len(), 2);
        assert_eq!(e.grant.citation_for_block(7, 12), Some("Sozzini, Work – section 1"));
        assert_eq!(e.grant.citation_for_block(7, 20), Some("Sozzini, Work – section 2"));
    }

    #[test]
    fn long_work_quote_is_cut_at_word_boundary() {
        let f = Fake::new();
        let e = evaluate(&req(vec![work(vec![(11, None)])]), &f).unwrap();
        assert!(e.grant.truncated);
        let (start, end) = match &e.grant.sources[0] {
            ExportSource::Work { blocks, .. } => blocks[0].1.unwrap(),
            _ => panic!(),
        };
        assert_eq!(start, 0);
        assert!((end as usize) <= PROTECTED_QUOTE_LIMIT - 2);
        let text: Vec<char> = f.blocks[&11].text.chars().collect();
        assert!(!text[end as usize - 1].is_whitespace());
        assert!(text[end as usize].is_whitespace(), "cut at a word boundary");
        assert_eq!(e.units(), 2);
    }

    #[test]
    fn section_limit_adds_up_over_repeated_sources() {
        // Section 1 again in a second source: the same frame, its characters add up to 1200.
        let e = evaluate(&req(vec![work(vec![(11, Some((0, 1000)))]), work(vec![(11, Some((1000, 2000))), (10, None)])]), &Fake::new()).unwrap();
        assert!(e.grant.truncated);
        assert_eq!(e.grant.citations.len(), 1, "the same section counts once");
        assert!(e.protected_chars <= PROTECTED_QUOTE_LIMIT);
        match &e.grant.sources[1] {
            ExportSource::Work { blocks, .. } => {
                let (s, end) = blocks[0].1.unwrap();
                assert_eq!(s, 1000);
                assert!(end - s <= 198);
            }
            _ => panic!(),
        }
    }

    #[test]
    fn forty_frames_pass_and_the_forty_first_is_dropped() {
        let e = evaluate(&req(sections(MAX_FRAMES as i64)), &Fake::new()).unwrap();
        assert!(!e.grant.truncated);
        assert_eq!(granted_blocks(&e).len(), MAX_FRAMES);
        assert_eq!(e.grant.citations.len(), MAX_FRAMES);
        assert_eq!(e.protected_chars, MAX_FRAMES * 300);
        assert_eq!(e.units(), 20);

        let mut many = sections(MAX_FRAMES as i64 + 1);
        // A second quote from an already open section still passes after the frame limit.
        many.push(work(vec![(2100, None)]));
        let e = evaluate(&req(many), &Fake::new()).unwrap();
        assert!(e.grant.truncated);
        let blocks = granted_blocks(&e);
        assert_eq!(blocks.len(), MAX_FRAMES + 1);
        assert!(!blocks.contains(&(1100 + MAX_FRAMES as i64)), "the 41st section is dropped");
        assert!(blocks.contains(&2100));
        assert_eq!(e.grant.citations.len(), MAX_FRAMES);
    }

    #[test]
    fn rnt_chapters_and_sections_share_the_frame_limit() {
        let mut sources: Vec<ExportSource> = (1..=30).map(|c| rnt(vec![40_000_000 + c * 1000 + 1])).collect();
        sources.extend(sections(15));
        let e = evaluate(&req(sources), &Fake::new()).unwrap();
        assert!(e.grant.truncated);
        assert_eq!(granted_verses(&e).len(), 30);
        assert_eq!(granted_blocks(&e).len(), MAX_FRAMES - 30);
    }

    #[test]
    fn total_cap_per_action() {
        // 40 RNT chapters × 12 verses × 100 characters = 48,000 asked; the cap is 30,000.
        let ids: Vec<i64> = (1..=40).flat_map(|c| (1..=12).map(move |v| 45_000_000 + c * 1000 + v)).collect();
        let e = evaluate(&req(vec![rnt(ids)]), &Fake::new()).unwrap();
        assert!(e.grant.truncated);
        assert_eq!(e.protected_chars, TOTAL_CHAR_LIMIT);
        assert_eq!(granted_verses(&e).len(), TOTAL_CHAR_LIMIT / 100);
        assert_eq!(e.units(), 50);

        // Works: a quote crossing the remaining budget is cut, later ones are dropped.
        let mut sources = vec![rnt((1..=29).flat_map(|c| (1..=10).map(move |v| 45_000_000 + c * 1000 + v)).collect())];
        sources.extend(sections(10));
        let e = evaluate(&req(sources), &Fake::new()).unwrap();
        assert!(e.grant.truncated);
        assert!(e.protected_chars <= TOTAL_CHAR_LIMIT);
        assert_eq!(granted_blocks(&e).len(), 4, "29,000 + 3 × 300, the 4th cut to the rest");
    }

    #[test]
    fn at_most_a_quarter_of_a_work_per_action() {
        let mut f = Fake::new();
        f.work_len = 4_000;
        let e = evaluate(&req(sections(20)), &f).unwrap();
        assert!(e.grant.truncated);
        assert!(e.protected_chars <= 1_000, "{}", e.protected_chars);
        assert_eq!(granted_blocks(&e).len(), 4, "300 + 300 + 300 + cut 100");
        // Unknown total length: nothing of the work is granted.
        f.work_len = 0;
        assert!(evaluate(&req(sections(1)), &f).is_err(), "nothing to export");
    }

    #[test]
    fn at_most_a_quarter_of_an_rnt_book_per_action() {
        let mut f = Fake::new();
        f.book_len = 2_000;
        // Philemon-sized book: 5 verses of 100 characters of 20 asked.
        let ids: Vec<i64> = (1..=20).map(|v| 57_001_000 + v).collect();
        let e = evaluate(&req(vec![rnt(ids)]), &f).unwrap();
        assert!(e.grant.truncated);
        assert_eq!(granted_verses(&e).len(), 5);
        // Another book has its own share.
        let e = evaluate(&req(vec![rnt((1..=8).map(|v| 57_001_000 + v).collect()), rnt(vec![64_001_001])]), &f).unwrap();
        assert_eq!(granted_verses(&e), vec![57_001_001, 57_001_002, 57_001_003, 57_001_004, 57_001_005, 64_001_001]);
    }

    #[test]
    fn duplicate_verses_and_frames_count_once() {
        let e = evaluate(&req(vec![rnt(vec![43_003_016, 43_003_016]), rnt(vec![43_003_016, 43_003_017])]), &Fake::new()).unwrap();
        assert!(!e.grant.truncated);
        assert_eq!(e.protected_chars, 200, "a repeated verse is counted once");
        assert_eq!(granted_verses(&e), vec![43_003_016, 43_003_016, 43_003_017]);
        assert_eq!(e.grant.citations.len(), 1);
    }

    #[test]
    fn tiny_leftover_budget_drops_instead_of_a_fragment() {
        // Section 1: 1190 characters used, the next long quote would shrink to 10 characters.
        let e = evaluate(&req(vec![work(vec![(11, Some((0, 1190))), (11, Some((1200, 1600)))])]), &Fake::new()).unwrap();
        assert!(e.grant.truncated);
        assert_eq!(granted_blocks(&e).len(), 1);
    }

    #[test]
    fn work_ranges_are_clamped() {
        let e = evaluate(&req(vec![work(vec![(12, Some((5, 9999)))])]), &Fake::new()).unwrap();
        match &e.grant.sources[0] {
            ExportSource::Work { blocks, .. } => assert_eq!(blocks[0].1, Some((5, 16))),
            _ => panic!(),
        }
    }

    #[test]
    fn foreign_block_is_rejected() {
        assert!(evaluate(&req(vec![ExportSource::Work { work_id: 8, blocks: vec![(10, None)] }]), &Fake::new()).is_err());
    }

    #[test]
    fn rnt_and_work_in_one_action_both_pass() {
        let e = evaluate(&req(vec![rnt(vec![43_003_016]), work(vec![(10, None)])]), &Fake::new()).unwrap();
        assert!(!e.grant.truncated);
        assert_eq!(e.grant.sources.len(), 2);
        assert_eq!(e.grant.citations.len(), 2);
        assert_eq!(e.grant.citation.as_deref(), Some("Das Neue Testament (Raków 1630); Sozzini, Work – section 1"));
    }

    #[test]
    fn free_and_protected_mix() {
        let e = evaluate(
            &req(vec![ExportSource::Bible { version: "KJV".into(), canon_ids: vec![43_003_016] }, rnt(vec![43_003_016])]),
            &Fake::new(),
        )
        .unwrap();
        assert!(!e.grant.truncated);
        assert_eq!(e.grant.sources.len(), 2);
        assert_eq!(e.units(), 1);
    }
}
