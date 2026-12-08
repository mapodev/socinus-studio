//! Markdown and plain-text books. Markdown splits into sections at `#`/`##` headings (deeper
//! headings stay inside the section); plain text splits at chapter-like lines ("Kapitel 3",
//! "Chapter IV", "Rozdział 2", all-caps lines) or, without such lines, every 60 paragraphs.

use std::path::Path;

use crate::modules::markup::collapse;
use crate::modules::rich::{markdown_to_rich, text_to_rich};
use crate::modules::sniff::decode_text;
use crate::modules::writer::{Meta, SectionEntry, Sink};
use crate::modules::{ModuleError, Result};

const MAX_TEXT: u64 = 256 * 1024 * 1024;

fn load(path: &Path) -> Result<String> {
    if std::fs::metadata(path)?.len() > MAX_TEXT {
        return Err(ModuleError::new("too-large", "text file too large"));
    }
    Ok(decode_text(&std::fs::read(path)?).replace("\r\n", "\n"))
}

fn md_heading(line: &str) -> Option<(i64, &str)> {
    let t = line.trim_start();
    let hashes = t.chars().take_while(|&c| c == '#').count();
    ((1..=2).contains(&hashes) && t[hashes..].starts_with(' ')).then(|| (hashes as i64, t[hashes..].trim().trim_end_matches('#').trim()))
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
    Ok(meta)
}

fn strip_front_matter(text: &str) -> &str {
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
    let mut fence = false;
    for line in text.lines() {
        if line.trim_start().starts_with("```") {
            fence = !fence;
        }
        if !fence {
            if let Some((level, h)) = md_heading(line) {
                if !current.2.trim().is_empty() || current.1 != meta.title {
                    sections.push(std::mem::take(&mut current));
                }
                current = (level, h.to_string(), String::new());
                continue;
            }
        }
        current.2.push_str(line);
        current.2.push('\n');
    }
    sections.push(current);
    emit(sections, sink)
}

fn chapter_line(line: &str) -> bool {
    let t = line.trim();
    if t.is_empty() || t.chars().count() > 80 {
        return false;
    }
    let lower = t.to_lowercase();
    let words = ["kapitel ", "chapter ", "rozdział ", "buch ", "book ", "księga ", "teil ", "part ", "część "];
    if words.iter().any(|w| lower.starts_with(w)) {
        return true;
    }
    let letters: Vec<char> = t.chars().filter(|c| c.is_alphabetic()).collect();
    letters.len() >= 4 && letters.iter().all(|c| c.is_uppercase())
}

pub fn read_text(path: &Path, meta: &Meta, sink: &mut dyn Sink) -> Result<()> {
    let text = load(path)?;
    let paras: Vec<&str> = text.split("\n\n").filter(|p| !p.trim().is_empty()).collect();
    let marked = paras.iter().filter(|p| !p.contains('\n') && chapter_line(p)).count() >= 2;
    let mut sections: Vec<(i64, String, String)> = Vec::new();
    let mut current: (i64, String, String) = (1, meta.title.clone(), String::new());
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
