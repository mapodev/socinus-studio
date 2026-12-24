# Screenshots

Images used by [`README.md`](../../README.md), [`README.de.md`](../../README.de.md), the GitHub release page and the websites. They are made from the real app by a script, so they can be renewed after every UI change.

## How to make them

```sh
export SOZZINI_CONTENT_DIR=<checkout with content/>/content   # not needed in the main checkout
npm run shots                                    # all shots of shots.json into docs/screenshots/
npm run shots -- --only home-light,wordstudy-dark  # some shots (file names without .png)
npm run shots -- --out /tmp/shots --keep-raw       # elsewhere, and keep the raw 2× captures
```

macOS only, with the full content packages. A run builds the debug app (about 2 GB in `CARGO_TARGET_DIR`), then takes 3–5 minutes for all shots.

What happens (`scripts/shots.mjs`):

1. The debug app is built with its own identifier `de.mapodev.socinusstudio.shots` and dev port 1431, so it never touches a normal installation or a running `npm run tauri dev`.
2. It starts with a throw-away home folder: fresh profile, no personal data. The demo data (highlights, notes, a verse list, a sermon, a named session) comes from the `setup` steps of [`shots.json`](shots.json).
3. With `SOZZINI_SHOTS=<script>` set, the frontend runs the script itself (`src/app/shots/`): it sets theme, language and layout, waits until the panels have loaded, and asks the Rust side to snapshot the window in-process (`src-tauri/src/shots.rs`, WebKit `takeSnapshot`). Blank images are detected and retried.
4. The windows stay transparent behind all other windows and never take the focus; no clicks or keystrokes are sent to the system, so the Mac can be used meanwhile.
5. Captures are cropped or composed where the script says so, then reduced to 256 colours (pngquant if installed, else ImageMagick) into this folder.

The screenshot mode exists only in debug builds; in release builds `SOZZINI_SHOTS` is ignored.

To change a shot, edit its steps in `shots.json` (step types: `src/app/shots/script.ts`). Window size is 1440 × 864 points (`window` in `shots.json`), captured at 2×.

## List

Interface language **English** unless the name ends in `-de`; theme as given by the suffix.

| # | File | What it shows | Used in |
|---|---|---|---|
| 1 | `reader-parallel-light.png` | Reader at John 1 in parallel (Luther 1912 · Racovian NT 1630 · Nestle 1904), context rail on John 1:1 | README hero |
| 2 | `reader-parallel-cream.png` | Same view in the cream evening theme | README gallery |
| 3 | `reader-parallel-dark.png` | Same view in the dark theme | Release page |
| 4 | `home-light.png` | Start page: one box with "John 1:1" typed and suggestions open, Today card, tiles | README gallery |
| 5 | `wordstudy-dark.png` | Word study G26 (ἀγάπη): key figures, charts, renderings, concordance | README gallery |
| 6 | `wordstudy-charts-light.png` | Word study G3056 (λόγος), "Meanings and use" with the meaning donut and one slice selected | Release page |
| 7 | `guide-light.png` | Passage guide John 1:1 next to the reader | README gallery |
| 8 | `search-meaning-light.png` | Meaning search next to a cited answer from verbatim excerpts | README gallery |
| 9 | `dossier-light.png` | Dispute dossier on John 1:1 | README gallery |
| 10 | `drill-dark.png` | Objection trainer: a card with the objection and the Socinian answer | Release page |
| 11 | `rebuttal-light.png` | Rebuttal builder with a pasted verse list and the generated response | Release page |
| 12 | `witnesses-light.png` | Witness view at 1 Tim 3:16 with the explained variant | README gallery |
| 13 | `constructions-dark.png` | Construction finder, Granville Sharp (strict), Titus 2:13 in view | Release page |
| 14 | `study-light.png` | Bible study builder on James 1:19–27 | README gallery |
| 15 | `sermon-light.png` | Sermon editor with outline and passages | Release page |
| 16 | `slides-presenter-dark.png` | Presenter view: current and next slide, notes, timer | README gallery |
| 17 | `pdf-readers-edition-light.png` | PDF panel with the reader's edition preview | README gallery |
| 18 | `share-card.png` | Share card of John 3:16 (crop of the Share panel preview) | Release page, websites |
| 19 | `work-reader-light.png` | Work reader: Sozzini, *On Jesus Christ the Saviour* (English) | README gallery |
| 20 | `persons-light.png` | Persons & history: Fausto Sozzini | Release page |
| 21 | `settings-ai-light.png` | Settings › AI access (MCP), switches off, client snippets | docs/MCP.md |
| 22 | `reader-black.png` | Reader in the black theme | Release page |
| 23 | `refaudit-light.png` | Reference auditor with a sample manuscript and flagged entries | Release page |
| 24 | `home-de-light.png` | Start page in the German interface | README.de |
| 25 | `reader-parallel-de-light.png` | Shot 1 in the German interface | README.de hero |
| 26 | `quick-lookup.png` | Quick-lookup popup with "Rom 8:28-30" typed and the preview (popup only, on a neutral backdrop) | README gallery |
| 27 | `sessions-two-windows.png` | Two session windows side by side (reader + guide, word study), named sessions in the title bars; composed | Release page |
| 28 | `bookmarks-light.png`, `bookmarks-dark.png` | Bookmarks with categories (0.3.0) | README gallery (light), README.de |
| 29 | `bookmarks-recent-light.png`, `bookmarks-recent-dark.png` | Recently visited places | docs |
| 30 | `highlights-light.png`, `highlights-dark.png` | Highlights overview with named colours | README gallery (dark) |
| 31 | `saved-searches-light.png`, `saved-searches-dark.png` | Saved searches list in the Bible search | docs |
| 32 | `personal-book-light.png`, `personal-book-dark.png` | Personal book with the reference hover preview | docs |
| 33 | `verse-history-light.png`, `verse-history-dark.png` | Back/forward menu of recent places in the reader | docs |
| 34 | `book-builder-light.png`, `book-builder-dark.png` | Book builder with PDF preview | README gallery (light), README.de |
| 35 | `visual-filter-light.png`, `visual-filter-dark.png` | Visual filter "Verbs by tense" in the interlinear view | docs |
| 36 | `translation-chart-light.png`, `translation-chart-dark.png` | Translation chart with reverse donut and verse list | docs |
| 37 | `undo-history-light.png`, `undo-history-dark.png` | Undo history panel | docs |
| 38 | `backup-light.png`, `backup-dark.png` | Full backup dialog | docs |
| 39 | `notes-links-light.png`, `notes-links-dark.png` | Note with `[[…]]` links and the "Linked from" column (0.4.0) | docs |
| 40 | `reader-your-notes-light.png`, `reader-your-notes-dark.png` | Context rail at John 1:1 with "In your notes" (0.4.0) | docs |
| 41 | `settings-mirror-light.png`, `settings-mirror-dark.png` | Settings › General › Markdown folder (0.4.0) | docs |
| 42 | `focus-mode-light.png`, `focus-mode-dark.png` | Focus mode: the reader alone, without bars | docs |
| 43 | `lexica-greek-light.png` | Word study G3056 (λόγος) with the full lexica open: Abbott-Smith and LSJ (0.4.0) | README gallery, websites |
| 44 | `lexica-hebrew-dark.png` | Word study H430 (אֱלֹהִים) with the full BDB entry (0.4.0) | websites |
| 45 | `about-open-data-light.png` | Settings › About › Open data: sources, licences and attributions (0.4.0) | docs, websites |
| 46 | `crossrefs-light.png` | Cross references (TSK) at John 1:1 next to the reader (0.4.0) | websites |
| 47 | `atlas-light.png` | Bible atlas with the places of Acts 13 next to the reader (0.4.0) | README gallery, websites |
| 48 | `atlas-socinian-dark.png` | Bible atlas with the Socinian places in Poland, Raków selected (0.4.0) | websites |
| 49 | `synopsis-light.png` | Gospel synopsis at Mark 10:18 (0.4.0) | websites |
| 50 | `topical-light.png` | Topical index (Nave) with a topic and its verses (0.4.0) | websites |
| 51 | `quotes-light.png` | Old Testament quotations in the New Testament at Heb 1:8 (0.4.0) | websites |
| 52 | `timeline-light.png` | Interpretation timeline at John 1:1 with church-father witnesses before Nicaea (0.4.0) | README gallery, websites |
| 53 | `witnesses-key-light.png` | Text witnesses › Key passages, 1 Tim 3:16 with its readings (0.4.0) | websites |
| 54 | `modules-catalog-light.png` | Modules › Catalogue: the offline list of free modules with filters (0.4.0) | websites |
| 55 | `modules-import-light.png` | Modules › Installed: drop zone with the import formats and an imported Markdown book (0.4.0) | websites |
| 56 | `search-bible-light.png` | Bible search with hit distribution next to the reader | websites |
| 57 | `settings-sync-light.png` | Settings › Sync: linked sync file with three devices (demo data, 0.4.0) | docs, websites |
| 58 | `live-studio-dark.png` | Live Studio: scenes, layers, the picture with John 3:16 (BSB) as a lower third, audio mixer, controls, Bible dock (1.0.0) | websites |
| 59 | `live-canvas-portrait-light.png` | Live Studio: the same scene in 9:16 with the area TikTok's controls cover, verse layer selected (1.0.0) | websites |
| 60 | `live-destinations-light.png` | Live Studio: Destinations with YouTube, TikTok and an own server, and Output formats (1.0.0) | websites |
| 61 | `live-mixer-filters-dark.png` | Live Studio: audio mixer and the filter chain of one channel (1.0.0) | websites |
| 62 | `live-templates-light.png` | Live Studio: gallery of scene templates (1.0.0) | websites |
| 63 | `live-word-card-dark.png` | Live Studio: word card of ἀγάπη on air, run sheet with five entries (1.0.0) | websites |
| 64 | `on-air-panel-light.png` | On air panel next to the reader at John 3 (1.0.0) | websites |
| 65 | `split-view-light.png` | One reader in three panes at John 1: BSB, KJV interlinear, Nestle 1904 (1.0.0) | websites |
| 66 | `split-differences-dark.png` | Two panes at Romans 8 with the differences of the KJV from the BSB marked (1.0.0) | websites |
| 67 | `audiobooks-shelf-light.png` | Audiobook shelf with five books (1.0.0) | websites |
| 68 | `audiobook-page-dark.png` | Page of an audiobook with chapters, playing; the player in the top bar (1.0.0) | websites |
| 69 | `audiobook-statistics-light.png` | Listening time of the last 30 days (1.0.0) | websites |
| 70 | `command-box-light.png` | Command box with the query "ecclesia" (1.0.0) | websites |
| 71 | `workspace-templates-light.png` | Gallery of workspace templates, Exegesis selected (1.0.0) | websites |
| 72 | `wordstudy-report-light.png` | Word-study report for G26 (ἀγάπη) next to the reader at 1 Corinthians 13 (1.0.0) | websites |
| 73 | `dossier-read-aloud-light.png` | Dispute dossier on John 1:1 read aloud, spoken word marked (1.0.0) | websites |

`"demoSync": true` in `shots.json` makes `scripts/shots.mjs` put a demo sync file with two other devices into `~/Dropbox` of the throw-away home (shot 57).

`"demoAudiobooks": true` puts silent audio files with the tags of published audiobooks, and a sync file with made-up listening time, into the throw-away home (shots 67–69, `scripts/shots-audiobooks.mjs`, needs ffmpeg). Playback runs without the sound card, and read aloud speaks at volume 0. A page that reads aloud never comes to rest, so its steps limit the waiting with `settle` (shot 73).

Shots 58–64 open the Live Studio window (`demo.openLive`, `src/app/shots/demo.ts`). A `live` step runs its steps inside that window (`src/app/shots/live.ts`, loaded through the QA hook of debug builds). Never use a real camera, microphone, stream key or account there: the picture is drawn (`src/app/shots/still.svg`), the mixer channels are test tones, and the destinations exist only in the window.

Shots 26 and 27 are composed from window captures (`compose` in `shots.json`); the real desktop is never captured.
