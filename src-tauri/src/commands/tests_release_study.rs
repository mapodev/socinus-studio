//! Release tests of the study tools on the shipped content (docs/RELEASE.md, "Release tests"):
//! searches limited to a named range (`in:` in the search field, V040-ACCORDANCE #4) must agree
//! with the per-book distribution of the unlimited search, in every free edition, for words,
//! wildcards and Strong numbers; the protected RNT 1630 is searched in excerpts only.

use super::search::{bible_search, strong_search, Alt, AltKind, Scope, SearchQuery};
use crate::release_tests::content;

fn term(kind: AltKind, text: &str) -> SearchQuery {
    SearchQuery { all: vec![vec![Alt { kind, text: text.into() }]], ..Default::default() }
}

/// Romans and 1 Corinthians 1–4 as one named range.
fn range() -> Scope {
    Scope { ranges: Some(vec![[45_000_000, 45_999_999], [46_001_000, 46_004_999]]), ..Default::default() }
}

/// The same range, checked independently of `Scope`.
fn inside(canon: i64) -> bool {
    (45_000_000..=45_999_999).contains(&canon) || (46_001_000..=46_004_999).contains(&canon)
}

#[test]
fn release_search_in_a_named_range_agrees_with_the_book_distribution() {
    let Some(s) = content() else { return };
    for (edition, query) in [
        ("LUT1912", term(AltKind::Term, "Glauben")),
        ("ELB1905", term(AltKind::Prefix, "Gerecht")),
        ("KJV", term(AltKind::Wild, "faith*")),
        ("BSB", term(AltKind::Term, "grace")),
        ("PLBG", term(AltKind::Term, "wiara")),
    ] {
        let all = bible_search(&s, edition, &query, &Scope::default(), 0, 10, true).unwrap();
        let ranged = bible_search(&s, edition, &query, &range(), 0, 500, true).unwrap();
        let romans = all.by_book.iter().find(|b| b.book == 45).map_or(0, |b| b.count);
        assert!(romans > 0, "{edition}: no hit in Romans");
        assert!(ranged.total >= romans && ranged.total < all.total, "{edition}: range {} / Romans {romans} / all {}", ranged.total, all.total);
        assert_eq!(ranged.hits.len() as i64, ranged.total, "{edition}: one page holds the range");
        for h in &ranged.hits {
            assert!(inside(h.canon_id), "{edition}: hit {} outside the range", h.canon_id);
            assert!(h.segs.iter().any(|g| g.h), "{edition}: hit {} without highlight", h.canon_id);
        }
        let in_romans = ranged.hits.iter().filter(|h| h.book == 45).count() as i64;
        assert_eq!(in_romans, romans, "{edition}: Romans in the range vs. the distribution");
    }
    // Strong numbers (agape) with the same range in an edition with Strong tags.
    let all = strong_search(&s, "KJV", "NT", 26, &Scope::default(), 0, 10, true).unwrap();
    let ranged = strong_search(&s, "KJV", "NT", 26, &range(), 0, 500, true).unwrap();
    let romans = all.by_book.iter().find(|b| b.book == 45).map_or(0, |b| b.count);
    assert!(romans >= 8 && ranged.total >= romans && ranged.total < all.total, "G26: range {} / Romans {romans} / all {}", ranged.total, all.total);
    assert!(ranged.hits.iter().all(|h| inside(h.canon_id)));
    assert_eq!(ranged.hits.iter().filter(|h| h.book == 45).count() as i64, romans, "G26 in Romans");
}

#[test]
fn release_the_protected_rnt_is_searched_in_excerpts_within_the_range() {
    let Some(s) = content() else { return };
    let p = bible_search(&s, "RNT1630", &term(AltKind::Term, "Glauben"), &range(), 0, 50, true).unwrap();
    assert!(p.protected, "RNT hits are excerpts");
    assert!(!p.hits.is_empty());
    for h in &p.hits {
        assert!(inside(h.canon_id), "RNT hit {} outside the range", h.canon_id);
        let chars: usize = h.segs.iter().map(|g| g.t.chars().count()).sum();
        // `search::EXCERPT_RNT` (160 characters) plus the ellipses at both ends.
        assert!(chars <= 162, "RNT excerpt of {chars} characters");
    }
}
