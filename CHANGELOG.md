# Changelog

All notable changes to Socinus Studio are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project adheres to [Semantic Versioning](https://semver.org/). Versions below 1.0.0 are previews.

## [Unreleased]

## [0.1.0] – unreleased

First public preview for macOS, Windows and Linux. Everything below is new in this version; it is grouped by area.

### Workspace, windows and sessions

- Desktop app for macOS (Apple silicon and Intel), Windows and Linux with an edge-to-edge window and its own title bar; panels dock with tabs, split freely and can be closed all at once.
- Link groups A/B/C: linked panels follow the same passage and word; panels opened from a linked panel join its group.
- One box (⌘K / Ctrl+K and on the start page) for references, Strong numbers, words, questions, commands, works, persons and places, with fuzzy matching and recent entries.
- Start page with “continue where you left off”, a Today card (verse of the day and a short passage from the works), tiles for all tools and today's reading.
- First start without setup: interface language from the system, a matching Bible, a study layout at John 1.
- Any number of windows in one running app; panels move between windows by dragging a tab out or from the Window menu; “Merge All Windows”.
- Each window is its own session with its own link groups, layout and back/forward history, named after its first passage or search (renameable). New Session Window (⇧⌘N / Ctrl+Shift+N), Duplicate Session, “Open in new session” from verses, search hits and lexicon words; a window can share its link groups with another session.
- Closed windows keep their session: Open Recent Session (File menu, start page) brings it back; all open windows with their layouts reopen on the next start.
- Full menu bar on all three systems (native on macOS, in the title bar on Windows and Linux with keyboard access), right-click menus on words, verses, chapters, books, search hits, lexicon entries and work paragraphs (also Shift+F10 and the context-menu key), and a keyboard shortcut overview.
- Settings (⌘, / Ctrl+,) for language, theme, text size, default Bible per language, edition order, reader options, citations, quick lookup, AI access and shortcuts; About with version, content build and all licences.

### Reading and Bible editions

- Bible reader with headings, paragraphs and poetry, words of Jesus in red, edition notes, KJV italics, Psalm titles, verse-per-line mode, favourites and a last-read mark per book; book and chapter picker; keyboard navigation.
- Editions: Luther 1912, KJV, BSB, Elberfelder 1905, Biblia Gdańska, Septuagint (Greek and Brenton) and the Racovian New Testament 1630 with its notes in the margin.
- 21 further public-domain editions in more than ten languages (among them Textbibel, ASV, WEB, YLT, Darby, Geneva, Douay-Rheims, Tyndale, Vulgate, Segond, Reina-Valera 1909, Diodati, Statenvertaling, Kralice, Synodal, Károli), with native book names; edition lists are grouped by language.
- Greek and Hebrew source editions: Stephanus 1550, Elzevir 1624, Scrivener 1894, Robinson-Pierpont 2018, Tischendorf 8, Westcott-Hort 1881, Nestle 1904 and the Westminster Leningrad Codex (right to left, switches for vowel points and accents); differing versification is mapped.
- Parallel view with up to six editions aligned verse by verse, interlinear view, and a compare panel with one verse in all editions; word differences are marked (Racovian NT against Luther, Greek editions against a chosen base).
- Cross references (Treasury of Scripture Knowledge) with text previews; anchor words appear in the language of the edition you read.
- References in German, English and Polish (`Joh 1,1`, `jn 1 1`, `1 J 1,1`, lists, ranges, f/ff); ambiguous input offers a choice; 38 named pericopes.

### Original languages and word study

- Hover a word for lemma, transliteration, gloss and morphology; one click opens it in the lexicon and word study.
- Lexicon with glosses and definitions in the interface language (German, English, Polish, with marked fallback); morphology codes (Robinson/TAGNT, TAHOT) explained in plain language.
- Word study report: key figures, distribution by book, renderings per edition with alignment level, morphology distribution, keyword-in-context concordance with filters, and the passages of the Socinian works on verses with the word.
- “Meanings and use” charts in the word study: meanings, renderings per edition, grammatical forms and distribution over the Bible; a slice filters the concordance; compare two words; export as PNG or SVG.
- Highlight a lemma everywhere in the chapter.

### Passage guide, context rail and overviews

- Passage guide: text, original words with short studies, rare key words, outline from headings, repetition finder, cross references and “What did the Socinians say?” grouped by work.
- Context rail beside the reader that follows the current verse: Socinian passages citing it (three at a time), the 1630 note, Racovian Catechism questions, dispute dossiers and cross references; heat marks in the margin (⌘\ / Ctrl+\ toggles the rail).
- Look-up pages for words, authors, works and Bible books; hover cards for references and terms.
- Overviews: Bible books explorer, works ↔ Bible heat map, Old ↔ New Testament cross-reference arcs.

### Search

- Search the Bible, the works, Strong numbers or everything; query builder for AND/OR/NOT/NEAR, distribution chart by book, filters by language, author and work.
- Meaning search, fully offline: finds verses by concept even when the word is absent.
- “Verses like this”, spelling suggestions, and cited answers made of exact excerpts (three of at most 300 characters each, more on request) with their sources. No text is generated.
- Accent-insensitive Greek and pointing-insensitive Hebrew search.

### Socinian library

- Library of 217 works in eight languages, grouped by author, with search and filters.
- Work reader with table of contents, footnotes in the margin, glossary popups, clickable Bible references and a citation index per work.

### Apologetics

- 63 dispute dossiers as pages of their own: question, received reading and Socinian answer with typed arguments, original-language key words, history of interpretation and work passages; disputed verses are marked in the reader.
- Objection trainer: practise answers in both directions with spaced repetition; progress is part of backups.
- Rebuttal builder: paste a list of verses and get a structured, cited response as a note or PDF.

### Text witnesses and grammar

- Witness view: verses where the Textus Receptus and the critical text differ, a Greek chapter with witness marks, and six explained variants (1 Tim 3:16, Acts 20:28, 1 John 5:7–8, John 1:18, Rom 9:5, Jude 5); a reader switch marks the affected words in KJV, BSB, Luther, Elberfelder and Gdańska.
- Construction finder for the Greek New Testament: Granville Sharp (strict and broad), Colwell, θεός with and without the article, ὁ ὤν, ἐγώ εἰμι, objects of προσκυνέω; each shows its rule, caveats and counter-positions; export as PDF or Markdown.

### Notes, studies and sermons

- Highlights in five colours and underline, removed with one click and Undo; show or hide them.
- Rich-text notes with linked references and embedded verses, verse lists, notebooks, tags and automatic titles; highlights and notes on work paragraphs are stored as anchors.
- Bible study builder with observation, interpretation and application questions, Racovian Catechism questions and Socinian quotes; leader and participant versions as print, PDF or Markdown.
- Sermon editor with outline, passages, illustrations and notes; one click to slides or a handout.
- Encrypted backups (`.szbackup`) with an optional password.

### Socinus Bible parity

- Import of a Socinus Bible backup (notes, highlights, bookmarks, verse lists, reading-plan progress, history) with preview, merge or replace.
- Reading plans with progress and a daily passage from the works.
- The six topic paths (Trinity, pre-existence, atonement, original sin, predestination, church).
- Persons & history: life pictures with public-domain portraits, timeline and map; persons and places in the one box.

### Slides and presentation

- Slide decks generated from passages, verse lists, search hits, dossiers, word studies, passage guides, edition comparisons, notes and sermons; long verses are split; speaker notes are prefilled.
- Eight themes (Socinus, Parchment, Night, Minimal, Slate, Fir green, Contrast, Manuscript), 16:9 and 4:3.
- Presentation on a second screen with presenter view (current and next slide, notes, timer), black screen key, and live mode for services.
- Export as PDF, handouts with 2, 4 or 6 slides per page, or PNG per slide.

### PDF

- Book-quality PDF typesetting with embedded fonts and hyphenation: study sheet, word study, Bible study handout, comparison table, interlinear sheet, sermon outline.
- Reader's edition: Greek NT or Hebrew OT running text with glosses for rare words (threshold adjustable) as footnotes or a side column, up to a whole book.
- A4, A5 or Letter, one or two columns, table of contents; live preview, save and print.

### Citations, sharing and links

- Copy with citation in six styles (plain, Chicago, SBL, APA, MLA, DIN ISO 690) in German, English or Polish.
- Copy as footnote: Word footnote (macOS), LaTeX footnote, biblatex cite, Markdown footnote, BibTeX entry and `.bib` file.
- Share cards and verse images in the Socinus Bible design: four styles; square, story, landscape and banner formats; save as PNG or copy.
- Errata report from the work reader: names the passage and its revision and opens your mail program or saves a file.
- `socinusstudio://` links to passages, words, works, dossiers, notes and searches; “Copy link” in the reader, lexicon, work reader and editors.
- Study packs (`.sstudy`) with notes, highlights, verse lists, studies, sermons and slide decks; import with preview and per-item conflict choices; opening a pack file or dropping it on the window imports it.

### For authors and editors

- Reference auditor: open, drop or paste a manuscript (DOCX, ODT, Markdown, TeX, text, PDF) to find every Bible reference, including 16th–17th-century Latin forms; flags non-existent verses, numbering differences, ambiguous abbreviations, Vulgate psalm numbers and inconsistent formats with a corrected form; export as CSV or Markdown.
- Scripture index with page numbers in canonical order, as LaTeX, Typst or Markdown.

### Desktop integration

- Quick lookup from any app with a global shortcut (⌥Space on macOS, Ctrl+Alt+Space on Windows and Linux, changeable): preview a reference, Strong number or word, Enter copies it with citation, ⌘Enter / Ctrl+Enter opens it in Studio.
- Menu-bar/tray item with verse of the day, recent passages, quick lookup, today's reading and slide controls; the app can keep running in the menu bar.
- One running instance: starting the app again opens a new window.

### Your own modules

- Import Bibles, commentaries, dictionaries, cross references, devotionals and books: MyBible, Zefania XML, e-Sword, theWord, OSIS, USFM, SWORD, EPUB, PDF, Markdown and text.
- Module manager with preview, enable/disable, rename, delete and re-index; modules appear in edition lists, the context rail, commentary and dictionary panels, merged cross references and “My books” in the library.

### AI access (MCP)

- A local MCP server in the app (`--mcp`) gives AI clients such as Claude Desktop, Claude Code, Cursor and VS Code 20 read-only tools: passages, search, compare, word study, lexicon, original text, cross references, passage guide, works, meaning search, cited answers, dossiers and catechism; access to your notes and highlights is a separate switch.
- Off by default (Settings › AI access); every quote carries its citation and counts against the same limits as the app; a local call log records no returned text.

### Themes, accessibility and languages

- Four colour schemes: light, cream (warm evening palette), dark and black; automatic switching by system setting or time of day.
- Interface zoom (⌘+ / ⌘−) up to 200 % and a separate text size.
- Interface in German, English and Polish, including the menus, with an automatic completeness check.
- Screen-reader support (verse numbers announced, named regions, live announcements on verse navigation), focus kept inside dialogs, one visible focus ring, WCAG AA contrast in all schemes.

### Content protection and privacy

- Bible texts, original-language data and the works library ship as encrypted packages with one key per file; altered packages are refused at start.
- Protected texts (Racovian NT 1630 and the works) are exported only through the export rule: many verbatim quotes per document, each with its citation, at most 40 chapters or sections, 30,000 characters and a quarter of any work per export, with an hourly and daily limit. Reading has a limit above human reading speed.
- No telemetry, no account, no network connections of the app's own.

### Performance and reliability

- Measured budgets for start, chapter switch, word study and search; long lists are virtualised and panels load on demand.
- Notes, studies and sermons save automatically within a second of typing; the user database checks itself on start, recovers from the newest automatic snapshot if needed, and takes snapshots before migrations, after updates, before imports and daily.

### Known limitations

- Preview installers are not notarised (macOS) or code-signed (Windows); the first start needs a manual confirmation (see README).
- No automatic updates yet: install a new version over the old one; your data stays.
- The panel for verse lists is still titled “Collections”.
- “What did the Socinians say?” covers German and English works; other languages follow when the reference index exists for them.
