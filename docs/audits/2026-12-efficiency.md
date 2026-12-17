# Efficiency audit, December 2026

Branch `audit/perf`, based on `develop` 7e35858. Scope: the 0.5 roadmap work since 2b14cb3 (echoes, quiz, own cross references and chains, reading progress, sync format 1.2, MCP study tools, RNT edition export, backup with the unread sidecar, perf budgets) and the hot paths (reader chapter load, search, start).

## How it was measured

- Rust: a temporary probe module in the unit-test binary (not committed) timed every step of a chapter load, word lookup, echoes page and sync key read against the real content package, and printed `EXPLAIN QUERY PLAN` for the queries of the hot paths. Medians of 7 runs after a warm-up unless noted.
- Machine: Windows PC, **debug** test build (`cargo test --lib`), target directory and content package on the external drive `D:`, a second worktree building in parallel. Absolute numbers are therefore high and noisy; the before/after pairs were taken in the same build and minutes apart. The release perf gate runs the release profile.
- Query plans: every query of the chapter load, heat marks, cross-reference counts, token Strong numbers, quiz verse ranges, echoes candidates and references uses an index or primary key (no `SCAN`). The temp views `strong` and `morph_code` over the open data package seek both sides by primary key.

## Leads from the brief

### Lead 1: `pdf_name_tree_pointing_to_itself_stays_bounded` takes many seconds

Not the walk. Measured:

| What | Time |
|---|---|
| The test (import of the 1-page PDF) | 6.0 s |
| `pdf_outline_becomes_the_table_of_contents` (no name tree) | 6.1 s |
| A bare run of the test binary (`pdf_child_entry`, exits at once) | 2.9 s |
| The outline with the self-referencing name tree, in-process | 0.02 ms (hayro yields no kid for a node naming itself: 1 visit) |

The PDF reader runs hayro in a child process (ADR 0008); an import starts two (metadata, then pages), and in the unit tests the child is the 120 MB debug test binary started from the external drive: about 3 s per start. The walk itself was still only bounded by its 20,000-visit budget: a tree whose kids share their nodes (16 levels of 8 kids naming the same node) took 20,001 visits (46.7 ms). Fixed with a set of visited node objects (finding F4). In the full suite (1,480 tests in parallel) the same import took 15.8 s and failed its fixed 10 s bound, so the bound now takes `SOZZINI_TIMING_SCALE` like the other timing assertions of the unit tests; the walk itself is held node by node by the new in-process test.

### Lead 2: `budget_first_chapter` and `budget_chapter_switch` over budget

Real cause found and fixed (F2, F3): a chapter load ran several hundred SQL statements, each in its own autocommit read transaction that took the file lock and checked the headers of `bible.szdb` and the attached open data package again (about 50 µs a statement on Windows; `SELECT 1` costs 0.15 µs, a Strong lookup 96 µs alone and 41 µs inside one transaction). The chapter code itself did not change since 2b14cb3; the cost has been there since the words, lexicon summaries and alignments came into the chapter payload (77cdea4 and earlier), and it is far larger on Windows than on the Mac where the budgets were set.

| Budget case (no `SOZZINI_TIMING_SCALE`) | Before | After | Limit |
|---|---|---|---|
| first chapter (John 1, fresh store) | 154 ms | 102 ms | 150 ms |
| chapter switch LUT1912 Psalms 101–115 | ~94 ms (as reported in the brief; failed, so the cases after it did not run) | 44.5 ms | 50 ms |
| chapter switch KJV Matthew | not reached | 43.8 ms | 50 ms |
| chapter switch BSB Romans | not reached | 37.2 ms | 50 ms |
| chapter switch Psalm 119 (176 verses, 1,034 words) | not reached | 90.2 ms | 50 ms |

Psalm 119 stays over the unscaled limit in this debug build (O1). The limits were not loosened. In the full suite run (all tests in parallel) the three chapter walks measured 35.1, 44.8 and 42.5 ms and passed; Psalm 119 94.7 ms.

## Commits

- 16e107e perf(sync): look up keyed rows through their index
- c6054a8 perf(reader): load a chapter in one read transaction
- 6f51b6a perf(import): walk a PDF name tree once per node
- ec87998 perf(wordstudy): choose the lexicon statement once per word list
- 70756b8 perf(echoes): read a page's candidates in one read transaction
- 317fc3a perf(reading): prepare the reading insert once per connection
- 9859a5c test(import): scale the PDF name tree import bound like other timings

## Fixed

| # | Severity | Where | Finding | Before → after | Guard |
|---|---|---|---|---|---|
| F1 | High | `src-tauri/src/sync/studio.rs:185` (`where_key`), `:742` (`row_time`) | A row was looked up by its local key with `CAST(col AS TEXT) = ?` only, which no index serves: every key read scanned the whole table. Joining a sync set reads each chapter's reading-progress record and time by key, so the join was quadratic in the reading history (also `planDay`, `tagLink`, `prayerLog`, `drillCard`, `highlightLabel`). Now each column is compared as itself too (the text parameter takes the column's affinity), the `CAST` keeps the exact match; `row_time` selects the reading kind (partial index) and caches its column list. | 1,189 chapter keys over 20,000 readings: 6,401 ms → 51 ms | `sync::tests_reading::reading_records_are_read_through_the_index` (query plans use `reading_log_*` indexes; keys select their own rows) |
| F2 | High | `src-tauri/src/content/mod.rs:529` (`ContentStore::read`), `src-tauri/src/commands/reader.rs:431`, `:170` | Several hundred statements per chapter, each its own read transaction (see lead 2). `ContentStore::read` runs a closure and every nested `with`/`read` on the same file in one deferred read transaction and always ends it. Used by `load_chapter` (editions of the Bible file) and `words_and_strongs` (reader, interlinear, guide, instant details). | load_chapter John 1 LUT1912 131 → 72 ms, Matthew 5 KJV 115 → 57 ms | `content::pool_tests::read_shares_one_transaction_and_always_ends_it`; budget cases above |
| F3 | Medium | `src-tauri/src/commands/wordstudy/text.rs:98`, `:170` | `WordText::strong_gloss` asked `sqlite_master` and the temp schema whether `strong_pl` exists before every Strong lookup (196–323 extra statements per chapter). The statement is chosen once per `WordText`. | John 1 72 → 68 ms, Matthew 5 57 → 51 ms | `wordstudy::text::tests::word_text_gloss_matches_strong_text` |
| F4 | Low | `src-tauri/src/modules/readers/pdf.rs:436` (`walk_names`) | Named-destination tree walked once per path, bounded only by the 20,000-visit budget. Now once per node object. | shared-kids tree: 20,001 visits / 46.7 ms → 16 nodes / 0.02 ms | `modules::readers::pdf::tests::a_name_tree_is_walked_once_per_node` |
| F5 | Medium | `src-tauri/src/commands/echoes.rs:403` | Each echoes page reads up to 800 candidate rows and their references with one statement per candidate (N+1), each its own read transaction. Now one read transaction. | page 2: 128 → 81 ms, page 3: 69 → 27 ms | existing echoes tests (bounds, charges, paging) |
| F6 | Medium | `src-tauri/src/user/reading.rs:315` (`put`) | Every reading of an import or restore prepared the INSERT anew (`Connection::execute`); a restore takes up to 200,000 readings. Now `prepare_cached`. | 20,000 readings: 3,518 → 289 ms | `user::reading::tests::budget_reading_import` (perf gate, 600 ms) |

## Open (not fixed)

| # | Severity | Where | Finding | Why not fixed now |
|---|---|---|---|---|
| O1 | Medium | `src-tauri/src/commands/reader.rs:170` (`words_and_strongs`), `src-tauri/src/commands/wordstudy/text.rs:234` (`morph`), `:190` (`word_gloss`) | Psalm 119 still needs an estimated 1,700 statements (per distinct Strong number a summary and a gloss query, per morphology code one or two label queries, per distinct context gloss one `src_gloss_de` query): 90 ms in this debug build. Options: one statement for summary and gloss of a Strong number (load_strongs and strong_text read the same row), the morphology labels of a testament preloaded once per process (a few thousand codes), context glosses per Strong number instead of per (number, gloss, form). | Each is a larger change of the word text layer than this audit should carry; the release perf gate (release profile, Windows scale 2) is the measure that counts. |
| O2 | Medium | `src-tauri/src/modules/readers/mod.rs:95`, `:137`; `src-tauri/src/modules/import.rs:452`; `src-tauri/src/modules/personal.rs:529` | A PDF import starts two child processes (metadata, then pages), and each reads the whole file into memory and parses it. One process could report the metadata first and then the pages. | The writer needs the metadata before the pages are read, and the staging dialog shows it before the import is confirmed; merging needs a change of the import flow. Unit tests pay 2 × 3 s here. |
| O3 | Medium | `src-tauri/src/commands/echoes.rs:199` (`candidate_docs`), `:391` (`echoes_for`) | Every page ("more") recomputes the whole ranking: all paragraphs of the language's works are listed and ranked again, and 800 candidate rows parsed. A ranked pool cached per (source, scope) for a few minutes would make paging nearly free. | Needs a bounded cache with invalidation on module/content changes; after F5 a page costs 27–81 ms. |
| O4 | Low | `src/panels/quiz/session.ts:144` (`TICK_MS` 200) | While a quiz timer runs, every tick changes the store and sends the presenter frame and the stream card: up to 5 IPC events per second to the presentation and live windows. | Low cost per event; throttling needs a look at the timer display first. |
| O5 | Low | `src-tauri/src/rntedition/mod.rs:317` (`has_table`), `:511` (`load_chapter`) | The RNT edition export asks `sqlite_master` four times per chapter (about 1,000 times for the NT) and runs each chapter's statements as separate transactions. | One export per user action; seconds at most. Could use `ContentStore::read` and resolve the tables once. |
| O6 | Info | `src-tauri/src/budget.rs` | On this PC the budget suite runs a debug build from an external drive while other worktrees build; the module documentation already recommends `SOZZINI_TIMING_SCALE=4` for exactly this. The perf gate runs the release profile on the GitHub runners. | Not a code problem. |

Checked without finding: own cross references and chains (`user/crosslinks.rs`: range queries on `cross_link_from_idx`/`_to_idx`, bounded results), reading progress coverage (indexed aggregation, bounded lists), smart lists and verse lists, MCP study tools (every list bounded), the unread sidecar (one file check at start), heat marks (2 ms, primary key range), quiz generation (indexed verse ranges, bounded pools), the reader panel's chapter switch (one chapter request, heat, highlights and own links in parallel; memoised rows).

## Verification

- `cargo test --lib` (Windows, debug, content package, no timing scale): 1,473 passed, 2 failed, 11 ignored. Failed: `budget_chapter_switch` (Psalm 119, O1) and `pdf_name_tree_pointing_to_itself_stays_bounded` (15.8 s under the full suite's load; the bound takes the timing scale since 9859a5c, verified alone afterwards).
- `npx tsc --noEmit` clean; `npx vitest run`: 3,098 passed, 9 failed (the known baseline in `src/app/openDataSchema.test.ts`), 2 expected failures; `npm run menu:json` leaves no diff. No TypeScript file changed.
