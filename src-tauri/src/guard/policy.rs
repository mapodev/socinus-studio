//! Export rule v2 ("many quotes per document", `docs/adr/0001-export-rule-v2.md`; based on
//! `exportPolicy.ts` of the Socinus Bible app).
//!
//! - **Free**: Luther 1912, the Racovian NT 1630 (free since 2026-12-14), KJV, BSB, Elberfelder
//!   1905, Biblia Gdańska and the Septuagint — no limit, no counting. For the Septuagint (a module)
//!   the source is still always attached.
//! - **Protected**: the works (and everything else from `library.szdb`/`studio.szdb`). One action
//!   may take text from up to [`MAX_FRAMES`] distinct **frames** (one work section each). Per frame:
//!   several, also non-contiguous quotes, at most [`PROTECTED_QUOTE_LIMIT`] characters per section.
//!   Per action at most [`TOTAL_CHAR_LIMIT`] protected characters, and at most
//!   [`WHOLE_SHARE_PERCENT`] % of any single work, so no single action carries a large part of a
//!   work however many sections it names. Anything beyond is dropped or cut at a word boundary
//!   (`truncated`). The source is always attached: one citation per frame.
//!
//! Sources are taken in request order; the same frame met again (in another source) counts once
//! toward [`MAX_FRAMES`], its characters add up within the frame's limit.
//!
//! Characters are Unicode scalar values (Rust `char`); for text without characters outside the BMP
//! this equals JavaScript string indices.
//!
//! Pure logic without storage: content comes from a [`Lookup`], the rate limit lives in `throttle`.

use std::collections::HashMap;

use super::{ExportGrant, ExportRequest, ExportSource, FrameCitation};
use crate::content::{ContentError, Result};

/// Maximum length of protected quotes from one work section per action.
pub const PROTECTED_QUOTE_LIMIT: usize = 1200;
/// Maximum number of distinct frames (work sections) per action.
pub const MAX_FRAMES: usize = 40;
/// Maximum number of protected characters per action, all frames together.
pub const TOTAL_CHAR_LIMIT: usize = 30_000;
/// Largest share (percent) of one work's protected characters per action.
pub const WHOLE_SHARE_PERCENT: usize = 25;
/// A quote that would have to be cut to fewer characters than this is dropped instead.
pub const MIN_CUT_CHARS: usize = 24;
/// Characters per unit of the export rate limit.
pub const EXPORT_UNIT_CHARS: usize = 600;

/// Public-domain / free editions (codes as in `version.code`).
pub const FREE_VERSIONS: [&str; 8] = ["LUT1912", "RNT1630", "KJV", "BSB", "ELB1905", "PLBG", "M_LXXG", "M_LXXE"];

/// Whether a Bible edition is protected: none is since 2026-12-14 (the Racovian NT 1630 is free
/// now), so this is `Ok(false)` for every known edition. Unknown codes are an error, never free.
/// Bibles the user imported (`U_…`, served only from the module store) are the user's own data.
pub fn version_protection(code: &str) -> Result<bool> {
    if FREE_VERSIONS.contains(&code)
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
    /// A work (all its blocks).
    Work(i64),
}

/// Content access needed by the rule (`ContentStore` in the app, a fake in tests).
pub trait Lookup {
    /// Block of a work; `None` if it does not exist or belongs to another work.
    fn block(&self, work_id: i64, block_id: i64) -> Option<BlockInfo>;
    /// Citation of a section ("author, title – section").
    fn work_citation(&self, work_id: i64, section_id: i64) -> Option<String>;
    /// Full title of an edition.
    fn version_title(&self, code: &str) -> Option<String>;
    /// Total protected characters of a whole work; `None` if unknown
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

/// A section frame an action takes protected text from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum Frame {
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

    /// Records one granted quote (`id`: block id); opens the frame with its
    /// citation on first use.
    fn take(&mut self, frame: Frame, whole: &Whole, id: i64, verses: usize, chars: usize) {
        if !self.frames.contains_key(&frame) {
            self.citations.push(match frame {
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

    for source in &request.sources {
        match source {
            ExportSource::Bible { version, .. } => {
                // No Bible edition is protected; unknown codes are rejected here.
                version_protection(version)?;
                if is_module(version) {
                    needs_citation = true;
                    let title = lookup.version_title(version).unwrap_or_else(|| version.clone());
                    if !citations.contains(&title) {
                        citations.push(title);
                    }
                }
                out.push(source.clone());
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

    /// Fake: work 7 with sections 1 and 2 and the generated sections
    /// 100..150 (one 300-character block each, block id = 1000 + section).
    pub struct Fake {
        pub blocks: HashMap<i64, BlockInfo>,
        /// Total length of work 7 (share rule).
        pub work_len: usize,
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
            Fake { blocks, work_len: 10_000_000 }
        }
    }

    impl Lookup for Fake {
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
        fn whole_len(&self, whole: &Whole) -> Option<usize> {
            match whole {
                Whole::Work(7) => Some(self.work_len),
                Whole::Work(_) => None,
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

    /// The Racovian NT 1630 is free like LUT1912 (since 2026-12-14): whole chapters and books pass
    /// untruncated, nothing is counted, no citation is forced.
    #[test]
    fn rnt_is_free_whole_chapters_and_books() {
        assert_eq!(version_protection("RNT1630").ok(), Some(false));
        let book: Vec<i64> = (1..=21).flat_map(|c| (1..=60).map(move |v| 43_000_000 + c * 1000 + v)).collect();
        let e = evaluate(&req(vec![rnt(book.clone())]), &Fake::new()).unwrap();
        assert!(!e.grant.truncated);
        assert!(!e.has_protected);
        assert_eq!(e.units(), 0);
        assert_eq!(e.protected_chars, 0);
        assert!(!e.grant.citation_required);
        assert!(e.grant.citation.is_none());
        assert!(e.grant.citations.is_empty());
        assert_eq!(granted_verses(&e), book);
    }

    #[test]
    fn rnt_next_to_a_work_leaves_only_the_work_protected() {
        let e = evaluate(&req(vec![rnt(vec![43_003_016]), work(vec![(10, None)])]), &Fake::new()).unwrap();
        assert!(e.has_protected);
        assert_eq!(e.grant.sources.len(), 2);
        assert_eq!(e.grant.citations.len(), 1);
        assert_eq!(e.grant.citation.as_deref(), Some("Sozzini, Work – section 1"));
        assert_eq!(e.units(), 1);
    }

    #[test]
    fn unknown_version_is_rejected() {
        assert!(evaluate(&req(vec![ExportSource::Bible { version: "XYZ".into(), canon_ids: vec![1] }]), &Fake::new()).is_err());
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

    /// Text put on air in the Live Studio follows the same rule as every other export (livestream
    /// PLAN §3): the 40-section frame, the character cap and a citation that cannot be dropped.
    #[test]
    fn stream_exports_have_the_same_limits_and_a_mandatory_citation() {
        let stream = |sources| ExportRequest { kind: ExportKind::Stream, sources };
        let one = evaluate(&stream(vec![work(vec![(12, None)])]), &Fake::new()).unwrap();
        assert!(one.grant.citation_required);
        assert_eq!(one.grant.citation_for_block(7, 12), Some("Sozzini, Work – section 1"));
        let many = evaluate(&stream(sections(MAX_FRAMES as i64 + 1)), &Fake::new()).unwrap();
        let copy = evaluate(&req(sections(MAX_FRAMES as i64 + 1)), &Fake::new()).unwrap();
        assert!(many.grant.truncated);
        assert_eq!(many.units(), copy.units());
        assert_eq!(many.grant.citations.len(), copy.grant.citations.len());
        let long = evaluate(&stream(vec![work(vec![(11, None)])]), &Fake::new()).unwrap();
        assert!(long.grant.truncated && long.protected_chars <= PROTECTED_QUOTE_LIMIT);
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
    fn total_cap_per_action() {
        // 40 sections of 1,200 characters would be 48,000; the total cap is 30,000, the quote
        // crossing it is cut and the later ones are dropped.
        let mut f = Fake::new();
        f.work_len = 100_000_000;
        for sec in 100..140 {
            f.blocks.insert(3000 + sec, BlockInfo { section_id: sec, text: format!("{} ", "word").repeat(300) });
        }
        let sources: Vec<ExportSource> = (100..140).map(|sec| work(vec![(3000 + sec, None)])).collect();
        let e = evaluate(&req(sources), &f).unwrap();
        assert!(e.grant.truncated);
        assert!(e.protected_chars <= TOTAL_CHAR_LIMIT);
        assert!(e.protected_chars > TOTAL_CHAR_LIMIT - 2 * PROTECTED_QUOTE_LIMIT);
        assert!(granted_blocks(&e).len() < 40);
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

}
