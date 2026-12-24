# AI access through MCP

Socinus Studio contains an MCP server (Model Context Protocol). AI clients such as Claude Desktop,
Claude Code, Cursor or VS Code can use it to look up Bible passages, the Hebrew/Greek lexicon, the
original text, cross references, dispute dossiers and the Socinian works, always with exact
citations. With the user's permission they can also work in the app: highlight verses, write notes,
documents, Bible studies and sermons, fill verse lists, bookmarks, memory verses and prayer lists,
build topic paths, quizzes and own cross references, keep the reading progress and the preaching log,
create slide decks, export PDFs and open passages in the running app.

The server is the installed program itself, started with `--mcp`. It speaks JSON-RPC 2.0 over
stdio, opens no window and does not start the Tauri event loop. The protocol layer is
[`rmcp`](https://crates.io/crates/rmcp), the official Rust SDK (Apache-2.0).

## Turning it on

Access is **off by default**. In Socinus Studio, open **Settings → AI access (MCP)** (German UI:
*Einstellungen → KI-Zugriff (MCP)*):

- **Allow AI access** turns all tools on. While it is off, clients can still connect and list the
  tools, but every call returns a message asking the user to enable access.
- **Notes and highlights** additionally allows `my_notes`, `my_highlights` and the reading tools of
  the study data ([Study data](#study-data): verse lists, topic paths, illustrations, sermon
  outlines, preaching log, trainer, quizzes, own cross references and chains, reading progress).
  These tools only read and are off by default.
- **Allow changes to my data** allows the write tools (see [Acting tools](#acting-tools)). Off by
  default.
- **Allow controlling the app** allows `open_in_app` and `export_pdf`. Off by default.

The last three need **Allow AI access** as well; switching AI access off also switches the two
acting permissions off. While a switch is off, the tools stay listed and a call returns a message
that names the switch to turn on.

All switches live in `mcp.json` in the app data directory (`enabled`, `userData`, `allowWrite`,
`allowControl`). The server reads the file on every call, so a change applies immediately, even to
clients that are already running.

## Setup per client

The settings panel shows ready-to-copy snippets containing the absolute path of the installed
program. Typical paths:

| OS | Program |
| --- | --- |
| macOS | `/Applications/Socinus Studio.app/Contents/MacOS/sozzini-studio` |
| Windows | `C:\Program Files\Socinus Studio\sozzini-studio.exe` |
| Linux | `/usr/bin/sozzini-studio` (deb/rpm) or the AppImage path |

### Claude Desktop

Click **Add to Claude Desktop** and confirm, then restart Claude Desktop. The app merges this entry
into `claude_desktop_config.json` and keeps all other entries. Before writing, it saves a copy of
the existing file as `claude_desktop_config.json.bak-<unix time>`. A file that is not valid JSON is
left untouched.

```json
{
  "mcpServers": {
    "socinus-studio": { "command": "/Applications/Socinus Studio.app/Contents/MacOS/sozzini-studio", "args": ["--mcp"] }
  }
}
```

The Mac App Store edition has no **Add to Claude Desktop** button: the App Sandbox does not let it
write another app's configuration. Paste the entry above in Claude Desktop (Settings › Developer ›
Edit Config) instead. The server then runs in the same sandbox as the app ([`STORES.md`](STORES.md)).

The file is at `~/Library/Application Support/Claude/` on macOS, `%APPDATA%\Claude\` on Windows and
`~/.config/Claude/` on Linux.

### Claude Code

```sh
claude mcp add socinus-studio -- "/Applications/Socinus Studio.app/Contents/MacOS/sozzini-studio" --mcp
```

### Cursor, Windsurf and other `mcpServers` clients

Use the same JSON as for Claude Desktop, for example in `~/.cursor/mcp.json`.

### VS Code

`.vscode/mcp.json` (workspace) or the user-level MCP configuration:

```json
{ "servers": { "socinus-studio": { "type": "stdio", "command": "<program>", "args": ["--mcp"] } } }
```

### Any other client

Start `"<program>" --mcp` as a stdio server.

## Content and protection

The server opens the same encrypted packages as the app: from `SOZZINI_CONTENT_DIR` if set,
otherwise from the resource directory of the installed bundle. Every tool calls the same Rust
functions as the app's commands, so the protection layer (`src-tauri/src/guard/`) applies
unchanged:

- **Free texts** (Luther 1912, KJV, BSB, Elberfelder 1905, Biblia Gdańska, Septuagint and the
  public-domain editions of `bibles.szdb`, lexicon) are returned per passage. A call can return at
  most **3 chapters** and 24,000 characters of verse text.
- **Racovian NT 1630:** a free edition like LUT1912 since 2026-12-14 (`docs/adr/0010-rnt1630-free.md`):
  the same per-call limits as the other editions (3 chapters, 24,000 characters), no export-rule
  counting, no truncation.
- **Works:** search results and passage lists return short excerpts of at most 300 characters,
  at most 5–8 per call. Excerpts are counted by the read throttle (`guard::check_read`).
  `get_quote` returns one quote of at most 1,200 characters from a single section and goes
  through `check_export`.
- **Excerpts are exports too.** Every protected character a tool hands to the AI client (work
  excerpts, catechism questions, echoes, works hits of saved searches) is also charged to the export budget
  (`guard::check_export_chars`, units of 600 characters), so paging through search results ends at
  the same hourly and daily limit as asking for quotes.
- **Rate limits are shared with the app.** The app and the server are separate processes. They
  share one budget through the HMAC-protected `guard.state` file in the app data directory: before
  each check, a process reloads the file under a file lock. When the budget runs out, the tool
  returns the pause message, for example "Export pause: … Please try again in 12 minutes."
- No tool accepts SQL. No tool returns whole works, databases, files or key material. Every tool
  result is capped at 40,000 characters.

Every quote carries an exact citation:

- **Works:** author, work, section, block and language, plus `workId`, `sectionId` and `block` for
  `get_quote`.
- **Bible text:** reference and edition code and title.

Results also include `socinusstudio://` links in the scheme of FEATURES N45:

- `socinusstudio://ref/John.3.16-John.3.18?edition=KJV`
- `socinusstudio://word/G26`
- `socinusstudio://work/<slug>?lang=de&section=<id>#block-<id>`
- `socinusstudio://dossier/<id>`

## Call log

The server appends each call to `mcp-log.jsonl` in the app data directory. An entry records the
time, the tool, its shortened arguments, success or error, the number of characters returned and
the client name. The returned text is never logged. The file keeps the last 200–400 entries. The
settings panel shows the most recent calls and can clear the log.

## Tools

The tools in this table only read. Arguments named `lang` take `de`, `en` or `pl` and control book names,
reference notation and which work editions are searched.

References can be written in German, English or Polish notation:

- German: `Joh 3,16-18`, `1. Kor 13`, `Röm 3,21-4,8`, `Joh 3,16.18`
- English: `John 3:16`, `1 John 4:8`, `I Cor 13:4-7`
- Polish: `J 3,16`, `1 Kor 13,4`, `Ewangelia według Jana 1,14`
- OSIS: `John.3.16`

Separate several references with `;`.

| Tool | Arguments | Returns |
| --- | --- | --- |
| `bible_passage` | `reference`, `edition?`, `lang?` | Verses with citation and link. The default edition is LUT1912 for `de`, BSB for `en` and PLBG for `pl`. RNT1630 behaves like any free edition. |
| `bible_search` | `query`, `edition?`, `limit?` (≤ 30), `lang?` | Matching verses. Search words are combined with AND; the syntax supports `"phrase"`, `prefix*`, `-excluded` and `a OR b`. |
| `compare_editions` | `reference` (≤ 1 chapter), `editions[]` (≤ 6) | The passage side by side, up to 40 verses per edition. |
| `list_editions` | — | Code, title, language, licence, testaments and protection of each edition. |
| `word_study` | `strong` or `lemma`, `lang?` | Lexicon summary, occurrences, books, renderings per edition, morphology, forms, and the works citing verses with the word (titles and ids). A lemma also matches without diacritics, so `agape` finds `agapē`. |
| `lexicon_entry` | `strong`, `lang?` | Lemma, transliteration, pronunciation, and gloss and definition in de/en/pl. |
| `original_text` | `reference` (≤ 1 chapter), `lang?` | Hebrew or Greek words (TR) with Strong number, lemma, transliteration, gloss and morphology. |
| `cross_references` | `reference` (≤ 3 chapters), `edition?`, `lang?` | Cross references from the Treasury of Scripture Knowledge (TSK) with a preview of each target. |
| `passage_guide` | `reference` (≤ 3 chapters), `lang?` | Current outline headings, rare key words, repeated words and phrases, dossiers, the number of cross references, and 3 work excerpts. |
| `search_works` | `query`, `lang?`, `author?`, `limit?` (≤ 8) | Full-text hits in the works as cited excerpts of ≤ 300 characters, plus hit counts per work. |
| `get_quote` | `work` (id or slug), `block`, `section?`, `following?` (≤ 5), `lang?` | One quote of ≤ 1,200 characters from one section, with citation. |
| `meaning_search` | `query`, `scope?` (`bible`, `works` or `all`), `lang?`, `limit?` (≤ 10) | Verses and work paragraphs closest in meaning (semantic index), with cited excerpts. |
| `cited_answer` | `question`, `lang?`, `cursor?`, `scope?` | Up to 3 verbatim excerpts with citations, plus related verses. The answer is extractive: no generated text. `scope` limits the excerpts: `{"kind": "author", "author": …}` (name as in `list_authors`), `{"kind": "work", "workId": …}`, `{"kind": "works", "workIds": […]}` (1–50) or `{"kind": "years", "from": …, "to": …}` (1000–2100); unknown works or authors are refused, the limits per answer stay the same. `scopeWorks` in the result is the number of works searched. |
| `socinians_on_verse` | `reference`, `lang?`, `offset?` | Ranked work passages citing the verse or range, 5 per call. |
| `dispute_dossier` | `id?` or `reference?`, `lang?` | Without arguments, all 63 dossiers. Otherwise the dossier with its question, work excerpts and catechism questions. |
| `catechism_on_verse` | `reference`, `lang?` | Questions of the Racovian Catechism that cite the passage. To read a question with its answer, call `get_quote` with the question's block and `following`. |
| `list_works` | `lang?`, `author?`, `limit?` (≤ 400) | Catalogue metadata: id, slug, language, title, author and year. |
| `list_authors` | — | Authors with the number of works and their languages. |
| `my_notes` | `query?`, `limit?` | The user's notes and note documents, read-only. Requires the second switch. |
| `my_highlights` | `reference?`, `limit?` | The user's highlights as references and colours, without text. Requires the second switch. |
| `library_echoes` | `work` + `block`, or `text` (≤ 2,000 characters); `sameAuthor?`, `scope?`, `cursor?`, `limit?` (≤ 20), `lang?` | Echoes in the library: paragraphs of other authors' works similar to a work paragraph or a text, as cited excerpts of ≤ 300 characters with similarity, shared references and shared words. Same function and bounds as the app (`commands::echoes`: ≤ 2 per work, one per section, ≤ 20 per call, ≤ 30 per source); every excerpt is charged to the read throttle there, exactly as in the app. |

## Acting tools

Every acting tool is listed in `tools/list` (annotated `readOnlyHint: false`; `remove_highlights`
also `destructiveHint: true`) and refuses to run until its switch is on.

**Same path as the app.** The write tools call the same `user::*` model functions as the app's
commands, inside `user::undo::action`, on a connection opened with `user::open_db`. So they get the
same validation and schema triggers, the undo journal and the sync capture (both TEMP triggers that
`open_db` installs). Each call is **one entry in the undo history**, labelled "AI (MCP): …" (label
keys `undo.mcp.*`, arg `origin: "mcp"`): the user undoes it with Edit → Undo or in the History
panel. Every result names the ids it created or changed, the undo entry (`undoEntry`) and whether
the running app was told (`appRefreshed`).

**Limits.** At most 500 verses and 50 passages per highlight call; at most 50 ids, passages or
questions and 100 sermon points per call; texts up to 50,000 characters.

| Tool | Switch | Arguments | Does |
| --- | --- | --- | --- |
| `list_highlight_colors` | notes *or* changes | — | Colours (`yellow`, `green`, `teal`, `blue`, `violet`), styles (`fill`, `underline`) and the user's category name per colour. |
| `my_lists` | notes *or* changes | — | Ids and names of verse lists, prayer lists, bookmark categories, memory decks, reading plans in progress, document folders and slide decks. |
| `highlight_verses` | changes | `reference`, `color?` or `category?`, `style?`, `edition?`, `lang?` | One highlight per passage; a whole chapter is stored as its first to last verse. Without `edition` the highlight shows in every edition. Identical highlights are skipped. |
| `remove_highlights` | changes | `ids[]` or `reference` (+ `color?`) | Deletes up to 50 highlights. |
| `add_note` | changes | `reference` (one passage), `text`, `tags?`, `edition?` | Note at the passage. |
| `update_note` | changes | `id`, `text`, `mode?` (`replace`/`append`), `tags?` | Changes a note; tags are kept unless given. |
| `create_note_document` | changes | `title`, `text`, `tags?` | Note document. `text` lines starting with `#`/`##`/`###`, `-`/`*`, `1.` and `>` become headings, bullets, numbered points and quotes. |
| `append_to_document` | changes | `id`, `text` | Appends blocks to a note document (not to studies or sermons). |
| `add_bookmark` | changes | `reference`, `label?`, `category?` (name or id) | Bookmark (bookmark categories of `user::bookmarks`). |
| `create_verse_list` | changes | `name`, `description?`, `references?` | Verse list with up to 50 passages. |
| `add_to_verse_list` | changes | `list` (id or name), `references`, `label?` | Adds passages to a list. |
| `create_study` | changes | `title`, `reference`, `questions[]` (`text`, `answer?`, `section?` = observe/interpret/apply/own), `edition?`, `intro?`, `noteLines?` | Bible study (`note_document` kind `study`), checked by `user::structured`. |
| `create_sermon` | changes | `title`, `points[]` (`text`, `level?` 0–3, `kind?`, `references?`), `reference?`, `edition?` | Sermon outline (kind `sermon`). |
| `create_slide_deck` | changes | `title`, `subtitle?`, `reference?`, `edition?`, `outline[]?` | Deck file in `slides/` (title, outline and verse slides of a free edition, ≤ 3 chapters / 150 verses; protected editions are refused). Saved through `slides::save_deck_in`, which strips protected text. **Not in the undo history**: decks are files; the user deletes a deck in the Slides panel. |
| `add_memory_verse` | changes | `reference` (≤ 30 verses), `edition?`, `deck?` | Memory verse, due today. |
| `add_prayer_item` | changes | `title`, `text?`, `list?` (id or name; a new name creates the list), `schedule?`, `references?` | Prayer entry. |
| `set_reading_plan_day` | changes | `plan`, `day`, `done?` | Marks a day of a plan the user has started. As in the app (`user_plan_mark`), the chapters the day finishes count in the reading progress in the same undo step and go again when the day is unticked. Bundled plans take their days from `plans.json`; custom plans (`u-…`) from their stored spec through `custom_plans::generate_days`, the Rust port of the UI's generator (`generate.ts`, spec v1; both pin the same golden digests). A spec this version cannot read stores only the tick. |
| `open_in_app` | control | exactly one of `reference` (+ `edition`), `strong`, `work` (+ `block`), `dossier`, `documentId`, `search` (+ `scope`) | Opens the target in the running app (see below). |
| `export_pdf` | control | `reference` (+ `editions[]` ≤ 3, `crossReferences?`, `title?`) or `documentId` (+ `leader?`); `path?`, `paper?`, `lang?` | Typesets a PDF (see below) and returns its path. |

## Study data

The tools for the study features of 0.4/0.5 (FEATURES B7, `src-tauri/src/mcp/study.rs`). They call
the same model functions as the app's commands (`user::lists`, `user::topicpaths`,
`user::illustrations`, `user::preaching`, `user::trainer`, `user::quiz`, `user::crosslinks`,
`user::reading`, the quiz generator `commands::quiz::generate`). Reading needs **Notes and
highlights**; changing needs **Allow changes to my data**, and every change is one undo entry
"AI (MCP): …" like the other acting tools (`undoEntry`, `appRefreshed` in the result).

**Checked input.** Every argument is checked against the tool's input schema before anything is
read: unknown fields are refused (also inside stations and rules), as are wrong types, texts over
their length, numbers out of range and lists over their size. No tool takes SQL, a file path or a
folder; text that looks like SQL is stored as plain text. **Bounded output.** Lists come in pages
(`offset`, `limit`, `next`; at most 20–100 rows), long own texts are cut (600 characters in lists,
4,000 for one item). Results hold references, counts and the user's own words; quiz verses come
from free editions only.

| Tool | Switch | Arguments | Does |
| --- | --- | --- | --- |
| `verse_list` | notes | `list` (id or name) or `smartList` (id); `offset?`, `limit?` (≤ 100), `lang?` | A verse list in display order: headings and entries (reference, label, note), or the passages of a smart list (≤ 500, references only). Highlight and tag rules read the user's data; author rules and saved Bible/Strong searches need the content packages: a search rule runs through `commands::search` in its saved edition and scope, page by page as the app's `evaluateRule` (`edition` in the result). Grammar searches run in the app only. |
| `topic_paths` | notes | `id?`, `offset?`, `limit?` (≤ 50) | The own topic paths, or one path with its stations (passage, work passage, dossier, word, commentary, question). |
| `illustrations` | notes | `id?` or `query?`, `tag?`, `reference?`; `offset?`, `limit?` (≤ 20) | The illustration library: search, or one illustration. |
| `sermon_outline` | notes | `documentId`, `part?` (`outline`/`runSheet`), `offset?`, `limit?` (≤ 50) | A sermon's outline (points with level, kind, passages) or its run sheet (cues with kind, title, planned seconds, passages). |
| `preaching_log` | notes | `id?` or `reference?`; `offset?`, `limit?` (≤ 50) | Entries newest first (date, kind, title, place, passages), optionally on a passage; one entry with its time marks. |
| `trainer_stats` | notes | — | Trainer decks with their source, card statistics (total, due today, learned, lapses), practice of the last 60 days, parsing results, goal. |
| `quizzes` | notes | `id?`, `offset?`, `limit?` (≤ 20) | The quizzes, or one quiz with its questions (prompt, options, answer, passage). |
| `own_cross_references` | notes | `reference` (one passage), `limit?` (≤ 100) | Own links touching the passage in both directions, and the chains it belongs to with its step. |
| `chain` | notes | `id?`, `offset?`, `limit?` (≤ 100) | The chains, or one chain walked step by step. |
| `saved_searches` | notes | `id?`, `offset?`, `limit?` (≤ 50), `lang?` | Without `id`: the saved searches (name, tab, query, the filters that matter, how they run), paged. With `id`: the search run now through the app's search functions — `bible` and `strong` as verse references with `canonId` and link (no verse text; `total` on the first page, `next`), in the saved edition (default by `lang`) and scope; `works` as cited excerpts of ≤ 300 characters (≤ 8 per call, `next`; every excerpt charged to `guard::check_read` inside `commands::search::work_search`, as in the app); `meaning` as verses and cited excerpts (`semantic::concept_search_in`, ≤ 8). `grammar` searches run in the app only (their builder lives in the UI). The query is read with the agent syntax of `bible_search`. |
| `memory_verses` | notes | `deck?`, `due?`, `offset?`, `limit?` (≤ 50), `lang?` | The memory verses due first (reference, edition, deck, status new/due/learning/learned, due date, interval, reviews, lapses, last practised) and the counts; no verse text. `due: true` = only those to practise today (`memory::due`). |
| `reading_progress` | notes | `book?`, `period?` (`all`/`year`/`30days`), `edition?` | Chapters read of 1,189 (per testament and book), readings, reading days, streaks, read works (≤ 20, catalogue titles); with `book` its chapters with counts. |
| `set_verse_list_note` | changes | `itemId`, `note` (≤ 4,000) | The longer note of a verse list entry (`undo.mcp.list-note`). |
| `add_verse_list_heading` | changes | `list`, `title`, `before?` | A section heading in a verse list (`undo.mcp.list-heading`). |
| `create_smart_list` | changes | `name`, `rule` (`{kind: highlight, colors}`, `{kind: tag, tag}` or `{kind: author, author}`) | A smart list, checked by `lists::Rule::validate` (`undo.mcp.smart-create`). Search rules are made in the app's search. |
| `create_topic_path` | changes | `title`, `intro?`, `stations[]?` (≤ 50; each one of `reference`, `dossier`, `strong`, plus `title?`, `comment?`, `question?`) | An own topic path (`undo.mcp.topicpath-create`). |
| `add_topic_path_station` | changes | `path`, `station`, `position?` | One more station (`undo.mcp.topicpath-station`). |
| `create_illustration` | changes | `title`, `kind?`, `body?`, `source?`, `tags?` (≤ 20), `references?` (≤ 20) | An entry of the illustration library (`undo.mcp.illustration`). |
| `add_preaching_log_entry` | changes | `title`, `date` (YYYY-MM-DD), `place?`, `references?` | A manual preaching log entry (`undo.mcp.preaching`). |
| `create_quiz_draft` | changes | `title`, `reference` (≤ 20 passages), `edition?`, `kinds?`, `count?` (≤ 50) | A quiz draft from the app's generator in a free edition (`undo.mcp.quiz`); needs the content packages. |
| `create_cross_reference` | changes | `from`, `to` (one passage each), `kind?`, `label?`, `note?` | An own cross reference; the same link in either direction is not added twice (`undo.mcp.crosslink`). |
| `delete_cross_reference` | changes | `id` | Deletes an own cross reference (`undo.mcp.crosslink-delete`; `destructiveHint`). |
| `create_chain` | changes | `title`, `intro?`, `passages[]?` (≤ 50; each `reference` and `note?`) | A chain of passages through `crosslinks::create_chain` (`undo.mcp.chain-create`). |
| `update_chain` | changes | `id`, `title?`, `intro?` (at least one) | Renames a chain or changes its introduction (`undo.mcp.chain-edit`). |
| `delete_chain` | changes | `id` | Deletes a chain with its steps (`undo.mcp.chain-delete`; `destructiveHint`). |
| `add_chain_passage` | changes | `chain`, `reference` (one passage), `note?`, `position?` | One more step, at the end or at `position` (`undo.mcp.chain-add`). |
| `update_chain_passage` | changes | `memberId`, `reference?`, `note?` | Changes the passage or note of a step (`undo.mcp.chain-step`). |
| `remove_chain_passage` | changes | `memberId` | Removes a step (`undo.mcp.chain-remove`; `destructiveHint`). |
| `reorder_chain` | changes | `chain`, `memberIds[]` (every step once, ≤ 300) | New order of the steps (`undo.mcp.chain-reorder`). |
| `review_memory_verse` | changes | `id`, `grade` (`again`/`hard`/`good`/`easy`) | Records one practice: the next state comes from `memory::review`, the Rust port of the panel's SM-2 (`sm2.ts` via `toReview`; pinned by the same states in `practice.test.ts` and `memory.rs`), stored with `memory::grade` (`undo.mcp.memory-review`, one entry per review). |
| `remove_memory_verses` | changes | `ids[]` (≤ 100) | Removes memory verses with their state; unknown ids are reported (`undo.mcp.memory-remove`; `destructiveHint`). |
| `add_run_sheet_cue` | changes | `documentId` (a sermon), `kind` (song/prayer/reading/point/illustration/announcement), `title`, `plannedSeconds?` (default by kind; ≤ 4 h), `notes?`, `references?` (≤ 12), `position?` | A cue of the sermon's run sheet (one is made when the sermon has none). The sermon document is saved through `model::update_document`, which checks the sheet again (`user::structured`, ≤ 200 cues) (`undo.mcp.cue-add`). |
| `update_run_sheet_cue` | changes | `documentId`, `cueId`, any of `kind`, `title`, `plannedSeconds` (then `fixed`: kept when the app rebuilds the sheet, as `updateCue`), `notes`, `references`, `position` | Changes or moves a cue (`undo.mcp.cue-edit`). |
| `remove_run_sheet_cue` | changes | `documentId`, `cueId` | Removes a cue (`undo.mcp.cue-remove`; `destructiveHint`). |
| `mark_chapters_read` | changes | `reference` (≤ 50 passages, ≤ 1,189 chapters), `edition?` | Marks the chapters the passages touch as read now (`undo.mcp.reading-mark`). |
| `unmark_chapters_read` | changes | `reference` | Removes every reading of those chapters (`undo.mcp.reading-unmark`; `destructiveHint`). |

Chains and own cross references sync (format 1.2): the chain tools change them through the same
`user::crosslinks` functions as the app on a connection with the sync capture, so the next sync
cycle sends them like a change made in the app.

Not offered: editing or deleting existing topic paths, illustrations, preaching log entries and
quizzes (the app does that), vocabulary trainer reviews (they are practice in the app), building a run sheet from the outline
(the UI's timing model does that; cues can be added and changed), and the start tasks and focus mode (window
state, not user data).

**PDF export runs in Rust**, as in the app: `pdf::data::build` in `Mode::Export`, Typst, then the
file. Passages use the study-folder template (one edition) or the comparison template (2–3
editions), at most 40 chapters; documents use the `document`, `handout` (Bible study) or `sermon`
template (embedded dispute dossiers are left out). Protected text is counted by
`guard::check_export` with kind `Pdf`, exactly like the app's PDF panel: export rule v2 (40
chapters, 30,000 characters, 25 % of a work per action) and the hourly and daily budget shared with
the app. The result reports `truncated`/`limited` when the rule cut text. The file goes to
`~/Documents/Socinus Studio/` or to `path`, which must lie inside the user's home folder (`~/…`;
relative paths are taken inside the default folder; no `..`, not into the app data directory). An
existing file is never overwritten: the name gets ` (2)`, ` (3)` ….

**Open in app** builds a `socinusstudio://` link and hands it to the running app (below). The app
treats it like a link opened in the OS: the deep-link throttle and the frontend's link parser apply,
and passages or works may first show an "Open" button because the app asks before it loads
protected text. If the app is not running, the tool says so and nothing is queued.

## The running app and concurrent access

The MCP server and the app are separate processes that share the app data directory.

**Bridge (`mcp-bridge/`).** While the app runs it holds an exclusive lock on
`mcp-bridge/app.lock` (taken in `deeplink::install`, released when the process ends). The server
checks the lock with a shared try-lock to learn whether the app runs. After a write it drops a small
request file (`changed {areas}`), after `open_in_app` an `open {url}` request; each is written to a
temporary file and renamed. The app polls the folder every 400 ms, deletes what it reads, drops
requests older than 60 s, and

- emits `user-data-changed {area}` per area and `undo-changed`, the same events as its own
  commands, so panels, menus and the History panel refresh without a restart;
- passes links to `deeplink::deliver` (study-pack paths are refused).

When the app is not running, the server writes nothing, and the app clears the folder when it
starts, so nothing old acts later.

**user.db.** The app keeps its connection open; the server opens a short-lived second connection
per call through `user::open_db` (WAL, `synchronous = FULL`), raises `busy_timeout` to 5 s and lets
its transactions begin `IMMEDIATE`. The write lock is therefore taken, or waited for, before
anything is read or journaled, a write never fails half-way on a stale WAL snapshot, and neither
process blocks the other for longer than one short transaction. The connection is closed after the
call. SQLite's WAL locking keeps the file consistent with both writers.

**Resources** are small catalogues delivered as JSON: `socinusstudio://catalogue/editions`,
`…/works`, `…/authors` and `…/dossiers`.

**Errors:**

- Unknown methods and unknown tools are JSON-RPC errors; unknown methods return `-32601`.
- Problems a user can fix are returned as tool results with `isError: true` and a readable message,
  so the client shows them: access switched off, an invalid reference, a limit reached or a
  reading pause.

## Checking by hand

```sh
cd src-tauri && cargo build --bin sozzini-studio
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"cli","version":"1"}}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  | SOZZINI_CONTENT_DIR=../content target/debug/sozzini-studio --mcp
```

`SOZZINI_DATA_DIR` points the server at a different app data directory, which is useful for
testing without touching the real settings. A debug build never uses the real one anyway: like the
debug app it runs under the identifier `de.mapodev.socinusstudio.dev` (`run_identifier` in `lib.rs`).

## Code

| Path | Contents |
| --- | --- |
| `src-tauri/src/mcp/mod.rs` | Server: `rmcp` handler, stdio entry point, headless content lookup |
| `src-tauri/src/mcp/tools.rs` | Tool definitions and implementations |
| `src-tauri/src/mcp/refs.rs` | Reference parser for DE/EN/PL. The book table and the DE/EN aliases are read from `src/core/bibleref/*.ts` at compile time. |
| `src-tauri/src/mcp/write.rs` | Acting tools: definitions, switches, implementations |
| `src-tauri/src/mcp/study.rs` | Study data tools (FEATURES B7): definitions, schema check, implementations |
| `src-tauri/src/mcp/bridge.rs` | Bridge to the running app (lock, request files, app-side poller) |
| `src-tauri/src/mcp/settings.rs` | `mcp.json`, call log, Claude Desktop entry |
| `src-tauri/src/commands/mcp.rs` | Commands for the settings panel |
| `src-tauri/src/mcp/app.rs` | Commands `mcp_access` / `mcp_set_access` for the acting switches |
| `src/app/undo/mcpTexts.ts` | Undo labels "AI (MCP): …" |
| `src/app/McpSettings.tsx` | Settings panel |
| `src/app/mcpSnippets.ts` | Client snippets |

Tests:

- `cargo test --lib mcp`: protocol round trips over an in-memory pipe, the switches, user data, every
  acting tool (refused while its switch is off; rows written, undo entry `undo.mcp.*` present and
  undoable, sync capture, bridge requests), and, with real packages, every tool plus the guard
  limits and pauses, PDF exports (home-folder rule, no overwrite, export rule cutting work excerpts) and
  slide decks; the study tools (switches, schema checks with unknown fields, SQL in place of ids and
  file paths, paging, undo of every change, reading plan days counting their chapters, echoes
  charged to the read throttle exactly like the app's command, quiz drafts from the generator).
- `cargo test --lib guard`: shared counters between two processes.
