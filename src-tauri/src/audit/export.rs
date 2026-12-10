//! Exports of an audit: the corrected list (CSV, Markdown) and the scripture index in canonical
//! order (LaTeX for `imakeidx`/makeindex, Typst, Markdown). Built only from the user's own
//! manuscript and canon labels, so no guard applies.

use std::collections::BTreeMap;

use serde::Deserialize;

use super::check::{render, Style};
use super::{Hit, Part, Report, Severity};
use crate::mcp::refs::{self, Lang, Passage};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ExportFormat {
    Csv,
    Markdown,
    IndexLatex,
    IndexTypst,
    IndexMarkdown,
}

impl ExportFormat {
    pub fn extension(self) -> &'static str {
        match self {
            ExportFormat::Csv => "csv",
            ExportFormat::Markdown | ExportFormat::IndexMarkdown => "md",
            ExportFormat::IndexLatex => "idx",
            ExportFormat::IndexTypst => "typ",
        }
    }
}

pub fn export(report: &Report, format: ExportFormat, lang: Lang) -> String {
    match format {
        ExportFormat::Csv => csv(report, lang),
        ExportFormat::Markdown => markdown(report, lang),
        ExportFormat::IndexLatex | ExportFormat::IndexTypst | ExportFormat::IndexMarkdown => index(report, format, lang),
    }
}

fn tr(lang: Lang, de: &'static str, en: &'static str, pl: &'static str) -> &'static str {
    match lang {
        Lang::De => de,
        Lang::En => en,
        Lang::Pl => pl,
    }
}

/// A text cell of the CSV: always quoted (a `;` or tab, the separator of many spreadsheet
/// locales, never splits it) and defused when a spreadsheet would run it as a formula (`=`, `+`,
/// `-`, `@` as its first visible character, or a leading tab or carriage return): the found and
/// corrected forms come from the audited document. Empty cells stay empty.
fn csv_field(s: &str) -> String {
    if s.is_empty() {
        return String::new();
    }
    let formula = s.starts_with(['\t', '\r']) || s.trim_start().starts_with(['=', '+', '-', '@']);
    format!("\"{}{}\"", if formula { "'" } else { "" }, s.replace('"', "\"\""))
}

/// A number cell (page, line): bare, so spreadsheets sort it as a number.
fn csv_number(s: &str) -> String {
    if !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()) {
        s.to_string()
    } else {
        csv_field(s)
    }
}

fn part_name(part: Part, lang: Lang) -> &'static str {
    match part {
        Part::Body => tr(lang, "Text", "text", "tekst"),
        Part::Notes => tr(lang, "Anmerkungen", "notes", "przypisy"),
    }
}

fn severity_name(s: Option<Severity>) -> &'static str {
    match s {
        Some(Severity::Error) => "error",
        Some(Severity::Warning) => "warning",
        Some(Severity::Info) => "info",
        None => "",
    }
}

fn osis(h: &Hit) -> String {
    h.ranges.iter().map(|r| refs::from_canon_range(r[0], r[1]).osis()).collect::<Vec<_>>().join(" ")
}

/// Corrected list as CSV (UTF-8 with BOM, comma-separated), one row per reference.
pub fn csv(report: &Report, lang: Lang) -> String {
    let mut out = String::from("\u{feff}");
    let head = [
        tr(lang, "Teil", "part", "część"),
        tr(lang, "Seite", "page", "strona"),
        tr(lang, "Zeile", "line", "wiersz"),
        tr(lang, "Gefunden", "found", "znaleziono"),
        tr(lang, "Korrigiert", "corrected", "poprawione"),
        tr(lang, "Stelle (KJV-Zählung)", "passage (KJV numbering)", "miejsce (numeracja KJV)"),
        "osis",
        tr(lang, "Schwere", "severity", "waga"),
        tr(lang, "Befunde", "flags", "uwagi"),
        tr(lang, "Hinweise", "notes", "wyjaśnienia"),
    ];
    out.push_str(&head.join(","));
    out.push('\n');
    for h in &report.hits {
        let row = [
            part_name(h.part, lang).to_string(),
            h.page.map(|p| p.to_string()).unwrap_or_default(),
            h.line.to_string(),
            h.found.clone(),
            h.corrected.clone(),
            h.label.clone(),
            osis(h),
            severity_name(h.severity()).to_string(),
            h.flags.iter().map(|f| f.flag.code()).collect::<Vec<_>>().join(" "),
            h.flags.iter().map(|f| f.message.as_str()).collect::<Vec<_>>().join(" | "),
        ];
        out.push_str(&row.iter().enumerate().map(|(i, f)| if i == 1 || i == 2 { csv_number(f) } else { csv_field(f) }).collect::<Vec<_>>().join(","));
        out.push('\n');
    }
    out
}

fn md_cell(s: &str) -> String {
    s.replace('|', "\\|").replace('\n', " ")
}

/// Corrected list as a Markdown report: summary, then every reference with its findings.
pub fn markdown(report: &Report, lang: Lang) -> String {
    let mut out = format!("# {} – {}\n\n", tr(lang, "Stellenprüfung", "Reference audit", "Kontrola odnośników"), md_cell(&report.file_name));
    let c = &report.counts;
    out.push_str(&match lang {
        Lang::De => format!("{} Stellen · {} Fehler · {} Warnungen · {} Hinweise · Zählung {}\n\n", c.refs, c.errors, c.warnings, c.infos, report.scheme),
        Lang::En => format!("{} references · {} errors · {} warnings · {} notes · numbering {}\n\n", c.refs, c.errors, c.warnings, c.infos, report.scheme),
        Lang::Pl => format!("{} odnośników · {} błędów · {} ostrzeżeń · {} uwag · numeracja {}\n\n", c.refs, c.errors, c.warnings, c.infos, report.scheme),
    });
    out.push_str(&format!(
        "| {} | {} | {} | {} | {} |\n|---|---|---|---|---|\n",
        tr(lang, "Ort", "Where", "Miejsce"),
        tr(lang, "Gefunden", "Found", "Znaleziono"),
        tr(lang, "Korrigiert", "Corrected", "Poprawione"),
        tr(lang, "Stelle", "Passage", "Fragment"),
        tr(lang, "Befund", "Finding", "Uwaga"),
    ));
    for h in &report.hits {
        let mut place = String::new();
        if h.part == Part::Notes {
            place.push_str(part_name(h.part, lang));
            place.push(' ');
        }
        if let Some(p) = h.page {
            place.push_str(&format!("{} {p}, ", tr(lang, "S.", "p.", "s.")));
        }
        place.push_str(&format!("{} {}", tr(lang, "Z.", "l.", "w."), h.line));
        let finding = h.flags.iter().map(|f| f.message.as_str()).collect::<Vec<_>>().join(" ");
        let corrected = if h.corrected != h.found { h.corrected.as_str() } else { "" };
        out.push_str(&format!("| {} | {} | {} | {} | {} |\n", md_cell(&place), md_cell(&h.found), md_cell(corrected), md_cell(&h.label), md_cell(&finding)));
    }
    if report.truncated {
        out.push_str(&format!("\n{}\n", tr(lang, "(Liste gekürzt.)", "(List truncated.)", "(Lista skrócona.)")));
    }
    out
}

// ---- scripture index ---------------------------------------------------------------------------

/// One index entry: a passage in the document's numbering, sorted by canon.
#[derive(Debug, Clone)]
struct Entry {
    label: String,
    pages: Vec<u32>,
    count: u32,
}

fn book_name(book: i64, lang: Lang) -> String {
    match (lang, refs::book(book)) {
        (Lang::De, Some(b)) => b.name_de.clone(),
        (Lang::Pl, _) => refs::pl_name(book).map(str::to_string).unwrap_or_default(),
        (_, Some(b)) => b.name_en.clone(),
        (_, None) => book.to_string(),
    }
}

/// The passage without the book name, in the language's notation ("5,44", "5:44–48").
fn passage_label(p: &Passage, lang: Lang) -> String {
    let cv = if lang == Lang::En { ":" } else { "," };
    let style = Style::default();
    render(std::slice::from_ref(p), &style, cv, ", ", '–').trim().to_string()
}

/// Entries per book in canonical order, with sorted distinct pages.
fn entries(report: &Report, lang: Lang) -> BTreeMap<i64, BTreeMap<(i64, i64), Entry>> {
    let mut books: BTreeMap<i64, BTreeMap<(i64, i64), Entry>> = BTreeMap::new();
    for h in &report.hits {
        if h.book <= 0 || h.severity() == Some(Severity::Error) {
            continue;
        }
        for (p, r) in h.local.iter().zip(&h.ranges) {
            let label = passage_label(p, lang);
            let e = books.entry(h.book).or_default().entry((r[0], r[1])).or_insert(Entry { label, pages: Vec::new(), count: 0 });
            e.count += 1;
            if let Some(page) = h.page {
                if !e.pages.contains(&page) {
                    e.pages.push(page);
                }
            }
        }
    }
    for b in books.values_mut() {
        for e in b.values_mut() {
            e.pages.sort_unstable();
        }
    }
    books
}

/// Page list with runs of three or more pages joined ("3, 7–9, 12").
fn page_list(pages: &[u32], dash: &str) -> String {
    let mut out: Vec<String> = Vec::new();
    let mut i = 0;
    while i < pages.len() {
        let mut j = i;
        while j + 1 < pages.len() && pages[j + 1] == pages[j] + 1 {
            j += 1;
        }
        if j >= i + 2 {
            out.push(format!("{}{dash}{}", pages[i], pages[j]));
        } else {
            out.extend(pages[i..=j].iter().map(u32::to_string));
        }
        i = j + 1;
    }
    out.join(", ")
}

fn title(lang: Lang) -> &'static str {
    tr(lang, "Bibelstellenregister", "Index of Scripture References", "Indeks miejsc biblijnych")
}

fn tex_escape(s: &str) -> String {
    s.replace('–', "--").replace(['{', '}'], "")
}

/// Sort key of an index entry for makeindex: zero-padded canon range.
fn sort_key(range: (i64, i64)) -> String {
    format!("{:09}-{:09}", range.0, range.1)
}

pub fn index(report: &Report, format: ExportFormat, lang: Lang) -> String {
    let books = entries(report, lang);
    let has_pages = report.hits.iter().any(|h| h.page.is_some());
    let mut out = String::new();
    match format {
        ExportFormat::IndexLatex if has_pages => {
            // makeindex input (`scripture.idx`): sort keys keep the canonical order.
            out.push_str(&format!(
                "% {} – {}\n% {}\n%   \\usepackage{{imakeidx}}  \\makeindex[name=scripture,title={{{}}}]  …  \\printindex[scripture]\n% {}\n%   makeindex scripture.idx\n",
                title(lang),
                report.file_name,
                tr(lang, "Als scripture.idx speichern; in der Präambel:", "Save as scripture.idx; in the preamble:", "Zapisz jako scripture.idx; w preambule:"),
                title(lang),
                tr(lang, "dann (statt der automatisch erzeugten .idx):", "then (instead of the generated .idx):", "potem (zamiast wygenerowanego .idx):"),
            ));
            for (book, list) in &books {
                let name = tex_escape(&book_name(*book, lang));
                for (range, e) in list {
                    for page in &e.pages {
                        out.push_str(&format!("\\indexentry{{{book:02}@{name}!{}@{}}}{{{page}}}\n", sort_key(*range), tex_escape(&e.label)));
                    }
                }
            }
        }
        ExportFormat::IndexLatex => {
            out.push_str(&format!("% {} – {}\n\\begin{{theindex}}\n", title(lang), report.file_name));
            for (book, list) in &books {
                out.push_str(&format!("  \\item {}\n", tex_escape(&book_name(*book, lang))));
                for e in list.values() {
                    out.push_str(&format!("    \\subitem {}\n", tex_escape(&e.label)));
                }
                out.push_str("  \\indexspace\n");
            }
            out.push_str("\\end{theindex}\n");
        }
        ExportFormat::IndexTypst => {
            out.push_str(&format!("// {} – {}\n= {}\n\n", title(lang), report.file_name, title(lang)));
            for (book, list) in &books {
                out.push_str(&format!("== {}\n", book_name(*book, lang)));
                for e in list.values() {
                    // A colon would end the term of a Typst term list.
                    let label = e.label.replace(':', "\\:");
                    if has_pages {
                        out.push_str(&format!("/ {label}: {}\n", page_list(&e.pages, "–")));
                    } else {
                        out.push_str(&format!("- {label}\n"));
                    }
                }
                out.push('\n');
            }
        }
        _ => {
            out.push_str(&format!("# {}\n\n", title(lang)));
            for (book, list) in &books {
                out.push_str(&format!("## {}\n\n", book_name(*book, lang)));
                for e in list.values() {
                    if has_pages {
                        out.push_str(&format!("- {} — {}\n", e.label, page_list(&e.pages, "–")));
                    } else if e.count > 1 {
                        out.push_str(&format!("- {} ({}×)\n", e.label, e.count));
                    } else {
                        out.push_str(&format!("- {}\n", e.label));
                    }
                }
                out.push('\n');
            }
        }
    }
    out
}

#[cfg(test)]
mod csv_tests {
    use super::{csv_field, csv_number};

    #[test]
    fn csv_cells_are_quoted_and_defused() {
        assert_eq!(csv_field("Joh 3,16"), "\"Joh 3,16\"");
        assert_eq!(csv_field("a;b"), "\"a;b\"");
        assert_eq!(csv_field(""), "");
        assert_eq!(csv_field("=HYPERLINK(\"http://e\")"), "\"'=HYPERLINK(\"\"http://e\"\")\"");
        assert_eq!(csv_field("x;=HYPERLINK(\"http://e\")"), "\"x;=HYPERLINK(\"\"http://e\"\")\"");
        assert_eq!(csv_field("  +1"), "\"'  +1\"");
        assert_eq!(csv_field("-1"), "\"'-1\"");
        assert_eq!(csv_field("@x"), "\"'@x\"");
        assert_eq!(csv_field("\tx"), "\"'\tx\"");
        assert_eq!(csv_number("7"), "7");
        assert_eq!(csv_number(""), "");
        assert_eq!(csv_number("=7"), "\"'=7\"");
    }
}
