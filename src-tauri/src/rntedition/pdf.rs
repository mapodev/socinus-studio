//! PDF of the RNT reading edition: the data document for the Typst template `rnt-edition.typ`
//! (title page with source and licence, contents, the edition's front matter, books with running
//! heads and page numbers).

use serde_json::{json, Value};
use typst_layout::PagedDocument;

use super::{labels, scope_title, Book, Edition, NotePlacement, Piece, VerseNumbers};
use crate::content::Result;

/// The Typst template (imports `common.typ` like every PDF template).
pub const TEMPLATE: &str = include_str!("../pdf/templates/rnt-edition.typ");

fn numbers(v: VerseNumbers) -> &'static str {
    match v {
        VerseNumbers::Inline => "inline",
        VerseNumbers::Superscript => "superscript",
        VerseNumbers::None => "none",
    }
}

fn notes(n: NotePlacement) -> &'static str {
    match n {
        NotePlacement::Footnotes => "footnotes",
        NotePlacement::Endnotes => "endnotes",
        NotePlacement::None => "none",
    }
}

fn verse_json(v: &super::Verse, notes_on: bool) -> Value {
    let pieces: Vec<Value> = v
        .pieces
        .iter()
        .filter_map(|p| match p {
            Piece::Text { t, i } => Some(json!({ "k": "text", "t": t, "i": i })),
            Piece::Note { n } if notes_on => Some(json!({ "k": "note", "n": n })),
            Piece::Note { .. } => None,
        })
        .collect();
    json!({ "n": v.n, "pieces": pieces })
}

/// A book as blocks: headings and paragraphs (one verse per paragraph without paragraphing).
fn book_json(e: &Edition, b: &Book) -> Value {
    let notes_on = e.layout.notes != NotePlacement::None;
    let chapters: Vec<Value> = b
        .chapters
        .iter()
        .map(|ch| {
            let mut blocks: Vec<Value> = Vec::new();
            let mut para: Vec<Value> = Vec::new();
            for v in &ch.verses {
                if !v.headings.is_empty() || !e.layout.paragraphs || v.para {
                    if !para.is_empty() {
                        blocks.push(json!({ "k": "para", "verses": std::mem::take(&mut para) }));
                    }
                }
                for (kind, text) in &v.headings {
                    blocks.push(json!({ "k": "heading", "kind": kind, "text": text }));
                }
                para.push(verse_json(v, notes_on));
            }
            if !para.is_empty() {
                blocks.push(json!({ "k": "para", "verses": para }));
            }
            json!({ "n": ch.n, "blocks": blocks })
        })
        .collect();
    let notes: Vec<Value> = if notes_on { b.notes.iter().map(|n| json!({ "label": n.label, "text": n.text })).collect() } else { Vec::new() };
    json!({ "id": b.id, "name": b.name, "chapters": chapters, "notes": notes })
}

/// The data document of the template.
pub fn document(e: &Edition) -> Value {
    let l = labels(e.lang);
    let title = scope_title(e);
    json!({
        "template": "rntEdition",
        "lang": e.lang.code(),
        "labels": l,
        "options": {
            "paper": e.layout.paper.typst_name(),
            "margin": 20.0,
            "fontSize": e.layout.font_size(),
            "columns": e.layout.columns(),
            "toc": true,
        },
        "kind": l["kind"],
        "title": title,
        "subtitle": l["subtitle"],
        // No date: the same request gives the same bytes.
        "date": "",
        "truncated": false,
        "limited": false,
        "sources": { "versions": [], "extra": [], "works": false },
        "body": {
            "edition": e.meta.title,
            "textLang": e.meta.text_lang,
            "attribution": e.meta.attribution,
            "license": e.meta.license,
            "numbers": numbers(e.layout.verse_numbers),
            "notes": notes(e.layout.notes),
            "paragraphs": e.layout.paragraphs,
            "front": e.front,
            "books": e.books.iter().map(|b| book_json(e, b)).collect::<Vec<_>>(),
        },
    })
}

/// Typesets the edition.
pub fn typeset(e: &Edition) -> Result<PagedDocument> {
    crate::pdf::typeset_source(TEMPLATE, &document(e))
}
