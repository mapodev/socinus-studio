//! Markdown and plain-text books. Markdown splits into sections at `#`/`##` headings (deeper
//! headings stay inside the section); plain text splits at chapter-like lines ("Kapitel 3",
//! "Chapter IV", "Rozdział 2", all-caps lines) or, without such lines, every 60 paragraphs.

use std::path::Path;

use crate::modules::markup::collapse;
use crate::modules::readers::office::{emit_sections, first_line_title, infer_headings, looks_of, opening_title};
use crate::modules::rich::{markdown_to_rich, plain, text_to_rich, RichBuilder, MAX_DOCUMENT_CHARS};
use crate::modules::sniff::decode_text;
use crate::modules::writer::{Meta, SectionEntry, Sink};
use crate::modules::{ModuleError, Result};

const MAX_TEXT: u64 = 256 * 1024 * 1024;
/// Most paragraphs looked at for outline headings (one block each).
const MAX_LINES: usize = 2_000_000;

fn load(path: &Path) -> Result<String> {
    Ok(decode_text(&crate::modules::read_source(path, MAX_TEXT, "text file")?).replace("\r\n", "\n"))
}

pub(crate) fn md_heading(line: &str) -> Option<(i64, &str)> {
    let t = line.trim_start();
    let hashes = t.chars().take_while(|&c| c == '#').count();
    ((1..=2).contains(&hashes) && t[hashes..].starts_with(' ')).then(|| (hashes as i64, crate::modules::rich::heading_text(&t[hashes..])))
}

pub fn probe(path: &Path) -> Result<Meta> {
    let text = load(path)?;
    let mut meta = Meta::default();
    // YAML front matter (title/author/lang/license) or the first level-1 heading.
    if let Some(rest) = text.strip_prefix("---\n") {
        if let Some(end) = rest.find("\n---") {
            for line in rest[..end].lines() {
                if let Some((k, v)) = line.split_once(':') {
                    let v = v.trim().trim_matches(['"', '\'']).to_string();
                    match k.trim().to_ascii_lowercase().as_str() {
                        "title" => meta.title = v,
                        "author" => meta.author = v,
                        "lang" | "language" => meta.lang = v,
                        "license" | "rights" | "copyright" => meta.license = v,
                        "description" => meta.description = v,
                        _ => {}
                    }
                }
            }
        }
    }
    if meta.title.is_empty() {
        if let Some((1, h)) = text.lines().take(200).find_map(md_heading) {
            meta.title = h.to_string();
        }
    }
    // Project Gutenberg texts name the work in a header ("Title: …", "Author: …").
    if meta.title.is_empty() && text.lines().take(5).any(|l| l.contains("Project Gutenberg")) {
        for line in text.lines().take(80).take_while(|l| !l.starts_with("*** START")) {
            let Some((k, v)) = line.split_once(": ") else { continue };
            let v = v.trim().to_string();
            match k {
                "Title" if meta.title.is_empty() => meta.title = v,
                "Author" if meta.author.is_empty() => meta.author = v,
                "Language" if meta.lang.is_empty() => {
                    meta.lang = match v.as_str() {
                        "English" => "en",
                        "German" => "de",
                        "Polish" => "pl",
                        "Latin" => "la",
                        _ => "",
                    }
                    .to_string()
                }
                _ => {}
            }
        }
    }
    Ok(meta)
}

pub(crate) fn strip_front_matter(text: &str) -> &str {
    if let Some(rest) = text.strip_prefix("---\n") {
        if let Some(end) = rest.find("\n---") {
            return rest[end + 4..].trim_start_matches(|c| c != '\n').trim_start_matches('\n');
        }
    }
    text
}

pub fn read_markdown(path: &Path, meta: &Meta, sink: &mut dyn Sink) -> Result<()> {
    let text = load(path)?;
    let text = strip_front_matter(&text);
    let mut sections: Vec<(i64, String, String)> = Vec::new();
    let mut current: (i64, String, String) = (1, meta.title.clone(), String::new());
    // Bytes of `current.2` taken by its heading line.
    let mut head = 0;
    let mut fence = false;
    for line in text.lines() {
        if line.trim_start().starts_with("```") {
            fence = !fence;
        }
        if !fence {
            if let Some((level, h)) = md_heading(line) {
                // A section holding nothing but its heading is dropped when it only repeats the
                // book's title ("# Title" right before the first "##").
                if !current.2[head..].trim().is_empty() || current.1 != meta.title {
                    sections.push(std::mem::take(&mut current));
                }
                // The heading line opens the body as well: references in it are linked like any
                // text, and the reader shows it as the section's title. The title is its text as
                // shown (emphasis, escapes and links resolved), so the two are the same.
                let shown = plain(&markdown_to_rich(line));
                let title = if shown.trim().is_empty() { h.to_string() } else { shown.trim().to_string() };
                current = (level, title, format!("{line}\n"));
                head = current.2.len();
                continue;
            }
        }
        current.2.push_str(line);
        current.2.push('\n');
    }
    sections.push(current);
    emit(sections, sink)
}

pub(crate) fn chapter_line(line: &str) -> bool {
    let t = line.trim();
    if t.is_empty() || t.chars().count() > 80 {
        return false;
    }
    let lower = t.to_lowercase();
    let words = ["kapitel ", "chapter ", "rozdział ", "buch ", "book ", "księga ", "teil ", "part ", "część "];
    if words.iter().any(|w| lower.starts_with(w)) {
        return true;
    }
    // A line of a contents list ("FARM LABORERS, 149"), a byline going on ("BY A. NOBODY,") or a
    // marker line ("*** START OF … ***") is no heading.
    let page = t.trim_end_matches(|c: char| c.is_ascii_digit());
    if t.ends_with(',') || t.starts_with("***") || (page.len() < t.len() && page.trim_end().ends_with([',', '.'])) {
        return false;
    }
    let letters: Vec<char> = t.chars().filter(|c| c.is_alphabetic()).collect();
    // More digits than letters: a number ("ISBN 978-83-288-7205-9"), no heading.
    let digits = t.chars().filter(char::is_ascii_digit).count();
    letters.len() >= 4 && letters.len() >= digits && letters.iter().all(|c| c.is_uppercase())
}

/// Paragraphs of a plain text: separated by blank lines, or one per line when the text has
/// (almost) no blank lines but long lines ("Save as plain text" of Word and TextEdit writes a
/// paragraph per line), so a long document is not one paragraph cut at the size limit.
pub(crate) fn text_paragraphs(text: &str) -> Vec<&str> {
    // A line of spaces separates paragraphs as well (Project Gutenberg texts).
    let mut paras: Vec<&str> = Vec::new();
    let (mut start, mut end, mut pos) = (None, 0, 0);
    for line in text.split_inclusive('\n') {
        let l = line.trim_end_matches('\n');
        if l.trim().is_empty() {
            if let Some(s) = start.take() {
                paras.push(&text[s..end]);
            }
        } else {
            start.get_or_insert(pos);
            end = pos + l.len();
        }
        pos += line.len();
    }
    if let Some(s) = start {
        paras.push(&text[s..end]);
    }
    let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    let long = lines.iter().filter(|l| l.chars().count() > 100).count();
    if lines.len() > 1 && paras.len() * 4 < lines.len() && long * 4 >= lines.len() {
        return lines;
    }
    paras
}

/// A heading underlined in a plain text ("Title" over "=====", "Part" over "-----", as Markdown
/// and many notes write it): its level (1 for `=`, 2 for `-`) and its text.
fn underlined(p: &str) -> Option<(i64, &str)> {
    let (text, rule) = p.rsplit_once('\n')?;
    let rule = rule.trim();
    let level = match rule.chars().next()? {
        '=' => 1,
        '-' => 2,
        _ => return None,
    };
    let text = text.trim();
    (rule.chars().count() >= 3 && rule.chars().all(|c| c == rule.chars().next().unwrap_or(' ')) && !text.is_empty() && !text.contains('\n') && text.chars().count() <= 120)
        .then_some((level, text))
}

pub fn read_text(path: &Path, meta: &Meta, sink: &mut dyn Sink) -> Result<()> {
    let text = load(path)?;
    let paras = text_paragraphs(&text);
    let marked = paras.iter().filter(|p| !p.contains('\n') && chapter_line(p)).count() >= 2;
    // Underlined headings, in order: (level, index of their block). The block is remembered as
    // it is written, not looked up by its text afterwards: the builder drops invisible characters
    // (soft hyphens) that the text keeps, and a search for a heading that is never found would
    // scan the rest of the document once per heading.
    let mut heads: Vec<(i64, usize)> = Vec::new();
    let mut rb = RichBuilder::with_limit(MAX_DOCUMENT_CHARS);
    for p in paras.iter().take(MAX_LINES) {
        rb.block("p");
        match underlined(p) {
            Some((level, title)) => {
                let at = rb.blocks_done();
                rb.text(title);
                // Close the heading's block now: it is kept only when it holds visible text.
                rb.block("p");
                if rb.blocks_done() > at {
                    heads.push((level, at));
                }
            }
            None => rb.text(p),
        }
    }
    let truncated = rb.truncated || paras.len() > MAX_LINES;
    let mut blocks = rb.finish();
    // An underlined first line is the title as well.
    let title = match paras.first().and_then(|p| underlined(p)) {
        Some((_, t)) => Some(collapse(t)),
        None => first_line_title(&blocks),
    };
    if let Some(t) = &title {
        sink.title_hint(t);
    }
    // A text typed with numbered outline lines ("1. EINLEITUNG: …", "Kapitel 2 – …") or underlined
    // headings is split at them like a Word document.
    if !marked || !heads.is_empty() {
        let looks = looks_of(&blocks);
        let written = blocks.len();
        infer_headings(&mut blocks, &looks);
        // Underlined headings are headings whatever else the text has (outline lines below them).
        // Plain-text blocks carry no bold or sizes, so `infer_headings` merges none of them and the
        // remembered indices stay valid; should it ever merge, they are not trusted.
        if blocks.len() == written {
            for &(level, i) in &heads {
                if blocks[i].k == "p" {
                    blocks[i].k = if level == 1 { "h1" } else { "h2" }.into();
                }
            }
        }
        if blocks.iter().any(|b| b.k == "h1" || b.k == "h2") {
            if truncated {
                sink.truncated();
            }
            return emit_sections(blocks, &opening_title(path, meta, title), Vec::new(), "", sink);
        }
    }
    let mut sections: Vec<(i64, String, String)> = Vec::new();
    // The text before the first chapter line is named like the opening of a structured document
    // (its first line when the book is named after its file, as a pasted text is).
    let mut current: (i64, String, String) = (1, opening_title(path, meta, title), String::new());
    let mut count = 0;
    for p in paras {
        let split = if marked { !p.trim().contains('\n') && chapter_line(p) } else { count >= 60 };
        if split {
            if !current.2.trim().is_empty() {
                sections.push(std::mem::take(&mut current));
            }
            let title = if marked { collapse(p) } else { collapse(p).chars().take(60).collect() };
            current = (1, title, String::new());
            count = 0;
            if marked {
                continue;
            }
        }
        current.2.push_str(p);
        current.2.push_str("\n\n");
        count += 1;
    }
    sections.push(current);
    emit_plain(sections, sink)
}

fn emit(sections: Vec<(i64, String, String)>, sink: &mut dyn Sink) -> Result<()> {
    let total = sections.len() as u64;
    let mut any = false;
    for (i, (level, title, body)) in sections.into_iter().enumerate() {
        let blocks = markdown_to_rich(&body);
        if blocks.is_empty() && title.is_empty() {
            continue;
        }
        let id = sink.section(SectionEntry { level, title: title.clone(), anchor: None, page: None, body: blocks })?;
        sink.toc(level, &title, id, None);
        sink.progress(i as u64 + 1, total);
        any = true;
    }
    if !any {
        return Err(ModuleError::new("empty", "no text"));
    }
    Ok(())
}

fn emit_plain(sections: Vec<(i64, String, String)>, sink: &mut dyn Sink) -> Result<()> {
    let mut any = false;
    for (level, title, body) in sections {
        let blocks = text_to_rich(&body);
        if blocks.is_empty() {
            continue;
        }
        let id = sink.section(SectionEntry { level, title: title.clone(), anchor: None, page: None, body: blocks })?;
        sink.toc(level, &title, id, None);
        any = true;
    }
    if !any {
        return Err(ModuleError::new("empty", "no text"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A Project Gutenberg text: header with title and author, lines of spaces between
    /// paragraphs, a contents list in capitals.
    #[test]
    fn gutenberg_text() {
        let dir = std::env::temp_dir().join(format!("sz-txt-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("pg1.txt");
        let text = "The Project Gutenberg eBook of Talks\r\n    \r\nThis eBook is for the use of anyone.\r\n\r\nTitle: Talks to Farmers\r\n\r\nAuthor: C. H. Spurgeon\r\n\r\nLanguage: English\r\n\r\n*** START OF THE PROJECT GUTENBERG EBOOK TALKS ***\r\n\r\nCONTENTS\r\n\r\nTHE SLUGGARD'S FARM, 1\r\n\r\nBY A NOBODY,\r\n  \r\nTHE SLUGGARD'S FARM.\r\n\r\nFirst line of a paragraph\r\nand its second line.\r\n   \r\nThe next paragraph.\r\n";
        std::fs::write(&path, text).unwrap();
        let meta = probe(&path).unwrap();
        assert_eq!((meta.title.as_str(), meta.author.as_str(), meta.lang.as_str()), ("Talks to Farmers", "C. H. Spurgeon", "en"));
        let loaded = load(&path).unwrap();
        let paras = text_paragraphs(&loaded);
        assert_eq!(paras[0], "The Project Gutenberg eBook of Talks");
        assert!(paras.contains(&"First line of a paragraph\nand its second line."), "{paras:?}");
        assert!(paras.contains(&"The next paragraph."), "{paras:?}");
        assert!(chapter_line("THE SLUGGARD'S FARM.") && chapter_line("CONTENTS"));
        assert!(!chapter_line("THE SLUGGARD'S FARM, 1") && !chapter_line("BY A NOBODY,") && !chapter_line("*** START OF THE PROJECT GUTENBERG EBOOK TALKS ***"));
        // A caption with a chapter number stays.
        assert!(chapter_line("LUKE 2"));
        assert!(!chapter_line("ISBN 978-83-288-7205-9"));
        std::fs::remove_dir_all(&dir).ok();
    }

    /// Collects the sections a reader writes (level and title).
    #[derive(Default)]
    struct Sections(Vec<(i64, String)>);

    impl Sink for Sections {
        fn verse(&mut self, _: i64, _: i64, _: i64, _: crate::modules::markup::VerseOut) -> Result<()> {
            Ok(())
        }
        fn book_name(&mut self, _: i64, _: &str, _: &str) {}
        fn commentary(&mut self, _: crate::modules::writer::CommentaryEntry) -> Result<()> {
            Ok(())
        }
        fn dict(&mut self, _: crate::modules::writer::DictEntry) -> Result<()> {
            Ok(())
        }
        fn xref(&mut self, _: crate::modules::writer::XrefEntry) -> Result<()> {
            Ok(())
        }
        fn devotion(&mut self, _: crate::modules::writer::DevotionEntry) -> Result<()> {
            Ok(())
        }
        fn section(&mut self, e: SectionEntry) -> Result<i64> {
            self.0.push((e.level, e.title));
            Ok(self.0.len() as i64)
        }
        fn toc(&mut self, _: i64, _: &str, _: i64, _: Option<&str>) {}
        fn skip(&mut self, _: i64) {}
        fn truncated(&mut self) {}
        fn progress(&mut self, _: u64, _: u64) {}
    }

    fn read_temp(name: &str, text: &str) -> Vec<(i64, String)> {
        let dir = std::env::temp_dir().join(format!("sz-txt-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(format!("{name}.txt"));
        std::fs::write(&path, text).unwrap();
        let mut sink = Sections::default();
        read_text(&path, &Meta::default(), &mut sink).unwrap();
        std::fs::remove_dir_all(&dir).ok();
        sink.0
    }

    /// Underlined headings become sections, each at its own place (an earlier paragraph with the
    /// same words stays a paragraph).
    #[test]
    fn underlined_headings_mark_their_own_block() {
        let text = "Opening line\n\nPart\n\nPart\n=====\n\nBody one.\n\nSub\u{ad}part\n-----\n\nBody two.\n";
        let sections = read_temp("under", text);
        let titles: Vec<(i64, &str)> = sections.iter().map(|(l, t)| (*l, t.as_str())).collect();
        assert_eq!(titles, vec![(1, "Opening line"), (1, "Part"), (2, "Subpart")], "{sections:?}");
    }

    /// Security review 0.4.0: a crafted text of many underlined headings whose text the builder
    /// changes (a soft hyphen it drops) made the heading lookup quadratic (hours of CPU). The
    /// headings are now remembered by block, so the work grows linearly.
    #[test]
    fn many_soft_hyphen_headings_parse_in_linear_time() {
        let n = 100_000;
        let text = "a\u{ad}b\n===\n\n".repeat(n);
        let started = std::time::Instant::now();
        let sections = read_temp("shy", &text);
        let took = started.elapsed();
        // Release builds take well under a second; debug builds and a loaded machine get room,
        // still far below the quadratic lookup (billions of block comparisons).
        let bound = if cfg!(debug_assertions) { 30.0 } else { 1.0 } * crate::budget::timing_scale();
        assert!(took < std::time::Duration::from_secs_f64(bound), "{n} headings took {took:?}");
        assert_eq!(sections.len(), n, "every underlined heading opens a section");
        assert!(sections.iter().all(|(l, t)| *l == 1 && t == "ab"), "{:?}", &sections[..3]);
    }
}
