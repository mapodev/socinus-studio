# Socinus Studio — Feature analysis against Logos and release roadmap

**Status:** draft 3, 2026-12-07 (video A tail added; lead decisions applied, see §0.1; round-2 feature ideas in §6) · **Applies to:** 0.x previews → 1.0.0 · **Companion to:** [`PLAN.md`](PLAN.md) (German; § references below point there)

This document turns two Logos training videos into a concrete feature list for Socinus Studio. It records what Logos shows, what users struggle with, how each item maps to our plan and our data, where we can do better than Logos, and which preview release delivers what.

## 0. Sources and conventions

| Key | Video | Transcript | How positions are given |
|---|---|---|---|
| **A** | "How to Get the Most Out of Logos Bible Software" — Tim Wildsmith with Scott Lindsey (Logos), 67 min | Whisper, 590 lines (main file, ends mid-sentence in the Psalms Explorer demo) + `tail.txt`, 245 short lines from ~56:40 to the end (overlaps slightly) | Main file: line numbers (`A L120`); beginning = L1–200, middle = L200–400, end = L400–590. Tail: `A-tail L31 (~58 min)`, minutes estimated from line position |
| **B** | "How to Logos — Getting Started with the Logos Desktop App" — official Logos live training (Sean), 49 min | Auto-captions, one line | Approximate minute (`B ~13 min`), estimated from text position. Demo ≈ 0–30 min, Q&A ≈ 31–49 min |

### 0.1 Lead decisions (2026-12-07)

| # | Decision | Effect in this document |
|---|---|---|
| D1 | Mobile parity stays in 0.6, trimmed to what desktop users need most: notes/highlights import from a Socinus Bible backup, reading plans, topic paths, persons | Devotionals, audiobooks, read aloud, memorisation, module import → post-1.0 (§4). **Amended 2026-12-08:** read aloud (offline OS voices) ships in 0.3.0 |
| D2 | No generative AI in 1.0 — extractive cited answers only; an optional local model is a post-1.0 idea | L15, L16, B21, principle 6 |
| D3 | Excerpt budget per answer: **max 3 excerpts × 300 characters**, more only on click | B21, L14, 0.3 exit criteria; each further excerpt passes `guard` and counts against the read brake. Applies to on-screen answers only; exported documents follow export rule v2 (`docs/adr/0001-export-rule-v2.md`, 2026-12-07: many verbatim quotes per document, up to 40 chapters/sections, 30,000 characters and 25 % of a work per export, one citation per quote) |
| D4 | PLAN §5.7 "Sammlungen" are renamed **"Verse lists"** (DE "Verslisten", PL "Listy wersetów") | L27, 0.5; PLAN.md updated (§5.7, §6). The menus say "New Verse List"; the panel title (`panel.collections`) still reads "Sammlungen" / "Collections" / "Zbiory" |
| D5 | Performance budgets: cold start ≤ 1.5 s to a readable chapter, chapter switch ≤ 50 ms, word study ≤ 300 ms (Apple M1, median of 5) | B03, exit criteria 0.2/0.3, enforced as tests from 0.7 |

Status values in §1:
- `in plan (§x)` — already in PLAN.md (`on develop` = already implemented on the `develop` branch as of 0.2.0).
- `new — add` — not in PLAN.md; should be added.
- `n/a — reason` — cannot be built as Logos does it (usually: needs a licensed third-party library, generative AI, or data we do not have); the "Our equivalent" column proposes what to build from **our** data instead.

Our data, for reference: Bible texts LUT1912, KJV, BSB, ELB1905, PLBG, RNT1630 (protected), LXX Greek + Brenton; original-language words with Strong numbers, morphology, glosses, word alignment; Strong lexicon EN/DE(/PL); TSK cross references; full lexica Abbott-Smith, LSJ, BDB (0.4.0, open data package `open.sqlite`, ADR 0006); OpenBible.info places, Natural Earth outlines, Robertson's and Crockett's harmonies, Nave's Topical Bible, Swete's OT-quotation table (0.4.0, same package); ~217 Socinian works (sections, blocks, footnotes, glossaries, Bible-reference index `work_ref`); semantic search vectors; topic paths; persons & history; reading plans; devotionals; audiobooks. **No** third-party commentaries, dictionaries, journals or media; maps only as offline vector outlines (no tiles, no imagery).

---

## 1. Logos feature inventory and mapping

### 1.1 Getting started, home, help

| # | Logos feature | What it does | Source | Pain points mentioned | Socinus Studio status | Our equivalent / note |
|---|---|---|---|---|---|---|
| L01 | Desktop, web and mobile apps | Same account on all platforms; desktop "is where all the tools are" | A L103–108 (beg.), A-tail L163–169 (~64 min: Synopsis and Summarize on the phone; "Search Bible" switchable to books); B ~3 min (beg.) | B: "significant differences between the desktop app, the web app, and especially the mobile app" | in plan (§1: desktop only; mobile = Socinus Bible) | Use the same concept names as Socinus Bible so switching apps needs no relearning |
| L02 | Unlimited installs, sync of library and user data | One account everywhere, everything syncs | B ~3 min (beg.) | — | content: n/a (everything is bundled); user data: in plan (§5.7 backup, §5.13 file-based sync) | Import of a Socinus Bible backup (§5.7, 1.1). **Shipped 0.3.0 (F19):** complete backup ("Umzugspaket": user data, settings/layouts, sessions, slide decks, personal books, optionally imported modules; never content packages or keys) as a streamed `.szbackup` v2 (deflate, SHA-256 per entry, optional AES-256-GCM in chunks), target picker with USB sticks and cloud folders + free space, progress/cancel/verify, restore with preview on a new computer (also from the first-steps strip), automatic backups every N days / on quit, last K kept (design: `docs/adr/0004-full-backup.md`). **0.4.0 (Studio side):** two-way sync through one `.sscloud` file in a cloud folder (Settings › Sync; `docs/sync/SPEC.md`); the phone app follows in Socinus Bible 1.1.0 |
| L03 | Home "Explore" feed | Daily rotating articles from your library and Logos blogs | A L109–118 (beg.) | — | new — add (offline, no blogs) | "Today" card: verse of the day + one Socinian work excerpt of the day (guard-limited) + continue reading |
| L04 | "Need some help?" card | Natural-language search over help videos, articles, support | A L118–133 (beg.) | A L129: "I don't like to read manuals" | new — add | Offline help index searchable from the one box ("how do I …") |
| L05 | "What would you like to do today?" | Task launcher: personal study / lead a study / write a message / Greek–Hebrew study → asks passage or topic → opens the study | A L133–140 (beg.) | A L139: old Logos "was a staring match … you didn't know how to start" | new — add | Start screen with four tasks that open a pre-filled layout (passage guide, Bible study builder, sermon editor, word study) |
| L06 | Library (cover/details views, filters, tags) | Browse and find owned books | A L142–144 (beg.); B ~34–35 min (Q&A) | B: default cover view "isn't as useful"; library use needs its own video; 16,000 books | in plan (§5.6 catalogue) | Details list by default; no tags or library management needed (fixed, curated library) |
| L07 | Help center | AI-assisted help search, videos, webinars | B ~30 min, ~47 min (end) | B: 46 upcoming webinars hidden behind "view more" plus a small arrow; most Q&A answered with "email me" / "there is a webinar" | new — add (offline, see L04) | Short task pages bundled with the app |
| L08 | Live training, office hours, webinars | Logos teaches the product through live sessions | B beginning and end | The product needs live training to be usable | n/a | Design goal: no feature should need a webinar |
| L09 | Courses | ~200 video courses; a free course as gift | A L67–70 (beg.) | — | n/a — video content | Guided studies built from topic paths (§5.13 "Lernkurse") |
| L10 | Subscription, bundles, 300,000-book store | Tiers Premium (200 books) / Pro (+200) / Max (+100); add-on bundles; 60-day trial; 12-month payment plan | A L41, L57–62 (beg.); A-tail L73–158 (~60–64 min) | A L58–59: "$1,000, $2,000, very expensive"; A-tail: "$366 … I don't know if I can afford that" (L141–142), free trial "still requires a credit card" (L155) | n/a — Studio is free, content bundled | — |

### 1.2 Search

| # | Logos feature | What it does | Source | Pain points mentioned | Socinus Studio status | Our equivalent / note |
|---|---|---|---|---|---|---|
| L11 | Search types All / Bible / Books / Media / Maps / … | One search tool with scope tabs | A L152–160 (beg.); B ~20–21 min (mid) | B: search "will always open … to the way you last used it", so settings at the top must be checked first | in plan (§5.5; on develop) | Bible / Works / Strong / Everything; scope visible as chips with a reset |
| L12 | "All" search incl. unowned books | Results include locked books with prices | A L160–166, L333–343 (beg./mid); B ~21 min | B: "you're likely going to get a lot of locked hits"; A: $5–9 per book | n/a — no store | Every result is openable |
| L13 | Media / Maps search | Finds maps, charts, videos | A L155–158 (beg.) | — | n/a — no licensed media | Persons and places (with portraits/maps from persons & history) as result type (0.6) |
| L14 | AI "Books" search | Natural-language questions, up to 20–40 words, over the whole library | A L171–254 (beg./mid); B ~24–27 min | A L177: old Logos "only did well with single words"; B ~24 min: "the larger and the better your library, the better the results"; A-tail L119–121: "the more books you feed Logos, the better of an answer you'll get" (answer quality is tied to buying books) | new — add (non-generative, D2) | **Cited answers**: semantic + full-text over Bible and works; at most 3 excerpts × 300 characters per answer, more on click (D3); each with exact citation; no generated prose |
| L15 | Synopsis card | AI-written quick answer with citations | A L181–187; B ~25 min | A L54: "where did the answer come from?" | n/a in 1.0 — decision D2 (no generative AI) | Extractive synopsis = the top 3 excerpts with sources (part of L14). Optional local model = post-1.0 idea |
| L16 | Summarize | AI summary of a long article, also on hover | A L191–196, L407–409; B ~26 min | A: "I don't have time to read five, six, seven, ten pages" | new — add, post-1.0 (D2) | Section abstracts prepared in the content pipeline, reviewed, shipped in `studio.szdb`; shown in the works TOC. If a model writes them, they fall under D2 → after 1.0 |
| L17 | Copy with automatic citation | Pasted text carries a citation | A L185–187, L405–407 | — | in plan (§5.11 citation styles; on develop: six styles plain/Chicago/SBL/APA/MLA/DIN ISO 690, DE/EN/PL reference part, `src/core/cite`, Settings › Reading › Citations) | Every copy carries a citation; protected text goes through `guard` |
| L18 | Voice input | Talk-to-text questions on mobile | A L200, L213, L243 | — | n/a — OS dictation works in any field | — |
| L19 | Smart Bible search (concepts) | Finds "Trinity", "God's divine council", "spiritual warfare" where the word is absent | A L256–285 (mid); B ~22–24 min | A L258–262: a concordance cannot find "Trinity" | in plan (§5.5 semantic search, 1.1) — **move to 0.3** | Semantic search over verses (`semantic.szdb`) |
| L20 | Range qualifiers in natural language | "Trinity OT", then "NT" | A L264–266, L283–285 (mid) | — | new — add; **0.4.0:** named search ranges (built-in + own, non-contiguous, `user/ranges.rs`, user.db V16) in the Bible/Strong/Grammar tabs — not yet typed into the box | Deterministic parsing of OT/NT/AT/NT/ST, book names and ranges in the box |
| L21 | Typo tolerance | "love your neighbor" found despite a misspelling | B ~23 min | — | new — add | Fuzzy matching for words and book names (DE/EN/PL) |
| L22 | Event search | "Jesus walks on water" → Mt 14, Mk 6, Jn 6 | B ~24 min | — | in plan via semantic search (§5.5) | Also match section headings |
| L23 | Complex questions | Kings who did not remove the high places; Paul's writings as scripture; "Jesus is God" proof texts | A L286–299 (mid) | — | in plan partly (§5.5 semantic search; no reasoning) | Do not promise reasoning. "Jesus is God"-type queries show the proof texts **and** the Socinian reading (B09) |
| L24 | "Verses like" a base verse | Rom 12:2 → related verses ("concordance on steroids") | A L300–306 (mid) | — | new — add | Nearest-neighbour verses from semantic vectors + shared Strong lemmas |
| L25 | Life-situation search | Grief, addiction, anxiety, "my boss is driving me crazy" | A L306–327 (mid); B ~24 min | — | in plan partly (§5.5 semantic, §5.12 topic paths) | Curated topic paths first, semantic hits after |
| L26 | Precise search | Exact terms and special syntax | B ~22 min | B: "you got to use special syntax. It was the only way we could do it before smart search" | in plan (§5.5; on develop: query builder) | Query builder makes syntax optional |
| L27 | Collections | Rule-based, dynamic sets of books to narrow searches | B ~21 min, ~36 min (Q&A) | B: "It's extensive … that's a whole other webinar and then some" | n/a — fixed library | Search facets (author, language, work, century) + saved searches (§5.5; saved searches **shipped in 0.3.0**, V030 F10: "Save search" in the Bible/Works/Strong/Meaning tabs stores query, edition, book range, Strong entry, work facets or meaning scope under a name; list in the Search panel header (run, rename, delete, undoable), one box "Saved search: …"; in `.szbackup`; `user/searches.rs`). Naming clash resolved by D4: our PLAN §5.7 "Sammlungen" are now "Verse lists" |

### 1.3 Reading and the workspace

| # | Logos feature | What it does | Source | Pain points mentioned | Socinus Studio status | Our equivalent / note |
|---|---|---|---|---|---|---|
| L28 | Bible button / preferred Bible | Opens the preferred translation | B ~4 min; A L343–345 | — | in plan (§5.2) | — |
| L29 | Change-book button | Switch to any version at the same passage | B ~5–6 min | — | in plan (§5.2); 0.3.0 F11: "show in" | Reader header "show in <edition>": one click to the remembered edition and back; search "also show hits in" with "open in <edition>" |
| L30 | Prioritising resources | Order of versions/study Bibles; default choice in tools | B ~6 min, ~18 min; A L402–404 | B: "you can learn to prioritize … later" — an extra setup step | new — add (minimal) | One drag-to-order list of editions in Settings; default from UI language (DE → LUT1912, PL → PLBG, EN → BSB) |
| L31 | Reference box with abbreviations | `jn 1 1`, `pr 3 5`, `ph 1 1` | B ~7–9 min | B: "with Philippians you need a little bit more" | in plan (§5.1 palette; parser in `core`) | DE/EN/PL abbreviations; `1:1`, `1,1`, `1 1`; ambiguous input lists choices. 0.3.0 F11: written-out Polish titles (`Jana 1,1`, `Pierwszy list św. Jana 4,8`) and the book names of every installed edition/module, diacritic-insensitive; book picker shows short forms, never cut-off names |
| L32 | Drag to open/arrange panels, resize | Panels docked where dropped | A L346–348; B ~8 min | B: "If you click this, nothing will happen. But if you drag it, another Bible will open" | in plan (§5.1; on develop) | Click opens; modifier-click opens beside; drag is optional |
| L33 | Link sets A/B/C | Linked panels follow the same passage and scroll | B ~9–10 min | Six manual steps to link two Bibles | in plan (§5.1; on develop) | New passage panels join the active group automatically |
| L34 | Hover info on a word | Popup with word info (bottom-right corner) | B ~12 min | — | in plan (§5.2 Strong on hover) | Tooltip at the word itself |
| L35 | Reformat: one verse per line | Paragraph vs. verse-per-line layout | B ~37 min (Q&A) | Hidden under Formatting › Reformat | new — add | Toggle in reader header and palette |
| L36 | Auto and favourite bookmarks | Marks beside the text for favourites and often-visited places; click to jump | B ~39–41 min (Q&A) | Trainer could not remember what the marks are | new — add | Favourites + last-read marks in the scrollbar, with tooltip legend |
| L37 | Zoom / large print | Make everything bigger | A L549–552 (end) | — | new — add | ⌘+/−, per-panel font size, up to 200 % |
| L38 | Dark mode | Dark theme | A L572–575 (end) | — | on develop: light/cream/dark/black (cream = warm evening palette, 2026-12-07) | Optional "Automatic (time of day)": light by day, cream/dark/black between two local clock times |
| L39 | Layouts | "Now" snapshot, snapshot history, save as named layout, quick-start layouts | B ~29–30 min | User must remember to save | in plan (§5.1) | Session restores itself; snapshot history; named layouts optional |
| L40 | Close all | Clears the workspace | B ~30 min | — | new — add | ⌘⇧W |
| L41 | Back button | Return after following links ("rabbit trails") | A L425–435 (end) | A: "I click around a lot but I got to get home" | in plan (§5.1 history per panel) | Back/forward also on mouse buttons and ⌘[ / ⌘] |
| L42 | Pen input (Surface) | Question about handwriting in the reference box | B ~41 min | Unanswered | n/a | — |

### 1.4 Word study

| # | Logos feature | What it does | Source | Pain points mentioned | Socinus Studio status | Our equivalent / note |
|---|---|---|---|---|---|---|
| L43 | Right-click → lemma (ring icon) → Bible Word Study | Opens the word study for the original word | B ~12–14 min | B: "a little bit more complicated … I'm going to forewarn you"; context menu "a little bit complicated" | in plan (§5.3) | **Single click** on a word opens the study in the linked panel; right-click optional. **Shipped:** native context menus (Tauri, HTML fallback, Shift+F10/context-menu key) on word, verse(s), chapter, book, search hits, lexicon entries and work blocks — registry with groups and slots in `src/app/contextmenu/` |
| L44 | Bible Word Study | Lemma section (all lexicons, glosses, links to entries) + translation section (91× in NT; ESV renderings; click for verses) + more sections | B ~13–15 min | B: "it's a vast tool … go back and explore it later" | in plan (§5.3); charts on develop | Lexicon DE/EN/PL, renderings per edition, distribution, KWIC, "at Sozzini". Fewer lexicons → simpler page. **Shipped:** "Meanings and use" donuts (meaning = clustered contextual glosses with lexicon senses, translation per edition, grammatical form, corpus drill-down); a slice filters the KWIC; compare two words; PNG/SVG export of the counts. **0.3.0 (F12, Logos "translation variants"):** labels around the ring with leader lines, hovered slice pops out, floating card (portal, never clipped) with a reverse donut of the source lemmas the edition renders the same way; click lists the verses with the rendering marked ("word \| n of N"); "Root and related words" from Strong's derivations (checkbox counts them in the translation chart); "Septuagint correspondence" (Hebrew words by shared-verse statistics, LXX is not lemmatised). **0.4.0 (feature 5, on `v040/open-data`):** section "Full lexica" with Abbott-Smith (99.1 % of Greek Strong numbers) and LSJ (100 %) for Greek, BDB (85.6 % of Hebrew numbers marked directly; the abridged OSHB BDB fills the rest) — tabs per lexicon, licence and attribution under every lexicon, BDB root articles cut to the Strong number's part with "Show the whole root article", full-text search (headword, text, Strong label) with hits that open the entry or the word study; lazy chunk, data per request, rich text instead of HTML. Gaps: no Thayer (provenance), no German/Polish translation of the full lexica, LSJ cites classical works as plain text |

### 1.5 Insights, Factbook and guides

| # | Logos feature | What it does | Source | Pain points mentioned | Socinus Studio status | Our equivalent / note |
|---|---|---|---|---|---|---|
| L45 | Insights sidebar | Study Bible + commentary cards, related passages, cross refs; follows scrolling; toggle; change button | A L345–376 (mid); B ~10 min, ~15–19 min | — | in plan partly (§5.4 is a page) — add as following sidebar | **Context rail**: Socinians on this verse, RNT 1630 note, cross refs, catechism questions, own notes; follows the reader |
| L46 | Faithlife Study Bible and other study Bibles/commentaries | Verse-level notes from licensed works | A L353–366; B ~16–18 min | — | n/a — licensed third-party content | RNT 1630 annotations + Socinian commentaries (e.g. on John 1, 1 John) per verse |
| L47 | Opening from Insights auto-links | Opened study Bible follows the Bible | B ~19 min | — | in plan (§5.1 link groups) | Opening from the rail joins the group |
| L48 | Factbook | One lookup for person, place, thing, topic, word or passage | A L377–398 (mid) | A L389: "this thing scrolls for days" | n/a as such — needs Bible dictionaries/encyclopaedias | **Entity pages** from our data: person (persons & history), topic (topic paths), word (lexicon), author/work (library), dispute (dossiers), passage (passage guide) |
| L49 | Passage dropdown with pericopes | Typing "Jonah 1–4" offers "Jonah's prayer", "swallowed by the fish", whole range | A L384–387, L491–494 | A: "always type and wait a minute" | new — add | Palette suggests section headings for a typed range |
| L50 | Factbook lenses | Bible / library / theology / counselling (300 counselling topics) | A L399–402 (mid) | — | n/a (no counselling data) | Filter chips on entity/guide pages: Bible · Socinian works · doctrine · devotional |
| L51 | Commentary links open at the right page | Jump into the commentary at the passage | A L404–406 | — | in plan (§5.4) | Click excerpt → work opens at the block |
| L52 | Blue links: hover definition, click Factbook | 1–2 line definition on hover; full entry on click | A L412–424, L438–440 (end) | A L416–419: forgetting OT names | new — add | Hover cards for persons, places, glossary terms, Strong numbers, verse refs; click → entity page |
| L53 | Entity page contents | Dictionaries, media, maps, Greek/Hebrew name with audio pronunciation, events, timeline, journals | A L420–425 (end) | — | n/a in part — no dictionaries, journals, media, audio | Person page: biography, portrait, timeline, works, verses; original-language name with transliteration |
| L54 | People, places, things in a passage | Entities found in the passage | A L410–413 | — | n/a unless persons/places are verse-tagged (validate, §3 and §7) | "People in this passage" if the data has verse links |
| L55 | Biblical events | Main storyline events of the passage | A L436–438 | — | n/a — no event dataset | Section headings as event proxy |
| L56 | Outline / place in the narrative | Where the passage sits (e.g. "divided kingdom") | A L438–441 | — | new — add (light) | Outline from headings + era from a small hand-made table (66 books) |
| L57 | Key cross references ("mentions") | Jonah 1:9 → Gen 1 | A L441–443 | — | in plan (§5.2/§5.4 TSK) | — |
| L58 | AI literary insights | Pattern "prayer → oath" across Jonah 1, 2, 4 | A L444–461 (end) | — | n/a — generative | Deterministic **repetition finder** (B26) |
| L59 | Speakers and addressees; prayers | Who speaks, who is addressed; prayers to God | A L462–466 | — | n/a — needs speaker-labelled data | Red letters only |
| L60 | Auto slide deck per Bible book | Context, map, timeline, outline, key passages | A L466–471 | A L467–468: "I hate PowerPoint … my PowerPoints are the ugliest" | in plan (§5.9 auto slides) | Slides from any passage, verse list, note or sermon; book decks limited to our data |
| L61 | Book introduction | Overview, author/date/purpose, background, theme, interpretation, literary analysis | A L475–484 (end) | A: a seminary assignment of 8 weeks "in one second" | n/a — needs introductions from commentaries | **Book page** from our data: statistics, outline, key words, Socinian works that discuss the book most (`work_ref`), RNT 1630 book prefaces if present (validate) |
| L62 | Dictionaries section | Dictionary articles on the passage | A L484 | — | n/a | Glossaries from works + lexicon |

### 1.6 Creating: studies, sermons, documents

| # | Logos feature | What it does | Source | Pain points mentioned | Socinus Studio status | Our equivalent / note |
|---|---|---|---|---|---|---|
| L63 | Bible Study Builder | Passage + pericope → discussion questions from commentaries, own questions, teacher notes, AI questions, drag to reorder, name, share by email, print with/without notes | A L487–530 (end) | A L539–540: unnamed studies end up as "193 untitled Bible studies" | in plan partly (§5.8 handout, §5.10 Bible study template 1.1) — add as tool | Questions from Racovian Catechism Q&As linked to the passage, own questions, question templates (observe/interpret/apply); print leader and participant versions |
| L64 | Sermon Builder | Build a message (mentioned, not shown) | A L488–490, L530–531 | — | in plan (§5.10) | — |
| L65 | Documents list | All saved studies/documents | A L535–541 (end) | Naming pitfall (see L63) | in plan (§5.7 note documents) | Auto-title from passage + type + date; recent documents on home |
| L66 | Print / share | Print with or without leader notes; share digitally | A L516–521 | — | in plan (§5.8 PDF) | System share sheet for the PDF |
| L67 | Prayer-life tool | Tool to map out a prayer life (found through help search) | A L120–123 (beg.) | — | **shipped in 0.3.0** (V030 F6) | Panel "Prayer List": lists, requests with linked verses, schedule (daily / weekdays / day of month), open/answered/archived with answer note, "Pray Today" with a per-day log, Markdown export, verse menu "Add to Prayer List…"; undoable; in `.szbackup`; never exposed through MCP (`user/prayer.rs`) |
| L68 | Tools menu | Long list of tools | A L532–534 | A: "there's a lot of tools"; B Q&A: "what tools would be best … there's a lot of tools" | n/a — replaced | Every tool reachable from the one box; tasks (L05) instead of a tool list |

### 1.7 Notes and highlights

| # | Logos feature | What it does | Source | Pain points mentioned | Socinus Studio status | Our equivalent / note |
|---|---|---|---|---|---|---|
| L69 | Show/hide notes and highlights; notebooks | Toggle per resource; choose which notebooks show | B ~38 min (Q&A) | — | in plan partly (§5.7) | Visibility toggle; notebooks = our folders ("Mappen") |
| L70 | Notes tool | Filter by type (e.g. highlights); delete; highlights are stored as notes | B ~43–46 min (Q&A) | A user could not delete highlights; the trainer struggled for minutes to find one live | in plan (§5.7) | Click a highlight → remove; Undo; *(0.3.0: highlights are listed in their own panel „Markierungen“ (Tools › All Highlights) with colour/style/scope filters, named colours, bulk recolour/delete as one undoable action and a Markdown list export – V030-PLAN F2; the Notes panel itself does not list them; **0.4.0:** export as Markdown/CSV/JSON with optional passage text through the export guard, shortcuts Alt+1–6 / Alt+0 (macOS ⌃⌥) under Edit › Highlight)* |
| L71 | Custom highlight styles | User-defined styles | B ~44 min | — | n/a — out of scope (5 colours + underline, §5.7) | — |

**Links between notes (0.4.0, V040 §1):** typing `[[` in a note opens an autocomplete of notes, Bible studies, sermons, own books and Bible passages (DE/EN/PL forms, "Joh 1,1" / "John 1:1"); a typed `[[Title]]` or `[[Joh 1,1]]` becomes a link too, and a title that has no note yet creates it on click (Obsidian-style). Links store stable references only (document uid, book code, canon range or title). Every note, study and sermon shows **"Linked from"** (notes: a column beside the text, toggled in the toolbar; studies/sermons: below the list); the context rail beside the reader shows **"In your notes"**: the user's documents naming the verse through a link, a passage link, an embedded passage or a passage chip. The index (`doc_link`, user.db step V14) is derived from the documents, refreshed incrementally (≤ 2,000 documents per query) and never journaled, so links are undone and redone with the edit that made them. `[[…]]` written in sermon and study fields counts too, but autocomplete is only in the note editor. Title links match case-insensitively in any Unicode normal form (NFC) up to 200 characters; the index compares documents by `updated_at` and byte size (`octet_length`, no body read), its queries run off the main thread, and "Linked from"/"In your notes" say so while it is still catching up after a large restore. The `[[` autocomplete follows the combobox pattern for screen readers. After a sync conflict copy, the note, study and sermon editors and their panels act on the copy they show (delete, folder, export, backlinks).

**Sync (0.4.0, Studio side, `docs/sync/SPEC.md`):** Settings › Sync links the installation to one file `Socinus Sync.sscloud` in a cloud folder (detected Dropbox/OneDrive/iCloud Drive/Google Drive folders one click, any other folder or file through the native dialog; guidance for Dropbox, OneDrive, iCloud Drive, Google Drive, Nextcloud and Syncthing). State-based merge per record and field (HLC stamps, tombstones, conflict copies for concurrent text edits, provider "conflicted copy" siblings merged and retired); join shows a preview and deletes nothing; optional AES encryption with a passphrase (default off). Changes are captured by triggers in `user.db` (step V15) and synced 5 s after an edit, when the file changes, every 2 minutes, on focus and on quit; the database is never locked while the file is read or written. Undo: the sync's own changes are no undo steps, undoing an edit after a remote change of the same row reports a conflict. Protected text never enters the file (anchors carry positions and a text check only). A replacing restore re-joins with merge instead of deleting everywhere. Hardening after the 0.4.0 QA: more than 100 deletes from other devices in one sync wait for the user (keep everywhere or delete here too); an unencrypted set warns that anyone who can write the folder can change it; write errors show as such; reads of the folder are bounded and time out (FIFOs, symlinked copies and hanging mounts cannot block or exhaust memory); the passphrase lives in the macOS keychain, the Windows Credential Manager or the Linux Secret Service, a 0600 file only as fallback (keychain service `<app identifier>.sync`, so dev/QA builds keep their own). Second review: Bible studies and sermon outlines sync (SPEC §11.3 rule 4 amended: document types other than `doc` pass with the anchor rule for structured documents; devices keep types they do not show unchanged); copies that cannot be merged never block the eight sibling places of a cycle; link, repair, start over and the re-join run every file access with a timeout; start-over files are named `Socinus Sync <date>.sscloud`, then `<date>.<n>`, never like a provider copy. Conflicted copies (SPEC §9.2, lifecycle in `sync/siblings.rs`): judged by their whole bytes (SHA-256), not their first megabyte, so a copy read while still downloading is merged once complete; transient failures (locked, timed out, invalid while still arriving, iCloud placeholders, whose download Studio requests) are retried with backoff 15 s → 5 min and at once when the copy changes; only copies that cannot merge as they are (other set, other encryption compared on the header, newer major, too large, damaged bytes unchanged for 10 minutes) stop the retries, stay listed and are looked at again every 30 minutes or when they or the set change; renames check the bytes first and again under a fresh held name before the retired name (SPEC §9.2, normative since deviation 33), replace instead of delete and are retried from the step that failed without merging the copy again or rewriting the file (a copy held between the two renames needs only the second; a retired name too long for the folder is not attempted); sibling reads and renames run in their own timed I/O slot, a listing that fails makes the copies wait longer each time (up to 5 minutes) and a listing asks for the size and time of at most 64 copies, in turns; Settings › Sync lists waiting and refused copies with the reason and merged copies whose rename waits, every change of state is logged. Not yet: custom reading plans, history, slide decks and preferences are kept in the file but not applied in Studio; no status-bar indicator yet.

### 1.8 Interactive media (visualisations)

| # | Logos feature | What it does | Source | Pain points mentioned | Socinus Studio status | Our equivalent / note |
|---|---|---|---|---|---|---|
| L72 | Interactive media (collection) | Visual tools under Tools | A L533–547 (end) | — | new — add (our own set) | Our set: Books explorer, intertext views, word-distribution charts |
| L73 | Bible Books Explorer | Order by canon / Hebrew canon / word count / chapters / personal use; genre colours; hover %; click → book summary | A L548–565 (end) | — | new — add | Counts from our texts; genre from a hand-made table; "ranked by my reading" from local statistics; click → book page (L61) |
| L74 | Timeline of Bible books | Approximate dates of the books | A L565–568 | — | new — add (needs small date table) | Merge with persons & history timeline (0.6) |
| L75 | OT↔NT intertext | OT books cited in each NT book; hover/click → verses | A L568–581 (end) | — | new — add (approximate) | From TSK OT↔NT links, labelled "cross references", not "quotations"; plus the unique Works↔Bible view (B11) |
| L76 | Psalms Explorer | Hebrew, parallelism, structure; by book (dot = length); by author; by genre (most Psalms are lament); theme sets ("trust": Ps 11, 91, 23 …) | A L582–590 (end); A-tail L1–29 (~57 min) | — | n/a — no parallelism/structure/genre data | "By author" from superscriptions (150-row table); theme sets via topic paths — low priority |
| L78 | Before and After | Archaeological sites (Jerusalem, Greece, Israel): satellite image today vs. reconstruction at the time of Christ with a drag slider; blue terms (e.g. "Maccabees") link to Factbook | A-tail L31–49 (~58 min) | — | n/a — needs licensed imagery and reconstructions | — |
| L79 | Miracles of the Bible | Interactive view of all miracles "floating around", each studiable | A-tail L64–70 (~59 min) | — | n/a — needs an event dataset | A "Miracles" verse list or topic path, if the topic-path data has one (validate) |
| L77 | Blog feed | Blogs inside the app | A L117–118 | — | n/a — network, privacy | — |

**Count:** 79 inventory rows · `in plan` 31 (fully or partly) · `new — add` 22 · `n/a` 26 (20 of them with a proposed equivalent built from our data).

Observations from the video A tail: Logos frames success as engagement ("you're gonna lose sleep … binge the Bible", A-tail L50–63); the host admits the product is usually seen as "for professional Christians, pastors and professors" (A-tail L209–213) and that the demo was "not even all of the features" (A-tail L206). Both support principles 1, 3 and 10 (§5).

### 1.9 Other well-known Logos features NOT shown in the videos

*Not from the transcripts; listed so the mapping is complete. Mapping only, no claims about how Logos presents them.*

| Logos feature | Socinus Studio mapping |
|---|---|
| Passage Guide | in plan (§5.4); our version = passage page + context rail (L45) |
| Exegetical Guide | new — add as "original text" section of the passage page: interlinear + word list with morphology (0.3) |
| Topic Guide / Theology Guide | entity pages (L48) + dispute maps (B09) |
| Sermon Editor / sermon manager | in plan (§5.10) |
| Workflows (guided step lists) | new — add as guided tasks behind L05 (0.5) |
| Visual Copy / Copy Bible Verses | share cards (§5.11, on develop) + copy with citation (L17); **0.3.0 (F4): Copy Bible Verses dialog** — Edit › Copy Bible Verses… (⌥⌘C), verse menu "Copy as… › Copy Bible Verses…", one box `copy`/`kopiere`/`kopiuj …`; several passages (`;`), 1–3 editions (one after another or verse by verse), five templates (running text, one verse per line, superscript numbers, no numbers, slide paragraphs), reference before/after/none (short, long or the citation style), quotation marks per language, headings, live preview, plain+HTML(+RTF on macOS), named templates; free editions ≤ 10 chapters / 1,000 verses and the clipboard cap; RNT 1630 only through `user_export_quotes` (guard) on copy, never for the preview (`src/app/copyverses/`) |
| Visual Filters (highlight words/morph in text) | new — add: "highlight this lemma everywhere in the reader" (B20) |
| Text Comparison | in plan (§5.2 verse-by-verse compare) |
| Information panel | **shipped 0.4.0** (Accordance Top-12 #9): panel "Instant Details" (`panels/instant/`, command `instant_word`, bounded: one Strong number, one source word, one verse) — follows the hovered (debounced, `reader/hover.ts`) or clicked word of every reader mode: lemma, transliteration, Strong number, form + parsing in plain words, glosses, occurrences, Abbott-Smith/BDB excerpt (≤ 320 characters, whole article in the word study), pin. OT: the LXX at the same verse (verse-level link only: the LXX is not lemmatised, no word-level equivalent). Plus **sympathetic highlighting** (Top-12 #8): hovering marks words with the same Strong number in the same verse of the other readers and parallel columns (`MappedVerse.strongs`), View menu + Settings toggle; only tagged editions and reliable links (≥ 80 %). Gaps: no word-level LXX equivalent, Hebrew editions without word tokens do not light up, compare panel not included |
| Bible Browser (filter verses by facets) | partly: search facets (§5.5) |
| Morph search | **shipped 0.4.0** (Accordance Top-12 #1): Search › Grammar — up to six word slots (Strong/lemma + morphology dimensions from TAGNT/TAHOT `src_word`), links "followed by (within n)", "within n words", "anywhere in the verse", optional case/number/gender agreement, NT basis NA/TR/all, search range; in-memory index per testament (`commands/grammar/`), hits with marked words, per-book chart, Markdown/PDF export (≤ 500 verses); reader word menu "Find this lemma (in this form)". Gaps: no OR between values of one dimension in the builder (the text form takes `[case=nom|acc]`), no clause/syntax relations, no LXX (not lemmatised) |
| Hits/analysis graphs, overlay of search results, KWIC (BibleWorks users' wishes) | **shipped 0.4.0** (Accordance Top-12 #6): Search › Bible/Strong/Grammar, view "Analysis" — distribution per book with drill-down into chapters (count or per 1,000 words, `commands/hits.rs` `search_hit_analysis`: all hit verses as references only, words per chapter, matched forms; ≤ 50,000 verses, ≤ 300 forms), tables of renderings and original-language forms (Strong) or matched forms (Grammar), click filters; set operations (∪ ∩ −) with another tab's result, a saved Bible/Strong search or a verse list; result → new verse list in one undo step (`user_create_collection_with_items`, ≤ 2,000 passages), copy references, copy verses via the Copy Bible Verses dialog (its limits/guard). View "KWIC" (Bible text and Grammar tabs): one line per loaded hit, keyword centred, sort by left/keyword/right context; only the list's own excerpts, no export. Not yet: grammar searches cannot be saved, so only the Grammar tab's current result is an operand |
| Reverse interlinear | in plan (§5.2) |
| Clippings | verse lists + note documents (§5.7) |
| Imported resources (indexed, linked) | **shipped 0.3.0 (F18):** batch import (several files or a folder, per-file results, cancel; SWORD zip/folder and DOCX recognised by content); versioned indexes for every imported Bible and book (`meta.index_version`; module files stay format 1 and readable by 0.2.x; older imports indexed in the background, throttled and cancellable, "Rebuild all search indexes"); outline tree (EPUB nav, PDF bookmarks, headings; Bibles book → chapter) in the module manager; search tab "Imported" with per-module scope and a concordance of imported Bibles (books, Strong numbers); Bible references in books linked with hover preview and kept in a reverse index → "Cited in your imported books" in the context rail and cross references. **0.3.1 (#14):** dictionaries as they are published import end to end — mybible.zone zips (member named only `.SQLite3`), MyBible word-forms dictionaries (`words` only: one entry per base word listing its forms, found from any form), lexicons with localised or NUMERIC columns (`transliterationPL`), MySword `.dct.mybible` (also `.gz`); the same module as file and as zip counts as one (duplicate). Gaps: SWORD lexicons and general books are still rejected; book names in Greek/Hebrew script are not detected (the reference parser has no such alias tables); cancelling the import queue stops between files (the indexer stops between sections) |
| Reading plans, Bible memory | in plan (§5.12); Bible memory **shipped in 0.3.0**: Memorize panel (decks, SM-2 via the trainer's `sm2.ts`, read & reveal / first letters / progressive cloze / type-it diff), verse context menu "Memorize", Socinus Bible `memorize` import (first tag = deck), backups, undoable (V030-PLAN F5) |
| Atlas, Timeline tool | **0.4.0 (V040 F7):** Bible atlas panel — offline SVG map from Natural Earth (land, coast, lakes, rivers; no tile server, no network), 1,342 OpenBible.info places (CC BY 4.0; 75 points that come from OpenStreetMap left out, 7 more places have no point in the source — 82 places listed without a position, with their verses), 21 Socinian places with DE/EN/PL notes; follows the reader (places of the verse, else the chapter, marked and fitted), place → all verses, zoom/pan by wheel, drag, keys. No historical boundaries or routes. Timeline = persons & history (§5.12) |
| Sentence diagramming / Canvas | in plan as idea (§5.13 text-structure editor), post-1.0 |
| Clause / syntax search | n/a — no syntax database |
| Proclaim (church presentation) | in plan: live mode (§5.9) |
| Read aloud | **shipped 0.3.0**: reader button, View menu (⌥⌘R), player bar (verse marking, speed, voice, next chapter); offline OS voices only (`localService`), no audio output; Bible editions only, works not read; protected editions (Racovian NT) charged to the export rule per start (`speech_charge`, copy limits) and never continued into the next chapter |
| Find on page (Ctrl+F in a resource) | **shipped 0.4.0** (Accordance Top-12 #7): ⌘F / Ctrl+F opens a find bar in the active Bible reader (read, interlinear and parallel mode) or work panel — live "n of m", Enter / ⇧Enter, "highlight all" (CSS Custom Highlight API, DOM untouched), case-, accent- and point-insensitive by default (Greek, Hebrew, Polish), toggles for case, accents, whole words; follows chapter changes; searches only the rendered text (a work's sections that are not loaded yet are not searched). Search panel moved to ⇧⌘S / Ctrl+Shift+S; outside readers ⌘F still opens it (`src/app/find/`) |
| Community notes | out of scope |
| Personal books | **shipped 0.3.0 (F13):** shelf "Eigene Bücher / My Books / Moje książki" (panel, Library menu, File › Import, start tile, top of the library with full-text hits, ⌘K results); adding in one step without a mandatory dialog — drop files anywhere on the window, pick a file, or "New book from clipboard" (menu, palette, ⌘⇧V on the shelf; HTML of a copied page or plain text); DOCX, ODT, Markdown, text, HTML, PDF, EPUB with headings, lists, emphasis and footnotes; bibliographic data (title, author, copyright, type, language) editable afterwards; shelf sorted by date/title/author/type with a type filter; every Bible reference linked at import (DE/EN/PL/Latin forms incl. lists like "Röm 3,23; 6,23"; hover card, click opens the reader) — deliberately for every book module, also EPUB/PDF books added in the module manager; books linked at import show exactly these links (no second detection at display time); long documents are split into sections of at most 400,000 characters ("Chapter (2)" …) instead of being cut; update from the changed source file; create/edit/update/delete undoable through the journal (import/delete as module ops with the module trash, `CustomOp::BookUpdate`/`BookMeta`; the delete notice undoes exactly its entry); older books and modules in Polish are linked at display time with the multilingual interpreter (`bibleref/query.ts`). Links in pasted pages stay text, images are left out (said in the shelf). Backup: own books travel with the full backup (move package, F19); the notes-only `.szbackup` leaves them out. **0.3.1 (P3, Word import):** .docm/.dotx/.dotm accepted; main part found through the package relationships (Strict namespace, BOM, `document2.xml`); German/Polish style names; footnote marks link to their note and back, are left out of headings and never join a reference or a word (index text); soft and no-break hyphens inside references; hand-formatted headings (larger/bold lines) become the table of contents when a document has no heading styles; notes section titled in the document language guessed from its text; empty templates refused; `INDEX_VERSION` 2 re-links older books. **0.3.1 (import quality, every format; matrix in [`import-quality.md`](import-quality.md)):** each passage of a reference list is linked and indexed; references without a book ("V. 36", "(22,6–9)") continue the passage before them within a section; PDF note marks are superscript and linked to the notes of their page, named-destination bookmarks become the TOC, a size change starts a paragraph; numbered outline lines of unformatted Word/ODT/text documents and size-only headings of TextEdit ODT become the TOC; notes of ODT, HTML and EPUB link both ways; first-line titles for documents titled by file name, Dublin Core and Project Gutenberg metadata, language guessed from the text; a 300-page book imports and indexes in about one second. **0.4.0 (import fix, [ADR 0009](adr/0009-approved-files.md); matrix in [`import-matrix.md`](import-matrix.md)):** requests to the shelf (dropped files, Add file, From clipboard) live in memory and are never saved with the session (0.3.x leftovers are removed; they made every start replay old drops and show "choose the file again"); one approval list for books, modules, the reference auditor and study packs recognises a file in any Unicode form, spelling, link or case; a file that is not (or no longer) approved opens the dialog at it instead of a dead end (shelf, new-book form, update from another file, module queue, auditor, study packs); "Add file" takes several documents; a manuscript dropped on the visible reference auditor is not also made a book; references in headings are linked (the heading with its links is the section title); "3.2 Johannes" is no ordinal; PDF semicolons as U+037E; short book forms with a chapter only after a cue ("vgl. Mi 6"); "ebd."/"ibid."/"tamże" link to the passage just before; dates ("Am 3. Tag") and a lone Roman numeral are no chapter; underlined headings of plain text ("====", "----") are headings and the first one the title; Markdown section titles as shown; a pasted text with chapter lines opens with its first line. Gaps: PDF headings without bookmarks, Markdown footnotes, short or risky book forms with a chapter only and no cue; books added before 0.4.0 need "Update" for linked headings |

---

## 2. Beyond Logos — where Socinus Studio can be better

Size: **S** ≤ 3 days, **M** ≤ 2 weeks, **L** > 2 weeks (one developer with agents).

### 2.1 Simpler than Logos

| # | Feature | Value (one line) | Size |
|---|---|---|---|
| B01 | **One box for everything** | Reference, Strong number, word in any language, question, command, work, person, help topic — one field (⌘K), no search tool configuration | M (palette exists) |
| B02 | **Zero-config first run** | Everything installed; no library, no prioritising, no account; opens at John 1 or the last place; the first-steps strip shows only until dismissed (one-way flag `sozzini.hintsDone`, settings synced across windows) | S |
| B03 | **Instant start, instant navigation** | Budgets (D5): cold start ≤ 1.5 s to a readable chapter, chapter switch ≤ 50 ms, word study ≤ 300 ms | M |
| B04 | **Single-click word study** | Click a word → study in the linked panel; no context menu, no ring icon | S |
| B05 | **Session restores itself** | Close the app, reopen — same panels, same passages; named layouts optional | S |
| B06 | **Keyboard-first** | j/k verse, [ ] chapter, g = go to, every action in the palette, cheat sheet ⌘/ | S |
| B07 | **Direct manipulation + Undo** | Remove a highlight by clicking it; every delete undoable; no "find it in the Notes tool". **Shipped 0.3.0 (U1):** every user-data change undoable/redoable from Edit menu, toolbar and ⌘Z/⇧⌘Z, persistent across restarts, same rows restored (`docs/adr/0003-undo-redo.md`) | S |
| B08 | **Nothing locked, nothing to buy** | Every result opens; no upsell, no prices in search | — (principle) |

### 2.2 Unique to our content

| # | Feature | Value (one line) | Size |
|---|---|---|---|
| B09 | **Doctrinal dispute maps** | Per dispute (Trinity, satisfaction, pre-existence, original sin, predestination …): key verses, the Socinian reading vs. the received reading, which works argue it, links to the 63 dispute dossiers | L |
| B10 | **"What did the Socinians say about this verse?"** | Context rail + passage page list every work passage citing the verse, grouped by work, with excerpt (DE/EN first) | M |
| B11 | **Works ↔ Bible intertext** | Which Bible books each work cites most; which works cite a book; click → passages (from `work_ref`) | M |
| B12 | **Verse heat marks** | Margin marks in the reader for verses discussed in Socinian works (density = number of citing works) | S |
| B13 | **Racovian NT 1630 comparison** | RNT 1630 vs. Luther/KJV/PLBG word-level differences (purple), RNT notes inline; **0.4.0:** text differences report for any two editions (chapter or passage, ignore case/punctuation/accents, lemma mode, Markdown/CSV export; RNT text only through the export guard) | M |
| B14 | **Catechism links** | Verse → Racovian Catechism questions that cite it; question → all proof texts in all editions | M (pipeline dependency) |
| B15 | **Proof-text inspector** | For a disputed verse: all editions, original words with morphology, Socinian interpretation, dispute map — on one page | M |
| B16 | **Bilingual works** | DE ‖ EN ‖ PL side by side, section-aligned | M (pipeline `block_align`) |
| B17 | **Glossary hover in works** | Terms from each work's glossary as hover cards inside the work | S |
| B18 | **Reading plans with works** | Each day pairs a Bible chapter with a Socinian passage on it | M |
| B19 | **Daily Socinian excerpt** | Home card with one guard-limited excerpt linked to its verse | S |

### 2.3 Better study tools without generative AI

| # | Feature | Value (one line) | Size |
|---|---|---|---|
| B20 | **Highlight a lemma everywhere** | Toggle: every occurrence of a Strong number lights up in all open editions (via alignment) | S |
| B21 | **Cited answers, no hallucination** | Questions answered with exact quotes + sources from Bible and works; nothing invented; max 3 excerpts × 300 characters, more on click (D3) | M |
| B22 | **Verses like this** | Semantic neighbours + shared lemmas of any verse, one click | S |
| B23 | **Range words in plain language** | "Trinität im AT", "love NT", "in Paul" parsed without syntax | S |
| B24 | **Alignment-aware comparison** | Click a Greek/Hebrew word → see how each edition renders it in this verse | M |
| B25 | **Morphology in plain language** | Codes explained in DE/EN/PL (already on develop) | — (done) |
| B26 | **Repetition finder** | Repeated lemmas in a pericope coloured — a transparent, deterministic answer to Logos' "AI patterns" | S |
| B27 | **Book pages from data** | Statistics, outline, rare words, most-citing Socinian works per book | M |
| B28 | **Pronunciation via OS voices** | Greek/Hebrew lemma spoken by system TTS where the OS has a voice | S (quality to validate) |

### 2.4 Output, presentation, privacy

| # | Feature | Value (one line) | Size |
|---|---|---|---|
| B29 | **Live mode** | Type a reference → it is on the projector instantly (services, classes) | M (in plan) |
| B30 | **Auto slides from anything** | Passage, verse list, note, sermon → 16:9 deck in the share-card design | M (in plan) |
| B31 | **Book-quality PDF** | Typst typesetting with hyphenation DE/EN/PL; study sheet, word study, comparison table, interlinear sheet, handout | L (in plan) |
| B32 | **Sermon → slides + handout in one click** | Same source, two outputs | M (in plan) |
| B33 | **Share cards** | Verse/quote/word cards in four styles and four formats | — (on develop) |
| B34 | **Offline and private** | No account, no telemetry, no network except an allow-list (updates, livestream, shop). **0.4.0:** module catalogue (crosswire.org, ebible.org) on click only, ADR 0007 | S |
| B35 | **Plain-file export** | Notes and studies as Markdown/PDF; user data in one portable file | S |
| B36 | **Accessibility** | Screen-reader support (VoiceOver/NVDA/Orca), full keyboard, black high-contrast theme, 200 % text | M |
| B37 | **Help inside the app** | Offline task pages found from the one box; no webinars needed | S |
| B38 | **Audiobook at the section** | Play the audiobook of a work from the section being read | L (needs alignment) |

**Count:** 38 items (35 new or extended, 3 principles/done).

---

## 3. Data dependencies (validate before scheduling)

| Feature(s) | Needs | Status / how to validate |
|---|---|---|
| B14, L63 questions | Catechism Q&A markup (`block.role`, `qa_no`) | Pipeline task (PLAN §9); until then catechism via `work_ref` only |
| B10 for PL/ES/FR/IT/NL | `work_ref` in all languages | PLAN §9: DE/EN only for now |
| B16 | `block_align` table | Pipeline task in socinus-bible |
| L54, L53 | Persons/places linked to verses | Check persons & history schema for verse refs |
| L16 | Section summaries | New pipeline step + review; decide language set |
| L19, L24, B22 | Verse vectors in `semantic.szdb` | **Checked 2026-12-07:** Model2Vec (`potion-multilingual-128M`, bge-m3 distilled, MIT), 128 dims int8, 38,218 word pieces with Unigram scores in the file → query vectors are computed offline in Rust (`commands/semantic.rs`, same algorithm as the app). Embedded: 58,922 work paragraphs (de/en/es/fr/it/nl/pl, `block.id`) and 93,518 verse vectors (one per verse and language: de = LUT1912+ELB1905, en = KJV+BSB, pl = PLBG). Static vectors match word pieces, so a doctrinal term alone finds noise ("Trinität" → "trinken"); concept search therefore fuses the verse vectors with the works: query expanded by the closest paragraphs, verses cited by the best paragraphs (own and section-heading references) and BSB headings for events. PL works carry no Bible references yet (citations then come from the EN works) |
| L56, L73, L74, L76 | Hand-made tables: era per book, genre per book, book dates, Psalm authors | ~500 rows total; source and licence to be decided |
| L75 | OT quotation list | **Sourced (0.4.0, V040 F10):** Swete 1900 pp. 382–386 transcribed by hand + Toy 1884 (OCR), 321 quotations with MT/LXX numbering; shown as Hebrew | LXX | NT. TSK stays labelled as cross references |
| B38 | Audio ↔ text alignment | Not available; post-1.0 unless the audiobook pipeline emits timestamps |
| L61 | RNT 1630 book prefaces | Check `library.szdb` for prefaces per book |

---

## 4. Release roadmap 0.2 → 1.0

Not scheduled because n/a without equivalent: L08, L10, L18, L42, L59, L71, L77, L78 (and L58 → covered by B26).

Milestones are scopes with exit criteria, not version numbers (PLAN §1a): the first public preview is 0.2.0 (0.1.0 stayed internal) and already covers large parts of 0.2–0.8.

Rule: every milestone ships as a signed macOS build at minimum and is usable on its own. Protected text leaves Rust only through `guard` from the first milestone that exports anything. IDs refer to §1 (L) and §2 (B).

Already on `develop` (0.2.0 line): workspace with panels, link groups, command palette, reader and lexicon (first version), plain-language morphology (B25), search with query builder, book chart and work facets (L11, L26), share cards (B33), guard (export rule, read/quantity brake). Sessions per window (shipped 0.x): every window hosts its own session (link groups A/B/C, layout, reader back/forward, name auto-titled from the first passage/search, renameable); ⇧⌘N / Ctrl+Shift+N opens a clean session on the start page, “Duplicate Session”, “Open passage/search/word in new session” from the verse, search-hit and lexicon context menus; optional “Link groups with” another session; closed windows archive their session (“Open Recent Session”, start page), all open sessions reopen on start (`sessions.json` next to `windows.json`). Deep links, the quick-lookup popup and the native menu act on the focused window and therefore on its session.

Lexicon DE/PL completion (2026-12-07): `studio-pack --lexicon-overlay <C5-studio run folder>` packs the completed German and Polish lexicon (gloss and definition ≥ 99.6 % in the interface language, interlinear context glosses DE/PL); English stays only where the run left a passage untranslated (`<i>…</i>`), and the `EN` badge marks only fields without any German/Polish text. The Polish article G3588 shows no gloss (decision P-E1).

Bookmarks with categories (0.3.0, V030-PLAN F1, MyBible): panel “Lesezeichen” with a category column (palette colour dots, counts, rename/recolour/delete/reorder), list with label, note, free-text preview (protected anchors show the reference only), date; sort by Bible order, date or own order (drag); drag onto a category, multi-select move/delete, search. Tab “Zuletzt besucht” groups visits by local day, removes one entry or clears all. Verse/chapter context menu “Add Bookmark to ▸”; ⌘D still files without category and its toast offers “Choose category…”; Go menu renamed “Verlauf” → “Zuletzt besucht”, with “All Bookmarks…”/“All Visited Places…” and the Bookmarks submenu grouped by category. All changes undoable; categories travel in `.szbackup` (user.db step V7).

### 0.2 — Core study: "reads better than Logos"
- Reader complete: all editions incl. RNT 1630 and LXX, parallel view, verse-by-verse compare, interlinear/reverse interlinear, TSK cross refs (§5.2) · L28, L29, L34, L57
- RNT 1630 comparison highlighting (B13)
- **Shipped:** original-language editions as full free texts in `bibles.szdb` (`scripts/source-texts/`): Textus Receptus Stephanus 1550 / Elzevir 1624 / Scrivener 1894, Robinson-Pierpont 2018, Tischendorf 8, Westcott-Hort 1881, Nestle 1904, Westminster Leningrad Codex (right to left, vowel points and cantillation can be hidden). Reader, parallel, compare with word-level Greek differences against a chosen base edition, accent-/point-insensitive search, licences in About. Not a critical apparatus (that is N11).
- One box: references DE/EN/PL with ambiguity list, pericope suggestions (B01, L31, L49); range words (B23, L20)
- Workspace: click-to-open (L32), auto-join link group (L33, L47), back/forward (L41), close all (L40), session restore + snapshot history + named layouts (B05, L39)
- Keyboard-first (B06), zoom (L37), one-verse-per-line (L35), favourites/last-read marks (L36), edition order (L30), zero-config first run (B02)
- Works library: catalogue in details view (L06), work reader with TOC, footnotes, clickable verse refs, glossary hover (B17)
- Copy with citation for free texts (L17)
- Light/dark/black themes (L38); concept names identical to Socinus Bible (L01); the one box replaces a tools menu (L68); no locked results by construction (B08, L12)
- **Exit criteria:** cold start ≤ 1.5 s to a readable chapter on an M1 (measured, median of 5); `jn 1 1`, `Joh 1,1`, `J 1,1`, `1 J 1,1` resolve correctly and `ph 1 1` offers Phil/Phlm; closing and reopening restores every panel and passage.

### 0.3 — Word study and guides
- Single-click word study (B04, L43) with full report (§5.3, L44); highlight lemma everywhere (B20); alignment-aware comparison (B24)
- Context rail following the reader (L45, L51) with Socinians on this verse (B10, DE/EN), verse heat marks (B12), catechism links (B14, if pipeline ready; otherwise via `work_ref`), dispute-dossier links for disputed verses (light B09, D6)
- Passage page = Passage/Exegetical Guide equivalent (§5.4): text, original words, key words, cross refs, outline (L56), repetition finder (B26)
- Entity pages v1: word, author/work, passage, book page (L48, L61, B27); hover cards (L52)
- Semantic search moved forward from 1.1: concept search (L19, L22), verses like this (B22, L24), typo tolerance (L21), cited answers (B21, L14, L15)
- Visual: Books explorer (L73), Works↔Bible intertext (B11), OT↔NT cross-reference view (L75) — together the visual set (L72)
- Equivalents for n/a items: RNT notes and Socinian commentaries in the rail (L46, L62 glossaries), filter chips Bible · works · doctrine · devotional (L50), headings as event proxy (L55), complex questions via semantic search only (L23), search facets + saved searches instead of collections (L27)
- **Exit criteria:** chapter switch ≤ 50 ms (D5); word study G26 and H430 complete in ≤ 300 ms; John 1:1 passage page lists Socinian work passages (DE+EN) with working jump-to-block; "Trinität" in Bible scope returns ≥ 10 verses without the word; every cited answer links to an existing block; an answer shows ≤ 3 excerpts of ≤ 300 characters each until the user asks for more (test, D3); no code path calls a text-generation model (D2).

### 0.4 — Output: PDF, slides, share
- Typst PDF templates: study sheet, word study, handout, comparison table, interlinear sheet (§5.8, B31) — **shipped**; plus the reader's edition (N12). Tests render all five for John 3:16–21 in DE and EN and check every PDF font is embedded; a > 30,000-character protected export is cut by `guard` and marked in the PDF (`pdf/tests.rs`)
- Auto slides (L60, B30), presentation mode with presenter view, live mode (B29), PDF/PNG export
- Share cards in all formats incl. quote cards from works through guard (B33, §5.11); citation styles (L17)
- **Exit criteria:** all five PDF templates render John 3:16–21 in DE and EN with embedded fonts; slides run on a second screen with presenter view; an export of > N protected characters is refused by `guard` (test).

### 0.5 — Notes, studies, sermons, workflows
- Highlights (5 colours + underline), click-to-remove + Undo (B07, L70), show/hide + notebooks/folders (L69)
- Note documents (rich text, embedded verses, work quotes stored as references), **verse lists** (formerly "Sammlungen", D4), auto-titles (L65)
- Home "Today" card: verse of the day + daily Socinian excerpt (L03, B19)
- Bible study builder (L63) with catechism and template questions, leader/participant print (L66)
- Sermon editor → slides + handout (L64, B32)
- Start tasks + guided workflows (L05, Logos "Workflows" equivalent); prayer list (L67; shipped early in 0.3.0)
- Backup/restore (optional password), Markdown/PDF export (B35)
- **Exit criteria:** a Bible study on James 1:19–27 can be created, printed in two versions and reopened from the documents list in ≤ 5 minutes by a first-time tester without help; deleting a highlight takes one click and is undoable.

### 0.6 — Parity with Socinus Bible (trimmed, D1)
- Import of a Socinus Bible backup: notes and highlights (L02 user data)
- Reading plans with progress, incl. works pairing (B18)
  - **Shipped in 0.3.0 (F7):** custom reading plans — builder in the Plans panel (whole Bible / OT / NT / books / typed passages; N days, until a date or chapters per day; reading weekdays and start), days balanced by verse count with a preview, optional splitting of long chapters; custom plans run like the bundled ones (home card, tray, progress, pause); edit re-spreads the days not yet read; create/edit/delete are undoable; in `.szbackup`.
- Topic paths (L25 curated part; L79 if a miracles path exists)
- Persons & history: person pages with timeline, map, portraits (L53, L54 if data, L74), persons/places as search result type (L13)
- **Exit criteria:** a Socinus Bible backup fixture imports all notes and highlights 1:1 (count and verse anchors match); a reading plan can be started, advanced and resumed after restart; every topic path and every person from the mobile data opens in Studio.

### 0.7 — Performance and reliability
- Enforce B03 budgets in tests; large result virtualisation everywhere; crash-safe `user.db` (WAL, backup on upgrade)
- Signed updater; content delivered as separate encrypted downloads per release (PLAN §9)
- **Exit criteria:** budget suite green on the slowest supported machine; killing the process during a note edit loses ≤ 1 s of typing.
- **Status (on develop, without the updater):** budget suite `src-tauri/src/budget.rs` (part of `cargo test --lib`; limits with margin; cold open, first chapter, chapter switch, word study G26/H430, search; median of 5, re-measured under load) and `npm run budget` (adds cold start to a readable chapter, median of 5, dev build, as a table) — this also checks the 0.2 cold-start and 0.3 budget exit criteria. Long lists virtualised (`src/app/virtual/`). `user.db`: WAL + `synchronous=FULL`, integrity check on start with recovery from the newest snapshot (notice in the UI), snapshots before every migration, after an upgrade, before an import and daily (7 kept, `user/safety.rs`); a test SIGKILLs a writing process; editors save ≤ 800 ms after the first unsaved change (`src/app/autosave.ts`). Panels outside the start layout load on demand. Signed updater and separate content downloads: see [`UPDATER.md`](UPDATER.md) (needs the maintainer's key).
- **Signed updater shipped in 0.3.0 (F15):** daily check against the GitHub releases (setting, default on), "Check for Updates…" (app menu / Help), dialog with notes, Install and Restart / Later / Skip This Version, progress; `.deb` installs get a download-page notice; release scripts write signed updater packages and `latest.json` ([`UPDATER.md`](UPDATER.md)). Separate content downloads are still open.

### 0.8 — Accessibility and internationalisation
- Screen-reader support, focus order, contrast checks, 200 % text (B36)
- UI DE/EN/PL complete; works-per-verse for the other languages once `work_ref` exists; bilingual works (B16, pipeline)
- **Exit criteria:** VoiceOver reads a chapter verse by verse with verse numbers; no untranslated UI key in DE/EN/PL (automated check).
- *Shipped on the a11y-i18n branch (2026-12-07):* automated i18n check `src/app/i18n.test.ts` (keys used in code exist in DE/EN/PL, no empty texts, no English copies outside an allow-list, same placeholders; menu model labels, mirrored by `menu.rs::labels_are_translated`); reader announces "Verse n" before each verse, labelled text document and a live region for ↑/↓ verse moves; panels are named regions/tabpanels (dockview); palette/start box as comboboxes; dialog/popover focus handling (`src/app/focusTrap.ts`: focus in, Tab trap in modal dialogs, Esc, focus return); one focus ring for all keyboard targets; WCAG AA contrast test over the `--c-*` palettes (`src/theme/contrast.test.ts`; faded texts fixed in CSS, palettes unchanged); zoom up to 200 % (top bar and reader adapt to narrow widths); JSX a11y lint as vitest (`src/app/a11y.lint.test.ts`, no ESLint in the repo). Open: works-per-verse for other languages and bilingual works (pipeline).
- *0.3.0 (F14, tooltip clipping):* every tooltip, hover card, popover, chart tip and panel dropdown floats in the window layer through one primitive (`src/app/floating.tsx`: portal to `document.body`, flip/shift inside the window, width/height capped with scrolling at narrow windows and 200 % zoom), so panel edges no longer cut them off (word-study donut tip, reference hover card, Strong tooltip, note/footnote popovers, sermon chip preview, mark-toolbar and copy-as popups, saved decks, note embed, search help/history, start-page results; context and present menus share the placement).
- *0.3.0 (F20, issues #6–#8):* narrow panel headers keep related buttons together (`.toolbar-group`), selects and titles shrink with an ellipsis and the A/B/C chips are never covered; the reader's back/forward history is verse-exact (selected verse, jump target or top visible verse; jumps from search, cross references, palette, bookmarks and other panels of the group are recorded), right-click / long press / ⌥-click on ←/→ and the ▾ button list the last 15 places; ↑/↓ and ⌥⌘↑/↓ (Go menu) step the selected verse over chapter and book edges in all three reader modes.

### 0.9 — Installers and hardening
- Notarised macOS (Universal), Windows (x64/ARM64), Linux (AppImage/deb); independent security review of keys, guard and packaging; `check-package` green on all bundles
- Offline help (L04, L07, B37), privacy statement (B34)
- **Exit criteria:** installers start on a fresh account on each OS; package check finds no plaintext sample and no key material.
- *Preview builds for 0.1.0 (2026-12-07):* reproducible installer scripts in `scripts/release/` (`docs/BUILD-INSTALLERS.md`): macOS aarch64 `.dmg` (ad-hoc signed, not notarised), Linux arm64 AppImage + deb and x86_64 deb (Docker), Windows x64 NSIS setup (mingw-w64 cross-build, unsigned); `check-bundle.sh` runs the package check on every unpacked bundle (also fails on the build tools `key-probe`/`studio-pack`, now behind the Cargo feature `tools`); smoke tests per OS (macOS GUI + MCP, Linux GUI under Xvfb + MCP, Windows MCP under Wine). Open: notarisation and Authenticode, universal macOS, x86_64 AppImage, Windows ARM64, a run on real Windows, the independent security review.

### 1.0 — Stable
- Feature freeze from 0.9; only fixes. Release notes, screenshots, website.
- **Exit criteria:** zero open P1 bugs; all milestone exit criteria re-run green on the release build.

### 0.3.0 — Undo coverage for the workspace + History panel (U2) — shipped
- Undoable (⌘Z / ⇧⌘Z, B07): closing a panel (tab ×, ⌘W, tab menu) and Close All, moving a panel to another window and Merge All Windows, layout presets, saved layouts (apply, save, delete) and Reset Layout, a panel's link group, linking/unlinking and renaming a session, closing a session window (undo reopens it) and deleting an archived session, every setting (incl. citation style, quick lookup, MCP), clearing the search history, module import/delete/rename/enable (deleted module files wait in `modules/.trash/` until the history no longer needs them). Not recorded: sash resizing, tab activation, navigation, automatic theme switches.
- **History panel** ("Verlauf"): newest first by day, "Now" marker, undone and other-session entries muted, info entries marked as not undoable, click/Enter returns to a point (asks above 10 steps), filters All/Data/Layout/Settings, Clear History with confirmation; virtualised, keyboard-accessible, live announcement of undo/redo.
- MCP access is only ever narrowed by undo, redo and History jumps; switching it on again needs the user's own click. Moving a panel to another window (menu or tab drag) is undone by the id the panel got there.
- Open: citation settings are not synced between windows.

### 0.3.1 — Log window and problem reports (V031 P1/P2) — shipped
- **App log in every build** (`src-tauri/src/applog/`, replaces the debug-only `tauri-plugin-log`): the last 2,000 entries in memory, `socinus-studio.log` in the app log folder (rotated at 1 MB, one older file kept), panics with their location; this crate from `info` (`debug` in debug builds), other crates from `warn`. The windows forward uncaught errors, unhandled rejections, React render errors (every panel sits behind an error boundary with "Show Log" / "Try Again") and failed IPC calls (command name and error only, never the arguments; `src/ipc/invoke.ts`).
- **Privacy:** no note, sermon or book text, no protected work text, no search queries; window messages and panics lose everything in quotes, home folder → `~`, user name → `<user>`. Bounded commands: pages ≤ 500 entries, window messages ≤ 2,000 characters and 120 per minute, the copied report ≤ 30,000 characters (newest lines kept).
- **Log panel** ("Protokoll" / "Log" / "Dziennik"; Help › Show Log…, palette, About): level chips with counts, local search, Follow, click/⌘-click/⇧-click selection, Copy All / Copy Selection → Markdown block (version, OS + version, architecture, UI language, install kind, editions and modules, content build, log lines in a `text` fence), Report on GitHub…, Open Folder, Clear.
- **Report a Problem on GitHub…** (Help menu, About, Log panel): copies the block and opens the `bug_report.yml` form with version and OS filled in. A one-time, non-modal hint offers it after the first logged error (or once after the start of an updated installation whose first steps are done); never in focus mode or during a presentation; its own one-way storage key (`sozzini.reportHint`, not in backups). Issue forms in `.github/ISSUE_TEMPLATE/` (bug report with steps and pasted log, feature request).

### 0.4.0 — Atlas, synopsis, topics, OT quotations (V040 F7–F10) — in progress
- Data in the open data package (`content/open_study.rs`, ADR 0006): tables `geo_place`, `geo_place_verse`, `geo_socinian`, `geo_basemap`, `harmony_section`, `harmony_ref`, `nave_topic`, `nave_ref`, `ot_quote`, each dataset with a `license` row (About) and the source named under its panel. Inputs pinned by SHA-256 in `scripts/open-data/manifest.json`, converters in `scripts/open-data/convert/`, hand transcriptions in `scripts/open-data/handdata/`. Never shipped: OpenStreetMap geometry, OpenBible thumbnails.
- Commands (`commands/openviews/`): references only, every list bounded (map: places + outlines; a place ≤ 3,000 verses; quotations ≤ 400; topics ≤ 4,000 references; search ≤ 100 characters). Bible text in the columns comes through `lookup_verses` (≤ 60 verses per call, read guard for RNT 1630); free editions in full.
- **Atlas** (F7): see the Atlas row in §1.9.
- **Synopsis** (F8): Robertson 1922 (185 sections, columns Mt/Mk/Lk/Jn/other) and Crockett 1897 (255 sections, Samuel/Kings ↔ Chronicles); one edition for all columns; words found in no other column marked (word stem, accents ignored); five curated Christological differences (Mk 10:18, 13:32, 6:5, 10:40, 15:34 with parallels) with DE/EN/PL notes. Section titles stay English (data).
- **Topical concordance** (F9): Nave 1896/1903, 5,322 topics, sub-headings, cross-topics; doctrinal topics carry a note that the arrangement is the editor's view and link the dispute dossiers whose verses overlap the topic's references. Topic names stay English.
- **OT quotations** (F10): three columns WLC | M_LXXG | Greek NT (choice), or the user's Bible | Brenton | the user's Bible; NT↔LXX words not shared marked; an agreement line from shared word stems (≥ 60 % close, ≥ 35 % partly), labelled as an estimate.
- Reader integration: context rail section "Atlas, synopsis, topics" and the verse context menu submenu of the same name; the panels follow their link group.
- Open: no historical boundaries, routes or relief on the map; no translation of Nave topics or harmony titles; the agreement line is lexical, not text-critical.

### 0.4.0 — Module catalogue (V040 F6, ADR 0007) — on `v040/module-catalog`
- **Module Manager › Catalogue** (tab beside "Installed", lazy chunk): free Bibles and commentaries from CrossWire's SWORD repository and eBible.org — 230 entries in the bundled list of 2026-12-10 (113 CrossWire, 117 eBible; 206 Bibles, 24 commentaries), with search (title, abbreviation, language, description; accents ignored), language filter (names in the UI language), type filter (Bible / commentary / dictionary / book) and licence filter; each entry shows language, licence, size (CrossWire's installed size), source, description and the source's copyright notes before "Download". The UI language is listed first.
- **Only free modules:** public domain, CC0, CC BY, CC BY-SA, GPL, GFDL; no NC/ND, no "permission granted to CrossWire", no enciphered (`CipherKey`) modules. eBible.org rows only when marked public domain (its index names no licence for the others). Modules the importer cannot read are not listed (SWORD lexicons and general books, other versifications than KJV, LZSS) — so the dictionary and book filters are empty for now.
- **Network only on click** ("Update list", "Download"); the list is offline (bundled snapshot or last refresh, with its date). Rust fetches over HTTPS from exactly `www.crosswire.org` and `ebible.org`, checks every redirect hop, caps size and time, sends no cookies or ids; the web view has no network access (CSP unchanged). Details: `docs/UPDATER.md` §6.
- **Download → normal import:** the ZIP lands in a temp folder in the module folder, goes through `import::stage` (archive limits, zip-slip and zip-bomb checks), only the expected module is kept (eBible's copyright page, keys and CSS are dropped), and the UI installs it with the normal commit (undoable, indexed and linked like a manual import). Installed catalogue modules carry source (`ebible.org · deu1912`) and licence; Module Manager shows "From the catalogue"; the entry shows "Installed".
- **Snapshot:** `node scripts/catalog/snapshot.mjs` (`--pin` to adopt new upstream indexes) builds `src-tauri/src/modules/catalog/snapshot.json` with the app's own parser from SHA-256-pinned index files (`scripts/catalog/pins.json`).
- Also fixed: a zipped USFM Bible imported by hand was named after the temporary work folder and not recognised as already installed.
- Open: SWORD lexicons/general books and non-KJV versifications (144 free CrossWire modules not listed); eBible licences beyond public domain.

### 0.4.0 — Hardening from QA round 2 — on `fix/040-r2-core`
- Open data package refused or missing: the Bible pool gets stand-in views (split tables over their `*_own` columns, moved tables empty), the store opens with `OpenData::Refused`, `content_status` reports `openData` and the reason, the UI hints in DE/EN/PL; `open-data-changed` remounts the panels reading open data after the background check.
- PDF reader (hayro) in a child process `--pdf-text` with bounded output, a stall timeout and restart after the lost page (ADR 0008).
- Importer limits through `modules::read_source` / `fileio::read_capped` (open, regular file, hard cap): text, HTML, USFM, theWord, SWORD, XML transcoding, PDF; folder import ≤ 2 GiB per file / 4 GiB in total; zText inflation budget 1 GiB with a cache by compressed range; encrypted ZIP members reported as `encrypted`; encodings via `encoding_rs` (declared charset, Windows-1250/ISO-8859-2/Windows-1253 by letter fit, BOM-less UTF-16, lossy UTF-8).
- Guard fails closed while `guard.state` cannot be saved (`[guard-unsaved]`); full-backup restore checks module count, size and free space; packs, decks and backups read open-then-capped.
- Navigation lock plugin (app origin only, no new windows); save tickets (`save_target`) for `pdf_save`, `book_save_pdf`, `book_save_markdown`, `share_write_png`; `pack_preview` reads approved packs only; the web view lost the dialog permissions.
- Markdown mirror: `<` kept in fenced code, stale `.tmp` files removed; full lexica drop stale answers; atlas markers focusable.
- Fuzz suite `modules/tests_fuzz.rs` (proptest) over the readers' text helpers.

### Post-1.0 (not scheduled)
Generative features under D2: optional local model, section summaries (L16). From the trimmed parity (D1): devotionals, audiobooks (M4B, chapters) and audiobook sync (B38), read aloud, memorisation, MyBible/Zefania import. Full doctrinal dispute maps (B09) and the proof-text inspector (B15) follow in 1.1; a light version ships in 0.3 (decision D6). Also: OS pronunciation (B28), guided courses from topic paths (L09 equivalent), file-based sync between computers (L02), Psalms by author (L76), LXX ↔ Hebrew correspondences, text-structure editor, citation network between works, PPTX/DOCX export. (Multi-window landed early, in 0.x.)

### Book builder (V030 F17, 0.3.0)
Panel "Book Builder" (menu Tools, palette, start page, "Add to Book…" in the verse, chapter, search-hit and work-block menus and in verse lists): ordered blocks — headings, own text (bold, italic, lists), Bible passages in one or more editions one after another or side by side (up to four), work quotes, page breaks — with book settings (title, subtitle, author, language, A4/A5/6×9″/5×8″, Atkinson/Inter/Libertinus, contents, cover page). Export: PDF via Typst (`book.typ`, hyphenation per language) with texts through `guard` like the PDF panel (protected passages cut at the per-action limits, work quotes ≤ 600 characters); Markdown holds public-domain texts only, protected ones as references with work and section; EPUB not yet. The live preview fetches only the first pages and charges the read brake once per protected chapter or excerpt and hour, one preview at a time, unchanged books from a cache (keyed with the content generation, never served once the guard locks protected content). Only references are stored (user.db `book_project`/`book_block`, `.szbackup` field `books`, also inside the full backup; unreadable books and unknown block kinds are skipped on import). Every change is undoable. "Add to library" makes the book a personal book on the F13 shelf (a Markdown copy; protected text left out as references).

---

## 5. Design principles vs. Logos

Distilled from the pain points in §1:

1. **Nothing to set up.** All content is installed and ready; no library to manage, no resources to prioritise, no account (L06, L27, L30).
2. **Everything you see, you can open.** No locked results, no prices, no upsell (L12, L10).
3. **One box.** References, words, questions, commands and help share one field; no tool menu to learn (L11, L68, L04).
4. **Hover previews, click opens.** No gesture is drag-only, no study is three menus deep (L32, L43).
5. **Context follows you.** The rail follows the verse; the session restores itself; linking happens automatically (L33, L39, L45).
6. **Quote, never invent.** Answers are exact excerpts with sources, short by default (3 × 300 characters); no generative AI in 1.0 (L14, L15, L58; D2, D3).
7. **Defaults over settings.** Common choices (verse per line, edition order, highlights) are one visible toggle, not a hidden setting (L35, L36, L69).
8. **Direct manipulation with Undo.** What you made on the text, you remove on the text (L70).
9. **Fast and offline.** Measured budgets; no network needed to study (B03, B34).
10. **No webinar required.** If a feature needs a training video to be found or understood, simplify the feature (L07, L08, L44).

---

## 6. New feature ideas (round 2)

**Status:** idea pool, 2026-12-07. Not scheduled until the lead accepts an item; the milestone column is a proposal. **Scope:** ideas that are independent of presentations and are **not** already in §1–§4. Also excluded is anything currently in progress: 27 public-domain Bibles in 13 languages, DE/PL lexicon completion, module import (MyBible/Zefania/e-Sword/theWord/OSIS/USFM/SWORD/EPUB/PDF), presentation PDFs with themes, semantic search + cited answers, entity pages + visual explorers, highlights/study builder/sermon editor, backup import/reading plans/topic paths/persons, theme switch/reference parsing.

Conventions:
- **ID** `N01…N60`. **Size** as in §2: **S** ≤ 3 days, **M** ≤ 2 weeks, **L** > 2 weeks.
- **Data:** `exists` = present in the content packs (`bible.szdb`, `library.szdb`, `lxx_*.szdb`, `semantic.szdb`, `studio.szdb`) or in Socinus Bible sources that can be ported (`socinus-bible/apps/mobile/src/…`); `partial` = some of it exists; `missing` = must be authored or sourced.
- **Milestone:** 0.3–0.9 per §4; `1.1` / `1.2` = first releases after 1.0; `post-1.0` = not before 1.2.
- **Guardrails applied to every item:**
  - No generative AI (D2); everything below is deterministic or extractive.
  - Excerpts follow D3; "verse lists" naming follows D4; budgets follow D5; full dispute dossiers arrive in 1.1 (D6), so items built on dossiers sit at 1.1 or later.
  - **Automation surfaces return free texts only.** These are the CLI, system services, launcher plugins and the local presenter server. Protected text (RNT 1630, `library.szdb`, `studio.szdb`) leaves only through `guard` and counts against the read/export brake.
  - Anything that writes user files or packs stores work quotes **as references** (work, block, character range), never as text (PLAN §9).
  - Items that open or connect to a local port (N23 server, N33 Zotero connector) need an explicit exception to the network allow-list (PLAN §4.3 layer 4).

Data facts checked for this round (2026-12-07):
- **Socinus Bible app data** (TS/JSON in DE/EN/PL, not yet in Studio packs):
  - 63 dispute dossiers (`dossiers/plan.ts`, 8 groups). Each has two readings, 2–6 typed arguments (`grammar`/`context`/`parallel`/`text`), key terms with Strong numbers and compare refs.
  - 9 persons, 14 places and 31 timeline events (`history/`).
  - 6 topic paths (`themePaths/data/paths.json`).
  - A catalogue of 18 audiobooks (`audiobooks/catalog.json`).
  - A Leitner scheduler (`memorize/leitner.ts`).
  - The deep-link scheme `socinusbible://` (`app.json`).
- **`bible.db`:**
  - `src_word` has `surface`, `strong`, `morph`, `gloss_en` and **`text_witness`**. The witness codes come from STEPBible TAGNT/TAHOT (e.g. `N`, `K`, `O`, `L`), CC BY 4.0.
  - `strong` has `translit`, `pronunciation`, `gloss_de` and `stats_json`.
  - Other tables: `word_suggestion` (alignment candidates with `confidence_pm`), `verse_map`, `red_letter`.
- **`library.db`:**
  - `work` has `author`, `year_orig`, `edition`, `asin` and `source_commit`.
  - `block.type` includes `randnote`, `argumentum` and `sprecher`.
  - Other tables: `glossary`, `footnote`, `version_intro` (`vorwort`/`titelblatt`/`vorrede`/`zeichenerklaerung`), `ref`/`ref_verse` (work → verse index, DE/EN only, PLAN §9).
- **Not in any pack:** Latin originals, facsimile page mapping, catechism Q&A markup, print places of works, archaic-word glossaries and hymn texts.

### 6.1 Socinian/Unitarian study and apologetics

| ID | Feature | User value | Beats Logos/Accordance/e-Sword/Olive Tree because | Data | Size | Risk / licence | Milestone |
|---|---|---|---|---|---|---|---|
| N01 | **Objection trainer** | Drill answers to the classic Trinitarian arguments: Studio shows the received reading's argument for a dossier verse, you recall the Socinian answer (and the reverse), scheduled by spaced repetition | No competitor has apologetics content from a Unitarian perspective, let alone a trainer for it | exists: 63 dossiers with typed arguments (port from mobile); Leitner logic exists | M | Dossier texts are Marcin's own short formulations (already quote-free by test in the app) | 1.1 — **shipped early (0.x, 2026-12-07)**: panel "Objection trainer", SM-2 with four grades, both directions, state in user.db (`drill_card`, in backups) |
| N02 | **Rebuttal builder** | Paste an opponent's verse list (tract, debate slide, e-mail). Studio returns one structured response document: per verse the dossier, key original-language terms, Socinian work passages (D3-limited) and rendering differences. Dossier badges also mark disputed verses inside your own notes and sermons | Turns hours of lookup into minutes; competitors only offer generic passage guides | exists: reference parser, dossiers, `ref`/`ref_verse`, lexicon | M | Work excerpts via `guard`; document stores references only | 1.1 — **shipped early (0.x, 2026-12-07)**: panel "Rebuttal builder" (DE/EN/PL references, free editions with differing words marked, note document / PDF); dossier badges in notes still open |
| N03 | **Construction finder** — *shipped (textcrit): panel “Constructions”, presets Granville Sharp (strict/broad), Colwell, θεός ± article with referent labels, ὁ ὤν, ἐγώ εἰμι, προσκυνέω objects; NA or TR basis; rule + caveats, exclusions, PDF/Markdown export; engine `commands/textcrit/constructions.rs`. Data gaps: no semantic class “personal noun” (curated Strong list + TAGNT `-T` titles), no syntax/clause tree (clauses end at . · ;), no referent tagging (heuristics + curated list), substantival participles not covered by Sharp. Dossier links pending D6*. *0.4.0: view “Key passages”: 29 trinitarian proof texts (`keyPassages.json`, `scripts/import-witnesses.py` from the data preparation) with readings, editions, oldest witnesses/century, printing history, early critics, numbered sources per claim, unverified points apart with a badge (23 passages), Beza 1598/Elzevir 1633 marked not checked, dossier and timeline links* | Preset, explainable grammar queries over the Greek NT: article–noun–καί–noun (Granville Sharp: Tit 2:13, 2 Pet 1:1), anarthrous predicate nominative (Colwell: John 1:1c), θεός with/without article with its referent list. Each preset shows its rule and links to dossiers | Logos needs licensed syntax databases and shows no rule; ours is transparent and rerunnable | exists: `src_word.surface/strong/morph`. Case/number agreement comes from the morphology decomposition planned for `studio.szdb` (PLAN §9) | M | Rule-based queries yield false positives; show the rule and let users exclude hits | 1.1 |
| N04 | **Rendering spectrum for Christological loci** | For ~40 curated loci (προσκυνέω, punctuation of Rom 9:5, John 1:18, Heb 1:8, Phil 2:6 ἁρπαγμός …) see how every installed Bible renders the key term, grouped into clusters ("worship" / "bow down") | Makes translation bias visible across 27 Bibles at once; nobody offers this as a view | partial: `strong_rendering` + `word_align` for aligned editions (LUT1912, KJV, BSB, ELB1905, PLBG); the new 27 Bibles without alignment show verse text only. Locus list missing (~40 rows, Marcin) | M | Wording must stay descriptive, not polemical | 1.1 |
| N05 | **Voices table** — *0.4.0: shipped as the middle band of the interpretation timeline (panel `timeline`, `verse_timeline`): one guarded excerpt per author (≤ 8, ≤ 300 UTF-16 units each, `guard::check_read`), oldest first. `work.year_orig` is empty in the current content, so voices are dated in the UI by `history.json` (year of the work's timeline event, else the author's life). Pre-Nicene band: `open.father_cite` (Ante-Nicene Fathers, `scripts/open-data/fathers.py`), 638 citations of 85 of 95 key verses, quotation/partial/allusion by KJV wording overlap, sources per entry* | One verse, one row per Socinian author (Sozzini, Crell, Schlichting, Racovian Catechism …) with the year and one short excerpt each, so you can see how the reading developed | Competitors have no Socinian corpus; B10 lists citing works, while this compares authors | exists: `ref`/`ref_verse` + `work.author`/`year_orig` (DE/EN) | S | Each excerpt counts against D3 and the read brake; more only on click | 1.1 |
| N06 | **Pocket dispute cards** | Print A6 cards (4 per A4) per dossier verse: verse, key Greek/Hebrew word, three arguments, two compare refs. For debates, street evangelism and classes | No competitor prints apologetics cards | exists after the dossier port | S | Card text = dossier text (own, short) | 1.1 |
| N07 | **Socinian introductions offline** | Marcin's topic pages from socinianism.com / sozinianismus.de / socynianizm.pl (Trinity, atonement, church, original sin, predestination) as offline entity pages with live verse and work links | A newcomer gets a coherent Unitarian introduction inside the study tool, not on a separate website | partial: pages exist on the websites (own text, partly in 3 languages); needs an import step + review | M | Treat like library content (`guard`); keep in sync with the websites per release | 1.1 |
| N08 | **Socinian bibliography** | Catalogue of all known antitrinitarian works, including untranslated ones. Each entry shows status (in Studio / print / audiobook / untranslated), original title, year and printer, and links to public scans on socinianism.com | Becomes the reference bibliography of the movement; competitors have nothing comparable | partial: `work` for translated works; BFP work list in Marcin's books repo; Christoph Sand, *Bibliotheca Anti-Trinitariorum* (1684, public domain) needs transcription | M | Metadata only; scan links point to Marcin's own server | 1.1 |
| N09 | **Racovian Catechism editions explorer** | Phase 1: timeline + table of editions (1605 PL, 1608 DE, 1609 LA, 1652 EN, 1665/1680 LA, 1818 Rees EN …). Phase 2: question concordance across editions (numbering differs) | Unique scholarly tool on the movement's central text | Phase 1 missing (small curated table). Phase 2 missing: catechism Q&A markup (pipeline, PLAN §9) + historical numbering table | S (1) / L (2) | Historical claims need sources (as `docs/abnahmen` do in the app) | 1.1 / post-1.0 |
| N10 | **Works on the history map** | Extend the persons/timeline/map (0.6) with the works: where and when each was written or printed (Raków press, Amsterdam BFP). A year slider shows the movement spreading | Connects history with readable sources, one click from map to text | partial: 9 persons, 14 places, 31 events (mobile); `work.year_orig`, `edition`; print place per work missing | M | Map geometry already in the app (`mapGeometry.ts`); no online tiles | 1.1 |

### 6.2 Original languages and textual criticism

| ID | Feature | User value | Beats competitors because | Data | Size | Risk / licence | Milestone |
|---|---|---|---|---|---|---|---|
| N11 | **Witness view (TR vs. critical text)** — *shipped (textcrit): panel “Text witnesses” (differing verses per book, filters, Greek chapter with marks, 6 curated Christological variants with DE/EN/PL notes), reader toggle (View menu / header) marking words by witness, STEPBible CC BY attribution in panels, exports and About. Gap: TAGNT keeps only NA and TR words; at `N(K)` places the TR's own word is not in `src_word` (only in TAGNT's variant column, not imported). Dossier links pending D6*. *0.4.0: view “Key passages”: 29 trinitarian proof texts (`keyPassages.json`, `scripts/import-witnesses.py` from the data preparation) with readings, editions, oldest witnesses/century, printing history, early critics, numbered sources per claim, unverified points apart with a badge (23 passages), Beza 1598/Elzevir 1633 marked not checked, dossier and timeline links* | Words marked by witness (only in TR/KJV, only in NA, other); a list of all differing verses. Christologically relevant variants (1 Tim 3:16 θεός/ὅς, Acts 20:28, 1 John 5:7–8, John 1:18) are flagged with dossier links | Logos/Accordance sell apparatus modules separately; ours ships free from open data and is tied to the disputes | exists: `src_word.text_witness` (STEPBible TAGNT/TAHOT) | M | CC BY 4.0, so attribution is required on screen and in exports; it is a witness summary, not a full apparatus (say so) | 1.1 |
| N12 | **Reader's edition** | Read Greek/Hebrew with glosses for every word below a chosen frequency (e.g. < 30× in NT) in the margin or footer; print as PDF | Like the UBS Reader's GNT but adjustable and in DE/EN/PL | exists: `src_word`, `strong.stats_json`, `gloss_en`/`gloss_de` (PL being completed) | S–M | Glosses are own work, so the PDF goes through `guard` like other exports | 0.4 — **shipped as PDF template** (footnotes per verse or side column, threshold 1–1000, PL→EN fallback marked "EN", up to one book / 2,600 verses; NT text = TR witness rule of the reader). On-screen reader mode still open |
| N13 | **Vocabulary & parsing trainer** | Learn words by frequency or "for the passage I read next"; parsing drills from forms that actually occur | Tied to your own reading and Socinian loci instead of a fixed textbook list | exists: `src_word`, `morph`, `strong`; Leitner logic exists | M | — | 1.1 — **0.4.0 first step:** panel "Word List" (lemmas of a passage/chapter/book/range with range and Testament counts, ≤ n× filter, sort, Markdown/CSV export, memory deck of first-occurrence verses). No vocabulary flashcards or parsing drills yet |
| N14 | **Paradigm explorer** | For a lemma, a table of all attested forms by tense/mood/voice or case/number with counts; click → verses | Shows real usage instead of textbook paradigms; e-Sword/Olive Tree lack it | exists: `src_word.surface` + `morph` | S | — | 1.1 — **shipped 0.4.0** (Accordance Top-12 #10): word study section "Paradigm" and reader word menu "Paradigm: all forms"; tables per part of speech (Greek: tense·voice·mood × person·number, participles tense·voice·gender × case·number, case × gender·number; Hebrew: stem·form × person·gender·number, state × gender·number), counts and spellings per cell, NT basis TR/NA, click → grammar search with that parsing (`grammar_paradigm` over the in-memory grammar index). Hebrew forms include attached prefixes |
| N15 | **Original-script input & display** | Type `agape`, `elohim`, Beta Code or SBL transliteration to get Greek/Hebrew; on-screen keyboard; accent- and vowel-insensitive matching; toggles for niqqud/cantillation and a transliteration line | No keyboard layouts to install; works in the one box | exists: `strong.translit`, `src_word.surface` | S | — | 0.3 |
| N16 | **Collocations & statistics export** | Which lemmas co-occur with X (verse or window), ranked; any count table (frequency per book, renderings) exported as CSV and charts as SVG | Scholars get data for papers without scripting | exists: `src_word`, studio aggregates | M | Export carries counts only, never text | 1.1 |
| N17 | **Versification inspector** | For any verse, its numbering in every edition incl. LXX/Vulgate psalm numbering, and how 16th–17th-century works cite it | Essential when translating historic works that cite the Vulgate; competitors hide the mapping | partial: `verse_map` and LXX numbering exist; Vulgate table missing (small, public domain) | S | — | 1.1 |
| N18 | **Morphology colouring** | Colour the Greek/Hebrew text by tense, mood or case (user presets); legend in plain language | Logos "Visual Filters" need setup; ours are one toggle with presets | exists: `morph` (+ decomposition, PLAN §9) | S–M | Colour-independent styles for accessibility (N56) | 1.1 — **shipped early (0.3.0)**: reader header "Visual Filters" in Greek NT / Hebrew OT editions and every interlinear; presets verbs by tense, nouns by case (NT only), imperatives, participles, article + θεός (with/without article); six slots, each a colour plus its own underline style (slot colours ≥ 4.5:1 on reading/panel grounds in all four palettes; on user highlights and text-witness marks the word keeps the reading colour and only the line carries the slot); legend in plain language; app-wide setting, undoable. Editions without word tokens (RP2018, TR, WLC …) are paired per verse (LCS) with the TAGNT/TAHOT words of their text family (`vf_source_words`: TR/Byzantine editions the TR words, Tischendorf/Westcott-Hort/Nestle 1904 the NA words); words without a partner stay plain, and θεός after an edition-only word is judged by the article's exact form or left plain. Hebrew participles: "participle" (OSHB `r`) and "passive participle (Qal)" (`s`); אֱלֹהִים in the construct state or with a suffix has its own category |
| N19 | **Alignment review & corrections** | Show alignment confidence per word. Users correct a link locally ("my alignment") and can send a corrections file (indices + Strong numbers, no text) to the publisher | Turns readers into proofreaders of the alignment pipeline; no competitor accepts corrections | exists: `word_align`, `word_suggestion.confidence_pm` | M | Corrections file must not contain verse text of protected editions | 1.1 |

### 6.3 Preachers and teachers

| ID | Feature | User value | Beats competitors because | Data | Size | Risk / licence | Milestone |
|---|---|---|---|---|---|---|---|
| N20 | **Preaching log** | Record where and when each sermon/study was held; warn when re-preaching to the same congregation; heat map of passages covered over the years | Logos' sermon manager has no coverage view; e-Sword/Olive Tree have none | new `user.db` tables | S | — | 0.5 |
| N21 | **Series planner** | Plan a series over dates (e.g. Romans in 12 weeks, split by headings and length); generates sermon/study skeletons and an `.ics` calendar | Planning and preparing in one tool | exists: `verse_heading` | M | — | 1.1 |
| N22 | **Manuscript / teleprompter view** | Large scrolling manuscript with timer, pacing (words per minute), section times and a mirrored mode for prompter glass | Competitors stop at the document; this is for the pulpit and the livestream | none | S | — | 0.5 |
| N23 | **Local presenter server: phone remote + stream overlay** | Pair a phone/tablet by QR on the LAN to advance slides, see notes/timer and send live verses. The same server offers a transparent lower-third URL for OBS/vMix in the share-card design, for Marcin's YouTube livestreams | Proclaim/ProPresenter-level control without another product or subscription | none | M | Opens a local port. Needs: off by default, pairing token, LAN only, serves only the current slide, protected text counted by `guard`, allow-list exception | 1.1 |
| N24 | **Class pack round-trip** | The teacher sends a study pack with questions; participants answer in their own Studio and send it back; packs merge into a class overview | Group teaching without accounts or cloud | needs N53 format | M | Answers may contain personal data; stay in files the users control | 1.1 |
| N25 | **Quiz & cloze generator** | Deterministic quizzes from a passage: cloze (rare key words), "which book?", "order the verses", "who speaks?" (red letters only); projector mode with reveal | No generative AI needed (D2); works offline in class | exists: verse text, `verse_heading`, `red_letter` | M | — | 1.1 |
| N26 | **Booklet printing** | Handouts and studies as A5 folded booklets from A4/Letter (imposition, saddle stitch), plus a large-print variant | Churches print booklets; competitors print single sheets only | none (PDF pipeline) | S–M | — | 0.4 |
| N27 | **Hymns & liturgy (public domain)** | Public-domain hymn texts, including historic Polish Brethren and Unitarian hymnody, as live-mode slides | Socinian churches get their own repertoire in the same tool | missing: a curated public-domain corpus (Marcin decides) | M | Check public-domain status per text and translation | post-1.0 |
| N28 | **Family mode** | Simplified UI (one reader, large type, no panels), headings as story navigation, simple quizzes, OS read-aloud when available | A calm mode for families and beginners; competitors are built for professionals (A-tail L209–213) | partial: headings exist; no children's Bible text (do not promise one) | M | — | post-1.0 |

### 6.4 Translators, publishers and scholars (research and citation)

| ID | Feature | User value | Beats competitors because | Data | Size | Risk / licence | Milestone |
|---|---|---|---|---|---|---|---|
| N29 | **Reference auditor** | Drop your own manuscript (DOCX/ODT/MD/TeX/TXT/PDF) and get every Bible reference found. Covers DE/EN/PL forms and the Latin forms of 16th–17th-century works (`Ioan. 1. v. 1`, `Rom. IX, 5`, `Psal. 110`). Flags non-existent verses, inconsistent formats and versification mismatches; exports a corrected list | Publisher-grade check that no Bible program has; mirrors Marcin's pipeline step (`refs-doubt.*.tsv`) | **shipped** (panel "Reference auditor", Tools menu; core `src-tauri/src/audit/`, tables `src-tauri/data/bibleref-latin.tsv`, `psalms-vulgate.tsv`): also flags ambiguous abbreviations, dotted chains, Vulgate psalm numbers; CSV/Markdown export | M | File is read locally, nothing uploaded | 1.1 |
| N30 | **Scripture index generator** | From the same scan (TeX/DOCX/PDF with pages), build an "Index of Scripture references" sorted canonically with page numbers, as LaTeX (`imakeidx`), DOCX or Typst | Saves days per book for KDP editions | **shipped** with N29: PDF folios (printed or physical pages), DOCX/ODT last layout breaks, TeX `\page{N}` markers; LaTeX `\indexentry` (makeindex/imakeidx), Typst, Markdown. DOCX output not built | M | — | 1.1 |
| N31 | **Quotation checker** | Compare Bible quotations in a manuscript with a chosen edition (LUT1912, KJV …) and highlight word-level deviations | Catches transcription errors before print | exists: free edition texts | M | Free editions only; never diff against RNT or works | 1.1 |
| N32 | **Footnote-ready copy** | Copy a verse, work quote or lexicon entry as a Word footnote (RTF/HTML clipboard), LaTeX `\footnote{}` or biblatex `\cite[]{key}`, or Markdown `[^n]`, in the chosen citation style (§5.11) | One step from study to manuscript; competitors copy plain text with a trailing reference | exists: `work` metadata, `version` | S | Protected text via `guard` | 0.4 — **shipped** (reader toolbar/Edit menu, work paragraph menu, lexicon: "Copy as…"; clipboard from Rust: plain+HTML+RTF on macOS via NSPasteboard, plain+HTML on Windows/Linux via arboard; `.bib` export; Word on macOS recognised the RTF footnote when the generated file was opened; pasting into Word not checked, and Windows/Linux not checked) |
| N33 | **Zotero / BibTeX / CSL-JSON / RIS** | Bibliographic records for works and editions; push to a running Zotero through its local connector | Works with the scholar's existing manager; metadata only | exists: `work.author/title/year_orig/edition`, `version` | S–M | Never exports text; localhost-only allow-list exception | 0.4 |
| N34 | **Stable citations & revision notes** | Each work block gets a durable anchor (work slug + section slug + block ordinal + content revision from `work.source_commit`); "what changed in this work since your last update" | Scholars can cite a digital edition precisely and reproducibly | partial: `source_commit` and slugs exist; per-release block diff missing (pipeline) | M | — | 1.1 |
| N35 | **Errata report** | Select a passage in a work → a prefilled correction report (work, block, revision, ≤ 200 characters of context, proposed fix) as an e-mail or file the publisher imports | Readers become proofreaders of Marcin's translations; unknown in competitors | exists: `work.source_commit`, block ids | S | Sent only by the user; context limited by `guard` | 0.5 — **shipped** (work paragraph menu › "Report an error…": the reader names the wrong words, ≤ 200 guarded characters of context, mailto to the configurable address or `.json`/`.txt`; no free selection in work text, so the words are typed, not selected) |
| N36 | **Glossary concordance** | Search across all work glossaries: one term, its renderings across works and languages | Keeps terminology consistent across translations; useful to scholars of Socinian vocabulary | exists: `glossary` | S | Glossaries are protected, so short entries only, read brake applies | 1.1 |
| N37 | **Translation coverage radar** | For dossier verses and the most-cited verses: which languages already have a translated work discussing them, and where the gaps are | Shows which untranslated work to translate next (publisher planning) | partial: `ref` DE/EN only; dossiers after the port | S | — | 1.1 |
| N38 | **Facsimile beside translation** | Open the original printed page (BFP 1656, first editions) next to the translated section | Primary-source verification in one click | partial: scans exist (socinianism.com sources, per-work BFP PDFs in the books repo); section↔page mapping missing | L | Scan licence per provider (e.g. BSB terms) to verify; large, so optional download | post-1.0 |
| N39 | **Research log** | Automatic local trail of a session (passages, searches, word studies, quotes as references), editable into a notebook and exported as Markdown with citations | Reproducible research; nothing like it in Bible software | `user.db` | M | Privacy: on by user choice, one-click wipe (N59) | 1.1 |

### 6.5 Ordinary readers

| ID | Feature | User value | Beats competitors because | Data | Size | Risk / licence | Milestone |
|---|---|---|---|---|---|---|---|
| N40 | **Focus reading mode** | Full-screen single column with continuous scroll across chapters, a book-like typographic page and all chrome hidden | Logos is cluttered by design; this reads like a book | exists | S | — | 0.8 — **shipped 0.3.0 (first step)**: View › Focus Mode (⌥⌘F / Ctrl+Alt+F) maximises the active Bible/work/compare panel, hides top bar and tabs, optional full screen (Settings › Reading), thin bar at the top edge with text size and exit, Esc restores the layout. Continuous scroll across chapters still open |
| N41 | **Archaic word helper** | Hover explanations for archaic words in LUT1912, KJV, ELB1905 and PLBG ("Odem", "Weib", "anon", "letteth") | Makes public-domain Bibles readable for today's readers | missing: EN from Eastwood & Wright, *The Bible Word-Book* (1866, public domain); DE/PL to compile (~1,000 entries) | M | Sources and review needed per language | 1.1 |
| N42 | **Phone handoff & round trip** | QR/link opens the current passage, work or dossier in Socinus Bible (`socinusbible://`) or on the website verse page. Notes and highlights can also be exported back into a Socinus Bible backup file (the reverse of the 0.6 import) | Desktop ↔ phone continuity without an account | partial: app scheme exists; route mapping and backup writer needed | M | Backup format versioning with the app | 0.6 |
| N43 | **Where to get this work** | Unobtrusive links in a work's info pane: print edition (from `work.asin`), audiobook (Payhip), website page | Readers find the print and audio editions; supports the publisher | exists: `work.asin`, audiobook catalogue (18), website links | S | Must respect B08 / principle 2: no prices in search, no locked content, never in results lists | 0.6 |

### 6.6 Desktop-native integration

| ID | Feature | User value | Beats competitors because | Data | Size | Risk / licence | Milestone |
|---|---|---|---|---|---|---|---|
| N44 | **Quick-lookup popup + tray** | A global hotkey (e.g. ⌥Space) from any app opens a mini palette: reference or Strong number → preview; Enter copies with citation, ⌘Enter opens Studio. The menu-bar/tray item offers verse of the day, recent passages, quick lookup, presentation controls and reading-plan status | Bible lookup while writing in Word, Mail or LaTeX, without switching apps | exists | M | Copy: free texts directly, protected via `guard`; budget: popup ≤ 150 ms | 0.7 — **on develop**: popup `quick.html` (resolver `src/quick/resolve.ts`, bounded `quick_*` commands), hotkey ⌥Space / Ctrl+Alt+Space with reserved-key and in-use checks, tray/menu-bar item, "keep running" (`src-tauri/src/quick/`); settings under General |
| N45 | **URL scheme & deep links** *(shipped 2026-12: ref/word/work/dossier/note/search, Copy link in reader, lexicon, work reader, document editors; one box opens pasted links — `docs/study-pack.md` §4)* | `socinusstudio://ref/John.3.16`, `…/word/G26`, `…/work/<slug>#<anchor>`, `…/dossier/<id>`; "Copy link" everywhere; links work from Obsidian, mail and PDFs | Foundation for packs, logs and notes in other tools; Logos links require its web account | exists | S | Links carry references only | 0.5 |
| N46 | **System text services** | Select "Joh 3,16" in any app → look up, or insert the verse text (macOS Services, Windows context menu, Linux portal) | Native OS integration none of the competitors offers across all three OSs | exists | M | Free editions only | 1.1 |
| N47 | **Launchers & CLI** | Raycast/Alfred/PowerToys Run/KRunner plugins and macOS Shortcuts actions, all backed by a small CLI (`socinus ref "Joh 3,16" --edition KJV`) | Power users and Marcin's own publishing scripts | exists | M | **Free texts only**; the CLI must not become an extraction path (PLAN §9) | 1.1 |
| N48 | **Drag and drop in and out** | Drag verses or a verse list out as formatted text with citation or as an `.sstudy` file; drop a manuscript in (→ N29) or a pack/backup (→ import) | Direct manipulation (principle 4) across apps | exists | S–M | Protected text via `guard` | 0.5 |
| N49 | **Per-display layouts** | Remember the window/panel arrangement per monitor configuration (laptop alone vs. three monitors) and restore it automatically; move a panel to another screen | Multi-monitor work without rearranging every time | builds on the multi-window workspace (`src/app/windows/`) | M | — | 1.1 |

### 6.7 Audio

| ID | Feature | User value | Beats competitors because | Data | Size | Risk / licence | Milestone |
|---|---|---|---|---|---|---|---|
| N50 | **Neural offline voices (optional download)** | Small offline voices for DE/EN/PL (Piper class, ~60 MB per voice) instead of robotic OS voices, especially on Windows/Linux | Natural read-aloud without the cloud | missing: voice selection | M | Only commercially usable voice licences (e.g. Thorsten DE, CC0). **Not** Fish or OmniVoice (non-commercial weights). Reading works aloud counts against the read brake; no audio export of protected works. Read aloud itself shipped in 0.3.0 with offline OS voices (D1 amended) | post-1.0 |
| N51 | **Audiobook bridge** | From a work section → "listen" opens the user's purchased M4B at the matching chapter | Uses the audiobooks Marcin already sells; chapter-level, so far simpler than sentence sync (B38) | partial: M4B chapters exist; chapter↔section table missing (small per book) | M | Files stay the user's; no bundling of paid audio | post-1.0 |
| N52 | **Public-domain audio Bibles** | LibriVox-type recordings (KJV, others where available) with chapter playback and verse follow | Free audio Bible offline | missing: recordings + offline forced alignment in the pipeline | L | Check public-domain status per recording (LibriVox: public domain in the US) | post-1.0 |

### 6.8 Collaboration without cloud lock-in

| ID | Feature | User value | Beats competitors because | Data | Size | Risk / licence | Milestone |
|---|---|---|---|---|---|---|---|
| N53 | **Study pack (`.sstudy`)** *(shipped 2026-12: export/import with preview, uid merge, conflict choices, file association and drop; shared-folder mode and signatures still open — `docs/study-pack.md`)* | One file with notes, verse lists, highlights, sermons and slide settings. Work quotes are stored as references, so the recipient's Studio resolves them through `guard` and no protected text travels. Import shows a preview and merges. A **shared-folder mode** (Syncthing/Nextcloud/Dropbox) keeps one pack per author and shows conflicts side by side | Sharing studies without an account, server or vendor; Logos sharing needs Faithlife accounts | `user.db` | M | Version the format; signatures optional | 0.5 |
| N54 | **Markdown vault mirror** *(0.4.0: one-way mirror shipped — Settings › General › Markdown folder: notes, optionally studies and sermons, written continuously as `.md` with YAML front matter, `[[File|label]]` wiki links and `socinusstudio://` references; renames and deletions mirrored, only files it wrote are touched (marker line first in the front matter; only regular files are opened); inline HTML written as text, no bidi formatting characters in names; file work outside the user.db lock; protected embeds as links only. Two-way still open)* | Notes mirrored two-way as plain Markdown files with `socinusstudio://` links into a folder the user owns (Obsidian, Git, backups) | Notes outlive the program; B35 is only a one-time export | `user.db` | M | Quotes stay references, not text | 1.1 |

### 6.9 Accessibility, offline, privacy, performance

| ID | Feature | User value | Beats competitors because | Data | Size | Risk / licence | Milestone |
|---|---|---|---|---|---|---|---|
| N55 | **Legibility kit** | Font options Atkinson Hyperlegible / OpenDyslexic (OFL), line spacing, maximum line length, reading ruler / line focus | Low-vision and dyslexic readers are served out of the box | none | S | Fonts OFL | 0.8 — **shipped 0.3.0**: Settings › Reading › Typeface and layout: Inter, Atkinson Hyperlegible Next (bundled, OFL) or system font; line height 1.3–2.2, line width 45–90 characters / default / full, paragraph and letter spacing (0–0.08 em), live preview, undoable; applies to Bible, work and compare views (`--reader-*` CSS variables). Not done: OpenDyslexic (decision Q5), reading ruler / line focus |
| N56 | **Colour-independent highlights** *(0.3.0: user names for the five colours are shown as tooltip and `aria-label` of the colour buttons)* | Patterns and underline styles in addition to colour; a colour-blind-safe palette; highlight names read by screen readers | Highlights stay usable for colour-blind users | none | S | Keep the app palette (PLAN §2) as default | 0.8 |
| N57 | **Accessible original languages** | Greek/Hebrew words get transliteration + gloss as accessible names; verse numbers announced; morphology spoken in plain language (B25) | Screen-reader users can do word study; competitors read Greek as garbage or skip it | exists: `translit`, glosses, morphology text | S | — | 0.8 |
| N58 | **Portable, managed and offline deployment** | Run from a USB stick (Windows/Linux) with user data alongside; content update as an offline file (for regions with poor or censored internet); an organisation config file presets layouts, editions and projector settings for church/class PCs; a low-spec mode for old laptops and ARM projector boxes | Works where internet and admin rights are scarce | none | S–M | Offline update file is signed like the updater | 0.9 |
| N59 | **Privacy vault** | `user.db` encrypted with a passphrase (SQLCipher user key, Argon2id), auto-lock after idle, history-free session, one-click wipe of history and logs | Protects notes on shared computers and in hostile environments; competitors sync notes to their cloud | none | M | A lost passphrase means lost notes; explain clearly, offer a backup | 1.1 |
| N60 | **Diagnostics & self-benchmark** | Local page that measures the D5 budgets on this machine, shows content integrity and exports a report the user may send | Support without telemetry; honest performance claims | none | S | No automatic sending (B34) | 0.7 |

**Count:** 60 items. Proposed for 0.x milestones (20): N12, N15, N20, N22, N26, N32, N33, N35, N40, N42, N43, N44, N45, N48, N53, N55, N56, N57, N58, N60. The others are 1.1 or later.

### 6.10 New data dependencies from round 2

| Feature(s) | Needs | Status / owner |
|---|---|---|
| N01, N02, N05, N06, N37 | Dossiers in a Studio pack (port from `socinus-bible/apps/mobile/src/dossiers`) | done 2026-12-07: `studio-pack --dossiers <socinus-bible checkout>` → `dossiers.szdb` (ADR 0002) |
| N03, N18 | Morphology decomposition in `studio.szdb` | planned (PLAN §9) |
| N04 | Christological locus list (~40 rows, key Strong number per locus) | missing; Marcin |
| N07 | Website topic pages as structured content | exists on the websites; import + review |
| N08 | Bibliography rows (Sand 1684, BFP list) | public-domain source; transcription needed |
| N09 | Catechism editions table; later the historical question numbering | missing; sources needed |
| N10 | Print place per work | missing; one column in `work` |
| N11 | STEPBible witness codes | exists (`src_word.text_witness`); attribution shipped. Optional: import TAGNT “meaning variants” column so the TR word at `N(K)` places exists |
| N17, N29 | Vulgate numbering table; Latin abbreviation table | exist for N29 (`src-tauri/data/`); N17 can reuse the Vulgate table |
| N34 | Block diff between content releases | pipeline step |
| N38 | Section ↔ facsimile page mapping | missing; large |
| N41 | Archaic-word glossaries DE/EN/PL | EN public-domain source; DE/PL to compile |
| N51, N52 | Chapter↔section tables; aligned public-domain audio | missing |

### 6.11 Top 12 next

Ordered by value ÷ effort, with existing data first and the protection model unchanged.

| # | ID | Why now |
|---|---|---|
| 1 | N45 URL scheme & deep links (S, 0.5) | Small; prerequisite for packs, the research log, the Markdown mirror and phone handoff |
| 2 | N53 Study pack (M, 0.5) | Collaboration without cloud while work quotes stay references, so protection holds |
| 3 | N32 Footnote-ready copy (S, 0.4) | Builds on citation styles already planned for 0.4; daily value for writers and Marcin |
| 4 | N29 Reference auditor (M, 1.1) | Directly serves Marcin's translation/proofreading workflow; parser and `verse_map` exist |
| 5 | N11 Witness view (M, 1.1) | Data already shipped (`text_witness`); unique tie-in to 1 Tim 3:16 / 1 John 5:7 |
| 6 | N03 Construction finder (M, 1.1) | Sharp/Colwell transparently, a signature Socinian research tool from existing morphology |
| 7 | N01 Objection trainer (M, 1.1) | Reuses the 63 dossiers coming with D6; strong apologetics differentiator |
| 8 | N02 Rebuttal builder (M, 1.1) | Same data as N01; turns an opponent's verse list into a cited answer |
| 9 | N44 Quick-lookup popup + tray (M, 0.7) | The most visible desktop-native feature; lookup from every app |
| 10 | N12 Reader's edition (S–M, 0.4) | Existing frequency + glosses; a new PDF template in the output milestone |
| 11 | N35 Errata report (S, 0.5) | Readers help proofread Marcin's translations; almost no code |
| 12 | N23 Local presenter server (M, 1.1) | Phone remote + OBS overlay for Marcin's livestreams and for preachers |

---

## 7. Open questions

Resolved by the lead decisions in §0.1: version scope of parity (D1), generative AI (D2), excerpt budget (D3), naming of verse lists (D4), performance budgets (D5).

- [x] Version semantics in PLAN.md: §1 said the product version "starts at 1.0.0" and §5 uses priorities 1.0.0 / 1.1 / 1.2+, while the repo is at 0.1.0 with 0.x previews. Resolved in PLAN §1a (2026-12-07): versions are SemVer release numbers (0.MINOR.0 per preview, first public preview 0.1.0); the milestones 0.2–0.9 of §4 are scopes with exit criteria, not version numbers, so one preview may cover several of them and its release notes name the exit criteria met; 1.0.0 follows when all exit criteria up to 0.9 are green. PLAN priority "1.0.0" = one of the milestones 0.2–0.9, "1.1/1.2+" = post-1.0; where §4 places an item differently, §4 wins. D4 applied to PLAN §5.7 and §6.
- [x] D6: light dispute support in 0.3 (links to the 63 dispute dossiers in the context rail for every disputed verse); full B09/B15 in 1.1. Shipped early (2026-12-07): full dossier pages (both readings with typed arguments, key terms, work passages through the guard), reader badges, `socinusstudio://dossier/<id>` links — see `docs/adr/0002-dispute-dossiers.md`; dispute maps per doctrine (B09 proper) and B15 still 1.1.
- [ ] Hand-made data tables (era, genre, book dates, Psalm authors): who authors them, from which public-domain source, in which languages?
- [x] Persons & history: are persons/places linked to verses? No — the mobile data (`apps/mobile/src/history`, 9 authors, 31 events, 14 places) links persons to works and places, not to verses, and has no biblical persons. L54 stays open until such data exists; the 0.6 person pages, timeline and map ship without it.
- [x] Topic paths: is there a "miracles" path or verse list? No — the six paths are Trinity, pre-existence, atonement, original sin, predestination and church; L79 has no equivalent yet.
- [ ] Round 2 (§6): may a local port be opened (N23 presenter server) or contacted (N33 Zotero connector)? Both need an exception to the network allow-list (PLAN §4.3 layer 4).
- [ ] Round 2 (§6): are publisher links (N43: print, audiobook, website) compatible with principle 2 / B08 if they appear only in a work's info pane?
- [ ] Round 2 (§6): who authors the small hand-made tables (Christological loci N04, Latin abbreviations and Vulgate numbering N17/N29, catechism editions N09, archaic words N41), and from which public-domain sources?
- [ ] Round 2 (§6): licence of facsimile scans per provider (N38) and of offline voices (N50) before any download is offered.
