# Changelog

All notable changes to Socinus Studio are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project adheres to [Semantic Versioning](https://semver.org/). Versions below 1.0.0 are previews.

## [Unreleased]

### Added
- Foundation: Tauri 2 desktop shell (macOS, Windows, Linux), React workspace with dockable panels, link groups and command palette.
- Encrypted content packages (SQLCipher, one key per file, fresh key material per build) for Bible texts, original-language data and the Socinian works library.
- Bible reader and lexicon (first version), Socinus Bible color palettes and fonts.
- Repository and package checks that keep key material and plaintext content out of git and out of release bundles.
- Browser-like windows: one app instance with any number of windows (⇧⌘N / Ctrl+Shift+N), panels move to a new or another window (tab drag out of the window, tab context menu, Window menu), “Merge All Windows”; settings stay in step across windows; all windows with their bounds and layouts reopen on the next start.
- Sessions: each window is its own session with independent link groups A/B/C, layout, back/forward history and a name (taken from the first passage or search, renameable) shown in the title bar. New Session Window (⇧⌘N / Ctrl+Shift+N; ⌘N stays New Note) opens the start page with the one box ready; Duplicate Session; “Open in new session” for verses, search hits and lexicon words; a window can share its link groups with another session on purpose (Window › Link Groups With, or the session menu in the title bar). Closing a window archives its session: Open Recent Session (File menu, start page) brings it back with layout and passages; sessions can be renamed and deleted.
- Parity with Socinus Bible (0.6): import of a Socinus Bible backup (notes, highlights, bookmarks, verse lists, reading plan progress, history; preview, merge or replace), reading plans with progress and a daily passage from the works, the six topic paths, persons & history (life pictures with public-domain portraits, timeline, schematic map) with persons and places in the one box, and "Today's reading" on the start page.
- Apologetics: the 63 dispute dossiers of Socinus Bible as pages of their own (received reading and Socinian answer with typed arguments, key words of the original text, history of interpretation, work passages three at a time), a dossier mark at disputed verses in the reader, an objection trainer with spaced repetition and a rebuttal builder that turns an opponent's verse list into a cited response document (note or PDF).
