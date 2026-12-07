# Socinus Studio — Feature analysis against Logos and release roadmap

**Status:** draft 2, 2026-12-07 (video A tail added; lead decisions applied, see §0.1) · **Applies to:** 0.x previews → 1.0.0 · **Companion to:** [`PLAN.md`](PLAN.md) (German; § references below point there)

This document turns two Logos training videos into a concrete feature list for Socinus Studio. It records what Logos shows, what users struggle with, how each item maps to our plan and our data, where we can do better than Logos, and which preview release delivers what.

## 0. Sources and conventions

| Key | Video | Transcript | How positions are given |
|---|---|---|---|
| **A** | "How to Get the Most Out of Logos Bible Software" — Tim Wildsmith with Scott Lindsey (Logos), 67 min | Whisper, 590 lines (main file, ends mid-sentence in the Psalms Explorer demo) + `tail.txt`, 245 short lines from ~56:40 to the end (overlaps slightly) | Main file: line numbers (`A L120`); beginning = L1–200, middle = L200–400, end = L400–590. Tail: `A-tail L31 (~58 min)`, minutes estimated from line position |
| **B** | "How to Logos — Getting Started with the Logos Desktop App" — official Logos live training (Sean), 49 min | Auto-captions, one line | Approximate minute (`B ~13 min`), estimated from text position. Demo ≈ 0–30 min, Q&A ≈ 31–49 min |

### 0.1 Lead decisions (2026-12-07)

| # | Decision | Effect in this document |
|---|---|---|
| D1 | Mobile parity stays in 0.6, trimmed to what desktop users need most: notes/highlights import from a Socinus Bible backup, reading plans, topic paths, persons | Devotionals, audiobooks, read aloud, memorisation, module import → post-1.0 (§4) |
| D2 | No generative AI in 1.0 — extractive cited answers only; an optional local model is a post-1.0 idea | L15, L16, B21, principle 6 |
| D3 | Excerpt budget per answer: **max 3 excerpts × 300 characters**, more only on click | B21, L14, 0.3 exit criteria; each further excerpt passes `guard` and counts against the read brake |
| D4 | PLAN §5.7 "Sammlungen" are renamed **"Verse lists"** (DE "Verslisten", PL "Listy wersetów") | L27, 0.5; PLAN.md must be updated accordingly |
| D5 | Performance budgets: cold start ≤ 1.5 s to a readable chapter, chapter switch ≤ 50 ms, word study ≤ 300 ms (Apple M1, median of 5) | B03, exit criteria 0.2/0.3, enforced as tests from 0.7 |

Status values in §1:
- `in plan (§x)` — already in PLAN.md (`on develop` = already implemented on the `develop` branch as of 0.1.0).
- `new — add` — not in PLAN.md; should be added.
- `n/a — reason` — cannot be built as Logos does it (usually: needs a licensed third-party library, generative AI, or data we do not have); the "Our equivalent" column proposes what to build from **our** data instead.

Our data, for reference: Bible texts LUT1912, KJV, BSB, ELB1905, PLBG, RNT1630 (protected), LXX Greek + Brenton; original-language words with Strong numbers, morphology, glosses, word alignment; Strong lexicon EN/DE(/PL); TSK cross references; ~217 Socinian works (sections, blocks, footnotes, glossaries, Bible-reference index `work_ref`); semantic search vectors; topic paths; persons & history; reading plans; devotionals; audiobooks. **No** third-party commentaries, dictionaries, journals, media or maps.

---

## 1. Logos feature inventory and mapping

### 1.1 Getting started, home, help

| # | Logos feature | What it does | Source | Pain points mentioned | Socinus Studio status | Our equivalent / note |
|---|---|---|---|---|---|---|
| L01 | Desktop, web and mobile apps | Same account on all platforms; desktop "is where all the tools are" | A L103–108 (beg.), A-tail L163–169 (~64 min: Synopsis and Summarize on the phone; "Search Bible" switchable to books); B ~3 min (beg.) | B: "significant differences between the desktop app, the web app, and especially the mobile app" | in plan (§1: desktop only; mobile = Socinus Bible) | Use the same concept names as Socinus Bible so switching apps needs no relearning |
| L02 | Unlimited installs, sync of library and user data | One account everywhere, everything syncs | B ~3 min (beg.) | — | content: n/a (everything is bundled); user data: in plan (§5.7 backup, §5.13 file-based sync) | Import of a Socinus Bible backup (§5.7, 1.1) |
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
| L17 | Copy with automatic citation | Pasted text carries a citation | A L185–187, L405–407 | — | in plan (§5.11 citation styles) | Every copy carries a citation; protected text goes through `guard` |
| L18 | Voice input | Talk-to-text questions on mobile | A L200, L213, L243 | — | n/a — OS dictation works in any field | — |
| L19 | Smart Bible search (concepts) | Finds "Trinity", "God's divine council", "spiritual warfare" where the word is absent | A L256–285 (mid); B ~22–24 min | A L258–262: a concordance cannot find "Trinity" | in plan (§5.5 semantic search, 1.1) — **move to 0.3** | Semantic search over verses (`semantic.szdb`) |
| L20 | Range qualifiers in natural language | "Trinity OT", then "NT" | A L264–266, L283–285 (mid) | — | new — add | Deterministic parsing of OT/NT/AT/NT/ST, book names and ranges in the box |
| L21 | Typo tolerance | "love your neighbor" found despite a misspelling | B ~23 min | — | new — add | Fuzzy matching for words and book names (DE/EN/PL) |
| L22 | Event search | "Jesus walks on water" → Mt 14, Mk 6, Jn 6 | B ~24 min | — | in plan via semantic search (§5.5) | Also match section headings |
| L23 | Complex questions | Kings who did not remove the high places; Paul's writings as scripture; "Jesus is God" proof texts | A L286–299 (mid) | — | in plan partly (§5.5 semantic search; no reasoning) | Do not promise reasoning. "Jesus is God"-type queries show the proof texts **and** the Socinian reading (B09) |
| L24 | "Verses like" a base verse | Rom 12:2 → related verses ("concordance on steroids") | A L300–306 (mid) | — | new — add | Nearest-neighbour verses from semantic vectors + shared Strong lemmas |
| L25 | Life-situation search | Grief, addiction, anxiety, "my boss is driving me crazy" | A L306–327 (mid); B ~24 min | — | in plan partly (§5.5 semantic, §5.12 topic paths) | Curated topic paths first, semantic hits after |
| L26 | Precise search | Exact terms and special syntax | B ~22 min | B: "you got to use special syntax. It was the only way we could do it before smart search" | in plan (§5.5; on develop: query builder) | Query builder makes syntax optional |
| L27 | Collections | Rule-based, dynamic sets of books to narrow searches | B ~21 min, ~36 min (Q&A) | B: "It's extensive … that's a whole other webinar and then some" | n/a — fixed library | Search facets (author, language, work, century) + saved searches (§5.5). Naming clash resolved by D4: our PLAN §5.7 "Sammlungen" are now "Verse lists" |

### 1.3 Reading and the workspace

| # | Logos feature | What it does | Source | Pain points mentioned | Socinus Studio status | Our equivalent / note |
|---|---|---|---|---|---|---|
| L28 | Bible button / preferred Bible | Opens the preferred translation | B ~4 min; A L343–345 | — | in plan (§5.2) | — |
| L29 | Change-book button | Switch to any version at the same passage | B ~5–6 min | — | in plan (§5.2) | — |
| L30 | Prioritising resources | Order of versions/study Bibles; default choice in tools | B ~6 min, ~18 min; A L402–404 | B: "you can learn to prioritize … later" — an extra setup step | new — add (minimal) | One drag-to-order list of editions in Settings; default from UI language (DE → LUT1912, PL → PLBG, EN → BSB) |
| L31 | Reference box with abbreviations | `jn 1 1`, `pr 3 5`, `ph 1 1` | B ~7–9 min | B: "with Philippians you need a little bit more" | in plan (§5.1 palette; parser in `core`) | DE/EN/PL abbreviations; `1:1`, `1,1`, `1 1`; ambiguous input lists choices |
| L32 | Drag to open/arrange panels, resize | Panels docked where dropped | A L346–348; B ~8 min | B: "If you click this, nothing will happen. But if you drag it, another Bible will open" | in plan (§5.1; on develop) | Click opens; modifier-click opens beside; drag is optional |
| L33 | Link sets A/B/C | Linked panels follow the same passage and scroll | B ~9–10 min | Six manual steps to link two Bibles | in plan (§5.1; on develop) | New passage panels join the active group automatically |
| L34 | Hover info on a word | Popup with word info (bottom-right corner) | B ~12 min | — | in plan (§5.2 Strong on hover) | Tooltip at the word itself |
| L35 | Reformat: one verse per line | Paragraph vs. verse-per-line layout | B ~37 min (Q&A) | Hidden under Formatting › Reformat | new — add | Toggle in reader header and palette |
| L36 | Auto and favourite bookmarks | Marks beside the text for favourites and often-visited places; click to jump | B ~39–41 min (Q&A) | Trainer could not remember what the marks are | new — add | Favourites + last-read marks in the scrollbar, with tooltip legend |
| L37 | Zoom / large print | Make everything bigger | A L549–552 (end) | — | new — add | ⌘+/−, per-panel font size, up to 200 % |
| L38 | Dark mode | Dark theme | A L572–575 (end) | — | in plan (§2: light/dark/black) | — |
| L39 | Layouts | "Now" snapshot, snapshot history, save as named layout, quick-start layouts | B ~29–30 min | User must remember to save | in plan (§5.1) | Session restores itself; snapshot history; named layouts optional |
| L40 | Close all | Clears the workspace | B ~30 min | — | new — add | ⌘⇧W |
| L41 | Back button | Return after following links ("rabbit trails") | A L425–435 (end) | A: "I click around a lot but I got to get home" | in plan (§5.1 history per panel) | Back/forward also on mouse buttons and ⌘[ / ⌘] |
| L42 | Pen input (Surface) | Question about handwriting in the reference box | B ~41 min | Unanswered | n/a | — |

### 1.4 Word study

| # | Logos feature | What it does | Source | Pain points mentioned | Socinus Studio status | Our equivalent / note |
|---|---|---|---|---|---|---|
| L43 | Right-click → lemma (ring icon) → Bible Word Study | Opens the word study for the original word | B ~12–14 min | B: "a little bit more complicated … I'm going to forewarn you"; context menu "a little bit complicated" | in plan (§5.3) | **Single click** on a word opens the study in the linked panel; right-click optional |
| L44 | Bible Word Study | Lemma section (all lexicons, glosses, links to entries) + translation section (91× in NT; ESV renderings; click for verses) + more sections | B ~13–15 min | B: "it's a vast tool … go back and explore it later" | in plan (§5.3) | Lexicon DE/EN/PL, renderings per edition, distribution, KWIC, "at Sozzini". Fewer lexicons → simpler page |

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
| L54 | People, places, things in a passage | Entities found in the passage | A L410–413 | — | n/a unless persons/places are verse-tagged (validate, §3 and §6) | "People in this passage" if the data has verse links |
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
| L67 | Prayer-life tool | Tool to map out a prayer life (found through help search) | A L120–123 (beg.) | — | new — consider (low priority) | Prayer list as a note type |
| L68 | Tools menu | Long list of tools | A L532–534 | A: "there's a lot of tools"; B Q&A: "what tools would be best … there's a lot of tools" | n/a — replaced | Every tool reachable from the one box; tasks (L05) instead of a tool list |

### 1.7 Notes and highlights

| # | Logos feature | What it does | Source | Pain points mentioned | Socinus Studio status | Our equivalent / note |
|---|---|---|---|---|---|---|
| L69 | Show/hide notes and highlights; notebooks | Toggle per resource; choose which notebooks show | B ~38 min (Q&A) | — | in plan partly (§5.7) | Visibility toggle; notebooks = our folders ("Mappen") |
| L70 | Notes tool | Filter by type (e.g. highlights); delete; highlights are stored as notes | B ~43–46 min (Q&A) | A user could not delete highlights; the trainer struggled for minutes to find one live | in plan (§5.7) | Click a highlight → remove; Undo; Notes panel also lists highlights |
| L71 | Custom highlight styles | User-defined styles | B ~44 min | — | n/a — out of scope (5 colours + underline, §5.7) | — |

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
| Visual Copy / Copy Bible Verses | share cards (§5.11, on develop) + copy with citation (L17) |
| Visual Filters (highlight words/morph in text) | new — add: "highlight this lemma everywhere in the reader" (B20) |
| Text Comparison | in plan (§5.2 verse-by-verse compare) |
| Information panel | in plan as hover tooltip (L34) |
| Bible Browser (filter verses by facets) | partly: search facets (§5.5) |
| Morph search | in plan (§5.5 lemma + morphology) |
| Reverse interlinear | in plan (§5.2) |
| Clippings | verse lists + note documents (§5.7) |
| Reading plans, Bible memory | in plan (§5.12) |
| Atlas, Timeline tool | n/a for atlas; timeline = persons & history (§5.12) |
| Sentence diagramming / Canvas | in plan as idea (§5.13 text-structure editor), post-1.0 |
| Clause / syntax search | n/a — no syntax database |
| Proclaim (church presentation) | in plan: live mode (§5.9) |
| Read aloud | in plan (§5.2, 1.1) |
| Community notes, personal books | out of scope |

---

## 2. Beyond Logos — where Socinus Studio can be better

Size: **S** ≤ 3 days, **M** ≤ 2 weeks, **L** > 2 weeks (one developer with agents).

### 2.1 Simpler than Logos

| # | Feature | Value (one line) | Size |
|---|---|---|---|
| B01 | **One box for everything** | Reference, Strong number, word in any language, question, command, work, person, help topic — one field (⌘K), no search tool configuration | M (palette exists) |
| B02 | **Zero-config first run** | Everything installed; no library, no prioritising, no account; opens at John 1 or the last place | S |
| B03 | **Instant start, instant navigation** | Budgets (D5): cold start ≤ 1.5 s to a readable chapter, chapter switch ≤ 50 ms, word study ≤ 300 ms | M |
| B04 | **Single-click word study** | Click a word → study in the linked panel; no context menu, no ring icon | S |
| B05 | **Session restores itself** | Close the app, reopen — same panels, same passages; named layouts optional | S |
| B06 | **Keyboard-first** | j/k verse, [ ] chapter, g = go to, every action in the palette, cheat sheet ⌘/ | S |
| B07 | **Direct manipulation + Undo** | Remove a highlight by clicking it; every delete undoable; no "find it in the Notes tool" | S |
| B08 | **Nothing locked, nothing to buy** | Every result opens; no upsell, no prices in search | — (principle) |

### 2.2 Unique to our content

| # | Feature | Value (one line) | Size |
|---|---|---|---|
| B09 | **Doctrinal dispute maps** | Per dispute (Trinity, satisfaction, pre-existence, original sin, predestination …): key verses, the Socinian reading vs. the received reading, which works argue it, links to the 63 dispute dossiers | L |
| B10 | **"What did the Socinians say about this verse?"** | Context rail + passage page list every work passage citing the verse, grouped by work, with excerpt (DE/EN first) | M |
| B11 | **Works ↔ Bible intertext** | Which Bible books each work cites most; which works cite a book; click → passages (from `work_ref`) | M |
| B12 | **Verse heat marks** | Margin marks in the reader for verses discussed in Socinian works (density = number of citing works) | S |
| B13 | **Racovian NT 1630 comparison** | RNT 1630 vs. Luther/KJV/PLBG word-level differences (purple), RNT notes inline | M |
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
| B34 | **Offline and private** | No account, no telemetry, no network except an allow-list (updates, livestream, shop) | S |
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
| L19, L24, B22 | Verse vectors in `semantic.szdb` | Check which corpora are embedded (Bible editions? works?) |
| L56, L73, L74, L76 | Hand-made tables: era per book, genre per book, book dates, Psalm authors | ~500 rows total; source and licence to be decided |
| L75 | OT quotation list | TSK is cross references, not quotations → label honestly or source a quotation list |
| B38 | Audio ↔ text alignment | Not available; post-1.0 unless the audiobook pipeline emits timestamps |
| L61 | RNT 1630 book prefaces | Check `library.szdb` for prefaces per book |

---

## 4. Release roadmap 0.2 → 1.0

Not scheduled because n/a without equivalent: L08, L10, L18, L42, L59, L71, L77, L78 (and L58 → covered by B26).

Rule: every milestone ships as a signed macOS build at minimum and is usable on its own. Protected text leaves Rust only through `guard` from the first milestone that exports anything. IDs refer to §1 (L) and §2 (B).

Already on `develop` (0.1.0 line): workspace with panels, link groups, command palette, reader and lexicon (first version), plain-language morphology (B25), search with query builder, book chart and work facets (L11, L26), share cards (B33), guard (export rule, read/quantity brake).

### 0.2 — Core study: "reads better than Logos"
- Reader complete: all editions incl. RNT 1630 and LXX, parallel view, verse-by-verse compare, interlinear/reverse interlinear, TSK cross refs (§5.2) · L28, L29, L34, L57
- RNT 1630 comparison highlighting (B13)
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
- Typst PDF templates: study sheet, word study, handout, comparison table, interlinear sheet (§5.8, B31)
- Auto slides (L60, B30), presentation mode with presenter view, live mode (B29), PDF/PNG export
- Share cards in all formats incl. quote cards from works through guard (B33, §5.11); citation styles (L17)
- **Exit criteria:** all five PDF templates render John 3:16–21 in DE and EN with embedded fonts; slides run on a second screen with presenter view; an export of > N protected characters is refused by `guard` (test).

### 0.5 — Notes, studies, sermons, workflows
- Highlights (5 colours + underline), click-to-remove + Undo (B07, L70), show/hide + notebooks/folders (L69)
- Note documents (rich text, embedded verses, work quotes stored as references), **verse lists** (formerly "Sammlungen", D4), auto-titles (L65)
- Home "Today" card: verse of the day + daily Socinian excerpt (L03, B19)
- Bible study builder (L63) with catechism and template questions, leader/participant print (L66)
- Sermon editor → slides + handout (L64, B32)
- Start tasks + guided workflows (L05, Logos "Workflows" equivalent); prayer list (L67, optional)
- Backup/restore (optional password), Markdown/PDF export (B35)
- **Exit criteria:** a Bible study on James 1:19–27 can be created, printed in two versions and reopened from the documents list in ≤ 5 minutes by a first-time tester without help; deleting a highlight takes one click and is undoable.

### 0.6 — Parity with Socinus Bible (trimmed, D1)
- Import of a Socinus Bible backup: notes and highlights (L02 user data)
- Reading plans with progress, incl. works pairing (B18)
- Topic paths (L25 curated part; L79 if a miracles path exists)
- Persons & history: person pages with timeline, map, portraits (L53, L54 if data, L74), persons/places as search result type (L13)
- **Exit criteria:** a Socinus Bible backup fixture imports all notes and highlights 1:1 (count and verse anchors match); a reading plan can be started, advanced and resumed after restart; every topic path and every person from the mobile data opens in Studio.

### 0.7 — Performance and reliability
- Enforce B03 budgets in tests; large result virtualisation everywhere; crash-safe `user.db` (WAL, backup on upgrade)
- Signed updater; content delivered as separate encrypted downloads per release (PLAN §9)
- **Exit criteria:** budget suite green on the slowest supported machine; killing the process during a note edit loses ≤ 1 s of typing.

### 0.8 — Accessibility and internationalisation
- Screen-reader support, focus order, contrast checks, 200 % text (B36)
- UI DE/EN/PL complete; works-per-verse for the other languages once `work_ref` exists; bilingual works (B16, pipeline)
- **Exit criteria:** VoiceOver reads a chapter verse by verse with verse numbers; no untranslated UI key in DE/EN/PL (automated check).

### 0.9 — Installers and hardening
- Notarised macOS (Universal), Windows (x64/ARM64), Linux (AppImage/deb); independent security review of keys, guard and packaging; `check-package` green on all bundles
- Offline help (L04, L07, B37), privacy statement (B34)
- **Exit criteria:** installers start on a fresh account on each OS; package check finds no plaintext sample and no key material.

### 1.0 — Stable
- Feature freeze from 0.9; only fixes. Release notes, screenshots, website.
- **Exit criteria:** zero open P1 bugs; all milestone exit criteria re-run green on the release build.

### Post-1.0 (not scheduled)
Generative features under D2: optional local model, section summaries (L16). From the trimmed parity (D1): devotionals, audiobooks (M4B, chapters) and audiobook sync (B38), read aloud, memorisation, MyBible/Zefania import. Full doctrinal dispute maps (B09) and the proof-text inspector (B15) follow in 1.1; a light version ships in 0.3 (decision D6). Also: OS pronunciation (B28), guided courses from topic paths (L09 equivalent), file-based sync between computers (L02), Psalms by author (L76), LXX ↔ Hebrew correspondences, text-structure editor, citation network between works, multi-window, PPTX/DOCX export.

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

## 6. Open questions

Resolved by the lead decisions in §0.1: version scope of parity (D1), generative AI (D2), excerpt budget (D3), naming of verse lists (D4), performance budgets (D5).

- [ ] Version semantics in PLAN.md: §1 says the product version "starts at 1.0.0" and §5 uses priorities 1.0.0 / 1.1 / 1.2+, while the repo is at 0.1.0 with 0.x previews. PLAN.md should be updated to the milestones in §4 (and to D4).
- [x] D6: light dispute support in 0.3 (links to the 63 dispute dossiers in the context rail for every disputed verse); full B09/B15 in 1.1.
- [ ] Hand-made data tables (era, genre, book dates, Psalm authors): who authors them, from which public-domain source, in which languages?
- [ ] Persons & history: are persons/places linked to verses? Decides L54 and part of the 0.6 exit criteria.
- [ ] Topic paths: is there a "miracles" path or verse list? Decides the L79 equivalent.
