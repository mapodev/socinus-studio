# Import matrix (0.4.0)

How "My books" turns documents into books, measured for 0.4.0 on 2026-12-10/11 after a tester could not import a single file with 0.3.1 (see [ADR 0009](adr/0009-approved-files.md) for that bug). The earlier measurement for 0.3.1 is in [`import-quality.md`](import-quality.md).

## Method

- **Documents.** Twelve documents written for the test (German, English, Polish; no private text) and the tester's own lecture manuscript (DOCX without any formatting, German, private). They stay out of the repository. Each comes with an answer key: every Bible reference as written, with its OSIS range, where it stands (text, heading, list, footnote) and notes such as `list`, `context` ("V. 5"), `ff`, `ibid` ("ebd."). References without a book name that a reader could only guess ("Kapitel 2–3" as a section of a talk about Revelation) are marked optional.
- **Answer key in the document's numbering.** The numbers are taken as written and mapped to the canon through the same reference versification the linker uses (Luther 1912/Elberfelder 1905 for German, Gdańska for Polish, KJV for English): German "Ps 22,6" counts the psalm title as verse 1 and is KJV Ps 22:5. The matrix measures recognition; the numbering tables have their own tests.
- **Import.** `personal::create`, the code behind the shelf, with the reference editions of the content package. Run: `IMPORT_MATRIX_DIR=<folder> SOZZINI_CONTENT_DIR=<content> cargo test --lib modules::tests::matrix -- --ignored --nocapture` (`src-tauri/src/modules/tests_matrix.rs`; `IMPORT_MATRIX_SHOW=1` prints every missed reference with its paragraph and the links around it).
- **Clipboard.** HTML, text and Markdown documents are imported a second time through the clipboard path (see below).
- **Measured.** Linked references against the key (a link must have the expected range; one link counts once), links nobody expected, sections and TOC entries, note marks and notes linked both ways, full-text search for a word of the book, and the reverse index ("Cited in your books") for the first linked passage. Times are from a debug build.

## Result

| Document | Format | Lang | Import | Sections / TOC | Notes (marks / notes) | References found / expected | False links | Search | Cited in |
|---|---|---|---|---|---|---|---|---|---|
| Lecture manuscript (tester, no formatting) | DOCX | de | ok, 27 ms | 19 / 19 | – | 59 → **60/60** (optional 3 → 6/18) | 0 | ok | ok |
| The same as plain text | TXT | de | ok, 21 ms | 10 / 10 | – | **60/60** (optional 6/18) | 0 | ok | ok |
| Study, 3.3 MB of text, 61 headings | DOCX | de | ok, 1.8 s | 61 / 61 | – | 1,914 → **1,998/2,001** | 0 | ok | ok |
| The same as plain text | TXT | de | ok, 1.8 s | 60 / 60 | – | 1,915 → **1,998/2,001** | 0 | ok | ok |
| Lecture with footnotes | PDF | de | ok, 25 ms | 2 / 5 | – | 17 → **19/19** | 0 | ok | ok |
| Bible study with footnotes | ODT | de | ok, 10 ms | 7 / 7 | 6 / 3 | **19/19** | 0 | ok | ok |
| House group notes ("ebd.", "ib."), underlined headings | TXT | de | ok, 7 ms | 1 → 6 / 6 | – | 26 → **28/28** | 0 | ok | ok |
| Sermon with footnotes, heading styles | EPUB | en | ok, 10 ms | 3 / 3 | 6 / 6 | 29 → **31/31** | 0 | ok | ok |
| Study page, a reference inside a link | HTML | en | ok, 5 ms | 6 / 6 | 2 / 2 | **11/11** | 0 | ok | ok |
| Study notes | Markdown | en | ok, 4 ms | 4 / 4 | – | **10/10** | 0 | ok | ok |
| Sermon, Polish style names, footnotes | DOCX | pl | ok, 11 ms | 7 / 7 | 8 / 4 | 29 → **31/31** | 0 | ok | ok |
| Sermon without any styles | DOCX | pl | ok, 11 ms | 7 / 7 | – | 29 → **31/31** | 0 | ok | ok |
| Snippet as copied from a web page | HTML | de | ok, 4 ms | 1 / 1 | – | **3/3** | 0 | ok | ok |

**Clipboard.** "New book from clipboard" (`personal::create_from_paste`, fed with the document's HTML or text, the way the clipboard holds a copied page or text) gives the same numbers as the file for every HTML, text and Markdown document above. The live system clipboard was not used in this test.

"→" shows develop's linker (9f9026e, measured with the same answer key in an earlier version of this harness that matched links by range only) and the result after the fixes below. A first run that took the key's numbers as KJV numbers reported 16 false links; all were German psalm and Isaiah numbers (and the title verse of Ps 110), where the linker was right. The three references still missing in the large study are by design: "Mal 3" and "Mi 6" without a word before them that announces a passage ("Auch Mal 3 spricht …", "Wer Mi 6 im Zusammenhang liest") and a "V. 1" after such a "Mi 6".

## Fixed in this round

- **References in headings** ("2.3 Zur Auslegung von Röm 9,5", "8.3 Hebr 1,8 und Psalm 45", "Mt 5–7" in a Polish heading, the numbered section titles of the tester's manuscript) were never linked: the heading became the section's title and left the body. It now opens the body as well (Word, ODT, HTML, text with numbered headings, Markdown), is linked and indexed like any text, and the reader shows it, with its links, in place of the plain title.
- **A section number before a book** ("3.2 Johannes 1,1–18") was read as "2 Johannes 1,1–18", which does not exist, so nothing was linked. After a verse the number is the next book's ordinal again ("Röm 5,8.2 Kor 5,21").
- **PDF lists** ("Röm 3,23; 5,8; 6,23"): Word's PDF export maps the semicolon of some fonts to U+037E GREEK QUESTION MARK, which looks the same; the list ended after the first passage. PDF text is now taken in its canonical Unicode form (which also joins a letter and an accent drawn as two glyphs).
- **Two-letter and risky book forms with a chapter only** ("Siehe dazu Ez 43", "vgl. Mi 6", "Zentrale Stelle: Ex 20", "Zum Nachlesen: Mal 3", "(Ex 20)") are linked when a bracket, a lead word ("vgl.", "siehe", "s.", "dazu", "in", "aus", "auf", "an", "nach", "cf.", "see", "zob.", "por.", "w") or a label with a colon announces the passage. Without such a cue they stay text, as before ("am Mi 6 Uhr", "zum ersten Mal 3 Tage"), and they now end the passage before: a following "V. 8" is no longer linked to the wrong chapter. A date or an ordinal ("Termin: Am 3. Tag", "(Am 24. Dezember)", "Na 3. stronie") is no chapter unless a word such as "vgl.", "siehe" or "cf." stands right before it ("vgl. Am 3. Dort …"), and a lone Roman numeral ("In Romans I think") never is.
- **Underlined headings in plain text** ("Title" over "=====", "Part" over "-----", as many notes and Markdown files write them) stayed text: the notes' title read "Notizen Hauskreis – … =====" and had one section, and the TOC of the large study showed the dashes. They are now headings (`=` level 1, `-` level 2), and an underlined first line is the book's title. Numbered outline lines under them are still found.
- **Markdown headings** give their section the title as the reader shows it (emphasis and escapes resolved, closing `#`s dropped), so the reader prints it once.
- **A pasted text with chapter lines** named its opening section after the temporary file ("VORTRAGSTEXT _ Offenbarung_ Absender_ …"). It now takes the first line, as a structured document does.
- **"ebd.", "ebenda", "ibid.", "ib.", "tamże"** right after a passage in the same paragraph link to that passage. Not when a number stands between them (a page, a year, another source), and not when they carry a page or a verse of their own ("ebd., S. 12", "ibid. p. 4", "ebd. V. 5" — the verse is linked on its own).

## Limits

- Risky and two-letter book forms (Am, Da, Es, Ob, Na, Hab, Mal, Ne, Hi; Ez, Mi, Ex …) with a chapter only need a cue (see above); with chapter and verse they are always linked.
- Section titles without a book ("Kapitel 2–3" in a talk about Revelation) are not linked.
- Markdown footnotes, PDF headings without bookmarks: as in [`import-quality.md`](import-quality.md#limits).
- Books imported before 0.4.0 keep their old sections (headings without links, an underline in the text) until "Update" reads the source again. The book's title is kept on update; it can be changed under "Save details".
- In the large study as plain text, "7.3 1. Kor 8,6 und das Schma" is not taken as a heading (the Word version has it styled). Its references are linked.
