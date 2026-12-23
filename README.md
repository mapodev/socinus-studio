<p align="center">
  <img src="docs/brand/logo.png" alt="Socinus Studio logo" width="220">
</p>

<h1 align="center">Socinus Studio</h1>

[Deutsch](README.de.md)

Socinus Studio is a free desktop app for studying the Bible together with the writings of the Socinians, the Polish Brethren and the early Unitarian tradition. It runs on macOS, Windows and Linux, works fully offline and needs no account. In the German interface it is called **Sozzini Studio**.

The goal is a study tool that is simpler to use than Logos Bible Software and stronger where it counts for this field: everything is installed and ready on first start, and every result opens. The library of translated Socinian works (221 works in eight languages) and the Racovian New Testament of 1630 are part of the app.

> **Status: version 1.0.0, the first stable release.** Studio is ready for real study and teaching. Back up your notes regularly (File › Back Up My Data…). The Mac App Store and Microsoft Store editions are in preparation; until they appear, install from the downloads below. Report problems on the [issue tracker](https://github.com/mapodev/socinus-studio/issues). Questions, feedback and discussion are welcome in the [Socinus Studio forum](https://forum.socinianism.com/viewforum.php?f=18) (also in [German](https://forum.socinianism.com/viewforum.php?f=20) and [Polish](https://forum.socinianism.com/viewforum.php?f=22); Help › Forum… in the app).

![Reader with parallel editions and the context rail](docs/screenshots/reader-parallel-light.png)

## Contents

- [What you get](#what-you-get)
- [Screenshots](#screenshots)
- [Feature tour](#feature-tour)
- [New in 1.0.0](#new-in-100)
- [Download and installation](#download-and-installation)
- [Privacy](#privacy)
- [Content protection](#content-protection)
- [Licences](#licences)
- [Building from source](#building-from-source)
- [Project documents](#project-documents)

## What you get

| | |
|---|---|
| **Bible editions** | Luther 1912, King James Version, Berean Standard Bible, Elberfelder 1905, Biblia Gdańska, Septuagint (Greek and Brenton's English), 21 further public-domain editions in more than ten languages, and the Greek and Hebrew source texts listed below |
| **Original languages** | Greek and Hebrew words with Strong numbers, morphology in plain language, glosses, and word alignment to the main editions |
| **Racovian New Testament (1630)** | The Socinian translation with its notes, readable side by side with other editions |
| **Socinian library** | 221 works by Fausto Sozzini, Johannes Crell, Jonas Schlichting, Andrzej Wiszowaty, György Enyedi, Michael Servetus and others, in German, English, Polish, Spanish, French, Italian, Dutch and Japanese, with footnotes and glossaries |
| **Dispute dossiers** | 63 disputed passages (Trinity, pre-existence, atonement and more) with the received reading, the Socinian answer, original-language key words and the history of interpretation |
| **Interface** | German, English, Polish |

## Screenshots

| | | |
|---|---|---|
| ![Start page](docs/screenshots/home-light.png) | ![Word study in the dark theme](docs/screenshots/wordstudy-dark.png) | ![Passage guide](docs/screenshots/guide-light.png) |
| Start page and one box | Word study (dark) | Passage guide |
| ![Meaning search with cited answer](docs/screenshots/search-meaning-light.png) | ![Dispute dossier](docs/screenshots/dossier-light.png) | ![Witness view](docs/screenshots/witnesses-light.png) |
| Meaning search | Dispute dossier | Text witnesses |
| ![Bible study builder](docs/screenshots/study-light.png) | ![Presenter view](docs/screenshots/slides-presenter-dark.png) | ![Reader's edition PDF](docs/screenshots/pdf-readers-edition-light.png) |
| Bible study builder | Presenter view (dark) | Reader's edition (PDF) |
| ![Work reader](docs/screenshots/work-reader-light.png) | ![Cream evening theme](docs/screenshots/reader-parallel-cream.png) | ![Quick lookup](docs/screenshots/quick-lookup.png) |
| Socinian work with footnotes | Cream evening theme | Quick lookup from any app |
| ![Bookmarks with categories](docs/screenshots/bookmarks-light.png) | ![Highlights overview](docs/screenshots/highlights-dark.png) | ![Book builder](docs/screenshots/book-builder-light.png) |
| Bookmarks with categories | Highlights overview (dark) | Book builder |

More screenshots and how they are made: [`docs/screenshots/`](docs/screenshots/README.md).

## Feature tour

### Reading and editions

- One reader for every edition: headings, paragraphs and poetry, words of Jesus in red, edition notes, verse-per-line mode, favourites and a last-read mark per book.
- **Parallel view** with up to six editions aligned verse by verse, **interlinear** view (original word, transliteration, Strong number, morphology, gloss) and a **compare** panel that lists one verse in all editions and marks word differences (Racovian NT against Luther; between Greek editions word by word).
- **Greek and Hebrew source editions:** Textus Receptus (Stephanus 1550, Elzevir 1624, Scrivener 1894), Robinson-Pierpont 2018, Tischendorf 8th edition, Westcott-Hort 1881, Nestle 1904, and the Westminster Leningrad Codex (right to left, vowel points and accents can be hidden).
- **Racovian New Testament 1630** with its notes in the margin.
- Cross references (Treasury of Scripture Knowledge) with previews, shown in the language of the edition you read.
- References are typed as you would write them: `Joh 1,1`, `jn 1 1`, `1 J 1,1`, `Rom 8`, `Phil 2:5-11`; ambiguous input such as `ph 1 1` offers Philippians and Philemon.

### Word study

- Hover a word for lemma, transliteration, gloss and morphology; click it for the lexicon entry.
- **Word study report** per Strong number: occurrences, distribution by book (chart), how each edition renders the word, morphology distribution, a keyword-in-context concordance, and the passages in the Socinian works that discuss verses containing the word.
- **Meanings and use** charts: how often the word carries each meaning, how each edition renders it, its grammatical forms and where it occurs; click a slice to filter the concordance, compare two words side by side, export the chart.
- Lexicon in German, English and Polish; morphology codes are explained in plain language.
- Highlight one lemma everywhere in the open chapter.

### Passage guide and context

- **Passage guide** for any verse or section: text, original words with short studies, rare key words, outline from the section headings, repeated words, cross references, and **what the Socinians said** about the passage (work passages grouped by work).
- **Context rail** beside the reader that follows the verse you are on: Socinian passages citing it, the 1630 note, Racovian Catechism questions, dispute dossiers, cross references. Heat marks in the margin show how often the works cite each verse.
- **Look-up pages** for words, authors, works and Bible books, with hover cards for references and terms.
- **Overviews:** Bible books explorer, a works ↔ Bible heat map and Old ↔ New Testament cross-reference arcs.

### Search

- Search the Bible, the works, Strong numbers, or everything at once. A query builder writes AND/OR/NOT/NEAR for you; results show a chart by book and filters by language, author and work.
- **Meaning search** finds verses by idea even when the word is absent ("Trinity" finds verses without the word). It runs offline on the computer.
- **Verses like this**, spelling suggestions, and **cited answers**: a question returns up to three exact excerpts with their sources, more on request. Nothing is generated or paraphrased by an AI model.

### Apologetics: dossiers, trainer, rebuttals

- **Dispute dossiers** as pages of their own: question, received reading, Socinian answer with typed arguments (grammar, context, parallel passages, text), key words, history of interpretation and work passages. Disputed verses carry a mark in the reader.
- **Objection trainer:** practise answers to the classic arguments in both directions, scheduled by spaced repetition.
- **Rebuttal builder:** paste an opponent's list of verses; Studio builds a structured, cited response as a note or PDF.

### Text witnesses and constructions

- **Witness view:** which words stand only in the Textus Receptus or only in the critical text, a list of all differing verses per book, and six explained variants (1 Tim 3:16, Acts 20:28, 1 John 5:7–8, John 1:18, Rom 9:5, Jude 5). A reader switch marks the words in your edition.
- **Construction finder:** transparent grammar searches over the Greek New Testament (Granville Sharp, Colwell, θεός with and without the article, ὁ ὤν, ἐγώ εἰμι, objects of προσκυνέω). Each preset shows its rule, its limits and the counter-positions; hits can be excluded and exported.

### Notes, highlights, studies and sermons

- Five highlight colours and underline; one click removes a highlight, with Undo.
- Rich-text notes with linked references and embedded verses, verse lists (the **Collections** panel), notebooks, tags and search.
- **Bible study builder:** passage, observation/interpretation/application questions, Racovian Catechism questions and Socinian quotes; print a leader and a participant version.
- **Sermon editor:** outline with points, passages and illustrations; one click to slides or a handout.
- Reading plans with progress, the six topic paths of Socinus Bible, and **Persons & history** (life pictures with portraits, timeline, map).
- Import a Socinus Bible backup (notes, highlights, bookmarks, verse lists, reading plans, history) with a preview before merging.
- Complete, encrypted backups with an optional password. Your notes are saved continuously; a damaged database is restored from the newest automatic snapshot.

### Your data and everyday comfort

- **Undo and redo for everything** (⌘Z / Ctrl+Z): notes, highlights, bookmarks, plans, settings, modules and the workspace itself; a **History** panel returns to any earlier point.
- **My Books and the Book Builder:** drop Word, ODT, HTML, Markdown, EPUB, PDF or text files (or paste text) to make personal books with recognised, clickable Bible references; compose new books from your own text, Bible passages in several editions and work quotes, and export them as PDF.
- **Indexed imports:** imported Bibles and books get a full-text index and an outline; a verse shows where it is cited in your imported books.
- **Complete backup** of your data to a stick or cloud folder, restored on a new computer; optional automatic backup.
- **Bible memory** with spaced repetition, a **prayer list**, **custom reading plans**, **bookmarks with categories**, a **highlights overview**, **saved searches** and an interactive translation chart in the word study.
- **Reading comfort:** verse stepping with ↑/↓, verse-exact back/forward history, reading typography, focus mode, read aloud with offline system voices (the spoken word is highlighted), visual filters for Greek and Hebrew morphology, a Copy Bible Verses dialog.
- **Automatic updates** from the GitHub releases (signed; switch off in Settings).
- **Sync** between your computers and the Socinus Bible phone app through one file in a folder your cloud service already syncs (Dropbox, iCloud Drive, OneDrive, Google Drive and others), optionally encrypted with a passphrase; continue reading where another computer stopped. Reading plans, reading progress and audiobook places sync too.

### Live Studio

- **Scenes and sources:** cameras, screen and window capture, pictures, slideshows, text with a ticker or countdown, video files, Bible verses and quiz cards, arranged on a canvas editor with layers, snapping and safe areas. Scene collections are saved automatically.
- **Two formats at once:** every scene has a 16:9 and a 9:16 layout; both are encoded and streamed at the same time.
- **Destinations:** up to 16, with presets for YouTube, YouTube Shorts, TikTok, Twitch, Facebook, Instagram, Kick, LinkedIn, X and custom RTMP(S) servers; switch them on and off while live. Stream keys stay in the system keychain.
- **Production tools:** audio mixer with noise suppression, gate, compressor, limiter and equaliser; video filters; studio mode with preview, program and transitions; a panic scene; recording to video files; hotkeys (also system-wide); eleven scene templates and six platform setups; movable docks and a stats dock.
- **Teaching on air:** verses as lower thirds, quote, word, comparison, person, timeline, map, dossier and reading-plan cards, slides, sermon run sheets and notes, all through the same content protection as the rest of Studio. A presenter dock with a clicker, an "On air" panel and drag and drop to put content on air.

### Audiobooks

- Import, library, player, bookmarks, sleep timer, statistics and sync with the phone as described under "New in 1.0.0". Reading aloud and audiobooks never play at once. There is no read-along text for audiobooks.

### Split view, differences and templates

- One reader panel can hold several panes (editions, original-language texts, modules, commentary of a module, a Socinian work that follows the verse), synchronised verse by verse even when editions number differently; each pane can be decoupled.
- **Mark differences** against a base edition in the compare panel, the parallel view and split panes.
- **Workspace templates** arrange the window for a task in one click; the **command palette** (⌘K / Ctrl+K) reaches everything by name.

### Slides and presentation

- Slide decks generated from a passage, verse list, search, word study, passage guide, dossier, note or sermon; eight calm themes, 16:9 and 4:3.
- **Presentation mode** on a second screen with presenter view (current and next slide, notes, timer); **live mode** shows a typed passage at once (for services). Export as PDF, handouts (2/4/6 per page) or PNG.

### PDF output

- Book-quality PDFs set with Typst, with embedded fonts and hyphenation: study sheet, word study, Bible study handout, comparison table, interlinear sheet, sermon outline, and a **reader's edition** (Greek or Hebrew text with glosses for rare words as footnotes or a side column).
- A4, A5 or Letter; one or two columns; live preview; save or print.

### Citations and sharing

- Copy with a citation in six styles (plain, Chicago, SBL, APA, MLA, DIN ISO 690), in German, English or Polish.
- **Copy as footnote:** Word footnote (macOS), LaTeX `\footnote`, biblatex `\cite`, Markdown footnote, BibTeX entry or `.bib` file.
- **Share cards** and verse images in the Socinus Bible design: four styles, square, story, landscape and banner formats.
- **Errata report:** tell the publisher about a mistake in a translated work in a few clicks.

### For authors, translators and editors

- **Reference auditor:** open or drop a manuscript (DOCX, ODT, Markdown, TeX, text or PDF) and get every Bible reference in it, in German, English and Polish and in the Latin forms of 16th- and 17th-century books (`Ioan. 1. v. 1`, `Rom. IX, 5`, `Psal. 110`). It flags verses that do not exist, numbering differences, ambiguous abbreviations, Vulgate psalm numbers and inconsistent formats, and suggests a corrected form. The file is read on your computer only.
- **Scripture index:** from the same manuscript, an index of Bible references with page numbers, sorted in canonical order, as LaTeX (makeindex/imakeidx), Typst or Markdown.

### Study packs and links

- **Study packs (`.sstudy`):** one file with notes, highlights, verse lists, studies, sermons and slide decks for a friend or a class. The recipient sees a preview and chooses how to merge. Work quotes travel as references, not as text.
- **Deep links** such as `socinusstudio://ref/John.3.16`, `…/word/G26` or `…/dossier/<id>` open the passage in Studio from notes, mail, PDFs or other apps. "Copy link" is available in the reader, lexicon, work reader and editors.

### Sessions and windows

- Any number of windows; each window is its own **session** with its own panels, linked passages (link groups A/B/C) and history, named after its first passage or search.
- Panels dock, split and move between windows (drag a tab out). Closed sessions are kept and can be reopened; everything reopens on the next start.
- Single click opens; right-click menus on words, verses, chapters and search hits; full keyboard control and a shortcut overview.

### Quick lookup and tray

- A global shortcut (⌥Space on macOS, Ctrl+Alt+Space on Windows and Linux, changeable) opens a small lookup window from any app: type a reference, Strong number or word, press Enter to copy it with citation.
- Menu-bar/tray item with verse of the day, recent passages, today's reading and slide controls.

### Themes

- Light, **cream** (a warm evening palette with less blue light), dark and black. Automatic switching follows the system or the time of day (for example cream from 19:00 to 07:00).
- Interface zoom up to 200 % and a separate text size.

### Your own modules

- Import Bibles, commentaries, dictionaries, cross references, devotionals and books: MyBible, Zefania XML, e-Sword, theWord, OSIS, USFM, SWORD, EPUB, PDF, Markdown and text. Imported modules stay on your computer.

### AI access (MCP)

- AI clients such as Claude Desktop, Claude Code, Cursor or VS Code can look up passages, words, dossiers and works through a local MCP server built into the app. It is **off by default** (Settings › AI access), runs only on your computer, and every quote carries its citation. Details: [`docs/MCP.md`](docs/MCP.md).
- Socinus Studio itself contains no generative AI.

### Accessibility and languages

- Interface in German, English and Polish; first start picks the system language and a matching Bible.
- Screen-reader labels (the reader announces verse numbers), keyboard focus that stays inside dialogs, a visible focus ring, WCAG AA contrast in all four themes, and layouts that hold at 200 % zoom.

## New in 1.0.0

The full list is in the [changelog](CHANGELOG.md).

- **Live Studio** (Tools › Live Studio): stream and record like in OBS, built for teaching. Scenes and sources (several cameras, screen and window capture, pictures, text, video files), a canvas editor, **16:9 and 9:16 at the same time**, up to 16 destinations with presets for YouTube, TikTok, Twitch, Facebook, Instagram, Kick, LinkedIn, X and custom RTMP(S), an audio mixer with filters, video filters (chroma key, colour correction, LUT and more), studio mode with transitions, recording, hotkeys, ready-made templates and movable docks with a stats dock. Bible verses, quotes of the works, words, comparisons, persons, timeline, maps, dossiers, reading plans, slides, sermons and notes go on air from a run sheet, with a presenter dock, a clicker and an "On air" panel; drag content onto it. Needs macOS 14 or newer or Windows.
- **Audiobooks** (Library › Audiobooks): import M4B, M4A, MP3, FLAC, Ogg, Opus, WAV and WebM files, folders or ZIP archives; a player with chapters, speed from 0.5× to 3×, sleep timer, bookmarks with notes, media keys and a Playback menu; your place, bookmarks and listening time sync with the Socinus Bible app; statistics, an optional Downloads watch (not in the Mac App Store edition) and "Open with" for `.m4b`.
- **Split view** (View › Split View): several synchronised panes in one reader, side by side and stacked, each with its own edition, module commentary or Socinian work, and **mark differences** of every edition against a base edition.
- **Command palette** (⌘K / Ctrl+K): every command, work, section, dossier, topic path and reading plan; the shortcut overview checks for conflicts.
- **Workspace templates** (Window › Workspace Templates…): seven built-in layouts (Study, Parallel, Exegesis, Word Study, Read Works, Sermon Preparation, Live), your own, and import and export as files.
- **One-click word-study report** with PDF and Markdown export; **reading plans** of the Socinus Bible app with their shared progress; **dossier pages read aloud**; the **spoken word highlighted** while the system voice reads.
- **Tab strip menus like in VS Code**, a privacy link in Settings › About, and packages for the Microsoft Store and the Mac App Store (in preparation).

## Download and installation

Installers are published on the **[GitHub Releases page](https://github.com/mapodev/socinus-studio/releases)**. Each release lists its files and a `SHA256SUMS` file to check the downloads.

Current version: **1.0.0**. Direct downloads:

| System | Download | Notes |
|---|---|---|
| macOS, Apple silicon (M1 or newer) | [`Socinus-Studio-1.0.0-macOS-aarch64.dmg`](https://github.com/mapodev/socinus-studio/releases/download/v1.0.0/Socinus-Studio-1.0.0-macOS-aarch64.dmg) | macOS 12 or newer |
| macOS, Intel processor | [`Socinus-Studio-1.0.0-macOS-x86_64.dmg`](https://github.com/mapodev/socinus-studio/releases/download/v1.0.0/Socinus-Studio-1.0.0-macOS-x86_64.dmg) | macOS 12 or newer |
| Windows 10/11 (64-bit) | [`Socinus-Studio-1.0.0-Windows-x64-setup.exe`](https://github.com/mapodev/socinus-studio/releases/download/v1.0.0/Socinus-Studio-1.0.0-Windows-x64-setup.exe) | Installer, needs WebView2 |
| Linux x86-64 (Debian/Ubuntu) | [`Socinus-Studio-1.0.0-Linux-amd64.deb`](https://github.com/mapodev/socinus-studio/releases/download/v1.0.0/Socinus-Studio-1.0.0-Linux-amd64.deb) | glibc 2.35 or newer (Ubuntu 22.04, Debian 12 or newer) |
| Linux ARM64 (Debian/Ubuntu) | [`Socinus-Studio-1.0.0-Linux-arm64.deb`](https://github.com/mapodev/socinus-studio/releases/download/v1.0.0/Socinus-Studio-1.0.0-Linux-arm64.deb) | glibc 2.35 or newer |
| Linux x86-64 (any distribution) | [`Socinus-Studio-1.0.0-Linux-x86_64.AppImage`](https://github.com/mapodev/socinus-studio/releases/download/v1.0.0/Socinus-Studio-1.0.0-Linux-x86_64.AppImage) | glibc 2.35 or newer, FUSE 2 |
| Linux ARM64 (any distribution) | [`Socinus-Studio-1.0.0-Linux-aarch64.AppImage`](https://github.com/mapodev/socinus-studio/releases/download/v1.0.0/Socinus-Studio-1.0.0-Linux-aarch64.AppImage) | glibc 2.35 or newer, FUSE 2 |

Not sure which Mac you have? Apple menu › About This Mac shows "Chip: Apple M…" (Apple silicon) or "Processor: … Intel …" (Intel).

The app with all content needs about 1 GB of disk space.

**Check a download (optional):**

```sh
shasum -a 256 -c SHA256SUMS --ignore-missing      # macOS
sha256sum -c SHA256SUMS --ignore-missing          # Linux
```

On Windows: `Get-FileHash .\Socinus-Studio-<version>-Windows-x64-setup.exe` in PowerShell, then compare with the line in `SHA256SUMS`.

### macOS

1. Download the `.dmg` that matches your Mac (Apple silicon `aarch64` or Intel `x86_64`), open it and drag **Socinus Studio** into **Applications**.
2. Since 0.4.0 the app is signed with an Apple Developer ID and notarised by Apple, so it opens like any other app; macOS asks once whether you want to open an app downloaded from the internet. (0.3.1 and older were not notarised: open them once via **System Settings › Privacy & Security › Open Anyway**, or right-click › **Open** on macOS 14 and older.)
3. Installed versions update themselves (Socinus Studio › Check for Updates…); a new download can also simply replace the app in Applications. Your notes stay.

### Windows

1. Run `Socinus-Studio-<version>-Windows-x64-setup.exe`.
2. The Windows installer is not code-signed, so Microsoft Defender SmartScreen may show "Windows protected your PC". Click **More info**, then **Run anyway**.
3. The installer needs Microsoft Edge WebView2. Windows 11 has it; on Windows 10 the installer downloads it if it is missing (this needs an internet connection once).

### Linux

- **AppImage** (x86-64: `…-Linux-x86_64.AppImage`, ARM64: `…-Linux-aarch64.AppImage`): make it executable and start it:
  ```sh
  chmod +x Socinus-Studio-<version>-Linux-x86_64.AppImage
  ./Socinus-Studio-<version>-Linux-x86_64.AppImage
  ```
  If it does not start, install FUSE 2 (`sudo apt install libfuse2`, on Ubuntu 24.04 `libfuse2t64`).
- **Debian/Ubuntu package:**
  ```sh
  sudo apt install ./Socinus-Studio-<version>-Linux-amd64.deb     # x86-64
  sudo apt install ./Socinus-Studio-<version>-Linux-arm64.deb     # ARM64
  ```

### Where your data lives

Notes, highlights, settings, sessions and automatic snapshots are stored in the app data folder. Uninstalling the app does not delete them.

| System | Folder |
|---|---|
| macOS | `~/Library/Application Support/de.mapodev.socinusstudio` |
| Windows | `%APPDATA%\de.mapodev.socinusstudio` |
| Linux | `~/.local/share/de.mapodev.socinusstudio` |

## Privacy

- **No telemetry, no tracking, no account.** Socinus Studio sends nothing about you or your use anywhere.
- **Offline.** All Bible texts, works, indexes and the meaning search are on your computer. The app connects to the network in three cases only. The update check (from 0.3.0): at most once a day it downloads the small file `latest.json` from this project's GitHub releases; the request carries no version, no id and no data about you. An update is downloaded and installed only when you click "Install and Restart". Turn the check off in Settings › About › Updates. The module catalogue (from 0.4.0): Module Manager › Catalogue lists free modules offline; only when you click "Update list" or "Download" does the app contact crosswire.org or ebible.org, never by itself (details: [`docs/UPDATER.md`](docs/UPDATER.md), [ADR 0007](docs/adr/0007-module-catalogue.md)). The Live Studio (from 0.5.0): only when you go live does it send picture and sound, straight to the streaming servers you entered.
- **Your data stays yours.** Notes, highlights and history are kept in the app data folder above. Backups and study packs are files you create and pass on yourself; backups can be password-protected.
- Things leave your computer only when you do it: a link you click opens in your browser, an errata report opens your mail program, a study pack or PDF is a file you share. The AI access (MCP) is off by default and, when on, answers only AI clients on the same computer.

## Content protection

The translations of the Socinian works and the indexes built on them are the result of many years of work by the publisher, and the printed books and audiobooks fund that work. They are shipped with the app so that anyone can read them, but **only in encrypted form**.

What this means in practice:

- You can **read everything** in the app, without limits that a human reader would notice.
- You can **quote generously:** copy, share cards, PDFs, slides and note exports may contain many verbatim quotes, each with its citation. Per export, at most 40 chapters or sections, 30,000 characters in total and a quarter of any one work; there is also an hourly and daily limit. The rules are documented in [`docs/adr/0001-export-rule-v2.md`](docs/adr/0001-export-rule-v2.md).
- Bible texts (Luther 1912, KJV, BSB, Elberfelder, Gdańska, Septuagint, the further editions, the Greek and Hebrew texts and, since 2026-12-14, the **Racovian New Testament 1630**) have **no limits**: read, quote and export them freely. The Racovian NT still ships inside the encrypted `library.szdb`, but it is outside the guard ([`docs/adr/0010-rnt1630-free.md`](docs/adr/0010-rnt1630-free.md)).
- **No function hands out whole works.** The interface never receives raw database access.

To be honest about the limits: a program that shows text can never be protected completely (screenshots or a debugger are always possible). The aim is that extracting whole works is far more effort than it is worth, and that no feature of the program does it for you. The protection method is public, like the rest of the code; it does not rely on secrecy of the code, only of the key material inside the official builds.

## Licences

Socinus Studio consists of parts with different rights. The full text is in [`LICENSING.md`](LICENSING.md).

| Part | Licence |
|---|---|
| **Program code** (`src/`, `src-tauri/`, `scripts/`, `docs/`) | [GNU Affero General Public License v3.0 or later](LICENSE) once the repository is public. Contributions require the [Contributor License Agreement](CLA.md). |
| **Content:** translations of the works, the Racovian NT 1630 edition and notes, lexicon translations, word alignments, indexes, all `*.szdb` packages | **All rights reserved** ([`CONTENT-LICENSE.md`](CONTENT-LICENSE.md)). Not covered by the open-source licence. You may read it in the app and share quotations with attribution through the app's features. |
| **Names and logos** ("Socinus Studio", "Sozzini Studio", "Socinus Bible") | Reserved ([`TRADEMARKS.md`](TRADEMARKS.md)) |

**Public-domain and third-party sources** (attribution also in Settings › About):

- Bible editions: Luther 1912, KJV, BSB, Elberfelder 1905, Biblia Gdańska, Septuagint with Brenton, and the 21 further editions of the optional Bible package; source and public-domain basis per edition in [`src-tauri/src/content/editions.rs`](src-tauri/src/content/editions.rs).
- Greek and Hebrew texts: Maurice A. Robinson's transcriptions of Stephanus 1550, Elzevir 1624, Scrivener 1894 and Westcott-Hort 1881; Robinson-Pierpont 2018 (public domain / CC0); Tischendorf 8th edition (morphgnt); Nestle 1904 (digitised by Diego Renato dos Santos); Westminster Leningrad Codex 4.20 from the Open Scriptures Hebrew Bible. Pinned sources and licence quotes: [`scripts/source-texts/manifest.json`](scripts/source-texts/manifest.json).
- Strong's lexicon, morphology, original-language text and witness codes: STEPBible TAGNT/TAHOT and lexicons (STEPBible.org, based on work at Tyndale House Cambridge, CC BY 4.0) and OpenScriptures.
- Fonts Inter and Noto Sans Hebrew: SIL Open Font License 1.1.

The works are also available as printed books and e-books and at [socinianism.com](https://socinianism.com), [sozinianismus.de](https://sozinianismus.de) and [socynianizm.pl](https://socynianizm.pl).

## Building from source

The code builds on all three systems. **The content packages are not part of the repository**: they are built from the publisher's private source databases and encrypted with key material that only official builds contain. A build from source starts and shows its interface, but no texts. Contributions to the program are welcome all the same; see [`CONTRIBUTING.md`](CONTRIBUTING.md).

**Requirements**

- Node.js 20 or newer, Rust 1.94 or newer (stable).
- The [Tauri 2 prerequisites](https://tauri.app/start/prerequisites/) for your system: Xcode Command Line Tools on macOS; `libwebkit2gtk-4.1-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `libxdo-dev`, `libssl-dev` and `perl` on Linux; Visual Studio Build Tools (C++), WebView2 and Perl on Windows (SQLCipher builds a vendored OpenSSL).

**Run**

```sh
npm ci
sh scripts/install-hooks.sh        # once: pre-commit check that keeps keys and content out of git
npm run tauri dev
```

Maintainers with access to the source databases build the encrypted packages first:

```sh
npm run pack -- --from <socinus-bible>/pipeline/out --previous <content of the last release>   # writes content/*.szdb and the key material
```

**Checks** (all must pass before a commit lands on `develop`):

```sh
npx tsc -p tsconfig.json --noEmit
npx vitest run
(cd src-tauri && cargo test --lib)
```

Key material (`src-tauri/src/keys/material.generated.rs`) and content (`content/`, `*.szdb`) are **never** committed; `scripts/check-repo.mjs` enforces this. Working rules for humans and coding agents: [`CLAUDE.md`](CLAUDE.md). How a release is made: [`docs/RELEASE.md`](docs/RELEASE.md).

## Project documents

- [`CHANGELOG.md`](CHANGELOG.md): what changed in each version (also in the app under Help › What's New).
- [`docs/FEATURES.md`](docs/FEATURES.md): feature analysis against Logos and the roadmap to 1.0.
- [`docs/PLAN.md`](docs/PLAN.md): overall plan (German).
- [`docs/adr/`](docs/adr/): architecture decisions (export rule, dispute dossiers, undo and redo, full backup).
- [`docs/MCP.md`](docs/MCP.md), [`docs/study-pack.md`](docs/study-pack.md), [`docs/UPDATER.md`](docs/UPDATER.md).
- [`SECURITY.md`](SECURITY.md): how to report a security problem. [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md).
