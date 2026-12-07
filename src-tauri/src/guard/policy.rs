//! Ausgaberegel (Port von `exportPolicy.ts` der Socinus Bible, ADR 0010 dort).
//!
//! - **Frei** sind Luther 1912, KJV, BSB, Elberfelder 1905, Biblia Gdańska und die Septuaginta: keine
//!   Grenze, keine Zählung. Bei der Septuaginta (Modul) hängt die Quelle trotzdem immer an.
//! - **Geschützt** sind das Rakower NT 1630 und die Werke. Je Aktion: mehrere, auch nicht
//!   zusammenhängende Verse bzw. Zitate aus **einem** Kapitel bzw. **einem** Abschnitt;
//!   RNT höchstens [`RNT_VERSE_LIMIT`] Verse und [`RNT_CHAR_LIMIT`] Zeichen, Werke höchstens
//!   [`PROTECTED_QUOTE_LIMIT`] Zeichen. Was darüber hinausgeht, fällt weg bzw. wird an einer
//!   Wortgrenze gekürzt (`truncated`). Die Quelle hängt immer an.
//!
//! Zeichen zählen als Unicode-Skalarwerte (Rust `char`); für Text ohne Zeichen außerhalb der BMP
//! entspricht das den Indizes von JavaScript-Strings.
//!
//! Reine Logik ohne Speicher: Die Inhalte liefert ein [`Lookup`], die Mengenbremse liegt in `throttle`.

use std::collections::HashSet;

use super::{ExportGrant, ExportRequest, ExportSource};
use crate::content::{ContentError, Result};

/// Höchstlänge eines geschützten Zitats aus Werken je Aktion (wie die App).
pub const PROTECTED_QUOTE_LIMIT: usize = 1200;
/// Höchstzahl der Verse des Rakower NT je Aktion.
pub const RNT_VERSE_LIMIT: usize = 12;
/// Höchstzahl der Zeichen aus dem Rakower NT je Aktion.
pub const RNT_CHAR_LIMIT: usize = 1500;
/// Zeichen je Einheit der Mengenbremse.
pub const EXPORT_UNIT_CHARS: usize = 600;

/// Gemeinfreie bzw. freie Ausgaben (Code wie in `version.code`).
pub const FREE_VERSIONS: [&str; 7] = ["LUT1912", "KJV", "BSB", "ELB1905", "PLBG", "M_LXXG", "M_LXXE"];
/// Geschützte Bibelausgaben.
pub const PROTECTED_VERSIONS: [&str; 1] = ["RNT1630"];

/// Ob eine Bibelausgabe geschützt ist. Unbekannte Codes gelten als Fehler, nicht als frei.
pub fn version_protection(code: &str) -> Result<bool> {
    if PROTECTED_VERSIONS.contains(&code) {
        Ok(true)
    } else if FREE_VERSIONS.contains(&code) {
        Ok(false)
    } else {
        Err(ContentError::Other(format!("Ausgabe {code} unbekannt")))
    }
}

/// Module (Septuaginta): frei, aber immer mit Quelle.
fn is_module(code: &str) -> bool {
    code.starts_with("M_")
}

/// Ein Werkblock, wie die Regel ihn braucht.
#[derive(Debug, Clone)]
pub struct BlockInfo {
    pub section_id: i64,
    pub text: String,
}

/// Zugriff auf die Inhalte, den die Regel braucht (im Programm: `ContentStore`, in Tests: Attrappe).
pub trait Lookup {
    /// Länge (Zeichen) eines Verses einer Ausgabe; `None`, wenn es ihn nicht gibt.
    fn verse_len(&self, version: &str, canon_id: i64) -> Option<usize>;
    /// Block eines Werks; `None`, wenn es ihn nicht gibt oder er nicht zum Werk gehört.
    fn block(&self, work_id: i64, block_id: i64) -> Option<BlockInfo>;
    /// Quellenangabe eines Abschnitts („Autor, Titel – Abschnitt“).
    fn work_citation(&self, work_id: i64, section_id: i64) -> Option<String>;
    /// Voller Titel einer Ausgabe.
    fn version_title(&self, code: &str) -> Option<String>;
}

/// Ergebnis der Regel vor der Mengenbremse.
#[derive(Debug, Clone)]
pub struct Evaluation {
    pub grant: ExportGrant,
    /// Zeichen geschützten Texts im erlaubten Umfang (0: nichts Geschütztes).
    pub protected_chars: usize,
    pub has_protected: bool,
}

impl Evaluation {
    /// Einheiten der Mengenbremse: je angefangene 600 Zeichen eine, mindestens eine.
    pub fn units(&self) -> u32 {
        if !self.has_protected {
            return 0;
        }
        (self.protected_chars.div_ceil(EXPORT_UNIT_CHARS)).max(1) as u32
    }
}

/// Der eine Kapitel- bzw. Abschnittsrahmen, aus dem eine Aktion geschützten Text nehmen darf.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Frame {
    RntChapter(i64),
    Section { work_id: i64, section_id: i64 },
}

/// Kürzt `text[start..end)` (Zeichen) auf höchstens `budget` Zeichen, möglichst an einer Wortgrenze.
/// Liefert das neue Ende. Platz für „ …“ bleibt frei, damit der Text samt Auslassung die Grenze hält.
pub fn cut_at_word(chars: &[char], start: usize, end: usize, budget: usize) -> usize {
    if end - start <= budget {
        return end;
    }
    let room = budget.saturating_sub(2).max(1);
    let hard = start + room;
    // Letzte Leerstelle innerhalb des Raums, aber nicht in der ersten Hälfte.
    let mut cut = hard;
    let mut i = hard;
    while i > start + room / 2 {
        if chars[i].is_whitespace() {
            cut = i;
            break;
        }
        i -= 1;
    }
    // Leerraum am Ende fällt weg.
    while cut > start + 1 && chars[cut - 1].is_whitespace() {
        cut -= 1;
    }
    cut
}

/// Wendet die Ausgaberegel an (ohne Mengenbremse).
pub fn evaluate(request: &ExportRequest, lookup: &dyn Lookup) -> Result<Evaluation> {
    if request.sources.is_empty() {
        return Err(ContentError::Other("leerer Export".into()));
    }
    let mut frame: Option<Frame> = None;
    let mut out: Vec<ExportSource> = Vec::new();
    let mut truncated = false;
    let mut rnt_verses = 0usize;
    let mut rnt_chars = 0usize;
    let mut work_chars = 0usize;
    let mut citations: Vec<String> = Vec::new();
    let mut has_protected = false;
    let mut needs_citation = false;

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
                        .ok_or_else(|| ContentError::Other(format!("Vers {id} in {version} nicht gefunden")))?;
                    let chapter = Frame::RntChapter(id / 1000);
                    match frame {
                        None => frame = Some(chapter),
                        Some(f) if f == chapter => {}
                        Some(_) => {
                            truncated = true;
                            continue;
                        }
                    }
                    if rnt_verses + 1 > RNT_VERSE_LIMIT || rnt_chars + len > RNT_CHAR_LIMIT {
                        truncated = true;
                        continue;
                    }
                    rnt_verses += 1;
                    rnt_chars += len;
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
                        .ok_or_else(|| ContentError::Other(format!("Block {block_id} gehört nicht zu Werk {work_id}")))?;
                    let section = Frame::Section { work_id: *work_id, section_id: block.section_id };
                    match frame {
                        None => frame = Some(section),
                        Some(f) if f == section => {}
                        Some(_) => {
                            truncated = true;
                            continue;
                        }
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
                    let budget = PROTECTED_QUOTE_LIMIT.saturating_sub(work_chars);
                    if budget == 0 {
                        truncated = true;
                        continue;
                    }
                    let new_end = cut_at_word(&chars, start, end, budget);
                    if new_end < end {
                        truncated = true;
                    }
                    work_chars += new_end - start;
                    kept.push((block_id, Some((start as u32, new_end as u32))));
                }
                if !kept.is_empty() {
                    has_protected = true;
                    needs_citation = true;
                    if let Some(Frame::Section { section_id, .. }) = frame {
                        let c = lookup.work_citation(*work_id, section_id).unwrap_or_else(|| format!("Werk {work_id}"));
                        if !citations.contains(&c) {
                            citations.push(c);
                        }
                    }
                    out.push(ExportSource::Work { work_id: *work_id, blocks: kept });
                }
            }
        }
    }

    if out.is_empty() {
        return Err(ContentError::Other("nichts zu exportieren".into()));
    }
    let citation = if needs_citation { Some(citations.join("; ")) } else { None };
    Ok(Evaluation {
        grant: ExportGrant { sources: out, truncated, citation_required: needs_citation, citation },
        protected_chars: rnt_chars + work_chars,
        has_protected,
    })
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::guard::ExportKind;
    use std::collections::HashMap;

    /// Attrappe: RNT-Verse mit fester Länge, Werk 7 mit Abschnitten 1 und 2.
    pub struct Fake {
        pub verse_len: usize,
        pub blocks: HashMap<i64, BlockInfo>,
    }

    impl Fake {
        pub fn new() -> Fake {
            let mut blocks = HashMap::new();
            let long: String = (0..400).map(|i| format!("wort{i} ")).collect();
            blocks.insert(10, BlockInfo { section_id: 1, text: "Erster Absatz im ersten Abschnitt.".into() });
            blocks.insert(11, BlockInfo { section_id: 1, text: long.clone() });
            blocks.insert(12, BlockInfo { section_id: 1, text: "Dritter Absatz.".into() });
            blocks.insert(20, BlockInfo { section_id: 2, text: "Anderer Abschnitt.".into() });
            Fake { verse_len: 100, blocks }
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
            Some(format!("Sozzini, Werk – Abschnitt {section_id}"))
        }
        fn version_title(&self, code: &str) -> Option<String> {
            Some(match code {
                "RNT1630" => "Das Neue Testament (Raków 1630)".into(),
                other => other.into(),
            })
        }
    }

    fn req(sources: Vec<ExportSource>) -> ExportRequest {
        ExportRequest { kind: ExportKind::Copy, sources }
    }

    fn rnt(ids: Vec<i64>) -> ExportSource {
        ExportSource::Bible { version: "RNT1630".into(), canon_ids: ids }
    }

    #[test]
    fn free_bible_is_unlimited_and_uncounted() {
        let ids: Vec<i64> = (1..=176).map(|v| 19_119_000 + v).collect();
        let e = evaluate(&req(vec![ExportSource::Bible { version: "LUT1912".into(), canon_ids: ids.clone() }]), &Fake::new()).unwrap();
        assert!(!e.grant.truncated);
        assert_eq!(e.units(), 0);
        assert!(e.grant.citation.is_none());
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
    }

    #[test]
    fn rnt_verse_limit_truncates() {
        let ids: Vec<i64> = (1..=20).map(|v| 43_003_000 + v).collect();
        let e = evaluate(&req(vec![rnt(ids)]), &Fake::new()).unwrap();
        assert!(e.grant.truncated);
        match &e.grant.sources[0] {
            ExportSource::Bible { canon_ids, .. } => assert_eq!(canon_ids.len(), RNT_VERSE_LIMIT),
            _ => panic!(),
        }
    }

    #[test]
    fn rnt_char_limit_truncates() {
        let mut f = Fake::new();
        f.verse_len = 390;
        let ids: Vec<i64> = (1..=6).map(|v| 43_003_000 + v).collect();
        let e = evaluate(&req(vec![rnt(ids)]), &f).unwrap();
        assert!(e.grant.truncated);
        assert_eq!(e.protected_chars, 3 * 390);
    }

    #[test]
    fn rnt_second_chapter_is_dropped() {
        let e = evaluate(&req(vec![rnt(vec![43_003_016, 43_004_001]), rnt(vec![43_003_017])]), &Fake::new()).unwrap();
        assert!(e.grant.truncated);
        let all: Vec<i64> = e
            .grant
            .sources
            .iter()
            .flat_map(|s| match s {
                ExportSource::Bible { canon_ids, .. } => canon_ids.clone(),
                _ => vec![],
            })
            .collect();
        assert_eq!(all, vec![43_003_016, 43_003_017]);
    }

    #[test]
    fn work_quotes_from_one_section_pass_and_others_drop() {
        let e = evaluate(
            &req(vec![ExportSource::Work { work_id: 7, blocks: vec![(10, Some((0, 6))), (12, None), (20, None)] }]),
            &Fake::new(),
        )
        .unwrap();
        assert!(e.grant.truncated, "Block aus Abschnitt 2 muss wegfallen");
        match &e.grant.sources[0] {
            ExportSource::Work { blocks, .. } => assert_eq!(blocks, &vec![(10, Some((0, 6))), (12, Some((0, 15)))]),
            _ => panic!(),
        }
        assert_eq!(e.grant.citation.as_deref(), Some("Sozzini, Werk – Abschnitt 1"));
    }

    #[test]
    fn long_work_quote_is_cut_at_word_boundary() {
        let f = Fake::new();
        let e = evaluate(&req(vec![ExportSource::Work { work_id: 7, blocks: vec![(11, None)] }]), &f).unwrap();
        assert!(e.grant.truncated);
        let (start, end) = match &e.grant.sources[0] {
            ExportSource::Work { blocks, .. } => blocks[0].1.unwrap(),
            _ => panic!(),
        };
        assert_eq!(start, 0);
        assert!((end as usize) <= PROTECTED_QUOTE_LIMIT - 2);
        let text: Vec<char> = f.blocks[&11].text.chars().collect();
        assert!(!text[end as usize - 1].is_whitespace());
        assert!(text[end as usize].is_whitespace(), "Schnitt an Wortgrenze");
        assert_eq!(e.units(), 2);
    }

    #[test]
    fn work_ranges_are_clamped() {
        let e = evaluate(&req(vec![ExportSource::Work { work_id: 7, blocks: vec![(12, Some((5, 9999)))] }]), &Fake::new()).unwrap();
        match &e.grant.sources[0] {
            ExportSource::Work { blocks, .. } => assert_eq!(blocks[0].1, Some((5, 15))),
            _ => panic!(),
        }
    }

    #[test]
    fn foreign_block_is_rejected() {
        assert!(evaluate(&req(vec![ExportSource::Work { work_id: 8, blocks: vec![(10, None)] }]), &Fake::new()).is_err());
    }

    #[test]
    fn rnt_and_work_in_one_action_keep_only_the_first_frame() {
        let e = evaluate(
            &req(vec![rnt(vec![43_003_016]), ExportSource::Work { work_id: 7, blocks: vec![(10, None)] }]),
            &Fake::new(),
        )
        .unwrap();
        assert!(e.grant.truncated);
        assert_eq!(e.grant.sources.len(), 1);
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
