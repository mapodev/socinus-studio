# ADR 0012 — Split view: several synchronised panes in one reader panel

- Status: proposed (2026-12-19)
- Decision by: owner (2026-12-19: "several windows inside one panel, different Bibles or original texts, synchronised or decoupled like Socinus Bible", and "side by side, or even one above the other"); design by the planning agent
- Plan: [`docs/PLAN-1.0.0-FEATURES.md`](../PLAN-1.0.0-FEATURES.md) §3
- Related: Socinus Bible ADR 0045 (split view), ADR 0066 (decoupling, commentary pane), ADR 0115 (up to three windows, sync menu), ADR 0087/0113 (tablet layouts); Studio `src/panels/reader/ParallelView.tsx` (aligned parallel mode), `useLinks` (link groups A/B/C)
- Code (planned): `src/core/split/` (pure: anchors, offsets, coupler, layout tree), `src/panels/reader/split/` (view, panes, sashes, headers), small hooks in `src/panels/reader/ReaderPanel.tsx`, `ReaderBars.tsx`, `readerModel.ts`, `useSympathetic.ts`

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
5. **Scroll coupler (port of the app's algorithm, N panes).** Sync key per verse: the KJV canon id (`canonIds[0]` of `ReaderVerse`/`MappedVerse`; modules through their `kjv` mapping; two panes with the same non-KJV versification use their own place ids). For each pair (leader, follower), anchors are the first verses with the same key in the loaded chapters; the longest strictly increasing chain is kept (pairs against the order, e.g. rearranged Septuagint chapters, are dropped and counted). While the leader scrolls, each follower's offset is interpolated linearly between the neighbouring anchors (start and end of the loaded range as outer anchors; verses without a counterpart pass on one side while the other side stands still). At rest (150 ms without scroll events) each follower is aligned verse-exactly: the counterpart of the leader's top verse becomes the follower's top verse with the same fractional offset. The **leader is the pane the user last touched** (wheel, pointer, keyboard, find); programmatic scrolls are announced to the coupler, and follower scroll events within ±2 px of the expected offset are discarded as echoes. Updates run once per animation frame. The coupler only sees scroll containers and verse elements, so it works the same in rows, columns and mixed grids.
6. **Navigation coupling.** When the leader changes chapter or book, coupled panes load the same place, translated into their versification; a pane whose source lacks the book shows "Not in this edition" and keeps its last text. Continuous scroll works in every pane; anchors cover the chapters loaded in both panes.
7. **Persistence.** The layout tree, the panes' sources, their modes, their coupling and the places of decoupled panes are panel parameters (`params.split`), so they are saved with the workspace, sessions, saved layouts and templates, and restored on start.
8. **Relation to the existing features.** The aligned parallel mode stays (it is the better tool for verse-by-verse comparison and the base of the differences view, plan §5). Link groups stay panel-level; panes inherit the panel's group. Other reader panels of the same group keep following passage jumps as today.
9. **Performance gates** before release: with 3 panes (row and column) and with 6 panes (2 × 3 mixed), scrolling a coupled pane keeps frame time p95 ≤ 16.7 ms and follower lag p95 ≤ one frame on the Apple-silicon reference machine, with a check on an Intel Mac, Windows (WebView2) and Linux (WebKitGTK); 20 of 20 verse-exact alignments at rest across the versification test set (plan §3.5). With a single pane nothing of the split view runs (inert path, render-count test).

## Alternatives considered

- **Own layout tree with sashes (chosen).** Small, fully testable as a pure model, sizes and keyboard handling under our control, no nested docking.
- **dockview `GridviewReact` inside the panel.** Already a dependency (dockview-react 8.10.0 exports `GridviewReact`), gives nested splits and serialisation for free. Rejected as the default because a dockview inside a dockview panel shares pointer capture, focus handling and theme classes with the outer workspace; kept as the fallback if the own tree turns out costly in the spike (PC0).
- **Separate dockview panels with group-wide scroll sync.** Reuses panels and docking, but the owner asked for one panel, and scroll sync across panels needs a bus through the workspace. Kept as a follow-up ("scroll with link group").
- **Extend the aligned grid.** A grid of rows cannot decouple a column or stack editions. Rejected.
- **CSS-grid presets only** (fixed 2/3/2 × 2 layouts). Simpler, but no free resizing and no mixed trees; the presets of point 1 give the same quick start on top of the tree.

## Consequences

- `ReaderPanel.tsx` gets a thin branch (render `SplitView` when `params.split` has more than one pane); everything else lives in `src/panels/reader/split/` and `src/core/split/`.
- Corresponding-word highlighting (`useSympathetic`), find on page, context menus, the verse hover card and the visual and grammar filters must address panes, not only the panel; they are integration work in package PC3.
- The pane sources reuse `reader_chapter`/`reader_interlinear`; no new Rust command is needed for Bible panes. Work panes (PC4) use the existing guarded section reads.
- The differences view of the compare feature can mark a pane against a base pane (plan §5).

## Follow-ups

- Scroll sync across reader panels of one link group (opt-in "scroll with group").
- Bilingual work panes paired by section (needs a block alignment table in the content pipeline, PLAN §9).
- Drag a pane out into its own dockview panel and back.
