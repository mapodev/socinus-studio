# ADR 0012 — Split view: several synchronised panes in one reader panel

- Status: accepted (2026-12-20, after the spike PC0; results and amendments below)
- Decision by: owner (2026-12-19: "several windows inside one panel, different Bibles or original texts, synchronised or decoupled like Socinus Bible", and "side by side, or even one above the other"); design by the planning agent
- Plan: [`docs/PLAN-1.0.0-FEATURES.md`](../PLAN-1.0.0-FEATURES.md) §3
- Related: Socinus Bible ADR 0045 (split view), ADR 0066 (decoupling, commentary pane), ADR 0115 (up to three windows, sync menu), ADR 0087/0113 (tablet layouts); Studio `src/panels/reader/ParallelView.tsx` (aligned parallel mode), `useLinks` (link groups A/B/C)
- Code: `src/core/split/` (pure: anchors, offsets, coupler, layout tree), `src/panels/reader/split/` (view, panes, sashes, headers, DOM geometry, navigation translation), a few lines in `src/panels/reader/ReaderPanel.tsx`; PC3 adds `useSympathetic.ts`, find and context menus

## Context

Studio already has two ways to see several editions:

- **Aligned parallel mode** of the reader (`ParallelView.tsx`, `parallel.ts`): up to six editions (`MAX_PARALLEL`) as columns of **one grid**; verses that share a canon id (also through `verse_map`, 1:n and n:1) share a row. All columns scroll together by construction; a column cannot be decoupled, and the editions cannot be stacked.
- **Several reader panels in one link group**: dockview panels follow the group's passage (chapter and verse jumps), but they do not scroll together.

The phone app has a split view (ADR 0045, 0066, 0115): a main reader plus up to two windows, side by side when there is room and stacked otherwise, each window coupled or decoupled with a chain button, a menu "Synchronise all windows / this window", and a scroll coupler (`reader/split/useSplitSync.ts`, `syncPoints.ts`, `syncOffset.ts`) that keeps verse anchors between two lists: pairs of first verses with the same KJV canon id, the longest increasing chain of them, linear interpolation between anchors while scrolling, verse-exact alignment at rest, the last touched pane leads, echoes of programmatic scrolls are ignored. Measured on iOS: p95 lag 5.5 ms, 202/202 verse-exact.

The owner wants this in Studio, inside one panel, with panes **side by side and stacked**, and with mixed arrangements.

## Drivers

1. Reading comfort: each pane is a real reader with its own line breaks, paragraphs and headings, not a table row.
2. Verse-exact synchronisation across editions with different versification, in every arrangement.
3. Per-pane decoupling without losing the place.
4. No regressions in the reader, which is the most used and most tested panel (`ReaderPanel.tsx` has 1,352 lines).
5. Content protection unchanged: panes read through the same commands and guards as the reader.

## Decision

1. **Split view inside the reader panel.** A reader panel can hold **1–6 panes** (same limit as the aligned mode). Their arrangement is a **layout tree**: a node is a pane or a split with an orientation (`row` = side by side, `column` = stacked) and relative sizes; splits nest, so mixed grids are possible (two columns of which the right one is stacked, a 2 × 2 grid, three stacked panes …). Every pane offers "Split right" and "Split down"; a split can be rotated (row ↔ column) and its sizes reset; sashes are dragged with the mouse or moved with the keyboard (arrow keys on a focused sash, 5 % steps, Home = equal). Presets: 2 side by side, 3 side by side, 2 stacked, 2 × 2, 1 + 2 stacked. Panes have a minimum size (14 em wide in a row, three lines high in a column); a split that cannot fit its minimums is shown in the other orientation, as in the app (`paneDirection`), in both directions (a row too narrow is stacked, a column too short goes side by side). The flip is computed at render time and never saved: when the panel grows again, the saved orientation returns.
2. **Pane kinds.** Each pane shows one source in read mode or interlinear mode: a Bible edition, an original-language edition (`bibles.szdb`), the Septuagint, an imported Bible module, or a commentary module (a commentary pane follows the leader's top verse, the comment on that verse at its top, and says so when the module has none). The first pane (the **primary pane**) is the panel's reader as today, in any of its modes, including the aligned parallel mode; there the grid's top row is the leader's top verse for the coupler. Work panes (a Socinian work next to the Bible, following the verse) are an optional extension (plan package PC4).
3. **The primary pane owns the panel's identity.** It holds the link group (A/B/C), writes the group passage, the back/forward history, the last-read place and the reading progress, and is the only pane read aloud. Companion panes never write those; the panel title shows the primary pane's passage.
4. **Coupling per pane.** Every companion pane has a chain button (coupled / decoupled) and its header menu has "Synchronise all panes" and "Synchronise this pane". Coupled panes follow every scroll and every navigation of the leader. A decoupled pane scrolls and navigates on its own; its own place is saved with the panel in `params.split` (never as reading place, history entry or jump target), and a book change elsewhere does not move it. Coupling it again forgets its own place and aligns it once, verse-exactly, to the leader.
5. **Scroll coupler (port of the app's algorithm, N panes).** Sync key per verse: the KJV canon id (`canonIds[0]` of `ReaderVerse`/`MappedVerse`; modules through their `kjv` mapping; two panes with the same non-KJV versification use their own place ids). For each pair (leader, follower), anchors are the first verses with the same key in the loaded chapters; the longest strictly increasing chain is kept (pairs against the order, e.g. rearranged Septuagint chapters, are dropped and counted). While the leader scrolls, each follower's offset is interpolated linearly between the neighbouring anchors (verses without a counterpart pass on one side while the other side stands still); outside the anchored range both panes move one to one (amended after the spike, see below). At rest (150 ms without scroll events) each follower is aligned verse-exactly: the counterpart of the leader's top verse becomes the follower's top verse with the same fractional offset. The **leader is the pane the user last touched** (wheel, pointer, keyboard, find); programmatic scrolls are announced to the coupler, and follower scroll events within ±2 px of the expected offset are discarded as echoes. Updates run once per animation frame. The coupler only sees scroll containers and verse elements, so it works the same in rows, columns and mixed grids.
6. **Navigation coupling.** When the leader changes chapter or book, coupled panes load the same place, translated into their versification; a pane whose source lacks the book shows "Not in this edition" and keeps its last text. Continuous scroll works in every pane; anchors cover the chapters loaded in both panes.
7. **Persistence.** The layout tree, the panes' sources, their modes, their coupling and the places of decoupled panes are panel parameters (`params.split`), so they are saved with the workspace, sessions, saved layouts and templates, and restored on start.
8. **Relation to the existing features.** The aligned parallel mode stays (it is the better tool for verse-by-verse comparison and the base of the differences view, plan §5). Link groups stay panel-level; panes inherit the panel's group. Other reader panels of the same group keep following passage jumps as today.
9. **Performance gates** before release: with 3 panes (row and column) and with 6 panes (2 × 3 mixed), scrolling a coupled pane keeps frame time p95 ≤ 16.7 ms and follower lag p95 ≤ one frame on the Apple-silicon reference machine, with a check on an Intel Mac, Windows (WebView2) and Linux (WebKitGTK); 20 of 20 verse-exact alignments at rest across the versification test set (plan §3.5). With a single pane nothing of the split view runs (inert path, render-count test).

## Spike results (PC0, 2026-12-20)

Built on the real reader (debug build with the QA bridge, WKWebView, macOS 26 on an Apple M4, 60 Hz display, window 1440 × 901 pt, unlocked screen so animation frames run). The leader was scrolled by script once per animation frame (8–20 px per frame, 120–600 frames); measured per run: the interval between animation frames, the time from the leader's scroll event to each follower's scroll event, frames in which a coupled follower did not move although the leader did, and the top verse of every pane 0.6 s after the last frame.

| Run | Panes | Frame interval p50 / p95 / max | Follower lag p95 / max | Stalled frames | Top verse at rest |
|---|---|---|---|---|---|
| One pane (baseline) | LUT1912, Psalm 119 | 17 / 18 / 25 ms | — | — | — |
| 3 side by side, main leads | LUT1912, KJV, NES1904, John 3 | 17 / 18 / 26 ms | 1 / 1 ms | 0 | 3:13 in all three |
| 3 side by side, companion leads | same | 17 / 18 / 26 ms | 0 / 1 ms | 0 | 3:1 in all three |
| 2 stacked | KJV over WLC, Joel 2 | 17 / 18 / 27 ms | 1 / 1 ms | 0 | 2:20 in both; KJV 2:28 ↔ WLC 3:1 |
| 3 side by side, long chapter, 600 frames | LUT1912, KJV, VULG, Psalm 119 (VULG 118) | 17 / 18 / 22 ms | 1 / 1 ms | 0 | 119:117 ↔ 118:117 |
| same, VULG pane leads | same | 17 / 18 / 19 ms | 1 / 1 ms | 0 | 119:44 in all three |
| Decoupled pane 2 | same | 17 / 18 / 23 ms | — | pane 2 held, pane 3 0 | re-coupling aligned pane 2 at once (119:15) |
| 6 panes, 2 × 3, main leads, 300 frames | LUT1912, KJV, NES1904 over ELB1905, PLBG, BSB, John 3 | 17 / 19 / 21 ms | 1 / 2 ms | 0 | 3:14 in all six |
| same, a pane of the lower row leads | same | 17 / 19 / 22 ms | 1 / 1 ms | 0 | 3:1 in all six |

The frame intervals equal the one-pane baseline: the split view adds no dropped frames that a single reader does not have. Followers move in the same task as the leader's scroll event (lag ≤ 1 ms, so within the same frame). Further checks in the app: Psalm 10 LUT1912 ↔ VULG 9:22; KJV Acts 8:37 against NES1904 (the Greek pane holds still while 8:37 passes, then aligns at 8:38); John 1 with a KJV pane in interlinear mode; ‹ › in a coupled companion moves the main pane to the next chapter, in a decoupled one only that pane; closing the split view leaves the reader's own scroll element in place (no remount). Six panes keep the baseline interval within one millisecond at p95. The Intel/Windows/Linux checks of point 9 are still open.

Decisions and amendments from the spike:

- **Own layout tree, not `GridviewReact`.** The own tree did not need a fallback: the panes are absolutely positioned boxes in a stable DOM order, so splitting, rotating and resizing never remount a pane and never reset its scroll offset, and the sashes use plain pointer capture on their own element. A nested dockview grid was not built: it would render each pane through dockview's component factory, so the primary pane could not stay the reader's own body (point 3) without a portal, and its `dv-*` theme classes and keyboard handling would mix with the outer workspace's.
- **The primary pane is the reader's own body**, kept mounted and moved into the first pane's rectangle by inline styles while the split view is open; every reader feature keeps working there unchanged, and closing the split view only clears those styles.
- **Outer anchors (point 5):** the spike showed that "start and end of the loaded range as outer anchors" breaks with continuous scroll: when one pane holds a neighbour chapter the other has not loaded, the follower raced through it or was pulled to its own start, and its continuous scroll then loaded the chapter before, again and again (a pane walked from John 3 back to Matthew). Now both panes move one to one above the first anchor (chapter titles stay level) and below the last anchored verse; a pair without any anchor has no target and the follower holds still. At rest, the verse-exact target applies inside the anchored range only, the one-to-one target outside it.
- **A coupled follower's chapter window is set by the leader only** (point 6): its own "visible chapter" changes are ignored while it follows; it recentres when the leader's chapter changes. Only the leader and decoupled panes move their window by scrolling.
- **Navigation translation** uses the existing aligned parallel read (`reader_parallel` over the leader's chapter, through `verse_map`): the first verse of the follower in that range names its chapter; none means "Not in this edition". No new command. A follower whose chapter already holds the start of the leader's chapter stays where it is: translating there and back is not the identity (KJV Malachi 4 starts in Luther's chapter 3, Luther's 3 in KJV 3), so a change of leader alone moves no pane. The primary pane's own continuous scroll into the next chapter is reported by the reader and is not a jump; any other change of its passage makes it the leader.
- **Data finding (content, not the split view):** the built-in Septuagint editions `M_LXXG`/`M_LXXE` have no `verse_map` rows for the psalms whose verses the Septuagint splits or numbers differently: KJV Psalms 9, 10, 51, 114, 115, 116 and 147 map to nothing, so a Septuagint pane says "Not in this edition" there (Psalm 11 → 10 and 119 → 118 work). The Vulgate (`VULG`, `DRB`) maps all of them (KJV 10 → 9:22–39, 116 → 114–115, 51 → 50 with the title as verse 1). Fixing the Septuagint mapping belongs to the content pipeline.

## Integration results (PC3, 2026-12-22)

The test run used the release flow `scripts/release/flows/split-view.mjs`:
- QA debug build, macOS 26, Apple M4.
- Editions: LUT1912, KJV, NES1904, the LXX, PLBG, ELB1905, VULG, WLC, RP2018 and TR1550.
- A synthetic MyBible Bible and a synthetic commentary. The flow writes both with `node:sqlite` and drops them onto the window.

All 67 checks passed. The screen was locked during the run, so the window was hidden. Load averages over the run went from 3.9 to 12.5 (1 min).

- **Rest alignment:** verse-exact in 20 of 20 checks for each of three layouts:
  - row (LUT1912, KJV, NES1904, John 3);
  - column (LUT1912, KJV, LXX, Psalm 119/118);
  - mixed 2 × 3 (six panes, including the imported module).
- **Versification (§3.5):** every case aligns or holds as specified:
  - Psalm 51 title, Malachi 3/4, 3 John 14/15, Romans 16:25–27 after 14:23, 1 John 5:7–8, Acts 8:37;
  - LXX Psalm 11, Vulgate Psalms 10 and 116, Joel 2/3 against WLC;
  - the imported module's Malachi and Joel;
  - "Not in this edition".
- **Other points checked:** layouts, presets, rotate, sashes (pointer and keyboard), persistence across a restart, decoupling, the leader rules, primary-pane ownership, labels and announcements, the parallel primary, and the commentary pane.
- **Not measured, needs an unlocked screen:**
  - Frame interval, lag and stalled frames (point 9): a hidden WebKit window gets no animation frames.
  - The minimum-size flip: a hidden window also gets no ResizeObserver callbacks.

  The flow measures both automatically when the window is visible. The render-count test `split/inert.test.tsx` covers the one-pane part of point 9 (21 reader renders, 0 split views, 0 couplers).

Amendments from the integration:

- **Hidden windows keep the panes aligned.**
  - The coupler's frame clock and the pane measurement fall back to a 16 ms timeout while `document.hidden`, because there are no animation frames then. Read-aloud scrolls a covered window, and its panes now still follow.
  - QA builds turn off WebKit's background throttling of the main window, so the release flows also run with the screen locked. Release builds keep the default.
- **A coupled follower's window can move one chapter at rest** (amends point 6):
  - It moves when the follower sits at the end (or start) of its chapter window and puts the leader's top verse in the neighbouring chapter. Example: KJV Joel 2:30 is WLC 3:3, and WLC 3 is short and last in the window.
  - It never moves otherwise. A follower that holds inside its window, as with the Romans doxology, stays where it holds.
  - The lookup (`chapterOfKey`) uses the same `reader_parallel` read as the navigation translation.
- **Pane appear animation uses opacity only.** A scale transform changed the verse positions the coupler measures during the first 260 ms.
- **Commentary panes (`cmt:<id>`) stay outside the coupler.** They follow the leader's top verse at rest (`onSettle`): the comment on that verse is shown first, otherwise the narrowest passage comment. Chapter and book introductions (verse 0, which the importer stores up to verse 999) never count as the comment on a verse.
- **Keys:**
  - ⌥⌘\ splits right and ⇧⌥⌘\ splits down.
  - ⌥⌘] and ⌥⌘[ cycle panes on macOS; Windows and Linux use F6 and ⇧F6, because F6 is not a valid macOS menu accelerator.
  - ⌥⌘L couples and decouples the active pane.
- **The context menu of a pane** offers the reader's verse tools (study, cross references, rail) only when the primary pane shows that verse, and runs them there. Otherwise the menu keeps the edition's own entries (copy, highlight, a note on the verse) and the Socinian sources open in the link group's context panel.

## Work panes (PC4, 2026-12-22)

- **Work panes (`work:<id>`) stay outside the coupler**, like commentary panes. They show one section at a time, so scrolling inside the pane never loads anything.
- **"Follow verse" reacts to rests only.** The coupler also settles in the middle of a scroll when a chapter loads (`changed()` → `align()`). The split view therefore passes a work pane only the settles at which the leader really rests (`Coupler.resting()`, no idle timer pending): a rest after the leader's own scrolling (`SettleInfo.rest`), or another top verse at rest. An alignment at rest on the same verse is not a new rest. At such a rest the pane:
  - takes the passages whose references cover the leader's top verse (`get_work_ref_index`: references and ids, no text), narrowest first, without whole-book references;
  - shows the passage at once when its section is already loaded (no new request);
  - otherwise reads that one section (`get_work_section`, guarded and throttled like the work panel).
- **Reads are spaced and capped below the throttle.** At least 2 s lie between two reads of a pane, and a pane reads at most 300 sections an hour (the guard allows 40 a minute and 600 an hour). A rest inside the spacing waits. The waiting read is dropped as soon as the leader scrolls again, so the next rest decides. A reading pause of the guard holds following until it ends.
- **D3 excerpt rules:** the pane shows no excerpt lists. The other passages citing the verse are named in a strip ("passage 2 of 5"), and each loads only on click.
- **Copying** uses the work panel's paths only: the context menu and the margin copy menu go through `cite_work_quote` (export guard, 1,200 characters). Native copy, cut and drag are refused. No new command was added.
- **Difference marks (CW1b) do not apply.** The work pane's bar says "not marked".
- **Persistence:** a pane that reads freely keeps its section in `params.split` (`section`). Coupling the pane again, or changing its source, forgets the section.

## Alternatives considered

- **Own layout tree with sashes (chosen).** Small, fully testable as a pure model, sizes and keyboard handling under our control, no nested docking.
- **dockview `GridviewReact` inside the panel.** Already a dependency (dockview-react 8.10.0 exports `GridviewReact`), gives nested splits and serialisation for free. Rejected because a dockview inside a dockview panel shares pointer capture, focus handling and theme classes with the outer workspace, and its component factory would remount the primary reader; it was the fallback in case the own tree turned out costly in the spike, which it did not (see Spike results).
- **Separate dockview panels with group-wide scroll sync.** Reuses panels and docking, but the owner asked for one panel, and scroll sync across panels needs a bus through the workspace. Kept as a follow-up ("scroll with link group").
- **Extend the aligned grid.** A grid of rows cannot decouple a column or stack editions. Rejected.
- **CSS-grid presets only** (fixed 2/3/2 × 2 layouts). Simpler, but no free resizing and no mixed trees; the presets of point 1 give the same quick start on top of the tree.

## Consequences

- `ReaderPanel.tsx` gets a thin branch (render `SplitView` when `params.split` has more than one pane); everything else lives in `src/panels/reader/split/` and `src/core/split/`.
- Corresponding-word highlighting (`useSympathetic`), find on page, context menus, the verse hover card and the visual and grammar filters must address panes, not only the panel; they are integration work in package PC3.
- The pane sources reuse `reader_chapter`/`reader_interlinear`; no new Rust command is needed for Bible panes. Work panes (PC4) use the existing guarded section reads and quotes (see "Work panes" above).
- The differences view of the compare feature can mark a pane against a base pane (plan §5).

## Follow-ups

- Scroll sync across reader panels of one link group (opt-in "scroll with group").
- Bilingual work panes paired by section (needs a block alignment table in the content pipeline, PLAN §9).
- Drag a pane out into its own dockview panel and back.
