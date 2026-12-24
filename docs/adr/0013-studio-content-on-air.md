# ADR 0013 — Studio content on air in the Live Studio

- Status: proposed (2026-12-19)
- Decision by: owner brief (2026-12-19). The brief: finished things that come out of Studio (notes, sermons, books, "whatever") should be shown in the Live Studio broadcast in a smart and beautiful way. Open points are owner questions O9–O11 in the plan.
- Plan: [`docs/livestream/PLAN.md`](../livestream/PLAN.md) §13 (packages S1–S9, SW)
- Related:
  - [ADR 0001](0001-export-rule-v2.md) (export rule v2), [ADR 0002](0002-dispute-dossiers.md) (dossiers), [ADR 0009](0009-approved-files.md) (drops and drags per platform), [ADR 0010](0010-rnt1630-free.md) (RNT1630 free)
  - livestream PLAN §3 (content protection on air), §12 (1.0.0 waves); package E's run sheet (`docs/livestream/SHOWS.md`, "Bible layers")
  - FEATURES A4 (session log), A5 (run sheet, teleprompter)
- Code (planned):
  - `src/live/content/`: receiver, take, slots, cards, builders, linked run, presenter
  - new run-sheet kinds in `src/live/scene/model.ts` and `src-tauri/src/live/show.rs`
  - `src-tauri/src/live/bridge.rs`, `src-tauri/src/commands/live_bridge.rs`, `src/ipc/liveBridge.ts`
  - small hooks in the sermon, prompter, book builder and slides layout modules

## Context

The Live Studio (livestream PLAN §12) is a separate window. Its capability allows listening to events only; it cannot emit them. Its commands are an allow-list:
- its own `live_*` commands;
- `list_versions` and `get_chapter`;
- the guarded work quote `live_quote` (`ExportKind::Stream`, at most 1,200 characters);
- the session log and the media library.

Workspace windows already send it three things:
- verses (`live:cue`, with a pending cue in Rust for a closed window);
- a quiz card (`live:quiz`);
- run-cue labels for the session log (`live:run-cue`).

Package E adds verse and quiz layers, share-style cards (`sources/verseCard.ts`) and a run sheet saved with the show (`show.runSheet`). The run sheet is built for new kinds: an envelope `{id, kind}`, one cleaner per kind in `checkShow` and `show.rs`, and one branch in `goRun`.

Studio makes much more that a preacher or teacher wants on screen:
- sermons, with outline, passage chips and a run sheet (FEATURES A5), and the running service in the workspace: `useRun`, prompter window, presented slides;
- note and study documents, with embedded verses, work-quote anchors and dossier embeds;
- books made in the book builder (blocks that hold references);
- slide decks;
- word studies, comparisons of editions;
- persons, timelines and atlas maps;
- dossiers and reading plans.

Some of this is free (Bible text, lexicon, open data), some is the user's own text, and some is protected (works, footnotes, glossaries, dossier full texts). Personal books are imported third-party files.

## Drivers

1. **One action from anywhere.** "Show on stream" or "Add to run sheet" from the panel where the content is, without retyping.
2. **The sermon is the run.** Points and passages come on screen in speaking order, in step with the prompter and the slides.
3. **Beautiful by default.** Share-card typography as E's layers use it, one colourway per show, separate layouts for 16:9 and 9:16, platform safe zones.
4. **Content protection unchanged** (CLAUDE.md, ADR 0001):
   - protected text only through the guard;
   - counted per action;
   - no bulk;
   - attribution on screen.
5. **The Live Studio's allow-list stays small** (PLAN §3 no. 7). Its DOM never holds work text.
6. **No conflicts with running packages.** Work fits the waves and hotspot rules of PLAN §12.3 and `docs/PLAN-1.0.0-FEATURES.md` §7.

## Decision

1. **Run entries, not text or pictures.** Content travels from the workspace to the Live Studio as new kinds of E's `RunItem`, in bounded messages (PLAN §13.3):
   - free data resolved in the workspace: lexicon fields, person fields, plan labels;
   - the user's own text: points, paragraphs, speaker notes;
   - references: Bible ranges (canon ids, as E's verse entries), deck ids, media ids, and `{workId, blockId, start, end}` for work quotes.

   The Live Studio cleans every entry with the same per-kind cleaners as the show file, and paints it itself at output size.
2. **E's run sheet decides what is on air.** There is no second queue. A take puts the entry into a slot of the scene: E's verse or quiz source, a slide source, or the new `card` source (placement lower third, side or full). A missing slot is created with a default layout per format: title-safe in 16:9, platform-safe in 9:16 (`PLATFORM_ZONES` of the platforms routed to that format).
3. **A Rust bridge for both directions.** The Live Studio cannot emit events, so traffic goes through new commands:
   - `live_send`: workspace → Live. Bounded, numbered, and kept until the Live Studio acknowledges it, so messages sent to a closed or loading window are neither lost nor applied twice (`live_take_pending`).
   - `live_publish`: Live → workspace. Rust relays it as the `live:state` event (rate-limited, the last state always delivered) and keeps the last state for `live_state`.
   - `live_media_put`: rendered PNG/JPEG snapshots into the media library.
   - `slides_list` and `slides_load` join the `live` allow-list (an amendment of PLAN §3 no. 7). Unlike the reads PLAN §3 no. 7 rules out, these return the user's own deck files, which `sanitize_deck` keeps free of quote text on save and load, so they add no path to protected text. Follow mode does not read files: the presenting window sends the presented slide with quote text removed, which also covers unsaved decks.
   - The payload is opaque JSON to Rust: size, depth, count and rate are bounded in Rust, the shape is checked in the Live Studio. Workspace windows could already emit any event to it, so Rust shape checks would add no boundary.
   - A debug-only command reads the guard counters for the acceptance checks.
4. **Protected text only through `live_quote`.**
   - The first take of a quote in a window session is one export action under rule v2 (`ExportKind::Stream`).
   - The grant is kept in memory, keyed by its reference. Taking it again in the same session, paging through it or recording it costs nothing; closing the window drops it.
   - Adding a quote to the run sheet costs nothing (an amendment of PLAN §3 no. 2), and protected entries are never fetched ahead.
   - Messages carry at most 40 quote references.
   - The attribution line comes from the guard's answer (author, work, ellipsis when truncated); the painter places it first and never drops it.
   - Note anchors map to `workId` as slide decks do (`workQuoteSlides`); their character offsets stay as they are. A work paragraph gives its whole block, clamped by `live_quote`.
   - Dossier full texts, footnotes, glossaries, guarded excerpts and personal books are not offered in 1.0.0.
5. **One colourway per show, on E's card code.**
   - Cards build on E's `verseCard.ts` and `overlay.ts`, which already draw share-card geometry into any 2D context at any box. `src/share/*` does not change.
   - `show.look.style` (one of E's four `VerseStyle`s) is the default for new verse, quiz and card sources. "Apply to all layers" sets it on every one. E's sources always carry their own style, so nothing inherits silently.
   - Slides use `drawSlide` with a new layout-only 9:16 format; deck formats do not change.
6. **Content entries are saved with the show, like E's entries.** They hold references, own text and free fields only, never protected text, so show files stay as safe as E's. After a restart the run sheet is still there and the linked run resumes. Sending a document again replaces its entries (same `group.docId`) instead of doubling them.
7. **Linked run.**
   - Entries built from a sermon carry `group {docId, cueId, title, plannedS}`.
   - A workspace cue change (`live:run-cue` with ids) makes the matching group *next* in Live; it never takes by itself unless "Auto take" is on (O11).
   - A take in Live moves `useRun` (`goToCue(…, 'live')`).
   - Moves are tagged with their source and not echoed back.
8. **Presenter is private.**
   - Entry notes reach the Presenter dock, the run sheet and the prompter only; painters take the payload without notes.
   - Clicker keys map through L's hotkeys to next, previous and blank, as bare keys only while the Live Studio has focus. Global hotkeys always need a modifier.
9. **Per-format pictures.** `sourceBitmap` gains an optional format. The worker keeps one bitmap per source and format, so a card can be a lower third in 16:9 and a centred card in 9:16 at the same time. This lands right after package I, the wave-3 owner of the worker.
10. **Dragging per platform.** HTML5 drags on macOS and Linux; pointer drags on Windows, where the file-drop handler replaces WebView2's drop target (as for tabs, ADR 0009). The reliable target is the workspace "On air" dock; dropping onto the Live Studio window is an extra where it works.

## Alternatives considered

- **Workspace-owned run sheet, Live Studio as a pure renderer.** It would duplicate E's run sheet and its hotkeys. It also puts on-air decisions in a window that may be busy or hidden while streaming. Rejected; the workspace keeps the speaker's run (`useRun`) and links to the Live run sheet instead.
- **Rendered bitmaps from the workspace.** Pictures of several MB per take over events, painted at the wrong size for the other output, and work text rendered under another export kind. Rejected. Only map snapshots go as pictures, and those through the media library.
- **Granted quote text sent from the workspace** (resolved there with `slides_quotes` or `share_protected`). The text would be counted under another export kind and would travel in events and drag payloads. Rejected: PLAN §3 no. 2 requires `ExportKind::Stream`.
- **More read commands for the Live Studio** (lexicon, persons, notes from `user.db`). These would widen its allow-list for data the workspace already has. Rejected; only the two deck reads are added (decision 3).
- **Content entries kept out of the show** (rebuilt by one click after a restart). This would leave show files without user text, but E already saves quiz questions there, and a run sheet that empties on restart breaks the linked run in the middle of a service. Rejected.
- **A new card renderer from `src/share/renderCard.ts`.** It draws on a document canvas at two fixed formats; E's card code already draws at any box in a worker-safe context. Rejected in favour of building on E.
- **Two sources per card, hidden in the other format,** to avoid the worker change. This doubles every layer in the editor and leaves the paint size wrong for one format (D paints at the first active format's box). Rejected in favour of per-format bitmaps.

## Consequences

- **New hotspots:**
  - `commands/mod.rs`: S1 in wave 2, one lander at a time with AB1.
  - The worker: SW after I.
  - `scene/model.ts`, `check-show.cases.json` and `show.rs`: S3 after E and G, all new kinds at once.
  - One mount line each in the word study, compare, dossier, plans and persons panels; the work panel gets its entry through the context-menu contributions, with no edit.
- **Older apps drop unknown run-sheet kinds** when they save a show. If a release that reads `runSheet` ships before S3, `SHOW_SCHEMA` rises with S3 (SHOWS.md rule).
- **The guard sees a new pattern:** stream exports on first take, then reuse from memory. Recording needs no extra charge, as before.
- **Dual output gets sharper text for all painted sources**, not only cards, once SW lands.

## Follow-ups

- Palette intent "live …" (e.g. "live Joh 3,16") after PT1 has landed.
- Dossier excerpts on air (O9, decided 2026-12-19): a guarded stream path for `dossiers.szdb` in S7, see PLAN §13.8.
- Personal books on air (O10, decided 2026-12-19): passages as text/quote cards in S6, see PLAN §13.8.
- Reader drag handles for verses, after the reader order PC2 → PC3 → AB8 → CW1b.
- Read-only YouTube chat and audience questions as cards stay out of scope (PLAN §2.9).
