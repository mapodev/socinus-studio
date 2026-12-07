# Screenshots

Images used by [`README.md`](../../README.md), [`README.de.md`](../../README.de.md), the GitHub release page and the websites. This list says which screenshots to take; files that do not exist yet show as broken images in the READMEs.

## How to take them

- Release build or `npm run tauri dev` with the full content packages (`content/`), main window at **1440 × 900** points, Retina (2×) PNG.
- Capture only the window, without shadow: `screencapture -o -l <window id> <file>.png` (window id from `osascript -e 'tell application "System Events" to …'` or the Screenshot app with Space for window mode).
- WebKit trap: shell captures can come out dark if the window has not painted. Bring the window to the front and wait until the text is visible before capturing.
- **No personal data:** use a fresh profile (or a copy of the app data folder) with demo notes only; no real names, mail addresses or private notes. The quick-lookup shot shows another app behind the popup: use a neutral text editor with a sample text.
- Interface language **English** unless the name ends in `-de`. Theme as given by the suffix (`-light`, `-cream`, `-dark`, `-black`); set it with the switch in the title bar.
- Keep each file below about 600 KB (`pngquant --quality 80-95` or `oxipng -o 4` if needed).

## List

| # | File | What to show | Used in |
|---|---|---|---|
| 1 | `reader-parallel-light.png` | Reader at John 1:1–18 in parallel: Luther 1912 · Racovian NT 1630 · Nestle 1904; context rail open on John 1:1 ("Socinians on this verse", 1630 note, dossier link); heat marks visible | README hero |
| 2 | `reader-parallel-cream.png` | Same view in the cream evening theme | README gallery |
| 3 | `reader-parallel-dark.png` | Same view in the dark theme | Release page |
| 4 | `home-light.png` | Start page: one box with "Joh 1,1" typed and suggestions open, Today card, tiles | README gallery |
| 5 | `wordstudy-dark.png` | Word study G26 (ἀγάπη): key figures, distribution chart, renderings per edition, concordance | README gallery |
| 6 | `guide-light.png` | Passage guide John 1:1: original words, key words, "What did the Socinians say?" grouped by work | README gallery |
| 7 | `search-meaning-light.png` | Search, Meaning tab, query "Trinity": verses without the word, cited answer with three excerpts and sources | README gallery |
| 8 | `dossier-light.png` | Dispute dossier on John 1:1 (or John 10:30): question, received reading, Socinian answer with argument types, key words | README gallery |
| 9 | `drill-dark.png` | Objection trainer: one card with the argument shown and the four grade buttons | Release page |
| 10 | `rebuttal-light.png` | Rebuttal builder: pasted verse list (John 1:1; John 10:30; 1 John 5:7; Tit 2:13) and the generated response | Release page |
| 11 | `witnesses-light.png` | Witness view at 1 Tim 3:16: Greek chapter with witness marks, the explained variant | README gallery |
| 12 | `constructions-dark.png` | Construction finder, preset Granville Sharp (strict), hit Tit 2:13 selected with rule and caveats | Release page |
| 13 | `study-light.png` | Bible study builder on James 1:19–27 with questions and a Racovian Catechism question | README gallery |
| 14 | `sermon-light.png` | Sermon editor: outline with passages, "Slides" and "Handout" buttons | Release page |
| 15 | `slides-presenter-dark.png` | Presenter view: current and next slide, notes, timer (theme "Socinus") | README gallery |
| 16 | `pdf-readers-edition-light.png` | PDF panel with the reader's edition preview (Greek John 1 with gloss footnotes) | README gallery |
| 17 | `share-card.png` | A share card of John 3:16, style Paper, square (export from the Share panel, not a window capture) | Release page, websites |
| 18 | `work-reader-light.png` | Work reader: a section of Sozzini's *De Iesu Christo Servatore* (English) with TOC, footnotes in the margin and a verse popover | README gallery |
| 19 | `sessions-two-windows.png` | Two session windows side by side (one reader + guide, one word study), named sessions in the title bars; desktop crop | Release page |
| 20 | `quick-lookup.png` | Quick-lookup popup over a text editor, "Röm 8,28" typed with preview | README gallery |
| 21 | `persons-light.png` | Persons & history: Fausto Sozzini's life picture with portrait and timeline | Release page |
| 22 | `settings-ai-light.png` | Settings › AI access (MCP), switches off, client snippets visible | docs/MCP.md |
| 23 | `reader-black.png` | Reader in the black theme, verse per line | Release page |
| 24 | `wordstudy-charts-light.png` | Word study G26, section "Meanings and use" with the meaning donut and one slice selected (concordance filtered) | Release page |
| 25 | `refaudit-light.png` | Reference auditor with a sample manuscript containing Latin references (`Ioan. 1. v. 1`, `Psal. 110`) and a few flagged entries | Release page |
| 26 | `home-de-light.png` | Start page with the German interface ("Sozzini Studio") | README.de |
| 27 | `reader-parallel-de-light.png` | Shot 1 with the German interface | README.de hero |

## Status

All screenshots are still to be taken (planned for the morning of 2026-12-08). When adding them, check that the image links in both READMEs resolve.
