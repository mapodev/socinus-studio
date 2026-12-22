# Manual QA checklist

What a person checks by hand before publishing a release draft, per area: what to click, what to
expect. The automated release tests (`docs/RELEASE.md`, "Release tests") already cover the flows
marked *(auto)*; check those only when the automated run was skipped or looked odd. Everything else
needs eyes: layout, readability, OS integration, real files.

Use the installed app from the draft (not a dev build), on a fresh user account if possible. Start
with the system language, then switch to the other two at least once.

## Install and start

- [ ] Installs and starts on macOS (Gatekeeper opens without "damaged"), Windows (SmartScreen "Run anyway"), Linux (`.deb` and AppImage).
- [ ] First start opens at John 1 in the system language, within about 2 seconds.
- [ ] Settings › About shows the new version and the content build id.
- [ ] Help › What's New shows this release's changelog section.

## Reader

- [ ] Next/previous chapter buttons and ←/→ change the chapter; the title follows. *(auto)*
- [ ] The passage picker (title button) jumps to another book and chapter.
- [ ] The edition select switches LUT1912 / BSB / KJV / PLBG / RNT 1630; the text changes. *(auto: KJV, LUT1912)*
- [ ] Parallel mode: columns line up verse by verse; "+ Edition" adds one, × removes one. *(auto: add)*
- [ ] Interlinear mode shows Greek/Hebrew words with Strong numbers; clicking a word opens the lexicon.
- [ ] ⌘F / Ctrl+F: matches are marked, Enter steps through them, Esc closes. *(auto)*
- [ ] Text selection + right click: copy with citation, bookmark, highlight, add to list.
- [ ] Font size (⌘+ / ⌘−) and dark theme look right.

## Search

- [ ] A word in the Bible: hit count, highlighted words, clicking a hit moves the reader. *(auto)*
- [ ] A phrase in quotes and a Strong number (G26) find what they should.
- [ ] Works tab: a word in the works shows excerpts; clicking opens the work at the block. *(auto: hits)*
- [ ] Meaning search returns sensible verses for a sentence.

## Notes

- [ ] ⌘N creates a note; typing is saved without a button ("Saved"). *(auto)*
- [ ] Headings, lists, bold/italic in the toolbar; a Bible reference typed in a note becomes a link.
- [ ] ⌘Z / ⇧⌘Z inside the editor undo typing; Edit › Undo outside undoes the whole edit. *(auto: outside)*
- [ ] Rename, tag, move to a folder, delete (with confirmation); export as PDF.

## Verse lists, bookmarks, highlights

- [ ] Create a verse list, add the current passage and a typed passage, rename, delete. *(auto)*
- [ ] Reorder items by drag and drop and with the arrow buttons.
- [ ] ⌘D bookmarks the current verse; the toast offers a category; the bookmarks panel lists it. *(auto)*
- [ ] Highlight in each colour and underline; the highlights panel filters by colour; undo works. *(auto: yellow, undo)*

## Slides and presenter

- [ ] "Present passage" builds a deck; edit a slide's text and layout; save and reopen it. *(auto: build, save)*
- [ ] "Present" on a second screen (or window): the audience window shows the slide, the presenter view shows notes, clock and next slide. *(auto: opens and ends)*
- [ ] Arrow keys step slides on both windows; Esc ends.
- [ ] Export the deck as PDF and look at it.

## Preaching log and session log

- [ ] Add, edit, search and delete entries; the duplicate hint shows in the entry form and the sermon editor. *(auto)*
- [ ] Present a deck for 30 s or more and end it: the session dialog opens; paste the YouTube chapters into a real video description and check that YouTube shows them. *(auto: dialog, chapters, copy)*
- [ ] Live Studio: go on air, show verses, stop: the same dialog opens in the Live Studio window.

## Settings

- [ ] Language Deutsch / English / Polski: menus, panel titles, buttons follow at once. *(auto)*
- [ ] Theme light/dark/system, reader options (verse numbers, red letters), default edition.
- [ ] AI access (MCP): the three switches; the copy-paste snippet for Claude Desktop works.

## Content protection

- [ ] Copying a short quote of a work (right click › copy with citation) works and carries the citation. *(auto)*
- [ ] Selecting a whole long section and copying gives a shortened quote with a note, never the whole work. *(auto: limits)*
- [ ] After many large copies the "export pause" message appears with the minutes to wait.
- [ ] PDF export of a study with quotes of works marks shortened quotes.

## Panels (each opens and is usable)

Every panel opens without an error *(auto)*. By hand, one real action per panel:

- [ ] Lexicon: G26 shows the entry; Word study: G26 shows charts and occurrences; Word list.
- [ ] Cross references, Compare, Passage guide (John 1:1), Context rail, Instant details.
- [ ] Library and a work; Witnesses and Constructions (text criticism); Reference audit.
- [ ] Dossier (a dispute), Rebuttal, Drill, Answer, Explore, Timeline, Persons, Topics, Topical, Atlas, Synopsis, OT quotes.
- [ ] Study builder and Sermon editor: create, print as PDF (leader and participant copy).
- [ ] Reading plans: start one, mark a day; Memory verses: practise one; Prayer list: add an entry.
- [ ] My books: import a `.docx` and a `.pdf` (drag onto the window and via the button); references are linked.
- [ ] Book builder, Modules (commentary, dictionary, book), PDF panel, Share, History, Log, Shortcuts.

## MCP (AI access)

- [ ] With "Allow AI access" on, Claude Desktop (or another MCP client) lists the tools and reads John 3:16. *(auto: every tool)*
- [ ] With "Allow controlling the app", "open Romans 8 in Socinus Studio" shows it in the window. *(auto)*
- [ ] With "Allow changes to my data", a highlight made by the AI appears and Edit › Undo removes it. *(auto: bookmark)*

## Quit, restart, update

- [ ] Quit with unsaved note edits: they are there after the restart. Windows and passages come back. *(auto: layout)*
- [ ] Quick lookup (⌥Space / Ctrl+Alt+Space) copies a verse with citation.
- [ ] Updater: an installed previous version offers the new one after publishing (`docs/UPDATER.md`).

## Split view (reader panes)

In a reader panel, the split button in the toolbar (two columns icon) opens the arrangements.

- [ ] "Split right" and "Split down" add a pane next to or below the main pane; the presets 2 side by side, 3 side by side, 2 stacked, 2 × 2 and 1 + 2 stacked give that arrangement. Each pane's edition select changes its text.
- [ ] Three panes side by side (LUT1912, KJV, NES1904) at John 3: scrolling any pane with the wheel or trackpad moves the others smoothly, and when it stops all panes show the same verse at the top.
- [ ] Two panes stacked (KJV over WLC) at Joel 2: scrolling to 2:28 shows Hebrew 3:1 below; the lower pane's title follows ("Joel 3").
- [ ] LUT1912 Psalm 10 next to VULG shows Psalm 9:22 there; KJV Acts 8:37 next to NES1904: the Greek pane holds still while 8:37 passes.
- [ ] The chain button decouples a pane: it scrolls and changes chapter (‹ ›) on its own, the others stay. Clicking it again aligns it to the others at once.
- [ ] ‹ › in a coupled pane change the chapter of every pane. A jump from the lexicon or the passage picker moves the main pane and every coupled pane.
- [ ] A pane whose edition lacks the passage says "Not in this edition" (e.g. NES1904 next to an Old Testament chapter).
- [ ] Drag a pane border; with the keyboard: Tab to the border, ←/→ (↑/↓) move it, Home makes the panes equal. Narrowing the panel stacks side-by-side panes; widening it again restores them.
- [ ] Pane menu (⋯): interlinear mode in a companion pane, maximise and show all panes, rotate, close. "Close split view" returns to the plain reader at the same place.
- [ ] Quit and restart: the arrangement, editions, coupling and a decoupled pane's chapter come back.

## Split view: integration (keys, menus, find, context menu, commentary)

Open a reader with three panes (View › Split View › 3 Side by Side; LUT1912, KJV, NES1904) at John 3.

- [ ] View › Split View lists Split Right (⌥⌘\\ / Ctrl+Alt+\\), Split Down (⇧⌥⌘\\), the five presets, Next/Previous Pane (⌥⌘] ⌥⌘[ on macOS, F6 / ⇧F6 elsewhere), Couple or Decouple Pane (⌥⌘L / Ctrl+Alt+L), Synchronise All Panes, Maximise or Restore Pane, Rotate Split, Close Pane, Close Split View; each also runs from the one box (⌘K, "split", "pane", "geteilte Ansicht").
- [ ] Next Pane moves the keyboard focus from pane to pane (the active pane's bar shows an accent line); arrow keys and Page Down then scroll that pane only. The commands act on the active pane (close, maximise, couple).
- [ ] Hover a word in the main pane with corresponding-word highlighting on: the same lemma lights up in the KJV and NES1904 panes (and back from a pane to the main pane and the other panes).
- [ ] ⌘F / Ctrl+F in a companion pane opens a find bar inside that pane; Enter jumps through its matches and the pane leads (the others follow). In the main pane the reader's own bar opens.
- [ ] Right-click a verse or word in a companion pane: the menu is about that pane's edition (copy, highlight, cross references, study); it adds "Coupled to the other panes" (checked), "Synchronise this pane", "Maximise pane" / "Show all panes" and "Close pane"; no "Parallel" entry. Shift+F10 or the context-menu key opens it at the focused verse.
- [ ] A highlight made in the main pane shows in a companion pane at the same verse (same edition or a highlight for all editions); own cross references and chain places show their marks there too.
- [ ] Visual filters (Greek NT / Hebrew OT presets) and grammar filters of the panel colour the NES1904 pane's current chapter as in the reader.
- [ ] With a commentary module imported (Library › Modules): its title is in each pane's edition list under "Commentaries". Coupled, the pane shows the comment on the verse at the leader's top and brings it to its top (accent bar); where the module has none it says "No comment on this verse". Decoupled, ‹ › move it chapter by chapter on its own.
- [ ] VoiceOver: each pane reads "Pane 2 of 3, KJV, coupled"; the main pane reads "Main pane, Pane 1 of 3, …"; the chain button, the menu entry and ⌥⌘L announce "Pane 2 decoupled" / "Pane 2 coupled"; Synchronise All Panes announces "All panes synchronised".
- [ ] Reduced motion (System Settings › Accessibility › Display): new panes, the chain button and the commentary focus appear without animation.
- [ ] With the screen unlocked and the window in front, `node scripts/release/ui-flows.mjs src-tauri/target/debug/sozzini-studio --only split-view` (QA build) prints frame interval p95 ≤ 16.7 ms and follower lag ≤ 1 frame for 3 panes (row, column) and 6 panes (mixed), and checks the minimum-size flip (a locked screen gives the hidden window no animation frames and no resize callbacks, so these are skipped there).
- [ ] KJV Joel 2 next to WLC (side by side): scroll KJV to 2:30 and let go; the WLC pane shows 3:3 at its top (its window moves on to chapter 3). RP2018 Romans 14 next to KJV: at 14:24–26 (the doxology) the KJV pane holds at 14:23.

## Command palette (⌘K / Ctrl+K)

- [ ] Works by title in each of their languages ("Über die Kirche", "On the Church", "O Kościele") and by the Latin original title of Sozzini's works ("De Ecclesia", `src/panels/library/originalTitles.ts`); Enter opens the work.
- [ ] "Werk: Kirche" / "work: church" lists sections by heading; Enter opens the work at that section. The other results do not wait for the sections.
- [ ] A dispute dossier by its question ("Ist Jesus Gott"), a topic path ("Trinität"), a reading plan by name ("Bibel in einem Jahr").
- [ ] "Leseplan starten Evangelien" starts the plan and opens it; for a running plan it only opens it, for a paused one it resumes it (ticked days stay).
- [ ] A settings page ("Einstellungen Lesen" opens Settings › Reading), a saved layout by its name, and a menu-only command in a reader ("Nächstes Kapitel" with ⇧⌘→ shown) run like their menu entries.
- [ ] Commands whose menu entry is disabled do not show (Undo with nothing to undo, chapter navigation without a reader).
- [ ] Help › Keyboard Shortcuts (⌘/): every menu shortcut plus "Other shortcuts" (reading ruler), "No conflicts", the filter narrows the list; "Print…" opens the overview as PDF, "Save as PDF…" writes it.

## Audiobooks

Library › Audiobooks opens the panel; Playback in the menu bar holds the player's commands. Use your own audiobook files (an M4B with chapters, an MP3 set, a ZIP from the shop).

- [ ] Drop an M4B (or a folder or ZIP onto the open panel): the import preview shows cover, title, author, length and chapters; a catalogue edition says "Recognized"; a DRM file (Audible `.aax`) is listed under "not imported". "Import" copies the files (or keeps them in place when Settings › storage says so) and the summary opens the book.
- [ ] Book page: the hero shows the cover softly blurred behind; "Resume" continues where you left off (a few seconds earlier after a long pause); a click on a chapter plays from its start and the playing chapter is marked and kept in view.
- [ ] "Now playing" appears in the top bar: play/pause, the skip buttons (15 s / 30 s by default, the seconds shown on them), the chapter title and time left; its popover scrubs within the chapter, steps chapters, sets the speed (chips and fine steps of 0.05×) and the sleep timer (minutes or end of chapter, the countdown shown); "Open book" and "Stop" work.
- [ ] Playback menu: Play/Pause (⌃⌘P on macOS, F8 on Windows/Linux), Skip Back/Forward (⌃⌘← / ⌃⌘→, F7/F9), chapters (⌃⌘⇧← / →, ⇧F7/⇧F9) also while typing in a note; speed and sleep timer submenus; Add Bookmark shows a notice with "Show".
- [ ] Bookmarks: the note is saved when leaving the field (⌘↩ / Ctrl+Enter leaves it, Esc reverts it); the time plays from there; deleting offers "Undo".
- [ ] Settings popover (gear): skip lengths change the buttons and menu commands at once; the system media keys stay at 15/30 s; storage choice copy/keep in place (not in the Mac App Store build); used space is shown.
- [ ] Catalogue tab: all editions by work and language, owned ones open the book. Statistics tab: tiles, the ring of the library heard, books in progress and finished.
- [ ] ⌘K: a book by title or author opens it; a chapter title ("Über die Kirche") plays from that chapter.
- [ ] Read-aloud in a reader while a book plays pauses the book; playing a book stops read-aloud — also across two workspace windows.
- [ ] Media keys / headphone buttons, AirPods removal (pauses), and Control Center show the book and chapter (Windows: media overlay; Linux: MPRIS).
- [ ] Light, cream, dark and black themes: covers, progress bars and the pill are legible; with "Reduce motion" the equalizer, the fades and the ring animation stand still.

## Audiobooks with the phone (sync and statistics)

A real phone with Socinus Bible (audiobooks, sync format 1.3) and Studio linked to the same sync file. The release flow `audiobooksync` covers the same paths with a synthetic phone; these checks need the real device.

- [ ] *Über die Kirche*: the phone plays the complete M4B to chapter 12, 3:10 and syncs; Studio, holding the MP3 ZIP, offers "Continue at chapter 12, 3:10" on the shelf and on the book page; "Continue there" plays within a second of that sentence. "Stay here" keeps Studio's place; a later place of the phone is offered again.
- [ ] Reverse: Studio plays on and syncs; the phone resumes at the same sentence. Bookmarks set on either side appear on both, with their notes.
- [ ] *Über die heilige Dreieinigkeit*: the phone plays the parts download, Studio holds the MP3 ZIPs (or the reverse): chapter and offset stay the same both ways.
- [ ] A phone record of another cut (`catalog:<id>@<seconds>`, e.g. an older delivery): Studio resumes from it when it is the newest and writes its own place back to it, converted.
- [ ] Speed: Studio at 2.5× syncs; the phone plays its nearest speed and does not write a different speed back (Studio still shows 2.5× after the next sync).
- [ ] Statistics: 10 min at 2× on the phone shows 10 min heard and 20 min of the book in Studio; the day, month, year and total views, the streak and the milestones agree with the app.
- [ ] Backup: a Socinus Bible backup with audiobooks restores the places (converted to the held cut), bookmarks (waiting ones placed when the book is imported later) and the listening days; a Studio full backup restored on the phone brings them back there.

## Audiobooks from outside (shop, Downloads watch, "Open with")

Installed builds only (a debug build must not register itself as a handler). The release flow `scripts/release/flows/audiobookshop.mjs` covers the shop links, a second launch with an `.m4b` and the watch with a throw-away Downloads folder; these are the checks it cannot make.

- [ ] Website build (and Microsoft Store build): the catalogue tab shows "Shop" and "View in the shop" on editions not in the library; both open the default browser at payhip.com (the shop, the edition's page), never a price or "buy" in the app.
- [ ] Mac App Store build: the catalogue shows only "Audiobooks of Socinianism – more at socinianism.com" (DE/PL as well), no shop button, no links; editions not held say "Not in your library". The settings popover says the Downloads watch is not available in this edition.
- [ ] Finder (website build): right-click an `.m4b` › Open With › Socinus Studio, with Studio closed and with it open: the import preview asks, "Import" adds the book and opens it; the same file again opens the book at once. Double-clicking an `.m4b` still opens Books/Music (Studio is never the default; an `.mp3` never lists Studio).
- [ ] Windows (NSIS and MSIX): Explorer › Open with › Socinus Studio for an `.m4b` works the same; with the app running the file reaches the open window. MSIX never becomes the default by installing.
- [ ] Linux (deb/AppImage): `xdg-open` and the file manager's "Open With" list Studio for `.m4b` (`audio/x-m4b`); the same preview and import.
- [ ] Downloads watch: after the first import Studio offers once to watch the Downloads folder; turning it on asks macOS for access to Downloads (once). Download an audiobook from the shop (M4B, and the MP3 ZIP): within about 10 s after the download finishes the notice asks to import it; nothing is imported without the click; a partial download (`.crdownload`, `.download`) is not announced; music files and other ZIPs are never announced. With the window in the background the notice appears when it is brought to the front.
- [ ] Settings popover › Downloads folder: the switch turns the watch off at once (the pulsing "Watching" goes away); it stays off after a restart, and on if it was on.

## Workspace templates (gallery)

The release flow `scripts/release/flows/templates.mjs` applies all seven built-ins (⌘1 … ⌘7) with Undo, saves, renames and deletes in the gallery, exports and imports a file through the real save and open panels, checks that "Open Live Studio" opens the Live Studio window and that a saved template survives a restart; these are the checks it cannot make.

- [ ] Window › Workspace Templates…, ⌘K "templates", the start page tile "Templates" and "Choose a workspace" in the first-steps strip all open the gallery; Esc, the × and a click beside the dialog close it (with reduced motion: at once, without the rise and fade).
- [ ] The seven cards (Study, Parallel, Exegesis, Word study, Read works, Sermon preparation, Live) come in one after another; the large preview builds its groups and names the panels; arrow keys move between cards, Return or a double click applies. Light, sepia, dark and black themes: previews, chips and buttons readable.
- [ ] Each built-in looks right in a real window (not only in the preview): Parallel is one Bible panel with three panes Luther 1912 · RNT 1630 · KJV moving together; Exegesis has the interlinear pane beside the main text; Sermon preparation links Bible, sermon, passage guide, notes and slides in group A (letter A in every header); ⌘Z after any of them brings the workspace before it back, with an unsaved sermon or note asking first.
- [ ] Live: the notice and the gallery button "Open Live Studio" open the Live Studio window; camera and microphone ask (or work) as when opened from the Window menu.
- [ ] My templates: "Save current workspace…" proposes "My workspace n"; a taken name says it will replace; Rename refuses a taken name; Delete shows Undo in the notice; the templates appear in View › Layouts and in ⌘K as before.
- [ ] Export… writes a small `.json` file (no notes, searches or places in it, open it in a text editor); Import… of that file on another computer or user adds it (numbered when the name exists). A file from elsewhere (a large file, an image renamed to `.json`, a hand-edited file with an unknown panel or an extra field) is refused with a clear message and changes nothing.
- [ ] An old workspace or a saved layout from 0.5 with three Bible panels (the former "Parallel" preset) still opens as it was.

## Read aloud: spoken word highlighted (system voice)

The release flow `scripts/release/flows/readaloud.mjs` (macOS, QA build, voice at volume 0) checks that WKWebView sends word boundaries for the system voice and that the highlight follows them in the read, continuous and interlinear views, in a split view's primary pane and on a dossier page, that the setting turns it off, and takes light and dark screenshots. By hand:

- [ ] macOS: Read aloud John 1 in Luther 1912 (Anna) and in KJV (Samantha or another English voice) with sound: the marked word keeps pace with the voice at 0.5×, 1× and 2×; the verse behind it is only a faint wash; Pause keeps the word marked, Resume reads the verse (or poetry line) again from its start; Stop clears it.
- [ ] A long verse in a large font (A↑ a few times, narrow panel): when reading runs below the bottom edge, the reader scrolls the line up; scrolling away by hand while it reads is not undone until the next verse.
- [ ] Continuous scroll: verse 1 of the neighbouring chapters is never marked while verse 1 of the current chapter is read; reading on into the next chapter marks there.
- [ ] Interlinear (KJV): the word is marked in the English row, never in the Greek/Hebrew lines; a psalm title or a heading read aloud marks only the verse (no word).
- [ ] Dossier page › Read aloud: the word is marked in the question, the passage, the key terms and both readings; work passages are never read.
- [ ] Settings › Reading › Read Aloud › "Highlight spoken words": off marks only the verse, at once also in a reader that is reading; on again marks words. A voice that reports no words (try an Eloquence or a novelty voice on macOS) is named under the switch after a few verses, and reading keeps the verse marking.
- [ ] Windows 11: with a local voice (Microsoft Hedda/Katja, David/Zira), the word is marked as on macOS; if a voice sends no boundaries, the verse is marked and the voice is named under the switch. Online "Natural" voices are never offered.
- [ ] Linux: with WebKitGTK without speech synthesis there is no Read aloud button (as before); where it has voices (libspiel), the word is marked or the verse, as on the other systems.

## Differences in the reader (parallel mode and split view)

The release flow `scripts/release/flows/split-view.mjs`, flow "differences against a base pane and column (CW1b)" (macOS, QA build; alone with `SOZZINI_UI_FLOW=differences`), checks LUT1912 | ELB1905 | RNT1630 with LUT1912 as base in the split view and in the aligned parallel mode, the options, the pane and column menus and View › Mark Differences, with screenshots light and dark. By hand:

- [ ] Split view John 1, LUT1912 | ELB1905 | RNT1630: pane ⋯ › "Mark differences against LUT1912". The LUT1912 bar says "base", ELB1905 and RNT1630 (both German) show "≠ n" and tint their differing words in the difference colour; a KJV pane marks, more faintly, the words whose original word LUT1912's verse lacks; hovering a badge explains how it compares.
- [ ] Scroll a coupled pane into John 2 and back: the marks follow (the base's neighbouring chapters load with it); a decoupled pane elsewhere shows no marks there.
- [ ] Pane ⋯ › Comparison options: "Ignore case" and "Ignore punctuation" off raise the count, "Ignore accents" matters for Greek panes (NES1904 | TR1550); "By original word" compares ELB1905 with LUT1912 by Strong number where both link.
- [ ] A pane in another language without Strong links (e.g. an imported module): "not marked", and the badge's note says why. Change the base pane's edition: the other panes say "base hidden".
- [ ] Parallel mode (LUT1912 · ELB1905 · RNT1630): the ± button in a column head offers the same menu; the base column says "base", the others count their marks; a column without links gets the note above the columns.
- [ ] View › Mark Differences (⌘K "differences"): toggles the marking against the primary edition, with a check mark while it is on; in the plain read mode it explains that a parallel mode or split view is needed.
- [ ] The marking and its options survive closing and reopening the app (panel parameters) and a saved layout.
- [ ] Find on page (⌘F) and Read aloud over marked words: their highlights stay on top of the difference marks.
- [ ] Windows 11 (WebView2) and Linux (WebKitGTK): marks show as on macOS; an older web view without the highlight API says "not available" instead of marking.

## Live Studio: video filters (package O)

The release flow `scripts/release/flows/livefilters.mjs` (macOS, QA build; alone with `--only livefilters`) opens the Live Studio, adds a chroma key from the Filters dock, imports a `.cube` through the media library and checks the program pixels of both formats. By hand:

- [ ] Select a camera (or video) layer: the Filters dock shows the gallery of eight kinds; "Chroma key" keys out a green screen in the preview and in both formats (16:9 and 9:16 monitors); "Key colour" presets and the colour well change it at once.
- [ ] Colour correction: brightness, contrast, saturation, gamma and hue move the picture live; double-click a slider and "Reset" return to the default (the mark on the track); one drag is one ⌘Z step.
- [ ] LUT: "Import .cube …" takes a real grading LUT (33³ or 65³ from a camera vendor); a broken or oversized file is refused with a reason; amount 0…100 % blends it.
- [ ] Sharpen, blur (up to 64 px), image mask/blend (each mode with a PNG with transparency; "Stretch" on and off) and scroll (looping and not) look as in OBS.
- [ ] Order (arrows, Alt+↑/↓), switch and remove each filter; the order changes the result (e.g. blur before or after the chroma key); ⌘Z/⇧⌘Z undo and redo every step.
- [ ] A studio-mode transition (fade, slide) and the preview show the filtered picture; a scene with filtered sources live to YouTube and TikTok at once (1080p + 1080p) keeps dropped frames under 1 % ("Output formats" lines) and the frame time in the stats under 33 ms.
- [ ] Delete a LUT or mask picture that a filter uses (Library, "Delete anyway"): the filter row warns "The file is no longer in the media library.", the message line says once "File of a filter not readable", the source stays on air (drawn without that filter).
- [ ] The show with filters survives a restart and a show export/import; an older app opening it keeps the sources (filters are ignored there).
- [ ] Reduced motion on (system setting): rows open and close without animation, no highlight flash, no gallery stagger.
- [ ] Windows 11 (WebView2) and Linux (WebKitGTK): the filters render the same (WebGL2 3D textures for LUTs).

## Dock and scrollbars follow the palette (release build)
- [ ] In an installed release build, switch through light, cream, dark and black with several tabs open: the tab strip, the active tab (accent underline), inactive tabs and the empty part of the strip have the window's colours, never a white or light-grey strip in dark and black.
- [ ] Hover an inactive tab: it turns to the surface colour; the close button's hover ground matches it.
- [ ] Drag a tab with Shift into a floating group: its frame, tab strip and drop overlays follow the scheme.
- [ ] Windows 11 (WebView2) and Linux (WebKitGTK), dark and black: scrollbars of every panel, selects, text fields, checkboxes and date/time fields are dark, not light.

## QA round 1 fixes: split view, differences, one box, shortcuts
- [ ] Native menus (installed app, not the QA build): the reader's split button, a pane's ⋯ menu ("Split right", "Maximise pane", "Close pane", "Mark differences against …", Comparison options › …) and a parallel column's difference menu each do what they say, on macOS, Windows and Linux.
- [ ] Windows, German keyboard: AltGr+ß types `\` and AltGr+8/9 type `[` `]` in a note and in the reader without splitting the view or going back in the history; Polish keyboard: AltGr+L types `ł`. Left Ctrl+Alt+\ still splits right.
- [ ] Continuous scroll, split view with John 3 in the main pane and John 4 below: right-click John 4:5 in a pane › Note opens a note of its own (the main pane does not jump); right-click John 3:5 › Note takes the main pane's verse.
- [ ] A decoupled pane scrolled to the middle of a chapter reopens at that verse after a restart.
- [ ] One box (⌘K) and the start-page box: type, arrow down two rows, wait for the search hits; the same row stays selected and Enter opens it.
- [ ] Hebrew (WLC) with accents or vowels hidden: difference marks and word clicks land on the words shown.

## Live Studio: docks and stats (package P)

The release flow `scripts/release/flows/livestudio.mjs` (macOS, QA build; alone with `--only live-studio`) opens the Live Studio in the standard layout, moves, floats and closes docks through the dock menu, restarts the app and finds the same arrangement, switches to "Production" and back with "Restore the standard layout", records without a stream and reads CPU, frame time and the measured bitrates from the stats dock. By hand:

- [ ] Drag a tab to every edge of another group and into its tab strip (the drop overlay and the compass show in the studio's colours), drag a tab out over the window to float it, drag a floating group back; the panels keep their state (a typed verse, a scrolled list, a playing video).
- [ ] Close every dock but the program (tab ×, dock menu, the popover's checkboxes); each comes back from "Layout" next to its neighbours with its state; the hotkeys, mixer meters and the run sheet keep working while their docks are closed.
- [ ] Keyboard only: Tab to a tab strip, arrows between tabs, Enter opens one, Shift+F10 (or the context-menu key) opens the dock menu, "Move to" and "Float" work, Escape closes the menu; VoiceOver/Narrator announce opened, closed and floated docks in the UI language.
- [ ] "Lock docks" (top bar, popover, or a hotkey from the hotkeys sheet's "Other" group): tabs cannot be dragged or closed (also not with Delete), sizes still change; unlock.
- [ ] Each preset (Standard, Bible and teaching, Production, Compact) at 1280×820 and full screen on a 1080p and a 4K display: the picture keeps 16:9 (two views and "Transition" in studio mode), nothing is cut off; a preset switch fades in, without motion when reduced motion is on.
- [ ] Quit and restart, and close and reopen the Live Studio: the arrangement, floating groups and the lock come back; a different screen size scales the layout instead of hiding docks.
- [ ] Stats while live to two local servers (dual output): CPU, frame time and frame rate move every second, each output shows its measured bitrate near its target, each destination its bitrate, queue and reconnects; pull the network cable: the destination turns amber, then green again. Stats while recording only: average bitrate and size grow.
- [ ] "Like the app" in the popover follows the workspace scheme (light, cream, dark, evening) including tab strips, sashes and scrollbars; "Dark studio" brings the dark window back. No light tab strip or scrollbar anywhere in the dark studio (also on Windows).
- [ ] Windows 11 (WebView2): dragging tabs with the mouse and with touch, floating groups, `live_cpu` shows the load; Linux has no Live Studio (unsupported notice).

## Live: teaching cards on air (Live package S6)

The release flow `scripts/release/flows/livecards.mjs`, flow "teaching cards on air (S6)" (macOS, QA build; alone with `SOZZINI_UI_FLOW=teaching`), sends word cards G26 and H430, the comparison John 1:1 and a work paragraph to the Live Studio and checks the guard's units and the Live Studio's DOM; with `SOZZINI_LIVECARDS_SHOTS=<folder>` it writes snapshots of 16:9 and 9:16 and of the On air buttons, light and dark. The items below are the eye checks.

- [ ] Word study G26 › On air (radio icon in the head) › Show on stream: a notice says it was sent, the button pulses once, the Live Studio shows the word card (lemma, transliteration, gloss, meaning, "Strong's Dictionary; STEPBible.org, CC BY 4.0"). H430: Hebrew right to left. German or Polish interface: the licence line adds the machine-translation note.
- [ ] Compare panel John 1:1: the On air menu lists the editions with check marks (two to three); KJV and a German pair: side by side in 16:9, stacked in 9:16, German differences in the rubric colour with the legend "Differences from LUT1912 marked".
- [ ] A work paragraph's menu (right click) › Show on stream / Add to run sheet: the quote with author and work, long paragraphs in pages ("2/3"); a protected edition's quote never appears in the run sheet or the session log as text.
- [ ] While streaming (or a test destination): the On air buttons show a red dot; off air it goes.
- [ ] Light and dark theme, reduced motion: button colours from the theme, no pulse with reduced motion.

## Split view: work panes

The release flow `scripts/release/flows/split-view.mjs`, flow "work pane (PC4)" (macOS, QA build; alone with `SOZZINI_UI_FLOW=work`, length with `SOZZINI_PC4_MINUTES`), picks the work that cites Romans most, follows the verse through Romans while it counts every section read of the app, copies from the pane and takes screenshots light and dark. By hand:

- [ ] Reader at Romans 3 with a second pane: its edition list ends with "Works" › "Work…". The chooser lists the library's works with author and year, the interface language first (chips for the other languages and "All"), filters as you type, and ↑ ↓ Return pick; Escape or a click outside closes it.
- [ ] The work pane follows the verse: a strip names the leader's top verse and "passage 1 of n"; the citing paragraph is tinted with an accent rule and comes near the top. ‹ › on the strip step through the other passages (each loads only when clicked). Where the work cites the verse nowhere, the strip says so and the pane keeps what it shows.
- [ ] Scroll the main pane through Romans with the wheel or the scroll bar: the work pane does not change while you scroll and catches up once you let go (a short accent line runs along the strip while it loads). Many short stops in a row: at most one section every 2 seconds; the read limit of the app is never hit (no "Reading paused" notice).
- [ ] The section name in the pane bar opens the work's table of contents; a section picked there, or ‹ › in the pane bar, switches the pane to reading freely (the chain opens; VoiceOver reads "Pane 2 of 2, …, reads freely"). The chain button follows the verse again.
- [ ] A Bible reference in the work text moves the reader to that verse; the work pane stays on its paragraph.
- [ ] Copy: ⌘C, dragging and the web view's own menu copy nothing; the paragraph's context menu (Copy with Source, Copy as…) and the margin tools (the copy menu) copy at most 1,200 characters with the citation, marked as shortened for a longer paragraph. Highlights made in the pane show in the work panel and back.
- [ ] Restart the app: a following work pane follows again at the main pane's verse; a pane reading freely reopens its section.
- [ ] Differences on (pane ⋯ › Mark differences): the work pane's bar says "not marked" (works are not compared with the base edition).
- [ ] Dark mode and reduced motion: the strip, the tint and the chooser read well in both themes; with reduced motion the section, the accent rule and the loading line appear without animation.

## "On air" dock and dragging (Live S9)

The release flow `scripts/release/flows/onair.mjs` (QA build; alone with `--only onair`) checks the dock against the Live Studio (mirror within 200 ms, Take/Next/Back/Clear), drops of a reader selection, a slide grip and typed passages onto the dock, and on macOS native text drags onto the dock and the Live Studio window. By hand:

- [ ] Palette "On air": the dock opens; with the Live Studio closed it says so and "Open Live Studio" opens it. Light and dark: program red while live, preview in the accent colour, the run's on-air row marked, past rows dimmed.
- [ ] Back, Take, Next, Clear in the dock move the Live Studio's run sheet at once; PageDown in the Live Studio moves the dock's marks.
- [ ] Drag a reader selection (two verses) onto "Show now", "Play next", "Add to the end" of the dock: on air at once, after the current entry, at the end; the confirmation names the passage and the edition.
- [ ] Same drags onto the Live Studio window (macOS, Linux): the three targets appear over the window while dragging, the drop lands as on the dock.
- [ ] A slide's grip in the slide list (saved deck): drag onto the dock or click it (queues). Unsaved deck: "Save the deck first".
- [ ] The grip beside "On air" in the word study and in the comparison: drag onto the dock; a word card / compare card arrives.
- [ ] Type "Rom 8:28; John 3:16" into the dock's field: two verse entries. Type a sentence: one text card.
- [ ] Try to drag selected text of a Socinian work (no drag starts), a search hit or a quote embedded in a note onto the dock: refused with the reason; nothing in the run sheet.
- [ ] Reduced motion (System Settings): no pulsing dot, no sliding cards or targets; everything else the same.
- [ ] Windows 11: the grip drags with a chip (Escape cancels) into the dock; no targets on the Live Studio window; the field works.

## Live Studio: session end, recording and reconnects (QA round 1, Rust)

- [ ] Record only, then reload the Live window (debug build: QA hook `eval.js` with `@live` + `location.reload()`, or Web Inspector › Reload): the session ends at once, the reloaded Live Studio says "Broadcast ended: the Live Studio was reloaded …" on its message line, every workspace window shows the same as a notice, and "Go live" works again right away (no "already live").
- [ ] The recording from that run is finished and plays to its end: `ffmpeg -v error -i <file> -f null -` prints nothing.
- [ ] Freeze the Live window for 15 s while on air or recording (QA hook: `@live` + a 15 s busy loop): about 10 s in, the session ends with "… stopped delivering frames …" in the workspace; the Live Studio shows it when it wakes up, and its recording is decodable.
- [ ] Put the Mac to sleep for a minute while recording, wake it: the session goes on (the watchdog counts from the wake-up).
- [ ] Change the server URL of a destination that has a stream key: the key shows as missing and must be entered again; changing it back to the old server does not bring the old key back. While on air, the destination stops with "entered for another server" (or "no stream key") and its retry button, instead of streaming on to the old server; entering the key restarts it.
- [ ] Local RTMP listener (`ffmpeg -listen 1 -i rtmp://127.0.0.1:1935/live/test -c copy -f null -`) as a custom destination: stop and restart the listener while on air; the destination shows reconnecting, then live again (no permanent "refused"). Never test this against a real platform.
- [ ] Switch a destination on air to a format that is not broadcast: it stops with the error shown (not "off" without a reason).

## Live: reference cards on air (Live package S7)

The release flow `scripts/release/flows/livecards.mjs`, flow "reference cards on air (S7)" (macOS, QA build; alone with `SOZZINI_UI_FLOW=reference`), sends person, timeline, map, dossier and plan cards from their panels and checks the media id of a repeated map and the guard's counters; `SOZZINI_LIVECARDS_SHOTS=<folder>` writes snapshots of 16:9 and 9:16 and of the On air buttons, light and dark. The items below are the eye checks.

- [ ] History panel › Fausto Sozzini › On air (radio icon in the head) › Show on stream: portrait in a ring, "1539–1604", the role, "Portrait: Rijksmuseum Amsterdam (public domain)"; Andrzej Wiszowaty: the monogram "AW".
- [ ] On air › "Life on the stream as a timeline": up to seven events, across in 16:9, down in 9:16, the middle one emphasised; nothing overlaps the vertical apps' zones in 9:16.
- [ ] Timeline panel on John 1:1 › On air: "John 1:1 through the centuries" with church fathers and Socinian authors, no excerpt text.
- [ ] Atlas: zoom to Galilee, On air › Show on stream: the picture matches the panel (sea, land, places, labels) in light and in dark theme, the credit line under it; Show again: the Live Studio's media library lists the map once.
- [ ] Dossier John 1:1 › On air › Add to run sheet: queued without a notice of the guard; taken, title, question and passage show.
- [ ] Plans with a running plan › On air › Show on stream: the plan card; "Add today's readings": the card and each reading as a verse entry in the run sheet, in the default edition.

## Selections across panes and the work pane (QA round 2, frontend)

The split-view flow (`SOZZINI_UI_FLOW=work`, QA build) checks a selection across a work pane: its drag and copy are refused and carry no work text, and a selection in a Bible pane drags its verses only, without HTML. A real drag to another app cannot be driven from a flow:

- [ ] Split view main | work | Bible: select from a verse of the main pane to a verse of the right pane (across the work pane) and drag it into TextEdit (macOS) or Notepad (Windows): no drag starts; ⌘C/Ctrl+C copies nothing.
- [ ] A selection of two verses in a companion pane (e.g. ELB1905) dragged into TextEdit: only the verse text with its numbers arrives, no formatting; dragged onto the "On air" dock: a verse card of that edition.
- [ ] Five work panes following one reader for a few minutes: together they read at most 20 sections a minute; a reading pause from the guard shows in every work pane and each follows again by itself when it ends.
- [ ] Work pane contents (☰): open with the current section focused, ↑/↓ move, Escape closes and the focus returns to the pane.
- [ ] Windows, Polish or German layout: AltGr+L types "ł", AltGr+Q types "@" in a note; left Ctrl + left Alt + F still turns on Focus Mode.
- [ ] Live Studio, dark appearance: float a dock (drag a tab out): its title bar, menu and drop overlays use the Live surface colour, not the workspace's.
