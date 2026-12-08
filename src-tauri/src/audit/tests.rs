//! Tests of the reference auditor. The Latin lines are taken from Fausto Sozzini's answer to
//! Palaeologus (1581, public domain; Marcin's transcription in the books repository), the German
//! ones from its translation "Über die Obrigkeit"; misprints the translation corrects in footnotes
//! (Matth. 3. 35 for 9,35; Act. 26. 37 for 16,37) must be flagged.

use std::collections::HashMap;

use super::export::{self, ExportFormat};
use super::*;
use crate::mcp::refs::{self, Lang};

fn run(text: &str, lang: DocLang) -> Report {
    run_with(text, Options { lang, psalms: PsalmNumbering::Hebrew }, &[])
}

fn run_with(text: &str, options: Options, refs: &[RefEdition]) -> Report {
    audit(&extract::plain(text, Format::Text), "test.txt", options, refs, Lang::En)
}

/// Canon ranges of every hit.
fn ranges(r: &Report) -> Vec<Vec<[i64; 2]>> {
    r.hits.iter().map(|h| h.ranges.clone()).collect()
}

fn codes(h: &Hit) -> Vec<&'static str> {
    h.flags.iter().map(|f| f.flag.code()).collect()
}

fn one(text: &str, lang: DocLang) -> Hit {
    let r = run(text, lang);
    assert_eq!(r.hits.len(), 1, "{text}: {:#?}", r.hits.iter().map(|h| &h.found).collect::<Vec<_>>());
    r.hits.into_iter().next().unwrap()
}

fn v(book: i64, c: i64, vs: i64) -> [i64; 2] {
    let id = book * 1_000_000 + c * 1000 + vs;
    [id, id]
}

// ---- Latin forms -------------------------------------------------------------------------------

#[test]
fn latin_period_forms() {
    let h = one("eadem in re, sui misertum fuisse, ait Paulus 1 Tim. 1. 13. Ut facile intelligas", DocLang::La);
    assert_eq!(h.found, "1 Tim. 1. 13");
    assert_eq!(h.ranges, vec![v(54, 1, 13)]);
    assert!(h.flags.is_empty(), "{:?}", h.flags);
    assert_eq!(one("ut colligi potest ex Joh. cap. 4. 1, quamvis verbo", DocLang::La).ranges, vec![v(43, 4, 1)]);
    assert_eq!(one("Mar.15.21", DocLang::La).ranges, vec![v(41, 15, 21)]);
    assert_eq!(one("ut patet Acto. 7. 38 et alibi", DocLang::La).ranges, vec![v(44, 7, 38)]);
    assert_eq!(one("Actor. 14. 21", DocLang::La).ranges, vec![v(44, 14, 21)]);
    assert_eq!(one("Jacob. 2. 10", DocLang::La).ranges, vec![v(59, 2, 10)]);
    assert_eq!(one("Iacobi 2. 10", DocLang::La).ranges, vec![v(59, 2, 10)]);
    assert_eq!(one("Ephes. 4. 20", DocLang::La).ranges, vec![v(49, 4, 20)]);
    assert_eq!(one("1 Cor. 15. 22", DocLang::La).ranges, vec![v(46, 15, 22)]);
    assert_eq!(one("II. Cor. 5. 17", DocLang::La).ranges, vec![v(47, 5, 17)]);
}

#[test]
fn latin_markers_and_roman_numerals() {
    assert_eq!(one("Ioan. 1. v. 1", DocLang::La).ranges, vec![v(43, 1, 1)]);
    assert_eq!(one("Rom. IX, 5", DocLang::La).ranges, vec![v(45, 9, 5)]);
    assert_eq!(one("Rom. XII. 19.", DocLang::La).ranges, vec![v(45, 12, 19)]);
    assert_eq!(one("Psal. CX. 1", DocLang::La).ranges, vec![v(19, 110, 1)]);
    assert_eq!(one("Matth. cap. 5", DocLang::La).ranges, vec![[40_005_000, 40_005_999]]);
    assert_eq!(one("Matth. cap. v. vers. 3", DocLang::La).ranges, vec![v(40, 5, 3)]);
    assert_eq!(one("Ioan. 1. vers. 14", DocLang::La).ranges, vec![v(43, 1, 14)]);
    // "Exodi 21. cap. ℣. 24.": chapter marker after the number, versicle sign for the verse.
    let r = run("Lex enim, ut Exodi 21. cap. ℣. 24. Levit. cap. 24. 20. et Deut. cap. 19. 21 habet", DocLang::La);
    assert_eq!(ranges(&r), vec![vec![v(2, 21, 24)], vec![v(3, 24, 20)], vec![v(5, 19, 21)]]);
    // Verse lists with "et" and chapter changes inside one reference.
    let r = run("mandaverit Judic. cap. 11. 23, et 24. Quare", DocLang::La);
    assert_eq!(ranges(&r), vec![vec![v(7, 11, 23), v(7, 11, 24)]]);
    let r = run("Ioan. 1. v. 1. & cap. 3. v. 16", DocLang::La);
    assert_eq!(ranges(&r), vec![vec![v(43, 1, 1), v(43, 3, 16)]]);
    assert_eq!(one("Matth. 5. 3 & seqq.", DocLang::La).ranges, vec![[40_005_003, 40_005_999]]);
}

#[test]
fn latin_next_reference_starts_with_ordinal() {
    let r = run("ac regem, supremumque magistratum 1 Sam. 23. 2, et 4. 2 Sam. 5. 19, et 23. Nam", DocLang::La);
    assert_eq!(ranges(&r), vec![vec![v(9, 23, 2), v(9, 23, 4)], vec![v(10, 5, 19), v(10, 5, 23)]]);
    let r = run("Matth. 5. 44. 1 Cor. 15. 22", DocLang::La);
    assert_eq!(ranges(&r), vec![vec![v(40, 5, 44)], vec![v(46, 15, 22)]]);
    // "3." is the verse of Acts 23, not "3 John" (which has one chapter of 14/15 verses).
    let r = run("alteram non obtulit pulsandam Acto. 23. 3. Joh. 18. 22. Haec scribuntur", DocLang::La);
    assert_eq!(ranges(&r), vec![vec![v(44, 23, 3)], vec![v(43, 18, 22)]]);
    // A wrong chapter after a real ordinal stays a (flagged) reference.
    assert_eq!(codes(&one("1 Cor. 17. 3", DocLang::La)), vec!["no-chapter"]);
}

#[test]
fn dotted_chain_prefers_the_valid_reading() {
    // Matt 6 has 34 verses: "6. 14. 18. 35" can only be 6:14 and 18:35.
    let h = one("remitti velimus Matth. 6. 14. 18. 35. et sic corpora", DocLang::La);
    assert_eq!(h.ranges, vec![v(40, 6, 14), v(40, 18, 35)]);
    assert_eq!(codes(&h), vec!["chain"]);
    assert_eq!(h.severity(), Some(Severity::Info));
    // Both readings exist: pairs first, flagged as a warning with the other reading.
    let h = one("Rom. 8. 17. 9. 5", DocLang::La);
    assert_eq!(h.ranges, vec![v(45, 8, 17), v(45, 9, 5)]);
    assert_eq!(h.severity(), Some(Severity::Warning));
    // Odd count: one chapter with a verse list, no note when nothing else fits.
    let h = one("Rom. 1. 24. 26, et 28", DocLang::La);
    assert_eq!(h.ranges, vec![v(45, 1, 24), v(45, 1, 26), v(45, 1, 28)]);
    assert!(h.flags.is_empty(), "{:?}", h.flags);
    // Odd count where the pairs fit as well ("Joh. 1. 20. 3. 28. 5" = 1:20; 3:28; 5).
    let h = one("seque ante Christum missum fuisse ajebat Joh. 1. 20. 3. 28. 5. Quocirca", DocLang::La);
    assert_eq!(h.severity(), Some(Severity::Warning));
    assert!(h.flags[0].message.contains("John 3:28"), "{}", h.flags[0].message);
    // Pairs with the last verse after a comma: 2 Cor 1:23; 11:31 (2 Cor 1 has 24 verses).
    let h = one("2 Cor.1.23.11,31", DocLang::La);
    assert_eq!(h.ranges, vec![v(47, 1, 23), v(47, 11, 31)]);
    // "Deut. 7, et 28": Deut 7 has 26 verses, so two chapters.
    let h = one("Deut. 7, et 28", DocLang::La);
    assert_eq!(h.ranges, vec![[5_007_000, 5_007_999], [5_028_000, 5_028_999]]);
    assert_eq!(codes(&h), vec!["chain"]);
}

#[test]
fn misprints_of_the_print_are_flagged() {
    // The translation corrects both in footnotes: Matth. 9,35 and Act. 16,37. "Luc. 8. 1." is a
    // second reference in the same line.
    let r = run("ex pluribus aliis locis colligitur Matth. 3. 35 [sic, l. 9. 35]. Luc. 8. 1.", DocLang::La);
    assert_eq!(r.hits.len(), 2);
    assert_eq!(codes(&r.hits[0]), vec!["no-verse"]);
    assert_eq!(r.hits[0].severity(), Some(Severity::Error));
    assert!(r.hits[0].flags[0].message.contains("17 verses"), "{}", r.hits[0].flags[0].message);
    assert_eq!(r.hits[1].ranges, vec![v(42, 8, 1)]);
    let h = one("De qua ipse Paulus Act. 26. 37", DocLang::La);
    assert_eq!(codes(&h), vec!["no-verse"]);
    let h = one("Psal. 151. 1", DocLang::La);
    assert!(codes(&h).contains(&"no-chapter"), "{:?}", codes(&h));
    assert_eq!(r.counts.errors, 1);
}

#[test]
fn ambiguous_abbreviations() {
    // 1 Reg. = 1 Kings (Reformed usage, Racovian NT 1630), also 1 Samuel (Vulgate).
    let h = one("1 Reg. 17, 1", DocLang::La);
    assert_eq!(h.ranges, vec![v(11, 17, 1)]);
    assert_eq!(codes(&h), vec!["ambiguous"]);
    assert_eq!(h.severity(), Some(Severity::Warning));
    // 1 Sam 8 has 22 verses: only Kings fits, a mere note.
    let h = one("1 Reg. 8, 27", DocLang::La);
    assert_eq!(h.ranges, vec![v(11, 8, 27)]);
    assert_eq!(h.severity(), Some(Severity::Info));
    // 3/4 Reg. are always Kings.
    let h = one("3 Reg. 17. 1", DocLang::La);
    assert_eq!(h.ranges, vec![v(11, 17, 1)]);
    assert!(h.flags.is_empty());
    // "Jud." is Judges in Latin, Jude in German/English: both exist here.
    let h = one("Jud. 14", DocLang::La);
    assert_eq!(h.ranges, vec![[7_014_000, 7_014_999]]);
    assert_eq!(codes(&h), vec!["ambiguous"]);
    // "Es." in a German text: Esther has no chapter 53, so Isaiah (Latin "Es." = Esaias).
    let h = one("wie Es. 53, 5 sagt", DocLang::De);
    assert_eq!(h.ranges, vec![v(23, 53, 5)]);
    assert_eq!(h.severity(), Some(Severity::Info));
}

#[test]
fn deuterocanonical_books_are_recognised_but_not_checked() {
    let h = one("Sap. 2. 12", DocLang::La);
    assert_eq!(h.book, 0);
    assert_eq!(codes(&h), vec!["deutero"]);
    assert!(h.ranges.is_empty());
    assert_eq!(one("2 Macc. 12. 43", DocLang::La).book, 0);
}

#[test]
fn psalm_numbering() {
    assert_eq!(check::vulgate_to_hebrew(109, 1), (110, 1));
    assert_eq!(check::vulgate_to_hebrew(9, 22), (10, 1));
    assert_eq!(check::vulgate_to_hebrew(9, 21), (9, 21));
    assert_eq!(check::vulgate_to_hebrew(113, 9), (115, 1));
    assert_eq!(check::vulgate_to_hebrew(115, 1), (116, 10));
    assert_eq!(check::vulgate_to_hebrew(147, 1), (147, 12));
    assert_eq!(check::vulgate_to_hebrew(150, 6), (150, 6));
    assert_eq!(check::vulgate_to_hebrew(50, 0), (51, 0));
    // Latin document, Hebrew numbering: a hint with the Vulgate reading.
    let h = one("dicit autem ipse Psal. 110. 1, *Dixit Dominus", DocLang::La);
    assert_eq!(h.ranges, vec![v(19, 110, 1)]);
    assert_eq!(codes(&h), vec!["psalm"]);
    assert!(h.flags[0].message.contains("Psalm 111:1"), "{}", h.flags[0].message);
    // Option "Vulgate": converted.
    let r = run_with("Psal. 109. 1", Options { lang: DocLang::La, psalms: PsalmNumbering::Vulgate }, &[]);
    assert_eq!(r.hits[0].ranges, vec![v(19, 110, 1)]);
    assert!(r.hits[0].flags[0].message.contains("converted"), "{:?}", r.hits[0].flags);
    assert!(r.hits[0].corrected.contains("110"), "{}", r.hits[0].corrected);
    // Psalms 1–8 have the same number in both traditions: no hint.
    assert!(one("Psal. 2. 7", DocLang::La).flags.is_empty());
}

// ---- German, English, Polish ---------------------------------------------------------------------

#[test]
fn german_forms() {
    assert_eq!(one("so Mt 5,39 und", DocLang::De).ranges, vec![v(40, 5, 39)]);
    assert_eq!(one("Joh 3,16.18", DocLang::De).ranges, vec![v(43, 3, 16), v(43, 3, 18)]);
    assert_eq!(one("Röm 3,21–4,8", DocLang::De).ranges, vec![[45_003_021, 45_004_008]]);
    assert_eq!(one("1. Kor 13,4–7", DocLang::De).ranges, vec![[46_013_004, 46_013_007]]);
    assert_eq!(one("1Kor 13,4", DocLang::De).ranges, vec![v(46, 13, 4)]);
    assert_eq!(one("vgl. Apg 2,38; 3,19", DocLang::De).ranges, vec![v(44, 2, 38), v(44, 3, 19)]);
    assert_eq!(one("Joh 3,16f.", DocLang::De).ranges, vec![[43_003_016, 43_003_017]]);
    assert_eq!(one("Mt.~5,39", DocLang::De).ranges, vec![v(40, 5, 39)]);
    assert_eq!(one("Johannes 1,1", DocLang::De).ranges, vec![v(43, 1, 1)]);
    assert_eq!(one("Ps 23", DocLang::De).ranges, vec![[19_023_000, 19_023_999]]);
    assert_eq!(one("Jud 5", DocLang::De).ranges, vec![v(65, 1, 5)]);
    // "V." after a chapter break: a verse of the same chapter.
    assert_eq!(one("Joh. 16,28; V. 27", DocLang::De).ranges, vec![v(43, 16, 28), v(43, 16, 27)]);
    assert_eq!(one("Philipp II", DocLang::De).ranges, vec![[50_002_000, 50_002_999]]);
}

#[test]
fn pdf_footnote_marks_are_left_out() {
    use crate::modules::readers::pdf::TextDevice;
    use kurbo::Point;
    let mut d = TextDevice::default();
    d.drop_small_digits = true;
    d.push("Hebr. 1,5.", Point::new(0.0, 100.0), 10.0, Some(50.0));
    d.push("7", Point::new(51.0, 97.0), 6.0, Some(3.0));
    d.push("5", Point::new(54.0, 97.0), 6.0, Some(3.0));
    d.push("Text", Point::new(60.0, 100.0), 10.0, Some(20.0));
    // Smaller digits on the next line (after a heading) are kept.
    d.push("12 Kor", Point::new(0.0, 112.0), 7.0, Some(20.0));
    assert_eq!(d.take(), "Hebr. 1,5. Text\n12 Kor");
}

#[test]
fn common_words_are_not_references() {
    for text in [
        "Am 5. Mai kam er",
        "am 5,3 Prozent",
        "Am 10.3.2020 wurde",
        "Es 5 Mal",
        "Kap. 5, 3",
        "S. 45, 3",
        "in Rom 1590 gedruckt",
        "Bd. 2, S. 3",
        "I think John. I said",
        "Art. 5, 3",
    ] {
        let r = run(text, DocLang::De);
        assert!(r.hits.is_empty(), "{text}: {:?}", r.hits.iter().map(|h| &h.found).collect::<Vec<_>>());
    }
    // With chapter and verse the risky form counts.
    assert_eq!(one("wie Am 5,24 sagt", DocLang::De).ranges, vec![v(30, 5, 24)]);
    // A risky form whose numbers do not exist is dropped ("Am 10:30 Uhr").
    assert!(run("Am 10:30 Uhr", DocLang::De).hits.is_empty());
}

#[test]
fn english_and_polish_forms() {
    assert_eq!(one("see John 3:16, 18; 4:2", DocLang::En).ranges, vec![v(43, 3, 16), v(43, 3, 18), v(43, 4, 2)]);
    assert_eq!(one("1 Cor. 15:22", DocLang::En).ranges, vec![v(46, 15, 22)]);
    assert_eq!(one("Song of Solomon 2:1", DocLang::En).ranges, vec![v(22, 2, 1)]);
    assert_eq!(one("Matt. 5:44–48", DocLang::En).ranges, vec![[40_005_044, 40_005_048]]);
    assert_eq!(one("J 1,1", DocLang::Pl).ranges, vec![v(43, 1, 1)]);
    assert_eq!(one("1 Kor 15,22", DocLang::Pl).ranges, vec![v(46, 15, 22)]);
    assert_eq!(one("Rz 9,5", DocLang::Pl).ranges, vec![v(45, 9, 5)]);
    assert_eq!(one("Dz 2,38", DocLang::Pl).ranges, vec![v(44, 2, 38)]);
    assert!(run("J. Smith", DocLang::Pl).hits.is_empty());
}

#[test]
fn language_detection() {
    let la = extract::plain("Lex enim non est, quod autem dicit Paulus, et cum ad eos", Format::Text);
    assert_eq!(detect_lang(&la), DocLang::La);
    let de = extract::plain("Und das ist nicht von der Art, die mit sich", Format::Text);
    assert_eq!(detect_lang(&de), DocLang::De);
    let pl = extract::plain("To jest prawda, że nie ma w nim i na nim", Format::Text);
    assert_eq!(detect_lang(&pl), DocLang::Pl);
    let en = extract::plain("The law is not of this world and that is which", Format::Text);
    assert_eq!(detect_lang(&en), DocLang::En);
}

// ---- versification -------------------------------------------------------------------------------

/// Luther-like numbering of Psalm 51 (title = verses 1–2, 21 verses) and Malachi 3 (24 verses).
fn luther() -> RefEdition {
    let mut chapters = HashMap::new();
    let ps51: Vec<(i64, i64)> = (1..=21).map(|lv| (lv, 19_051_000 + (lv - 2).max(1))).collect();
    chapters.insert((19, 51), (21, ps51));
    let mal3: Vec<(i64, i64)> = (1..=24).map(|lv| (lv, if lv <= 18 { 39_003_000 + lv } else { 39_004_000 + lv - 18 })).collect();
    chapters.insert((39, 3), (24, mal3));
    RefEdition { code: "LUT1912".into(), chapters }
}

#[test]
fn versification_via_reference_editions() {
    let refs = [luther()];
    // German document: Luther numbering is primary; Ps 51,21 = KJV 51:19, no flag.
    let r = run_with("Ps 51,21", Options { lang: DocLang::De, ..Options::default() }, &refs);
    assert_eq!(r.scheme, "LUT1912");
    assert_eq!(r.hits[0].ranges, vec![v(19, 51, 19)]);
    assert!(r.hits[0].flags.is_empty(), "{:?}", r.hits[0].flags);
    // English document: KJV has 19 verses; valid only in Luther numbering.
    let r = run_with("Ps 51:21", Options { lang: DocLang::En, ..Options::default() }, &refs);
    assert_eq!(r.scheme, "KJV");
    assert_eq!(codes(&r.hits[0]), vec!["versification"]);
    assert!(r.hits[0].flags[0].message.contains("Psalm 51:19"), "{}", r.hits[0].flags[0].message);
    // Mal 3,20 (Hebrew/Luther) = Mal 4:2 (KJV).
    let r = run_with("Mal 3,20", Options { lang: DocLang::De, ..Options::default() }, &refs);
    assert_eq!(r.hits[0].ranges, vec![v(39, 4, 2)]);
    // A verse that exists nowhere.
    let r = run_with("Ps 51,30", Options { lang: DocLang::De, ..Options::default() }, &refs);
    assert_eq!(codes(&r.hits[0]), vec!["no-verse"]);
    assert!(r.hits[0].flags[0].message.contains("21 verses"));
}

// ---- format consistency and corrected forms ------------------------------------------------------

#[test]
fn inconsistent_formats_are_flagged_and_corrected() {
    let text = "Mt 5,39 und Mt 5,40.\nMt 5,22 sowie Joh 3,16.\nMt.~5,44 und Mt 5,37\nJoh 3:18";
    let r = run(text, DocLang::De);
    assert_eq!(r.hits.len(), 7);
    let tilde = r.hits.iter().find(|h| h.found == "Mt.~5,44").unwrap();
    assert_eq!(codes(tilde), vec!["format"]);
    assert_eq!(tilde.corrected, "Mt 5,44");
    let colon = r.hits.iter().find(|h| h.found == "Joh 3:18").unwrap();
    assert_eq!(colon.corrected, "Joh 3,18");
    assert!(r.hits.iter().filter(|h| h.found.starts_with("Mt 5")).all(|h| h.flags.is_empty()));
    // Quoted forms of the original print are left alone and do not count for the style.
    let r = run("Mt 5,39 und Mt 5,40.\n4 Im Druck „Matth. 5. 38“. Ebenso \"Matth. 5. 37\" und Matth. 5. 36.", DocLang::De);
    let quoted: Vec<&Hit> = r.hits.iter().filter(|h| h.found.starts_with("Matth.")).collect();
    assert_eq!(quoted.len(), 3);
    assert!(quoted[0].flags.is_empty() && quoted[1].flags.is_empty(), "{:?}", quoted[0].flags);
    assert_eq!(codes(quoted[2]), vec!["format"]);
    assert_eq!(quoted[2].corrected, "Mt 5,36");
    // Latin documents keep their own format; the corrected form resolves readings only.
    let r = run("Matth. 6. 14. 18. 35.", DocLang::La);
    assert_eq!(r.hits[0].corrected, "Matth. 6. 14; 18. 35");
}

// ---- extraction ------------------------------------------------------------------------------------

#[test]
fn tex_cleaning_and_page_markers() {
    assert_eq!(extract::clean_tex_line(r"\emph{Matth.}~5,44 % comment Joh 3,16"), "Matth.~5,44 ");
    assert_eq!(extract::clean_tex_line(r"Röm 3,21--4,8 und 50\% \textit{Joh} 1,1"), "Röm 3,21–4,8 und 50% Joh 1,1");
    let doc = extract::tex("Vorwort\n% page 12\nMt.~5,39\n\\page{13}Joh 3,16\n");
    assert_eq!(doc.pages, PageNumbering::Markers);
    let r = audit(&doc, "x.tex", Options { lang: DocLang::De, ..Options::default() }, &[], Lang::De);
    assert_eq!(r.hits.iter().map(|h| (h.page, h.line)).collect::<Vec<_>>(), vec![(Some(12), 3), (Some(13), 4)]);
}

#[test]
fn plain_text_form_feeds_are_pages() {
    let doc = extract::plain("Joh 3,16\n\u{c}zweite Seite Röm 9,5\n", Format::Text);
    assert_eq!(doc.pages, PageNumbering::Physical);
    let r = audit(&doc, "x.txt", Options { lang: DocLang::De, ..Options::default() }, &[], Lang::De);
    assert_eq!(r.hits.iter().map(|h| h.page).collect::<Vec<_>>(), vec![Some(1), Some(2)]);
    assert_eq!(r.hits[1].line, 2);
}

#[test]
fn docx_paragraphs_pages_and_footnotes() {
    let body = r#"<?xml version="1.0"?><w:document xmlns:w="w"><w:body>
      <w:p><w:r><w:t>Wie Mt 5,39 sagt</w:t></w:r></w:p>
      <w:p><w:r><w:lastRenderedPageBreak/><w:t xml:space="preserve">Zweite Seite: Joh </w:t></w:r><w:r><w:t>3,16</w:t></w:r><w:r><w:footnoteReference w:id="2"/></w:r></w:p>
      <w:p><w:r><w:delText>Röm 1,1</w:delText><w:instrText>PAGEREF Ps 23</w:instrText></w:r></w:p>
    </w:body></w:document>"#;
    let notes = r#"<w:footnotes xmlns:w="w"><w:footnote w:id="1"><w:p><w:r><w:t></w:t></w:r></w:p></w:footnote>
      <w:footnote w:id="2"><w:p><w:r><w:t>Vgl. Röm 9,5.</w:t></w:r></w:p></w:footnote></w:footnotes>"#;
    let doc = extract::docx_from_xml(body.as_bytes(), &[notes.as_bytes().to_vec()]).unwrap();
    assert_eq!(doc.pages, PageNumbering::Layout);
    let r = audit(&doc, "x.docx", Options { lang: DocLang::De, ..Options::default() }, &[], Lang::De);
    let got: Vec<_> = r.hits.iter().map(|h| (h.part, h.page, h.found.as_str())).collect();
    assert_eq!(got, vec![(Part::Body, Some(1), "Mt 5,39"), (Part::Body, Some(2), "Joh 3,16"), (Part::Notes, Some(2), "Röm 9,5")]);
}

#[test]
fn odt_paragraphs_pages_and_notes() {
    let content = r#"<office:document-content xmlns:office="o" xmlns:text="t"><office:body><office:text>
      <text:h>Kapitel 1</text:h>
      <text:p>Wie<text:s/>Mt 5,39 sagt<text:note text:note-class="footnote"><text:note-citation>1</text:note-citation><text:note-body><text:p>Vgl. Röm 9,5.</text:p></text:note-body></text:note>.</text:p>
      <text:p><text:soft-page-break/>Joh 3,16</text:p>
      <text:p><office:annotation><text:p>Ps 23,1</text:p></office:annotation>ohne</text:p>
    </office:text></office:body></office:document-content>"#;
    let doc = extract::odt_from_xml(content.as_bytes()).unwrap();
    assert_eq!(doc.pages, PageNumbering::Layout);
    let r = audit(&doc, "x.odt", Options { lang: DocLang::De, ..Options::default() }, &[], Lang::De);
    let got: Vec<_> = r.hits.iter().map(|h| (h.part, h.page, h.found.as_str())).collect();
    assert_eq!(got, vec![(Part::Notes, Some(1), "Röm 9,5"), (Part::Body, Some(1), "Mt 5,39"), (Part::Body, Some(2), "Joh 3,16")]);
}

#[test]
fn pdf_printed_page_numbers() {
    // Physical pages 1–2 front matter, then printed 1, 2, 3 in the running heads.
    let pages: Vec<String> = vec![
        "Titel".into(),
        "Inhalt".into(),
        "1 Kapitel 1\nWie Mt 5,39 sagt".into(),
        "Kapitel 1 2\nText\n\nJoh 3,16".into(),
        "3 Kapitel 2\nRöm 9,5".into(),
    ];
    let doc = extract::pdf_pages(&pages);
    assert_eq!(doc.pages, PageNumbering::Printed);
    let r = audit(&doc, "x.pdf", Options { lang: DocLang::De, ..Options::default() }, &[], Lang::De);
    assert_eq!(r.hits.iter().map(|h| h.page).collect::<Vec<_>>(), vec![Some(1), Some(2), Some(3)]);
    // Stacked margin notes: the next note's number is no verse; a reference may wrap a line.
    let doc = extract::pdf_pages(&["48 Vgl. Mt. 5,40–42.\n49 Gemeint sind Mt. 5,22 und\nMatth.\n5. 44.".to_string()]);
    let r = audit(&doc, "x.pdf", Options { lang: DocLang::De, ..Options::default() }, &[], Lang::De);
    assert_eq!(ranges(&r), vec![vec![[40_005_040, 40_005_042]], vec![v(40, 5, 22)], vec![v(40, 5, 44)]]);
    assert_eq!(r.hits[2].found, "Matth. 5. 44");
    // Without folios: the physical index.
    let doc = extract::pdf_pages(&["Mt 5,39".to_string(), "Joh 3,16".to_string()]);
    assert_eq!(doc.pages, PageNumbering::Physical);
    assert_eq!(doc.lines.iter().map(|l| l.page).collect::<Vec<_>>(), vec![Some(1), Some(2)]);
}

#[test]
fn context_excerpt_marks_the_reference() {
    let long = format!("{} Joh 3,16 {}", "a".repeat(200), "b".repeat(200));
    let h = one(&long, DocLang::De);
    let marked: String = h.context.chars().skip(h.at as usize).take(h.len as usize).collect();
    assert_eq!(marked, "Joh 3,16");
    assert!(h.context.starts_with('…') && h.context.ends_with('…'));
    assert!(h.context.chars().count() <= 2 * CONTEXT_CHARS + 20);
}

// ---- exports ---------------------------------------------------------------------------------------

fn paged_report() -> Report {
    let doc = extract::tex("% page 3\nJoh 3,16 und 1. Mose 1,1\n% page 7\nJoh 3,16; Röm 9,5 und Joh 3:40\n% page 8\nJoh 3,16\n% page 9\nJoh 3,16\n");
    audit(&doc, "buch.tex", Options { lang: DocLang::De, ..Options::default() }, &[], Lang::De)
}

#[test]
fn scripture_index_in_canonical_order() {
    let r = paged_report();
    let md = export::export(&r, ExportFormat::IndexMarkdown, Lang::De);
    let gen = md.find("## 1. Mose").unwrap();
    let john = md.find("## Johannes").unwrap();
    let rom = md.find("## Römer").unwrap();
    assert!(gen < john && john < rom, "{md}");
    assert!(md.contains("- 3,16 — 3, 7–9"), "{md}");
    // The non-existent Joh 3,40 is not indexed.
    assert!(!md.contains("3,40"), "{md}");
    let tex = export::export(&r, ExportFormat::IndexLatex, Lang::De);
    assert!(tex.contains("\\indexentry{43@Johannes!043003016-043003016@3,16}{7}"), "{tex}");
    assert!(tex.contains("\\indexentry{01@1. Mose!001001001-001001001@1,1}{3}"), "{tex}");
    let typ = export::export(&r, ExportFormat::IndexTypst, Lang::En);
    assert!(typ.contains("== John\n/ 3\\:16: 3, 7–9"), "{typ}");
    // Without pages: LaTeX index environment, Markdown with counts.
    let r = run("Joh 3,16 und Joh 3,16 und Röm 9,5", DocLang::De);
    let tex = export::export(&r, ExportFormat::IndexLatex, Lang::De);
    assert!(tex.contains("\\begin{theindex}") && tex.contains("\\subitem 3,16"), "{tex}");
    assert!(export::export(&r, ExportFormat::IndexMarkdown, Lang::En).contains("- 3:16 (2×)"));
}

#[test]
fn corrected_list_exports() {
    let r = paged_report();
    let csv = export::export(&r, ExportFormat::Csv, Lang::En);
    assert!(csv.starts_with('\u{feff}'));
    let lines: Vec<&str> = csv.lines().collect();
    assert_eq!(lines.len(), 1 + r.hits.len());
    let bad = lines.iter().find(|l| l.contains("Joh 3:40")).unwrap();
    assert!(bad.contains("no-verse") && bad.contains("error"), "{bad}");
    assert!(bad.contains("Joh 3,40"), "corrected form in the prevailing format: {bad}");
    let md = export::export(&r, ExportFormat::Markdown, Lang::De);
    assert!(md.contains("| S. 7, Z. 4 | Joh 3:40 | Joh 3,40 |"), "{md}");
}

// ---- shared parser -----------------------------------------------------------------------------------

#[test]
fn shared_parser_knows_latin() {
    let p = refs::parse("Ioan. 1, 1", Lang::En).unwrap();
    assert_eq!(p[0].canon_from(), 43_001_001);
    assert_eq!(refs::parse("3 Reg. 17, 1", Lang::De).unwrap()[0].canon_from(), 11_017_001);
    assert_eq!(refs::parse("Apoc. 5, 9", Lang::De).unwrap()[0].canon_from(), 66_005_009);
    // Deuterocanonical forms are no passage for the query parser.
    assert!(refs::parse("Sap. 2, 12", Lang::De).is_err());
    assert!(refs::is_risky(refs::Table::De, "Am"));
    assert!(refs::is_risky(refs::Table::La, "Es"));
    assert!(!refs::is_risky(refs::Table::De, "Joh"));
    assert_eq!(refs::latin_alternatives(Some(1), "Reg"), vec![9]);
    let p = refs::parse_chapter_verse(29, "4:1").unwrap();
    assert_eq!(p[0].chapter_from, 4, "chapters are not checked here (Joel 4 in Hebrew numbering)");
}

/// Manual check on a real manuscript:
/// `AUDIT_FILE=<path> [AUDIT_LANG=la] [AUDIT_ALL=1] [AUDIT_CONTEXT=1] [AUDIT_JSON=<out.json>]
/// cargo test --lib audit::tests::manual_file -- --ignored --nocapture`
/// Uses the package's reference editions when `SOZZINI_CONTENT_DIR` holds one.
#[test]
#[ignore = "manual: needs AUDIT_FILE"]
fn manual_file() {
    let Ok(path) = std::env::var("AUDIT_FILE") else { return };
    let lang = match std::env::var("AUDIT_LANG").as_deref() {
        Ok("de") => DocLang::De,
        Ok("en") => DocLang::En,
        Ok("pl") => DocLang::Pl,
        Ok("la") => DocLang::La,
        _ => DocLang::Auto,
    };
    let editions = std::env::var("SOZZINI_CONTENT_DIR")
        .ok()
        .and_then(|d| crate::content::ContentStore::open(std::path::Path::new(&d)).ok())
        .map(|s| crate::modules::canon::load_ref_editions(&s))
        .unwrap_or_default();
    let r = audit_file(std::path::Path::new(&path), Options { lang, ..Options::default() }, &editions, Lang::De).unwrap();
    if let Ok(out) = std::env::var("AUDIT_JSON") {
        std::fs::write(out, serde_json::to_string(&r).unwrap()).unwrap();
    }
    println!("{:?} {:?} pages={:?} lines={} {:?}", r.format, r.lang, r.pages, r.lines, r.counts);
    for h in r.hits.iter().filter(|h| !h.flags.is_empty() || std::env::var("AUDIT_ALL").is_ok()) {
        let msgs: Vec<&str> = h.flags.iter().map(|f| f.message.as_str()).collect();
        println!("p{:?} l{} {:?} → {} | {} | {}", h.page, h.line, h.found, h.label, h.corrected, msgs.join(" / "));
        if std::env::var("AUDIT_CONTEXT").is_ok() {
            println!("    {:?}", h.context);
        }
    }
}

/// The file flow the commands use: a path in, a report and exports out (DOCX zip, TeX, unknown type).
#[test]
fn files_by_path() {
    use std::io::Write;
    let dir = std::env::temp_dir().join(format!("audit-test-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();

    let docx = dir.join("Übersetzung.docx");
    let mut z = zip::ZipWriter::new(std::fs::File::create(&docx).unwrap());
    let opts = zip::write::SimpleFileOptions::default();
    z.start_file("word/document.xml", opts).unwrap();
    z.write_all(
        r#"<w:document xmlns:w="w"><w:body><w:p><w:r><w:t>Wie Joh. 3,16 und Röm. 9,5 lehren;</w:t></w:r></w:p><w:p><w:r><w:lastRenderedPageBreak/><w:t xml:space="preserve">vgl. Matth. 3,35.</w:t></w:r></w:p></w:body></w:document>"#
            .as_bytes(),
    )
    .unwrap();
    z.finish().unwrap();
    let r = audit_file(&docx, Options { lang: DocLang::De, ..Options::default() }, &[], Lang::De).unwrap();
    assert_eq!(r.file_name, "Übersetzung.docx");
    assert_eq!(r.counts.refs, 3);
    assert_eq!(r.counts.errors, 1);
    assert_eq!(r.hits[2].page, Some(2));
    let csv = export::export(&r, ExportFormat::Csv, Lang::De);
    assert!(csv.contains("Matth. 3,35"), "{csv}");
    let idx = export::export(&r, ExportFormat::IndexLatex, Lang::De);
    assert!(idx.contains("{1}") && !idx.contains("3,35"), "{idx}");

    let tex = dir.join("main.tex");
    std::fs::write(&tex, "\\page{7}Ioan. 1. v. 1 % Kommentar Rom. 9. 5\n").unwrap();
    let r = audit_file(&tex, Options { lang: DocLang::La, ..Options::default() }, &[], Lang::En).unwrap();
    assert_eq!(r.hits.len(), 1);
    assert_eq!(r.hits[0].page, Some(7));
    assert_eq!(r.hits[0].ranges, vec![[43_001_001, 43_001_001]]);

    let other = dir.join("x.epub");
    std::fs::write(&other, "Joh 3,16").unwrap();
    assert!(audit_file(&other, Options::default(), &[], Lang::De).unwrap_err().starts_with("[audit:format]"));
    assert!(audit_file(&dir.join("missing.txt"), Options::default(), &[], Lang::De).unwrap_err().starts_with("[audit:io]"));
    std::fs::remove_dir_all(&dir).ok();
}
