# Import quality

How well an imported document becomes a book in Socinus Studio: Bible references linked (hover card, click opens the reader, listed under "Cited in your books"), footnotes linked both ways, a table of contents, full-text search, title and language. Measured for 0.3.1 on 2026-12-09; "before" is `develop` at 094a0b5, "after" is this change.

## Method

- **Sample with an answer key.** A short sermon written for the test in German, English and Polish (no private text): 108 references with a book name (single verses, ranges, chapters, lists such as "Joh 1,1.14; 3,16" or "Rev 1:8 and 21:6", numbered books, "1 Kor 13,4–7", "Röm 8,38f"), 7 references without a book ("V. 36", "vv. 12-13", "w. 24"), traps that must stay text (dates, "3,5 km", "Kapitel 3 dieses Vortrags", times), 21 headings in two levels and 12 footnotes.
- **Every format.** The sample was converted with pandoc (DOCX, ODT, EPUB 2 and 3, HTML, plain text), with TextEdit's converter `textutil` (DOCX and ODT without heading styles, HTML and plain text of a Word file), with XeLaTeX (PDF with bookmarks; PDF without bookmarks, hyphenated, one and two columns), and with a small generator for Word files without any styles (numbered outline lines only) and mixed ones (styled chapters, bold sub-headings).
- **Every path.** Each file was imported through My Books (`personal::create`), the module manager (`import::stage` and `commit`) and, for HTML and text, "New book from clipboard" (`personal::create_from_paste`). The three paths gave the same numbers everywhere.
- **Measured.** Linked references against the answer key (every miss and every false link listed), rows of the reference index behind "Cited in your books" (always equal to the linked references), table-of-contents entries, note marks and notes that link to each other, full-text hits for words of every section, title, author and language.

## Matrix (German, English and Polish sample summed)

| Format | References with a book | References without a book | False links | TOC entries (expected) | Notes linked both ways | Title | Language |
|---|---|---|---|---|---|---|---|
| DOCX, heading styles (pandoc) | 105/108 → **108/108** | 1/7 → **7/7** | 0 | 21/21 | 12/12 | 3/3 | 3/3 |
| DOCX, styled chapters + bold sub-headings | 105/108 → **108/108** | 1/7 → **7/7** | 0 | 13/24 → **24/24** | 12/12 | 0 → **3**/3 | 0 → **3**/3 |
| DOCX, no styles, numbered outline lines | 105/108 → **108/108** | 1/7 → **7/7** | 0 | 2/24 → **24/24** | 12/12 | 0 → **3**/3 | 0 → **3**/3 |
| DOCX, no heading styles, larger bold lines (TextEdit) | 105/108 → **108/108** | 1/7 → **7/7** | 0 | 15/21 → **21/21** | 0/0 | 0 → **3**/3 | 0 → **3**/3 |
| ODT, heading styles (pandoc) | 105/108 → **108/108** | 1/7 → **7/7** | 0 | 21/21 | 0/0 → **12/12** | 3/3 | 3/3 |
| ODT, headings by font size only (TextEdit) | 105/108 → **108/108** | 1/7 → **7/7** | 0 | 0/21 → **21/21** | 0/0 | 0 → **3**/3 | 0 → **3**/3 |
| EPUB 2 | 101/108 → **108/108** | 1/7 → **7/7** | 0 | 21/21 | 12/12 | 3/3 | 3/3 |
| EPUB 3 | 101/108 → **108/108** | 1/7 → **7/7** | 0 | 21/21 | 12/12 | 3/3 | 3/3 |
| HTML (pandoc), also pasted | 105/108 → **108/108** | 1/7 → **7/7** | 0 | 21/21 | 0/0 → **12/12** | 3/3 | 3/3 |
| HTML of a Word file (TextEdit), also pasted ¹ | 93/108 → **96/108** | 1/7 → **7/7** | 0 | 0/21 → **8/21** | 0/0 | 3/3 | 0 → **3**/3 |
| Markdown | 105/108 → **108/108** | 1/7 → **7/7** | 0 | 21/21 | 0/0 | 3/3 | 3/3 |
| Plain text (pandoc), also pasted ² | 105/108 → **108/108** | 1/7 → **7/7** | 0 | 0/21 → **8/21** | 0/0 | 0 → **3**/3 | 0 → **3**/3 |
| Plain text of a Word file (TextEdit), also pasted ¹ ² | 93/108 → **96/108** | 1/7 → **7/7** | 0 | 0/21 → **8/21** | 0/0 | 0 → **3**/3 | 0 → **3**/3 |
| PDF with bookmarks | 100/108 → **108/108** | 1/7 → **7/7** | 4 → **0** | 0/21 → **21/21** | 0/0 → **12/12** | 3/3 | 0 → **3**/3 |
| PDF without bookmarks, hyphenated ³ | 100/108 → **108/108** | 1/7 → **7/7** | 4 → **0** | 0/0 | 0/0 → **12/12** | 0/3 | 0 → **3**/3 |
| PDF, two columns, hyphenated ³ | 100/108 → **108/108** | 1/7 → **7/7** | 4 → **0** | 0/0 | 0/0 → **12/12** | 0/3 | 0 → **3**/3 |

1. TextEdit leaves out the footnotes when it converts a Word file to HTML or text: 12 references are not in the file at all (96 of the 96 that are there are linked).
2. A plain text has no formatting: headings are found when they are numbered ("1. EINLEITUNG: …", "II. The Law", "Kapitel 2 – …"), written in capitals, or Markdown. The German sample's headings are not numbered.
3. A PDF without bookmarks becomes one section per page, titled with the page number and its first line. Its title is the PDF's own title, else the file name.

## Real-world files

| Document | Linked references before → after | Table of contents | Notes both ways | Title and language |
|---|---|---|---|---|
| Lecture manuscript typed without any formatting (DOCX, German, private) | 60 → 62 | 2 → 19 entries (9 numbered parts, 10 chapter lines) | no notes | file name → first line; language detected |
| Luther's commentary on Galatians, Project Gutenberg (EPUB / HTML / TXT, English) | 159 / 159 / 157 → 176 / 176 / 174 | unchanged (12 / 14 / 26) | unchanged | HTML: "Penelope …" → the book's Dublin Core title; TXT: file name → title, author and language from the Gutenberg header |
| Spurgeon, Talks to Farmers, Project Gutenberg (EPUB / HTML / TXT) | 20 → 21 each | TXT: a contents line, bylines and the Gutenberg marker are no longer headings | unchanged | TXT: from the Gutenberg header |
| Skarga, Kazania sejmowe, Wolne Lektury (EPUB / HTML, Polish) | 268 → 274 / 275 (one false link in a note, "wersety 4" taken from the note before, is gone) | unchanged | EPUB 1,518 / 1,518; HTML 0 → 2,563 links (752 notes both ways, through `name` anchors) | HTML: language detected |
| German sermons from Wikisource (HTML) | 29 → 32 | table heads ("Textdaten") are no headings | 0 → 3 / 3 | unchanged |

An independent count with a regular expression over the lecture manuscript found 60 references: 59 are linked, plus three the expression misses but that are right (two references without a book, one with the full book name "Daniel"); the one not linked stands in a heading (see limits). No false links. In the Gutenberg commentary the list continuations ("1 Cor. 1:23, 24", "Ex. 20:2, 3, 6, 12") link to the right verses; a false link ("as Isaiah says, chapter 28, verse 20" taken as the Romans passage before it) was found this way and fixed.

## Performance

A 300-page book (593,000 characters, 10,920 references, 1,260 footnotes; 368 pages as PDF), imported, linked and indexed (full text and references) in a debug build:

| DOCX | DOCX without heading styles | ODT | EPUB | HTML | Pasted HTML | Text | PDF |
|---|---|---|---|---|---|---|---|
| 0.82 s | 0.90 s | 0.81 s | 0.83 s | 0.78 s | 0.84 s | 0.77 s | 1.14 s |

The module manager path takes the same time. Every format gives the same 10,920 linked references.

## Limits

- A reference inside a heading that opens a section ("3. Predigt über Röm 8,28") is not linked: the heading is the section's title. (Fixed in 0.4.0: the heading opens the body as well and is linked; see [`import-matrix.md`](import-matrix.md).)
- A document without any formatting and without numbered headings (the HTML or text TextEdit makes from a Word file) cannot tell its headings from short paragraphs; it is split into sections of 80 paragraphs.
- PDF: headings are found only through bookmarks; notes are linked when mark and note are on the same page; a PDF whose text layer has no digits (fonts without a Unicode map, as in the Wolne Lektury PDF tested) cannot be linked; scanned PDFs have no text.
- A reference without a book continues the passage before it in the same section. When a book is named only in words in between ("as Isaiah says, verse 20"), it is still linked to the passage before; a chapter named in words ("chapter 28, verse 20") is caught. A note starts without a passage (its "V. 31" belongs to the place of its mark), so such a reference in a note is linked only after a reference with a book in the same note; a note is recognised by the mark or link it opens with (pandoc's notes, which end with their link, are not). A book outside the canon ("Sir 24,8", "2 Mch 7,9") ends the passage before; its own verses are not linked.
- PDF notes whose marks are Unicode superscript digits ("⁹⁴", as in the Wolne Lektury PDF) are kept as text, not linked; a note set in the same size as the running text is linked only at the foot of the page.
- Old English chapter numerals need a verse ("John iii. 16").
- Markdown footnotes (`[^1]`) stay text: kept and searchable, not linked.
- A text file that opens with its author's name gets that name as its title (edit it in the book's details).
