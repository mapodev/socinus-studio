//! Robustness of the text-level helpers of the importers: random strings (biased towards the
//! characters the parsers branch on, mixed with multi-byte characters) must never panic. A panic
//! aborts the whole app in release builds (`panic = "abort"`), so a crafted file would otherwise
//! close Socinus Studio during an import (QA 0.4.0 R2-M1: `href="%aé"` in an EPUB).

use proptest::prelude::*;

use super::markup;
use super::readers::{epub, esword, html, office, osis, pdf, sword, text, theword, usfm};
use super::rich::{self, Block, Span};
use super::{query, refindex, sniff, writer};

/// Characters the helpers branch on, multi-byte letters (2, 3 and 4 bytes, combining marks, a
/// letter whose lower case is longer) and bidi/zero-width controls.
const PICKS: &[char] = &[
    '%', '&', ';', '#', 'x', '<', '>', '/', '=', '"', '\'', '\\', '{', '}', '[', ']', '(', ')', '*', '_', '-', '.', ',', ':', '!', '?', ' ', '\n', '\t', '\r', '0', '1', '2', '9',
    'a', 'f', 'A', 'F', 'K', 'o', 'l', 'H', 'G', 'W', 'S', 'v', 'é', 'ä', 'ł', 'ß', 'İ', 'Σ', 'ς', 'א', '\u{301}', '\u{a0}', '\u{202e}', '\u{200b}', '–', '…', '€', '😀', '\u{feff}', '\u{0}',
];

/// Fragments that steer into deeper branches (tags, entities, escapes, references).
const WORDS: &[&str] = &[
    "<p>", "</p>", "<a href=\"", "<br/>", "<S>", "<f>", "<!--", "-->", "<?xml", "?>", "&amp;", "&#x", "&#", "\\v ", "\\c ", "\\w ", "|strong=\"", "\\f ", "\\par ", "\\'e9", "{\\rtf1",
    "<WH", "<WG", "Kol 2,16", "1 Kor 13,4", "Joh 3,16-17", "V. 17", "Rz 5,8", "ch. ", "---\n", "\n---", "# ", "## ", "Kapitel ", "CHAPTER ", "IV. ", "1.2 ", "%a", "%2", "%é", "\u{fe}\u{ff}",
];

fn messy() -> impl Strategy<Value = String> {
    let piece = prop_oneof![
        4 => proptest::sample::select(PICKS).prop_map(String::from),
        2 => proptest::sample::select(WORDS).prop_map(String::from),
        1 => any::<char>().prop_map(String::from),
    ];
    proptest::collection::vec(piece, 0..48).prop_map(|v| v.concat())
}

/// A char boundary of `s` picked from `seed`.
fn boundary(s: &str, seed: usize) -> usize {
    let bounds: Vec<usize> = s.char_indices().map(|(i, _)| i).chain([s.len()]).collect();
    bounds[seed % bounds.len()]
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 600, failure_persistence: None, ..ProptestConfig::default() })]

    #[test]
    fn markup_helpers_never_panic(s in messy(), key in messy()) {
        let _ = markup::lex(&s);
        let _ = markup::attr(&s, &key);
        let _ = markup::attr(&s, "href");
        let _ = markup::decode_entities(&s);
        let _ = markup::hygiene(&s);
        let _ = markup::plain_of(&s);
        let _ = markup::collapse(&s);
        let _ = markup::parse_strong(&s, "NT");
        let _ = markup::word_ranges(&s);
        let _ = markup::mybible_verse(&s, "OT");
        let _ = markup::utf16_len(&s);
    }

    #[test]
    fn rich_converters_never_panic(s in messy()) {
        let link = |h: &str| super::readers::bible_link(h, |n| Some(n));
        let _ = rich::html_to_rich(&s, &link);
        let _ = rich::html_to_rich_tables(&s, &link, 50);
        let _ = rich::rtf_to_rich(&s);
        let _ = rich::markdown_to_rich(&s);
        let _ = rich::text_to_rich(&s);
    }

    #[test]
    fn reader_text_helpers_never_panic(s in messy(), base in messy(), seed in any::<usize>()) {
        let _ = epub::resolve(&base, &s);
        let _ = epub::percent_decode(&s);
        let _ = esword::body_of(&s);
        let _ = esword::verse(&s, "NT");
        let _ = esword::mysword_link(&s);
        let _ = theword::verse(&s, "NT");
        let _ = theword::body_of(s.as_bytes());
        let _ = sword::parse_conf(&s);
        let _ = sword::rtf_like(&s);
        let _ = sword::osis_fragment(&s, "NT");
        let _ = osis::osis_ref(&s);
        let _ = html::meta_of(&s);
        let _ = text::md_heading(&s);
        let _ = text::strip_front_matter(&s);
        let _ = text::chapter_line(&s);
        let _ = text::text_paragraphs(&s);
        let _ = usfm::tokens(&s);
        let _ = usfm::split_line(&s);
        let _ = usfm::attr_value(&s, "strong");
        let _ = pdf::mark_glyph(&s);
        let _ = pdf::pdf_string(s.as_bytes());
        let _ = pdf::paragraphs(&s);
        let _ = pdf::page_blocks(&s);
        let _ = pdf::spans_of(&s);
        let _ = office::short_line(&s);
        let _ = office::outline_line(&s);
        let _ = office::ref_safe_cut(&s, boundary(&s, seed));
        let block = Block { k: "p".into(), s: vec![Span { t: s.clone(), ..Span::default() }], ids: vec![] };
        let _ = office::split_long_block(block, 1 + seed % 40);
        let _ = office::docx_blocks(s.as_bytes(), Some(s.as_bytes()), None, None);
        let _ = office::odt_blocks(s.as_bytes(), Some(s.as_bytes()));
        let _ = super::readers::file_stem(&s);
        let _ = super::readers::norm_lang(&s);
    }

    #[test]
    fn search_and_detection_helpers_never_panic(s in messy(), q in messy(), seed in any::<usize>(), width in 0usize..200) {
        let _ = query::fts_query(&q);
        let _ = query::snippet(&s, &q, width);
        let (a, b) = (boundary(&s, seed), boundary(&s, seed / 7));
        let _ = refindex::snippet_around(&s, a.min(b), a.max(b));
        let _ = refindex::normalize_space(&s);
        let _ = sniff::decode_text(s.as_bytes());
        let _ = sniff::xml_root(&s);
        let _ = writer::fold_query(&s);
        let _ = writer::strong_topic(&s);
        let _ = super::clean_label(&s, 1 + seed % 80);
        let _ = super::clean_label_multiline(&s, 1 + seed % 80);
        let _ = super::canon::book_by_name(&s);
    }

    #[test]
    fn reference_linking_never_panics(s in messy()) {
        use crate::audit::{check::Context, DocLang, PsalmNumbering};
        for lang in [DocLang::De, DocLang::En, DocLang::Pl, DocLang::La] {
            let ctx = Context::new(lang, PsalmNumbering::Hebrew, &[], crate::mcp::refs::Lang::En);
            let mut b = Block { k: "p".into(), s: vec![Span { t: s.clone(), ..Span::default() }], ids: vec![] };
            let _ = super::reflink::link_block(&mut b, &ctx, lang.tables(), &mut Default::default());
        }
        let _ = super::reflink::doc_lang("", &s);
    }

    #[test]
    fn decode_text_never_panics_on_bytes(b in proptest::collection::vec(any::<u8>(), 0..256)) {
        let _ = sniff::decode_text(&b);
        let _ = pdf::pdf_string(&b);
        let _ = theword::body_of(&b);
    }
}

/// The finding itself: a percent sign followed by a multi-byte character.
#[test]
fn epub_href_with_percent_before_multibyte_char() {
    assert_eq!(epub::resolve("OEBPS/a.xhtml", "%aé.xhtml"), "OEBPS/%aé.xhtml");
    assert_eq!(epub::resolve("OEBPS/a.xhtml", "b%C3%A9.xhtml"), "OEBPS/bé.xhtml");
    assert_eq!(epub::resolve("a.xhtml", "%é"), "%é");
}
