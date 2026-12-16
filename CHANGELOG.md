# Changelog

All notable changes to Socinus Studio are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project adheres to [Semantic Versioning](https://semver.org/). Versions below 1.0.0 are previews.

## [Unreleased]

### Added

- **Sermon → run sheet → teleprompter:** the sermon editor has a "Run sheet" pane. One click turns the outline into the cues of the service — the sermon text, every section and main point, passage lines and illustrations — each with a planned duration from the speaking-time estimate; add songs, prayers, readings and announcements yourself, reorder, retitle and type durations, set the start time to see the clock time of every cue, and rebuild after outline changes without losing your own cues. "Slides from run sheet" makes verse slides for the readings and numbered slides for the main points. The new Teleprompter panel shows the sermon big and scrolling, with adjustable speed, text size, a mirror mode and the current cue highlighted; Space, the arrow keys and Page Up/Down (presenter remotes and foot pedals) control it, a clock per cue turns gently warm near its planned time, and "On second screen" puts it full screen on another screen. While you present the run sheet's slides the teleprompter follows them, and the preaching log records when each cue began (also in the Live Studio while on air).
- **Bible quiz for study groups and livestreams:** Tools › Bible Quiz builds quizzes with multiple-choice, true/false, "which reference?", "fill in the missing word", "who said it?" and "which book?" questions. Type a passage (or pick a verse list) and Studio drafts questions from a free Bible edition — the key word of a verse as the gap, other words, verses and neighbouring books as wrong answers — which you then check and edit. Present the quiz full screen on a second screen with a countdown, reveal the answer and the verse, and keep score for your teams (you enter the points; no participant devices or accounts, fully offline), all from the keyboard; "Show on stream" puts the current question or answer on the Live Studio's lower third. Print a quiz sheet and an answer key. Quizzes stay on this device and are included in backups.
- **Continuous scroll, reading ruler and typography in focus mode:** the Bible reader can show chapters one after another — scroll past the end of a chapter and the next one follows with its own heading, across book boundaries. The chapter you are reading becomes the passage of the link group and your last-read place; at most the previous, current and next chapter are kept on screen, and protected editions load the next chapter only when you reach it, exactly as reading chapter by chapter would. Neighbouring chapters show notes, cross references, word details and your highlights; selection, grammar and visual filters and the context heat marks apply to the current chapter, and the parallel and interlinear modes stay one chapter at a time. The new reading ruler (⌥⌘U / Ctrl+Alt+U) lays a band over the Bible or work reader that follows the pointer or moves line by line with ↑/↓ and dims the rest, with adjustable height and strength; it does not animate when the system asks for reduced motion. "Reading" in the focus bar opens these aids together with presets for line width, text size and line height that apply in focus mode only. All choices are remembered.
- **Your own topic paths:** next to the six curated topic paths, the Topic Paths panel now has "My topic paths". A path is an ordered list of stations — a Bible passage, a passage in a work, a dispute dossier, a look-up page, one of your notes or a verse list — each with your own commentary and an optional question for reflection. Start from scratch, duplicate a curated path to edit it, or use "Add to Topic Path…" in the context menu of verses, chapters, work paragraphs and notes (or the command "Add Current Location to Topic Path…" for whatever the active panel shows). Stations can be reordered, edited and removed, and every change can be undone. Any path, curated or your own, can now be walked station by station: progress, Back and Next, and the reader and the other panels move along. Share a path as a `.szpath` file (only references and your own text, never text of a work), import one, or print it / save it as a PDF outline. Your paths are part of backups; they are not synced between computers yet.
- **Find on page and instant details everywhere:** ⌘F / Ctrl+F now opens the find bar in almost every panel with text, not only in the Bible and work readers — notes, Bible studies and sermons (their text fields included), dispute dossiers, entity pages, answers, the preaching log, cross references, verse lists, the library, passage guides, commentaries and books, bookmarks, highlights, history, reading plans and more. Long lists that only draw the rows on screen (concordance, history, bookmarks, highlights, verse lists, library) are searched in full; stepping to a match scrolls its row in. The bar works as in the reader: live "n of m", Enter / Shift+Enter with wrap-around, Esc, and case-, accent- and point-insensitive by default (Greek accents and breathings, Hebrew points, Polish letters). Details cards, which so far only Bible references had, now also show for Greek and Hebrew words (the interlinear, dossier key terms, entity and guide pages), authors, works, Bible books and related dispute dossiers, plus cross references, answer verses, verse lists, the work's reference index and passage wiki links in notes — all after the same short pause. Alt+Enter (Option+Enter) shows the card of the focused item at once and moves the focus into it; Esc closes it and returns the focus. Cards show lexicon summaries, catalogue data and the dossier question only, never text of the protected works.
- **Start a task with a checklist:** the start page asks "What would you like to do?" and offers six starts — Prepare a sermon, Study a passage, Research a doctrine or dispute, Read a Socinian work, Prepare a Bible study group and Plan a livestream. Each asks only for a passage or a topic (or nothing), lays out the window with the panels it needs, already linked (for example reader, sermon editor, cross-references and word study; Undo brings the previous panels back), and shows a small checklist of next steps at the bottom left. Steps tick themselves when you do them — the passage is open, the cross-references or translation comparison looked at, a word chosen, an outline, study or note started, a dossier or work opened, Live Studio opened — and can be ticked or unticked by hand. The checklist is kept with the window's session, folds to one line and closes with ×; it never blocks anything and works offline.
- **Sermon editor depth:** the sermon editor estimates the speaking time per main point and in total — your own words at a speaking rate (default per UI language, adjustable per sermon) plus the Bible passages you read aloud, counted by their real length in the chosen edition — and gently says whether it fits a target length. Sections move up and down as a whole, sub-points collapse, the outline can be numbered I./1./a), I./A./1., 1./1.1 or not at all (also in the Markdown export and the handout), and a star marks the main points. A new illustration library keeps your own illustrations, stories and quotes with a source, tags and passages: search by text, tag or passage, insert one into the sermon, save an illustration line to the library, and see in which sermons it was used and, from the preaching log, when and where. The library stays on this device (it is not synced) and is included in backups. A passage pane lists every passage the sermon cites with its dossier badges, the earlier uses from the preaching log and a button to open it in the reader. Every change can be undone.
- **Vocabulary & Parsing Trainer** (Study › Vocabulary & Parsing Trainer): learn Greek and Hebrew words in decks made from how often they occur (e.g. every NT word used at least 50 times), from the chapter or book you are reading, from a verse list or from the words you looked up. Cards show the lemma with accents or vowel points, transliteration, meaning in your language and frequency, and come back by spaced repetition, with a daily goal, streak and progress chart. The parsing drill shows real forms from Bible verses: pick tense, voice, mood, case, number, person and gender (Hebrew: stem and conjugation), and see at once the correct parse with the verse in the original and in a free translation. Progress is kept on this device and in backups; it is not synced.
- **Verse lists with notes, headings and smart lists:** every entry of a verse list can carry a longer note next to its short remark, and section headings group the entries. Entries and headings are reordered by drag and drop, the arrow buttons or Alt+↑/↓ (Alt+Home/End) on a focused row. **Smart lists** collect verses by a rule — the verses you highlighted in chosen colours, the verses of notes with a tag, the verses an author's works cite, or the hits of a saved Bible, Strong or grammar search — and are refreshed whenever you open them (up to 500 verses); "Convert to a normal verse list" freezes the current result. A list's **Output** copies it as text in a chosen free edition (with or without verse text, headings and notes), sends it to a new sermon outline or Bible study, or adds it to a book for PDF; slides come from the Present menu as before. Every change can be undone. Notes, headings and smart lists stay on this computer (they are not synced to other devices or the app, but they are in backups); the entries themselves still sync.
- **Grammar search hits as a visual filter in the reader:** the reader's new "Grammar filters" button (reading and interlinear mode) highlights every word of the chapter that a grammar query matches — for example aorist participles, verbs in the subjunctive, a lemma in a given form, or one of your saved grammar searches. Up to four filters at once, each with its own colour and line style; where a translation is aligned to the original text, the matching translation words are highlighted too. A legend shows the hits per filter in the chapter, switches each filter on and off and steps to the previous or next verse with a hit. The filters are kept per reader panel with the workspace.
- **Citation fingerprint of an author:** the author page shows which Bible books, chapters and passages the author's works cite most — the split between the Old and New Testament, the most-cited chapters, the 50 most-cited passages with the number of references and works, and the references per decade of the works. Each work counts once, however many translations the library has. A passage opens in the reader; a count lists the works citing it (titles only). "Compare with…" picks a second author and lists the passages both cite and those only one of them cites, with the counts of each and how alike their book profiles are. Only counts, references and titles are shown, no text of the works.
- **Echoes in the library — who said this before, who said it after?** In the work reader, "Echoes in the library" (the new button in the margin of a paragraph, or the paragraph's context menu) lists paragraphs of other authors' works that say something similar; in a note, the toolbar button does the same for the selected text (up to 2,000 characters) or the paragraph at the cursor. The echoes are grouped by author, most similar first, or on a timeline split into before and after the year of the work you are reading. Each shows the work, year and section, a short excerpt, how similar it is and why — the Bible references and key words both passages share. A click opens the other work at that paragraph in a second work panel, so both texts stay side by side. Other works of the same author can be included; the same work in another language never is. Echoes keep the limits of cited answers: short excerpts of at most 300 characters, at most two per work, 20 per step and 30 per paragraph, all counted against the reading limit.
- **Ask this work, ask this author:** the answer panel can look in one work, one author, a set of works or a time range instead of the whole library. "Ask this work" sits in the work reader's toolbar and on the work page, "Ask this author" on the author page and next to each author in the library, and "Ask these works" in the library header when a filter narrows the catalogue. The answer shows its scope as a chip ("Only in …"); its × asks the whole library again. Scoped answers keep the usual limits (at most three excerpts of 300 characters per step, the same total and the same read throttle). AI assistants can pass the same optional `scope` to the MCP tool `cited_answer`.
- **Check a document against the dispute dossiers:** notes, Bible studies and sermons have a "Check against dossiers" button. It lists every cited passage that has a dispute dossier, with the dossier title, the key Greek or Hebrew words, how the Greek editions (Textus Receptus and Nestle-Aland) differ there and, for the key passages of the witness view, the readings and the editions that print them, under a summary such as "3 of 12 cited passages are disputed". Passage links and embedded passages in notes, sermon passage chips and the study passage now show a small dossier badge; a click opens the dossier. Badges and the check show titles only; dossier texts are still read only on the dossier page.
- Session log for streams and presentations, and a Preaching Log (Tools › Preaching Log): while the Live Studio is on air or slides are presented, Studio notes every verse and slide shown with its time. Afterwards a dialog offers YouTube chapter lines (first at 00:00, at least 10 seconds apart), a description with the full references, and "Save as Verse List" (one undo step). Each session becomes a preaching-log entry with date, title, place and passages; own sermons can be added by hand, the log can be searched by passage, and the sermon editor and the Live Studio say when a passage was already used before. Only references and titles are stored, never text.
- **Socinus forum:** Studio now points to the "Socinus Studio" section of the Socinus forum at forum.socinianism.com, in the UI language (English, German or Polish), for questions, feedback and discussion: Help › Forum…, a forum line in Settings › About, a small "Join the conversation" card on the start page (with "Don't show again") and a single, non-blocking mention a while after updating or after a few days of use. The forum opens in your browser only when you click; the app itself loads nothing from it and sends nothing there.

### Fixed

- After switching the UI language, error and status messages in many panels and dialogs, an untitled document's autosaved title and the "similar verses" and concept search in Search › Meaning now use the new language at once.
- The AI answer panel asks again when the default edition changes, so "more" no longer mixes two editions in one answer.

## [0.4.2] – 2026-12-16

A preview of live streaming and a round of speed and reliability work. The new Live Studio sends your camera and Bible verses straight to YouTube or any other RTMP(S) service, with no extra software. AI assistants connected through MCP can now work in the app when you allow it, the Racovian New Testament 1630 is free to quote and export, and tabs get a richer context menu. Under the hood, Studio starts and switches faster, keeps heavy work off the main thread, and a third review round closed gaps around quitting, updating, sync and backups. Installations of 0.3.x and 0.4.x update themselves (or use Check for Updates…).

### Added

- **Live Studio** (Tools › Live Studio; macOS 14 or newer and Windows; greyed out with an explanation on Linux and older systems): stream the camera and microphone to YouTube, TikTok (where TikTok shows you a server URL and key) or any RTMP/RTMPS server. Bible verses go on screen as a lower third in under a second — from the verse box or with "Show on stream" in the context menus of verses and search hits — and long verses are paged like slides. Camera and microphone selection with mirror and level meter, quality 720p30 or 1080p30, Go live/Stop and a health line. Stream keys are kept only in the system keychain and never appear in logs or files. The picture is composed and encoded inside Studio (H.264 + AAC) and sent by Studio itself, without ffmpeg. Closing the window while on air asks first; quitting ends the broadcast cleanly. A wrong or expired key stops the destination after three refusals with a clear message instead of retrying forever. Scenes, recording, several destinations at once and the 9:16 portrait output follow in later versions.
- **AI can work in the app** (Settings › AI, two new switches below "Allow AI access", both off by default): "Allow changes to my data" lets a connected assistant highlight verses and add or edit notes, note documents, bookmarks, verse lists, studies, sermons, slide decks, memory verses, prayer items and reading-plan progress; "Allow controlling the app" lets it open places in the app and export PDFs. Every change is one undo step labelled "AI (MCP)" and syncs like your own edits; PDF export follows the export rule.
- **Richer tab context menu:** close other tabs, tabs to the left or right, the whole group or all panels of the window; duplicate a panel; maximise or restore its group; open a new window or merge all windows. Closing several tabs is one undo step.

### Changed

- The Racovian New Testament 1630 (`RNT1630`) is no longer protected content (owner decision 2026-12-14, [ADR 0010](docs/adr/0010-rnt1630-free.md)). It can be read, quoted and exported like Luther 1912 or the KJV: copy, share cards and verse images, PDF, slides, note export, read aloud, compare, MCP tools; no read throttle, no export limits or counting. The works, footnotes, glossaries and dossiers stay protected. RNT1630 still ships inside the encrypted `library.szdb`.
- **Faster start and smoother work:** less code and CSS load before the first chapter (start script −108 KB, start stylesheet −90 KB: the slide builder, the present menu, the sync settings texts, the backup model and unused dock themes load on demand); content databases open lazily (opening the content store 25 → 11 ms) and the open data package gets a larger page cache; searches, user-data commands and other heavy work run off the main thread; hidden tabs and lists stay idle until shown; the native menu bar is patched in place instead of rebuilt; window and session state is written only when it changed.
- In the Bible reader every word with an alignment can be clicked, not only the reliably linked ones; candidates below 50 % are set apart with a dotted underline and the tooltip names the confidence.

### Fixed

- **Quitting and updating keep every edit:** a second quit request no longer cuts the final save short, and restarting for an update saves first and restarts afterwards. The backup on quit runs after the last edits are written.
- **Sync and backups:** the sync file is protected against bad writes, lost updates and crashes (compare-and-swap, read-back check, 30 days of versions with restore, backoff and a paused state after repeated failures); a failed local write fails the sync cycle instead of marking a change as synced; session and window files that cannot be read are kept aside instead of being replaced by an empty set; a damaged automatic-backup setting is kept and reported; start-up recovery, snapshots and sync versions are written durably; a restore that cannot keep aside your settings or a slide deck reports it as a warning and finishes.
- A list measuring loop could crash a window ("Maximum update depth exceeded").
- Slides, PDF and share output no longer loop, count twice or freeze; saving a deck keeps changes made meanwhile.
- A command that panics is rejected with an explanation instead of leaving the app waiting.
- Error messages from module imports and from the Live Studio (camera or microphone denied, encoder problems) are shown in your language.
- Many smaller fixes in the reader, word study, search, library, atlas, workspace and windows.

## [0.4.1] – 2026-12-11

A small update to 0.4.0. Studio offers the place another computer read last, takes your preferences along in the sync file and shows a QR code that connects a phone to the same file (the Socinus Bible app joins from its next version). Tabs can be dragged like browser tabs, and the context rail beside the reader can become a panel of its own. On macOS, dragging inside the app works again. This is the first release built, tested, signed and notarised entirely on GitHub, and Linux x86-64 gets an AppImage as well. Installations of 0.3.x and 0.4.0 update themselves (or use Check for Updates…).

### Added

- **Continue reading from another device:** Studio keeps the place you read last (the passage of link group A after two seconds, or the section of a work you open) in the sync file, and the start page offers the place another computer or the Socinus Bible app read last — "Continue reading at John 3:16 · from iPhone" — above "Continue". Nothing moves by itself: one click opens the place, the cross hides the offer until that device reads somewhere else. The place restored when Studio starts is not sent. Places are kept per device and travel with the next sync (sync format 1.1, `lastRead`).
- **Preferences travel with the sync file:** the Bible per language, words of Jesus in red, the highlight colour, the text size (as steps, so a phone and a computer keep their own scale), the reader options, the edition order, reading appearance, citation style and read-aloud settings (rate, not voices). After joining, the file's values win and the keys it lacks are filled from this computer; afterwards only what you change is sent. Window layout, panels and anything tied to one computer stay local.
- **Connect a phone with a QR code** (Settings › Sync › "Connect a phone"): Studio shows a QR code, drawn offline, with a three-step guide. Scan it with the Socinus Bible app to join the same sync file. The code carries only the sync file's ID, its file name and the cloud service it lives in, never a passphrase, key, folder path or entries. The app opens the guide for that service, you pick the file, and it checks the ID before it asks for a passphrase.
- **Drag tabs like in a browser**: drop a panel's tab on another group's tab bar and it joins there; the tabs slide apart where it will go. Drop it on a group's area and the group splits (left, right, above, below). Drag a tab within its bar to reorder it. Drop it outside the window and it opens in a new window at that spot. Drop it on another Studio window and it moves there. A group whose last tab leaves closes. Edit › Undo puts a moved tab or group back.
- **Context rail as a panel**: the rail beside the reader ("The Socinians on this verse") has a button to open it as a panel of its own, or you can drag the rail by its header onto the dock. The panel follows the reader's link group, and the rail beside the reader closes.

### Changed

- **Built on GitHub:** every installer of this release was built, checked, tested and (for macOS) signed and notarised on GitHub's servers, from the tagged source; the encrypted content and the signing keys never appear in the public repository or its logs. New download: an AppImage for Linux x86-64, which also updates itself.
- Verse lists, including those saved from the hit analysis, are synced as collections with passage entries, which the Socinus Bible app shows as collections (covered by a test now; the format did not change).

### Fixed

- **Drag and drop inside the app on macOS**: tabs, list rows (bookmarks, collections, prayer lists, slides, blocks of the book builder) and every other in-app drag did nothing. The file-drop handler took every drag and showed its "drop files here" overlay. Dropping files from Finder works as before.

## [0.4.0] – 2026-12-11

The third public preview, and the largest so far. Your computers sync through one file in a folder your cloud service already syncs, notes link to each other and can be mirrored as Markdown, word study gets full lexica, and the freely licensed data ship openly with their licences. Six new study views arrive (interpretation timeline, 29 key passages, Bible atlas, synopsis, topical concordance, OT quotations in the NT), and a set of original-language tools in the spirit of Accordance: grammar search with saved searches and search ranges, hit analysis, combined searches and KWIC, find on page, the paradigm explorer, Instant Details and corresponding words that light up across readers, a word list and a text differences report. Adding your own books from a file or by drag and drop works again (it could fail on 0.3.1), and references in them are found more reliably. Five rounds of review and testing went into this release; their fixes are listed below. macOS builds are now signed and notarised by Apple. Installations of 0.3.x update themselves (or use Check for Updates…).

### Added

- **Links between notes**: type `[[` in a note to link another note, a Bible study, a sermon, one of your own books or a Bible passage (`[[Joh 1,1]]`, `[[John 1:1]]`), with suggestions as you type. Each note, study and sermon shows what links to it ("Linked from"), and the panel beside the reader lists your notes, studies and sermons that name the verse ("In your notes"). Links are undone and redone like any other edit.
- **Markdown folder** (Settings › General, off by default): your notes, and if you like your studies and sermons, are kept as `.md` files in a folder you choose, ready for Obsidian or any editor — with front matter, wiki links and links back into the app. Renamed and deleted notes are renamed and deleted there too; changes in the folder do not come back. Quotes from the works appear there as references only.
- **Sync between your computers** (Settings › Sync, off until you set it up): one file, `Socinus Sync.sscloud`, in a folder your cloud service already syncs (Dropbox, OneDrive, iCloud Drive, Google Drive, Nextcloud, Syncthing — detected folders are one click). Highlights, notes and documents, bookmarks, tags, verse lists, reading plans, memory verses, prayer lists, saved searches, drill progress and your books are merged field by field; nothing is deleted when a computer joins, and the same text changed on two computers at once keeps both versions (the second marked as a conflict copy). Optional encryption with a passphrase. No account and no server; the protected texts of the works never go into the file, only references to them. The Socinus Bible phone app joins the same file in a later release. Custom reading plans, reading history, slide decks and preferences are kept in the file as they come from other devices but not yet taken over from Studio. Studio checks the file every 10 seconds (and at once when the window gets the focus). If another device deletes more than 100 entries at once, Studio keeps them and asks first (keep them everywhere, or delete them here too). An unencrypted sync file shows a warning: anyone who can write to its folder can add or delete entries, so it does not belong in a shared folder. A sync file that cannot be written is reported as such. On Linux the passphrase is kept in the system keyring (Secret Service) when one runs.
- **Full lexica in word study:** Abbott-Smith and Liddell–Scott–Jones (Greek) and Brown–Driver–Briggs (Hebrew; the abridged Open Scriptures BDB where BDB marks no entry) next to the short lexica, found by Strong number, with coverage notes, a search over headwords and text, Bible references and Strong numbers as links. Loaded only when the section is opened.
- **Open data package `open.sqlite`:** the freely licensed data — STEPBible words and morphology, the English Strong lexicon, TSK cross references and the full lexica — now ship unencrypted with their licences in a `license` table; you may reuse them under those licences. Settings → About lists every dataset with licence, attribution, changes and source; the cross-reference panel credits the TSK.
- **Interpretation timeline** (new panel; link in the context rail, on the passage page and at every key passage of the witness view): one verse in three bands. *Before Nicaea*: where the Ante-Nicene Fathers (Roberts/Donaldson/Coxe, 1885–96) cite it — author, work, chapter, a short quote of the English translation, the editors' footnote and a source per entry; each entry is labelled quotation, partial quotation or allusion (by comparing the wording with the KJV — check before quoting). Spurious and later writings are left out (e.g. the longer recension of Ignatius, so Ignatius has no entries). The index covers 95 christological key verses (John 1:1–18, Phil 2:5–11, Col 1:15–20, Heb 1, Prov 8:22–31, the 29 key passages and others) and ships in the open data package. *Socinian authors*: one short excerpt per author from the works of the library that cite the verse, oldest first (dated by the year of the work where the persons data has it, else by the author's life), with a link into the work. *Disputed passage*: the dossier, if there is one.
- **Witness view: 29 key passages** (new view "Key passages" beside "Differing verses"): the trinitarian proof texts (1 John 5:7–8, 1 Tim 3:16, Acts 20:28, John 1:18, Rom 9:5, Titus 2:13 …) with their readings, the editions that print each, the oldest witnesses and their century, printing history, early critics and notes — every statement with numbered sources. Points no checked source confirms are listed apart under an "unverified" badge (23 passages have such points); Beza 1598 and Elzevir 1633 are marked "not checked". The six curated variants keep their DE/EN/PL notes; source notes are in English, as in the sources. "Only curated places" now keeps the verses of the 29 key passages.
- **Bible atlas** (Study › Bible Atlas): an offline map drawn from Natural Earth outlines — no tiles, no network — with the 1,342 places of OpenBible.info (CC BY 4.0) and 21 Socinian places (Raków, Lusławice, Kolozsvár, Kreuzburg …) with short notes. It follows the reader: the places named in the verse or chapter are marked and the map moves to them; a place lists all its verses. Points that OpenBible took from OpenStreetMap are left out (the place keeps its verses).
- **Synopsis** (Study › Synopsis): the Gospels in A. T. Robertson's 185 sections (1922) and Samuel/Kings beside Chronicles in W. D. Crockett's 255 (1897), the parallels side by side in one edition, words found in no other column marked. A switch lists the sections with a Christologically significant difference (Mark 10:18, 13:32, 6:5, 10:40, 15:34 and their parallels) with a short note. A verse in the reader selects its section.
- **Topical concordance** (Study › Topical Concordance): Nave's Topical Bible (5,322 topics) with its sub-headings and cross-topics. Doctrinal topics (Trinity, Divinity of Christ, Atonement, Holy Spirit …) state that they give the editor's view of 1896 and link the app's dispute dossiers on their verses. Topic names stay in English as in the original.
- **OT quotations in the NT** (Study › OT Quotations in the NT): the 321 quotations of Swete's table (1900, with Toy 1884) in three columns — Hebrew (WLC), Septuagint, Greek NT (edition to choose) — or, with one switch, in your Bible and Brenton's LXX. Words the LXX and the NT do not share are marked, and a short line estimates whether the NT wording follows the Septuagint (shared word stems; an estimate, not a text-critical finding).
- The panel beside the reader and the verse context menu show what the four views have on a verse ("Atlas, synopsis, topics"). All four datasets are in the open data package with their licences; each view names its source.
- **Module catalogue** (Module Manager › Catalogue): free Bibles and commentaries from CrossWire and eBible.org — 230 in the list shipped with the app — searchable and filterable by language, type and licence, each with its licence and copyright notes. One click downloads a module and adds it through the normal import (indexed, undoable, marked "From the catalogue" with its source and licence). Only public-domain and freely licensed modules are offered. The list works offline; the app connects to crosswire.org or ebible.org only when you click "Update list" or "Download", never by itself (ADR 0007).
- **Export your highlights** (Highlights panel › Export list): as Markdown, CSV (for spreadsheets) or JSON, with references, colour names, style and dates. "Include passage text" adds the text of free editions in full; text of the works and the Racovian NT 1630 for up to 50 highlights per export and only as far as the export rule allows (the rest stays a reference with its source). The file is chosen in the save dialog.
- **Highlight shortcuts:** Alt+1–5 (macOS ⌃⌥1–5) highlight the selected verses in the five colours, Alt+6 (⌃⌥6) underlines them in the last colour, Alt+0 (⌃⌥0) removes the highlights touching them in one step Edit › Undo brings back — in the new Edit › Highlight menu, in the shortcuts overview and in the tooltips of the toolbar buttons. Text fields keep their keys.
- **Text differences report** (Compare panel › List differences): two editions of the chapter or the linked passage compared word by word — differing words marked in the text (first edition struck through, second underlined), verses only one edition has listed; switches to ignore case, punctuation and accents, and to compare by lemma (Strong number of the original word) where both editions are linked to the original text. Export as Markdown or CSV; Racovian NT text only as far as the export rule allows.
- **Word list** (Study › Word List, new panel): the Greek or Hebrew lemmas of the linked passage, chapter, book or a range you type, with count in the range and in the whole Testament, lexicon form, transliteration and gloss (DE/EN/PL); filters "at most n× in the NT/OT" and "at least n× here", five sort orders, export as Markdown or CSV, and "Create memory deck" — the verse of each word's first occurrence (up to 50) as a memory verse deck, in the original text when installed. A click on a lemma opens the word study. Counts follow the word study (NT: Textus Receptus).
- **Instant Details** (Study › Instant Details, new panel to dock anywhere): the word under the mouse in any reader — read mode, parallel columns, interlinear — or the word you click: lexicon form, transliteration, Strong number, the form in the text with its parsing in plain words, glosses (DE/EN/PL), how often the lemma occurs in its Testament, and a short excerpt of Abbott-Smith (Greek) or Brown–Driver–Briggs (Hebrew) with a button to the whole article in the word study. For Old Testament words the panel also shows the Septuagint at the same verse — the LXX is not lemmatised, so the data links it by verse, not word by word, and the panel says so. A pin keeps the shown word while you read it. Where a token stands for several words (KJV "the Word"), the rarer word comes first. Hovering is debounced (90 ms) and each word is looked up once (cache); the panel shows lexicon and morphology only, never passage text of the protected editions.
- **Corresponding words light up** (View › Highlight Corresponding Words, Settings › Reader; on by default): hovering a word marks the words with the same Strong number in the same verse in the other open readers and in the other columns of a parallel reader (e.g. KJV "life" → Luther and Racovian NT "Leben"). Parallel columns now carry their words' Strong numbers for this. Only editions with Strong numbers or reliable word links take part (mechanical candidates under 80 % never light up; Luther 1912 links only some of its words, e.g. none in John 1:1); the Greek article is left out when the hovered word also has a content word. The highlight is applied to the readers' own word elements without re-rendering them (measured in the app: under 1 ms per hover).
- **Grammar search** (new tab "Grammar" in the Search panel): find words by lemma (Strong number) and/or form — part of speech, case, number, gender, tense, voice, mood, person, and for Hebrew stem, verb form and state — from the STEPBible word data (TAGNT/TAHOT). Up to six words, each "followed by" the previous one (directly or within n words), "within n words" in either order or anywhere in the verse, optionally agreeing in case, number and gender (article + noun, adjective + noun). Greek searches the Nestle-Aland or Textus Receptus words or both. Built from dropdowns, no syntax needed; a short text form (`[G2316 dat]`, `[art] +0 agree [noun]`, `[case=nom|acc]`) is there for power users. Hits are listed with the matched words marked, counted per book in a bar chart (a click filters the book), open the reader on click and export as Markdown or PDF (at most 500 verses, with the STEPBible attribution). Examples in the empty tab. Typical NT queries take 5–25 ms after the word index is loaded once per testament.
- **Find on page** (⌘F / Ctrl+F in the Bible reader and in works): a small find bar inside the panel finds the typed text in the chapter or the loaded sections as you type — "3 of 17", Enter / ⇧Enter for the next and previous match, "highlight all", Esc closes. It ignores case, accents and Hebrew points unless you switch that on (also "whole words"), and works in the Greek and Hebrew text, interlinear and parallel view. The Search panel now has ⇧⌘S / Ctrl+Shift+S (Edit › Open Search); in other panels ⌘F still opens it.
- **Paradigm explorer** (word study, section "Paradigm"; reader word menu "Paradigm: all forms"): every attested form of a Greek or Hebrew lemma as grammar tables — tense, voice and mood by person and number, participles by case and number, nouns and adjectives by case (Hebrew: stem and form by person, gender and number; nouns by state) — with the count and spelling of each form (NT: Textus Receptus or Nestle-Aland). A click on a form opens the grammar search with that form and lists its verses. From the STEPBible word data (TAGNT/TAHOT); Hebrew forms are shown with attached prefixes.
- **Grammar search from the word menu** of the reader: "Grammar search: this lemma" and "Grammar search: this lemma in the same form" open the grammar search prefilled with the word.
- **Search ranges**: the Bible, Strong and Grammar tabs take a search range — built-in ones (Old/New Testament, Law, History, Poetry, Prophets, Major/Minor Prophets, Gospels, Synoptics, Luke–Acts, Pauline letters, General letters, Johannine writings, Revelation) or your own, named and non-contiguous ("Rom; 1 Cor 1–4; Gal"; "Gospels; without Mk 16:9–20" leaves parts out). Own ranges are kept in your data (with backups, undoable) and saved with saved searches; they are not synced yet.
- **Hit analysis** (Search panel › Bible, Strong and Grammar tabs, view "Analysis"): every hit of the search counted by book, a click opens the chapters of that book (bar charts, as count or per 1,000 words of the searched text); for Strong searches a table of the edition's renderings and one of the original-language forms, for grammar searches the matched forms — a click filters the list. All verses of the result as references, opened with one click.
- **Combine searches** (in the analysis view): the current selection with another tab's result, a saved Bible, Strong or grammar search or a verse list — union, intersection or difference ("verses with A and not B"). The result can be saved as a new verse list in one step (one undo), its references copied, or its verses copied through the Copy Bible Verses dialog with its usual limits.
- **Grammar searches can be saved** like other searches (words, links, text basis and range) and run again from the list or the one box; the builder takes less room — one row per word — and folds to one line with the text form once a search is handed over (example, text form, saved search, the word menu), so the hits and the analysis get the height. A Strong number that does not occur in the searched text is explained instead of "0 verses".
- **Type a search range into the search field:** `in:Paulusbriefe`, `in:Paul` (the start of a name is enough), `in:Joh`, `in:"Röm; 1 Kor 1–4"` — built-in ranges in German, English or Polish, your own ranges, or a range text as in the range manager (also `range:`, `bereich:`, `zakres:`). It replaces the picked range while it is in the query; an unknown range stops the search with examples. In the Bible and Strong tabs, saved searches, and (named ranges) at the end of the grammar text form.
- **KWIC** (view "KWIC" in the Bible and Grammar tabs): one line per hit with the keyword centred, sortable by the left context, the keyword or the right context. It shows the same excerpts as the hit list (short ones for the Rakow NT) and exports nothing.
- **Wildcards** in the word search: `*` and `?` anywhere in a word (`*heit`, `gl?ube`, `Rechtfertig*ng`), in the Bible and in the works. A pattern needs two letters and matches at most 300 different words.

### Changed

- **macOS builds are signed and notarised:** both `.dmg`s (Apple silicon and Intel) are signed with an Apple Developer ID, notarised by Apple and stapled, so the app opens without the "Open Anyway" detour. Windows installers are still not code-signed.
- **Content licence:** it explicitly excepts the open data package; your own German and Polish lexicon work, alignments and indices stay in the encrypted packages. Reading, word study and cross references show exactly the same results as before.
- **Development builds keep apart from your data:** debug builds run under their own identifier (`de.mapodev.socinusstudio.dev`) — own data, log and cache folders, keychain entry and single-instance lock — and never look for updates. Installed releases keep their folder.

### Fixed

- **Adding your own books works again** (reported on 0.3.1): "Add file …" and files dragged from Finder could end in "Choose the file again or drop it onto the window" without anything being added. The shelf kept dropped files, "Add file" and "From clipboard" as saved panel settings and replayed them after every restart (with paths from an earlier run, which the app may no longer read), and a path was recognised only in exactly the bytes it was approved with. Now requests to the shelf are never saved (old ones are removed), one list of approved files serves every reader (books, modules, the reference auditor, study packs) and recognises a file in any Unicode form, spelling, link or case, and when a file is not (or no longer) approved the file dialog opens right at it, so one click adds it (ADR 0009). Several documents can be chosen at once, a manuscript dropped on the reference auditor is no longer also made a book, and the module import queue opens the dialog the same way.
- **Bible references in your books** ([matrix](docs/import-matrix.md)): references in headings are linked (the reader shows the heading with its links as the section title); "3.2 Johannes 1,1–18" is no longer read as 2 John; lists in PDFs from Word ("Röm 3,23; 5,8; 6,23") are linked in full; short book forms with a chapter only ("siehe dazu Ez 43", "vgl. Mi 6", "Zum Nachlesen: Mal 3") are linked when the text announces a passage, and without that no longer pass the passage before on to a following "V. 8"; "ebd.", "ibid.", "tamże" right after a passage link to it; dates such as "Am 3. Tag" are not taken for Amos. Plain text with underlined headings ("Title" over "=====") gets its headings and a clean title, a Markdown heading is no longer shown twice, and a pasted text with chapter lines no longer starts with a section named like a file. Books added before 0.4.0 get this with "Update". Measured on twelve test documents in German, English and Polish (DOCX with and without styles, ODT, EPUB, PDF, Markdown, text, HTML) and a tester's manuscript: every expected reference linked except three that are text by design, no false links.
- A zipped USFM Bible added by hand now gets the archive's name and is recognised when it is already installed.
- **Fixes from the 0.4.0 review:** after a sync conflict copy, deleting, moving, exporting and the backlinks of a note, study or sermon act on the copy the editor shows (deleting used to remove the other device's text); the Markdown folder no longer works under the user-data lock, never follows a planted link or blocks on a named pipe, writes inline HTML as text and keeps bidi characters out of file names; link queries, the timeline and the full lexica no longer run on the main thread or read every note body on a verse change; title links match in any Unicode form and at full length; the open data package is no longer hashed at start (verified once in the background, also after the app moved); a heading in the book builder no longer reports "changed elsewhere" while typing; a double click on a title link creates one note; atlas and lexicon errors are shown as errors and cleared again; counts use proper plural forms; the lexicon and module tabs work with the arrow keys and every atlas place can be reached by keyboard.
- **Fixes from the second 0.4.0 review:** a damaged or missing open data package no longer empties the Bible — reading, Strong numbers and morphology from the program's own data, search and word study keep working, the open-data views show their hint and Settings › About and Home say why; panels load again once the package's check in the background is done. A PDF that crashes or hangs the PDF reader costs one page instead of ending the app (the reader runs in its own process, ADR 0008). Importers and backups read files with hard size limits and never block on a named pipe; folder imports, SWORD modules and full-backup restores are bounded (and a restore checks the free space first); password-protected archives are reported as such; Polish, Czech and Greek texts in old code pages and UTF-16 files without a byte order mark are detected; an EPUB link with a `%` before an accented letter no longer crashes the import. Protected text pauses when the reading counters cannot be saved. The windows cannot be navigated away from the app, and PDF, Markdown and PNG files are written only where you chose in the save dialog. The Markdown folder keeps `<` in code blocks and removes leftover temporary files; the lexicon ignores answers to older searches; atlas markers can be reached and chosen by keyboard.
- **Sync fixes from the second review:** Bible studies and sermon outlines now sync like notes (they used to wait as "1 change waiting" forever; quotes from the works travel as references only). A re-join after restoring a backup that failed no longer leaves a link that, after a restart, would accept any file; held mass deletes are no longer confirmed to other devices before you answer, and deleting them here is no longer sent out as your own deletes; a change that cannot be dated is shown as "not synced" instead of vanishing; copies of the sync file that cannot be merged no longer keep a good copy from being merged, and a new copy is merged without waiting for a change of the main file; a cloud folder that does not answer stops linking, repairing, starting over and the re-join after a restore with an error instead of freezing them; "Start over" names its new file so that cloud services never take it for a conflicted copy; development builds keep their passphrase apart from the installed app; undoing the save that made a conflict copy takes the editor back to the original instead of closing it or saving into the removed copy.
- Redo after undoing a save that made a sync conflict copy brings the copy back as a conflict copy again (it used to come back as a plain document); undoing the deletion of a conflict copy keeps its mark too.
- **Fixes from the third 0.4.0 review:** the main window is opened like every other window, so links in it can never open a second browser window on Windows; the open data package is no longer checked in full again on every start of an AppImage or a moved macOS app; a damaged full backup cannot write a module larger than it declares; PDF notes and the presentation window say "Socinus Studio"; Polish book abbreviations everywhere (plan builder, word and book pages, explore, search, highlights, share and slides); an expired save approval reads "choose the file again" in your language; the Markdown folder keeps `<` as typed in inline code and indented code blocks.
- **Conflicted copies of the sync file** (the copies a cloud service makes when two computers write at once): a copy that was still downloading when Studio first read it is merged as soon as it is complete (before, only after a restart); a copy that is locked, online only (iCloud Drive) or slow is tried again automatically and never holds up writing the sync file; a copy encrypted with another passphrase is refused with a warning instead of being dropped silently. Once merged, a copy is renamed only while it still holds what was merged, so a newer copy under the same name is merged too and never deleted unread; if the cloud service holds the file, the rename is retried later without writing the sync file again — also when it holds the copy between the two steps of the rename (Studio used to take the half-renamed copy for a new one and write the sync file every 15 seconds while the lock lasted). A copy whose new name would be too long for the folder stays where it is, marked as merged. A copy that hangs while downloading no longer makes Studio read the sync file again and again, and a folder with very many copies is checked in turns. Settings › Sync shows how many copies wait and how many cannot be merged, each with the reason, and lists merged copies whose rename waits; a copy encrypted differently from the sync file is checked again when the passphrase changes.
- **Smaller fixes:** the word list reports a filter of 0 or a negative number instead of ignoring it and asks before creating a memory deck (native dialog); Nave topic totals count each shown reference once; a word-study sense told apart by its English gloss reads "Wort (engl. saying)"; What's New says in German and Polish that the change log is kept in English, with a short summary.
- **Fixes from the final 0.4.0 check:** a file added to "My books" a second time says that it is already a book on the shelf (it used to speak of an installed module); settings naming a UI language this version does not know (written by a newer version, or damaged) fall back to a known language instead of leaving the window empty.

### Security

- **Security updates of the archive and XML readers:** `zip` 2.6 → 9.9 and `quick-xml` 0.38 → 0.42 (RustSec advisories on ZIP extraction and XML parsing; Studio's own checks against unsafe archives stay in place). Zefania and OSIS files that are not valid UTF-8 are decoded by encoding detection instead of showing replacement characters: the declared charset, UTF-16 without BOM, or the code page whose letters fit best (Windows-1252, Windows-1250/ISO-8859-2 for Polish and Czech, Windows-1253 for Greek).

## [0.3.1] – 2026-12-09

A fix release for 0.3.0. When something goes wrong you can now see why and report it in two clicks, Word documents and the other import formats become properly indexed books, and dictionary modules can be imported. Installations of 0.3.0 update themselves (or use Check for Updates…).

### Added

- **Log window** (Help › Show Log…, [#11](https://github.com/mapodev/socinus-studio/issues/11)): errors and warnings of the program and its windows, with level filter, search and "Copy all" / "Copy selection" as a block ready for a GitHub issue (version, system, language, log lines). The log never contains your notes, sermons, books or search queries; copied lines show your home folder as `~` and your user name as `<user>`. It is written in every build (at most 2 × 1 MB).
- **Report a Problem on GitHub…** (Help menu, About, Log window, [#12](https://github.com/mapodev/socinus-studio/issues/12)) copies those details and opens the issue form with version and system filled in. A small hint offers it once, after the first error.

### Changed

- A panel that fails shows a short notice with "Show Log" and "Try Again" instead of taking the window down.

### Fixed

- **Dictionary modules can be imported** ([#14](https://github.com/mapodev/socinus-studio/issues/14)): MyBible `*.dictionary.SQLite3`, also zipped as mybible.zone ships it, MyBible word-form dictionaries and MySword `*.dct.mybible` (also `.gz`). They are searchable in the Dictionaries panel, and Strong lexicons appear in the word study. One large dictionary no longer crowds the others out of the headword list.
- **Word documents become real books** ([#13](https://github.com/mapodev/socinus-studio/issues/13)), in My Books and the module manager alike: Bible references are linked (hover preview, click to jump) and counted in "Cited in your books", also with a footnote mark right after them or split by a soft or no-break hyphen; footnote marks jump to their note and back; headings give a table of contents, whether set with Word styles (also German and Polish style names), by a larger or bold font, or as a numbered outline; `.docm`, `.dotx` and `.dotm` files are accepted, empty templates are refused.
- **Every import format is indexed the same way** (Word, ODT, PDF, EPUB, HTML, Markdown, text and pasted text): every passage of a reference list is its own link ("Joh 1,1.14; 3,16"); short references continue the book before them ("V. 36", "vv. 12-13"); PDF footnote numbers no longer change references; PDF bookmarks and larger headings give a table of contents; notes of ODT, web pages and e-books link both ways; titles come from the document. Books imported with 0.3.0 are linked again once, in the background. Results per format: [`docs/import-quality.md`](docs/import-quality.md).
- A book added on the shelf appears at once in open book panels and in "Cited in your books".
- The copied diagnostics count all imported modules, not only Bibles.

### Security

- A crafted Word document can no longer stall the import (heading detection is bounded).
- Log lines are cleaned of quoted text before they are shortened, so a cut-off quote cannot carry text into a copied log; the home folder and user name are also hidden in their other spellings (Unicode forms, Windows short names).

## [0.3.0] – 2026-12-09

Second public preview. The big themes are one undo for everything you change, your own books and a book builder, a complete backup you can carry to a new computer, and automatic updates. Installations of 0.2.0 and older have no updater: install 0.3.0 by hand once; from then on the app updates itself.

### Highlights

- **Undo and redo everywhere** (⌘Z / ⇧⌘Z, Ctrl+Z / Ctrl+Shift+Z, Edit menu and toolbar): notes, highlights, bookmarks, verse lists, plans, prayers, studies, sermons, settings, modules and the workspace itself (closed panels and windows, layouts, link groups, session names). The new **History** panel lists every step, newest first, and returns to any point.
- **Your own books and a book builder:** bring in your articles, lectures and books and compose new ones from Bible passages, work quotes and your own text.
- **Complete backup and move to a new computer**, optionally to a stick or a cloud folder.
- **Automatic updates** from the GitHub releases: signed, checked once a day, switchable in Settings, never installed without your click.

### Study

- **Bible memory:** memorise verses with spaced repetition (read and reveal, first letters, cloze, type-it with a diff).
- **Prayer list** with answered requests, a schedule and a daily log.
- **Custom reading plans:** whole Bible, Old or New Testament, chosen books or typed passages, by number of days, end date or chapters per day; days are balanced by verse count.
- **Bookmarks with categories** and a list of recently visited places.
- **Highlights overview** with your own names for the five colours, bulk actions and tooltips for colour-blind use.
- **Interactive translation chart** for original words in the word study.
- **Visual filters for Greek and Hebrew morphology:** colour words by tense, mood, case and more, with a plain-language legend.

### Reading

- **Verse stepping:** ↑/↓ (and ⌥⌘↑/↓ in the Go menu) move the selected verse across chapter and book edges in all reader modes.
- **Read aloud** with the offline voices of your system (nothing leaves the computer); verse marking, speed, voice and next chapter.
- **Reading typography** (typeface, size, line spacing, line length) and a **focus mode** with one calm column.
- **Copy Bible Verses** dialog with templates and citation (Edit › Copy Bible Verses…, ⌥⌘C).
- **Reference lookup in more languages**, including Polish book names.

### Library and books

- **My Books:** drop Word, ODT, HTML, Markdown, EPUB, PDF or text files anywhere, or paste text and web pages, and they become books in your library, searchable in full text.
- **Bible references in your books are recognised** (German, English, Polish, Latin forms) and open a hover preview and the passage on click.
- **Book builder:** headings, your own text, Bible passages in one or more editions (one after another or side by side, up to four), work quotes within the usual limits, page breaks; A4, A5, 6×9″ and 5×8″, contents and cover page; PDF export and Markdown (public-domain text only); add to the book from verse, chapter, search and work menus; save the result as a book in your library.
- **Indexed imports:** imported Bibles and books get a full-text index, an outline, and Bible references that are indexed in both directions, so the context panel of a verse shows where it is cited in your imported books.

### Backup

- **Complete backup:** your notes and settings, layouts and sessions, personal books, book-builder projects and, if you wish, imported modules in one file; restore on the first start of a new computer (“Take over from the old computer”). Backups from 0.2.0 still open.
- Optional **automatic backup** to a folder (a stick, iCloud, Dropbox or OneDrive folder).
- Bundled content and keys are never part of a backup.

### Search

- **Saved searches** for every search tab.

### Fixes

- Tooltips, hover cards and popovers are never clipped at panel edges any more.
- [#6](https://github.com/mapodev/socinus-studio/issues/6): in narrow panels and at higher zoom, the header buttons stay grouped (← →, ‹ › and the font-size buttons wrap together and never overlap), selects shrink with an ellipsis and show the full name as a tooltip, panel titles are shortened, and the A/B/C link chips always stay visible.
- [#7](https://github.com/mapodev/socinus-studio/issues/7): moving forward and backward by verse works: with a verse selected, ↑/↓ step verse by verse across chapter and book boundaries in reading, interlinear and parallel view; Go › Previous/Next verse (⌥⌘↑/↓ on macOS, Alt+Shift+↑/↓ on Windows and Linux); the tooltips now separate ‹ › (chapter) from ← → (back/forward).
- [#8](https://github.com/mapodev/socinus-studio/issues/8): back and forward (← →) return to the exact verse or scroll position, highlighted; right-click, long press, ⌥/Alt-click or the new ▾ button list the last 15 places; jumps from search, cross references, bookmarks and the command box are recorded.
- [#9](https://github.com/mapodev/socinus-studio/issues/9): create your own books and articles (My Books, Book Builder) with Bible references indexed automatically (hover popup, click to jump), and a library for all your articles, books and lectures.
- The first-steps strip disappears for good once dismissed.

### Coming next

- 0.4.0 plans mobile and cloud sync: highlights, notes and bookmarks between computers and with the Socinus Bible phone app.

## [0.2.0] – 2026-12-08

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

- Preview installers up to 0.3.1 are not notarised (macOS), and Windows installers are not code-signed; the first start needs a manual confirmation (see README). macOS builds are signed and notarised since 0.4.0.
- No automatic updates yet: install a new version over the old one; your data stays.
- The panel for verse lists is still titled “Collections”.
- “What did the Socinians say?” covers German and English works; other languages follow when the reference index exists for them.
