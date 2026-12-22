# Socinus Studio 1.0.0 — features added on 2026-12-19: implementation plan

- **Status:** plan, 2026-12-19. Nothing below is implemented yet unless the "current state" says so.
- **Scope (owner decisions of 2026-12-19, binding):** everything in this plan ships in **1.0.0**, next to the Live Studio of [`docs/livestream/PLAN.md`](livestream/PLAN.md) §12.
  1. Audiobooks, complete: import of every common format, resume, bookmarks, speed, sleep timer, media keys, position synced with the phone app, catalogue with shop link where store rules allow it, optional Downloads watch, listening statistics, and word highlighting for the system-voice read-aloud. (Read-along with sentence and word highlighting for audiobooks was planned here and **dropped by the owner on 2026-12-19**, see §11.)
  2. Parallel panes inside one reader panel, **side by side and stacked** (also mixed grids), synchronised verse by verse, each pane decoupled on its own.
  3. Command palette for every action, work and passage, with the shortcut overview; workspace templates (Study, Sermon preparation, Live).
  4. Translation comparison with highlighted differences; Strong word-study report.
  5. Persons, timeline, map, dispute dossiers, meaning search, reading plans with progress synced to the phone.
- **Decision records:** [ADR 0011](adr/0011-audiobooks-and-read-along.md) (audiobooks and read-along), [ADR 0012](adr/0012-split-view-synced-panes.md) (split view), both *proposed*.
- **Not touched by any package here:** `src/live/**`, `src-tauri/src/live/**`, `src-tauri/src/commands/live*.rs`, `src/ipc/live.ts` (Live Studio packages A–P).

Effort is given in **agent-days (d)**: one focused agent day including tests and review fixes, without waiting time for builds or the owner.

---

## 0. Summary

| # | Feature | Already in Studio (develop `cadf4c1`) | New work | Packages | Effort |
|---|---|---|---|---|---|
| 1 | Audiobooks + read-along | Nothing for audio. Sync format defines the audiobook entities (kept, not projected). Read-aloud with verse marking, no word events. | Everything | AB0–AB8 | ≈ 33.5 d + production runs |
| 2 | Split view (parallel panes) | Aligned parallel mode (one grid, ≤ 6 editions, scrolls as one); link groups follow passages, not scroll | Panes, layout tree, coupler, decoupling | PC0–PC4 | ≈ 13 d |
| 3 | Palette + templates | ⌘K one box with passages, Strong numbers, intents, panels, 40+ actions, search hits, persons, own books, slides; ⌘/ shortcuts page; two layout presets, saved layouts | Missing sources, menu parity, three templates + gallery | PT1–PT2 | ≈ 4.5 d |
| 4 | Comparison + word study | Compare panel (RNT ↔ Luther and Greek editions against a base), two-edition differences report; word study with book chart, renderings, morphology, KWIC, works, PDF | Differences for any editions and in panes; one-click report | CW1–CW2 | ≈ 4 d |
| 5 | Persons, timeline, map, dossiers, meaning search, plans | All present (§6.1) | Data refresh, app-made custom plans, dossier read-aloud, parity tests | PH1–PH3 | ≈ 5 d |
| — | Integration QA on three platforms | | Real-app checks, release flows, checklist | QA | ≈ 3 d |

Total ≈ 63 agent-days; with four to five agents in parallel and the waves of §7 about three to four calendar weeks, plus the alignment runs (§2.4).

---

## 1. Rules for every package

- **Content protection** (CLAUDE.md, PLAN §4.3): no command returns work text beyond what the reader already shows through the guard; read-along data holds offsets and times only; plaintext scripts, alignments and the plaintext library stay outside the repository. Reviews of AB6 and AB7 include the security reviewer.
- **Files:** each package owns the files listed for it. Shared hotspots are edited **append-only** in a block marked `// 1.0.0 features` (TypeScript/Rust lists) and land **one package at a time**; whoever lands second rebases (§7.3).
- **Checks before landing:** `npx tsc -p tsconfig.json --noEmit`, `npx vitest run`, `cd src-tauri && cargo test --lib`; at most one app instance on the machine (`scripts/applock.mjs`); no installer builds (release builds run on GitHub only).
- **Real-app checks** are part of every acceptance list: a debug or QA build (`SOZZINI_QA_BUILD=1`, `src/app/qa/bridge.ts`) driven through the release-test flows (`scripts/release/flows/`), plus the manual items each package adds to `docs/QA-CHECKLIST.md`. Platform checks name macOS (Apple silicon; Intel where stated), Windows 11 (WebView2) and Linux (WebKitGTK).
- **Git:** short local branch per package from `origin/develop`, one squashed Conventional Commit on `develop`, no pull request, no force-push. The repository is public: no keys, no private paths, no plaintext of works.
- **UI texts** in DE/EN/PL with `addTexts` in the owning module; colours only through `--c-*`.

---

## 2. Feature 1 — Audiobooks and read-along (ADR 0011)

### 2.1 Current state

**Studio.** No audio playback, no audiobook tables, no panel. `src-tauri/src/user/mobile.rs` lists `audiobooks` and `listening` under `IGNORED_KEYS` of the Socinus Bible backup import. The sync format (`docs/sync/SPEC.md` §7.3) already defines `audiobookState` (`bookKey`, `catalogId`, `title`, `author`, `lang`, `workSlug`, `totalMs`, `positionMs`, `ratePct` 25–400, `finishedAt`, `updatedAt`), `audiobookBookmark`, `listeningDay` and `listeningBook`, all class **A**: the app projects them, Studio keeps them in its mirror (`src/app/sync/indicatorLogic.ts` already names them). Read-aloud (`src/app/speech/engine.ts`, `queue.ts`, `src/panels/reader/ReadAloud.tsx`) speaks Bible verses with offline system voices only (`localService`), marks the current verse, and has a single speaker (`claimSpeech`). The Live Studio serves media files to its own window through the ranged `livemedia:` protocol (`src-tauri/src/live/media.rs`); nothing for the main window. PLAN §5.6 had audiobooks at 1.2; FEATURES B38 was blocked on alignment.

**Phone app (Socinus Bible, read only).** ADR 0049 and 0098, `apps/mobile/src/audiobooks/`:
- Import of DRM-free M4B/M4A only. One book is one complete file or several parts, grouped by `album` + `album_artist`, ordered by track, disc and title; the position is global over all parts.
- Chapters come from the MP4 chapter track first, then Nero `chpl` (255 at most).
- File id `v1:<size>:<SHA-256 of first ‖ last 64 KiB>`. `bookKey` (`fingerprint.ts`) is `catalog:<editionId>` when the delivery's total duration lies within ±2 s (plus the rounding of the catalogue duration) of the catalogue duration, `catalog:<editionId>@<seconds>` for another cut of a catalogue edition (e.g. part files without announcement and credits), else `sha256:<album|album_artist|seconds>`. Two cuts of one edition are **two books** in the app, each with its own position.
- Rewind after a pause: < 1 min → 5 s, 1 min to < 1 h → 8 s, ≥ 1 h → 10 s, by wall-clock time.
- Skip −15/+30 s. Speeds 0.75–2.0. The sync field `ratePct` allows 25–400 %; Studio plays 0.5–3.0×, and each device plays the nearest speed it supports without writing it back.
- Sleep timer 5–60 min or end of chapter, with a 10 s fade. The position is saved every 5 s.
- Statistics count listened = min(wall clock, content / speed), split at midnight and at chapters. Views: streaks and milestones.
- Bundled `catalog.json` (version 2, 2026-11-27): 18 works, 39 editions, Payhip ids, durations, `album`/`albumArtist`, 300 px covers.
- Shop rule (ADR 0049 no. 7): iOS US storefront shows the Payhip link. Everywhere else the app shows only "more at socinianism.com", with no price and no "buy".
- No MP3, no Downloads watch, no read-along.

**Production data (the owner's production folders, surveyed 2026-12-19).**
- **26 editions** with an exact spoken script: chapters made of chunks of at most 350 characters, cut at sentence boundaries, each followed by a scripted pause (0.2 s within a paragraph, 0.5 s at its end, 1.2 s at a chapter end); announcement and credits chapters included.
  - Languages: 14 German, 10 English, 2 Polish.
  - 25 are works of the library. One (Diogenes) is not.
- **About 324 hours** in total and **about 18.1 million characters** of script.
  - Per book: 40–236 chapters and 2.3–35.4 hours.
  - Complete M4Bs are 103 MB to 1.6 GB, AAC-LC at 44.1 kHz, mono, about 96–100 kbit/s. Their chapter marks equal the chapter count of the script for 24 editions; two (*Christliche Ethik*, *On Jesus Christ the Saviour*) were assembled from several runs and differ by two chapters, which the inventory step resolves.
  - The shop delivers each edition as a complete M4B with chapters, part M4Bs for the longest books, and ZIPs with one MP3 per chapter. Measured on *Über die heilige Dreieinigkeit*: the 7 parts and the 194 MP3 tracks add up to the complete M4B within 0.3 s, and all three forms carry the same `album`/`album_artist`.
- Some books went through more than one synthesis run. The run behind the shipped package must be identified per edition (inventory step of §2.4).
- The production's QA records carry per-chunk durations (to be matched to the take chosen for the package). Together with the scripted pauses they give sentence-level timings almost for free and an independent check for the alignment.
- **16 of the 39 editions** in the app catalogue have no script in the local folders: the Racovian Catechism (de/pl/en), Predestination, Religio rationalis, Justification, De Deo attributis (de/en each), the Sermon on the Mount commentary (de/pl), and the English editions of De uno Deo, the Christian Ethics and On the Holy Trinity. They get the player in 1.0.0 and read-along later (open question Q3). Their chapter durations and delivery fingerprints come from the shop delivery files where the owner holds them; otherwise Studio recognises them like the app, by album tags and total duration only, and converts positions between their deliveries only where both chapter tables are known (an MP3 set brings its own: one file per chapter). Three local editions are not in the catalogue yet (*Über die Obrigkeit* de/en, Diogenes; Q10).

### 2.2 Design

ADR 0011 records the decisions; the essentials:

| Area | Design |
|---|---|
| Book model | Book = ordered parts + chapter list on a global ms timeline; chapters from MP4 chapter track → `chpl` → ID3 `CHAP`/`CTOC` → Vorbis `CHAPTERnnn` → one chapter per file. Complete file, part files and MP3 sets of one edition are one book. |
| Formats | M4B/M4A/MP4 (AAC-LC, ALAC), MP3, FLAC, Ogg Vorbis, Opus, WAV, ZIP of these, folders. DRM refused. HE-AAC v1/v2: played without SBR/PS at half the audio bandwidth, and the import says so (AB0 result). |
| Storage | Imported files are copied into Studio's data folder (`audiobooks/<id>/`) by default; "keep files where they are" as an option on non-sandboxed builds (open question Q4). Audio is never in backups or the sync file; state is. |
| Recognition | For M4B deliveries Studio computes the `bookKey` by the app's rules (test vectors from the app's fixtures). MP3 sets, ZIPs and folders of a catalogue edition, which the app cannot import, are recognised through album tags, chapter durations and delivery fingerprints from the bundled catalogue. Foreign books get the app's `sha256:` key. |
| Canonical timeline | One Studio book per catalogue edition, whatever deliveries it holds. Its record of reference is `catalog:<id>` on the catalogue cut's timeline (the complete M4B); local positions are converted through (chapter, offset). Studio also updates any `catalog:<id>@<s>` record the phone created, converted to that cut's timeline when its chapter table is known, and resumes from the newest `updatedAt` among the edition's records. SPEC gets the sentence "`positionMs` is on the timeline of the delivery the `bookKey` names" (no wire change). Foreign books use their own timeline. |
| Engine | Rust player thread: `symphonia` decode, pitch-preserving time stretch 0.5–3.0×, `cpal` output, exact clock; position events to the WebView ~10/s with interpolation. Fallback per ADR 0011 alternative B. |
| Behaviour | App rules: resume rewind 5/8/10 s, skip −15/+30 s (settable), speed presets and fine steps, sleep timer with fade, bookmarks with notes, autosave every 5 s, pause on output-device loss. **One audio owner across all windows:** Rust emits an `audio-owner` event to every workspace window when the player starts; each window's bridge (`src/app/audio/owner.ts`, a `SpeechOwner` for `claimSpeech`) then stops its read-aloud, and read-aloud starting in any window pauses the player through a command. |
| OS | Now playing + media keys: macOS `MPNowPlayingInfoCenter`/`MPRemoteCommandCenter`, Windows SMTC, Linux MPRIS (`souvlaki` or direct calls). |
| UI | Panel "Audiobooks": shelf (covers, progress, last played), book page (chapters with progress, bookmarks, details, "Read along" when available), catalogue tab, statistics tab, settings popover (skip lengths, storage, Downloads watch). Top-bar "now playing" control (play/pause, chapter, ±skip, speed, sleep, open book). Palette items and menu entries (Library › Audiobooks; Playback menu items with media-key shortcuts). |
| Sync | Project the four entities (class A → B, SPEC minor 3, no wire change); backup import of the app's `audiobooks`/`listening` lists. |
| Shop | Rust decides the link mode per build: website builds and the Microsoft Store edition link to the shop and the product pages in the system browser; a Mac App Store edition shows the plain hint without link or price (§2.5). No Mac App Store build exists yet (the `store` feature builds only the MSIX); the switch is defined now as `cfg(all(feature = "store", target_os = "macos"))` with a unit test, and checked in the real app once that build exists. Opener accepts only catalogue URLs. |
| Open with | Studio registers as a viewer for `.m4b` ("Open with", never the default for MP3 or other audio); a launch or second launch with such a file goes through the existing deep-link routing and asks before importing. |
| Downloads watch | Opt-in; `notify` on the Downloads folder; reads tags only; "New audiobook found – import?" toast. |
| Read-along | Offline alignment → stable anchors (work, lang, section slug, block ordinal, block-text hash, UTF-16 ranges) + times → encrypted optional `readalong.szdb`; runtime commands return one section's timings, never text; the work panel paints sentence and word with the CSS Custom Highlight API, follows playback, click to seek, "Listen from here" in work sections. |
| System voice | `boundary` events → `charIndex` mapped through an offset map of `speakable()` → word highlight in the reader; verse marking stays as the fallback. |

**Web Speech `boundary` support (to confirm in AB8):** WKWebView on macOS fires word boundaries with `charIndex` for system voices (no reliable `charLength`, so the word end is found in the text); WebView2 local voices are expected to fire them, while online "Natural" voices are already excluded by `localService`; WebKitGTK has `speechSynthesis` only in builds with libspiel (WebKit bug 270742, landed 2024-10-30), so Linux often has no read-aloud at all, which Studio already handles. MDN marks the event "limited availability". Sources in §9.

### 2.3 Packages

| Pkg | Scope | Files (owner) | Depends on | Effort |
|---|---|---|---|---|
| **AB0** spike | Rust playback stack on real files: decode the owner's M4B (AAC-LC), an MP3 track, FLAC, Vorbis, Opus, ALAC, an HE-AAC sample; seek in a 1.6 GB M4B; time stretch 0.5–3.0× (listening test at 1.0/1.5/2.5×); CPU at 2×; `cpal` on macOS/Windows/Linux; `souvlaki` now playing on all three; chapter readers (`mp4ameta`/own MP4 box reader, `id3` CHAP/CTOC). Output: a short report with the dependency list, the licences and the go/fallback decision for ADR 0011 point 6. Throwaway code on its own branch. **Done 2026-12-20: go for Rust playback** (ADR 0011, "Evidence: AB0 spike"). | branch only | — | 1.5 d |
| **AB1** library | Probe and chapter readers (MP4 chapter track, `chpl`, ID3, Vorbis), grouping, ZIP/folder import (bounded), DRM refusal, storage, recognition and `bookKey` (app vectors), canonical timeline, catalogue loader; `user.db` V26: `audiobook`, `audiobook_part`, `audiobook_chapter`, `audiobook_state`, `audiobook_bookmark`, `listening_day`, `listening_book` (app `FORMAT.md` steps 8 and 11); commands for import/list/get/delete/replace/bookmarks; catalogue generator from the app's `catalog.json` + chapter-duration manifest (§2.4 step 1) + a Studio supplement for editions missing there. ZIP import reuses the bounded reader of `modules/import.rs` (`unpack_limited` becomes `pub(crate)`, with an audiobook size limit). Tests use **synthetic fixtures only** (generated tones and silences with chapter marks, ≤ 200 KB each, under `src-tauri/tests/fixtures/audio/`): no owner audio, no AAX (DRM refusal is tested on a crafted box header). **Done 2026-12-20** (no Studio supplement, §11 Q10; no `id3.rs`: `symphonia` reads ID3 chapters): the format matrix runs over 33 generated fixtures (`audiobooks/tests_matrix.rs`: M4B with chapter track or only `chpl`, M4A, ALAC, HE-AAC, MP3 CBR/VBR/without Xing header with ID3 `CHAP`, FLAC/Ogg Vorbis/Opus with `CHAPTERnnn`, WAV, WebM; refused: `drms`, AAX brand, `.aa`, truncated M4B, a text file named `.mp3`, ZIP bomb, encrypted and nested ZIP, Matroska with chapters as unreadable) and, in an ignored test (`SOZZINI_AUDIOBOOK_MATRIX=<folder>`), over the owner's shop deliveries: the complete M4B, the part M4Bs and the MP3 folder of five catalogue editions each become one book with the catalogue key; the 62 MP3s of *Über die Kirche* replace its M4B and keep the position in its chapter; the Diogenes ZIP is a foreign book. Import copies; "keep in place" only where `sandbox::active()` is false and nothing came from a ZIP. | `src-tauri/src/audiobooks/{mod,probe,mp4,id3,vorbis,group,import,recognize,canon,catalog}.rs`, `src-tauri/src/user/audiobooks.rs`, `src-tauri/src/commands/audiobooks.rs`, `src-tauri/data/audiobooks.json`, `public/audiobooks/covers/`, `scripts/import-audiobook-catalog.mjs`, `src/ipc/audiobooks.ts`, `src-tauri/tests/fixtures/audio/`; hotspots: `commands/mod.rs`, `commands/userlane.rs` (`COMMANDS`), `user/schema.rs` (V26), `src-tauri/Cargo.toml` (all audio dependencies at once), `src/ipc/api.ts`, `modules/import.rs` (one visibility change) | AB0, AB7 step 0 (repo guard) | 4 d |
| **AB2** player | Rust only. Player thread (decode, stretch, output, clock), resume rewind, skip, speed, sleep timer with fade, autosave, device loss → pause, the `audio-owner` event to all workspace windows and an `audiobook_pause` command for read-aloud, position events; listening recorder (ADR 0098 rule); media controls module; a debug-only clock offset for the resume tests. **Done 2026-12-20**: commands `audiobook_play`, `_pause`, `_toggle`, `_seek`, `_skip`, `_chapter`, `_chapter_step`, `_rate`, `_sleep`, `_stop`, `_player_state` and the debug-only `audiobook_debug` (clock offset; reports the silent output and what the now-playing controls show); events `audiobooks://state`, `audiobooks://position` and `audio-owner` to every workspace window; deleting or replacing a book stops it first and keeps it unloaded until its files are done (a play meanwhile gets `[audiobook:busy]`); a player thread that ended starts again with the next command. Seeks stay cheap in long files: MP4, FLAC, Ogg and WAV through their indexes, Matroska through its cues, an MP3 with an `Info` header (constant bitrate) by byte position (`SeekMode::Coarse`, from 5 s on; 1–3 ms at 6 h into a 6.5 h file in the app), other MP3s frame by frame; only the audio track is moved (an MP4 chapter or cover track that ends earlier would refuse the seek; fixture `short-chapter-track.m4b`), and the clock starts where the decoder landed. The player thread never waits for `user.db`: its saves and listening time go to the user-db lane, which the quit drains after the last save, so no `userlane.rs` entries (every player command is async and takes no `State<UserStore>`). "End of chapter" waits for the chapter it was set in, also when a resume goes back into the chapter before. Debug builds with `SOZZINI_AUDIO_NULL=1` play into a silent output. Tests: the engine on the fixtures through a recording host (parts, mixed formats, rewinds, chapters, speed, both timers, device loss, a missing file, the end, unload, shutdown) and the `user.db` writes; the real-app run (debug build, silent output) played every fixture format (WAV, MP3 set, WebM and Ogg Opus, ALAC → HE-AAC parts, Vorbis, FLAC, M4A set, M4B) and checked events, audio owner, now playing, chapters, skips, speed, both timers with their fade, the end of a book, the rewinds 5/8/10/5 s on the 5:45 h *Über die Kirche*, jumps in a 6.5 h single-file MP3, a missing file, deleting the playing book, quitting while playing and resuming after the restart. Output and media keys on Windows and Linux are only type-checked; listening, the media keys and unplugging headphones are the owner's check once AB3 has the panel. | `src-tauri/src/audiobooks/player/{engine,decode,stretch,output,clock,rewind,sleep}.rs`, `src-tauri/src/audiobooks/{listening,media_keys}.rs`, commands in `commands/audiobooks.rs`; hotspots: `commands/mod.rs` (handler lines), `commands/userlane.rs` (commands that take `State<UserStore>`), `src-tauri/src/lib.rs` (start/stop the player service, one line each) | AB1 | 5 d |
| **AB3** UI | Panel (shelf, book page, chapters, bookmarks, catalogue tab, statistics tab, settings popover), top-bar now-playing control, actions, palette source, menu items, drag and drop of audio files onto the window (through the existing drop routing), the cross-window audio-owner bridge (a `SpeechOwner` registered with `claimSpeech`; no change to `src/app/speech/`). **Done 2026-12-21**: panel `audiobooks` (Library › Audiobooks) with shelf (continue listening, search, order, cards with progress), book page (hero with blurred cover, chapters that play from their start, bookmarks with notes and undo, details), import preview from a drop, picker or folder (plan per book, delivery, keep in place, rejected files, summary), catalogue tab (editions by work and language, owned ones open the book; shop links are AB5), statistics tab (tiles, ring, in progress, finished; listening time is AB4), settings popover (skip lengths per device, storage); "now playing" in the top bar with a popover (scrubber, chapters, speed presets and fine steps, sleep timer, bookmark, open, stop); top-level Playback menu (macOS ⌃⌘P, ⌃⌘←/→, ⌃⌘⇧←/→; Windows/Linux F8, F7/F9, ⇧F7/⇧F9; speed and sleep submenus), also while typing; ⌘K finds books and chapter titles; `sozzini.audiobooks` travels in full backups. Release flow `scripts/release/flows/audiobooks.mjs` (macOS: drop, import, play, menu actions, bookmarks, views); the system media keys keep 15/30 s. | `src/panels/audiobooks/**`, `src/app/audio/{NowPlaying.tsx,nowPlaying.css,store.ts,owner.ts,texts.ts}`; hotspots: `src/panels/registry.tsx` (one entry), `src/app/App.tsx` (one line in the top bar), `src/app/menu/model.ts` + `src-tauri/src/menu.rs` + generated `src-tauri/menu.json` (`npm run menu:json`; `model.test.ts` fails when stale), `src/app/dropClaims.ts` | AB1 (AB2 for live controls) | 4 d |
| **AB4** sync + stats | Project the four entities (`sync/studio.rs` specs, capture of the new tables), SPEC minor 3 text and vectors (class A → B; the `positionMs` timeline sentence; conversion cases complete M4B ↔ parts ↔ MP3 set and `catalog:<id>` ↔ `catalog:<id>@<s>`), `user/mobile.rs` import of `audiobooks`/`listening`, backup coverage of the tables; statistics queries (day/month/year/total, streaks, milestones, per book). **Done 2026-12-21**: SPEC format 1.3 (one minor with PH2's §7.10; §7.11 audiobooks of both apps), the four entities synced (class B) with the `audiobook_sync` mirror of every record (also of books not held), cut tables of imported deliveries, conversion through the canonical timeline (`audiobooks/canon.rs`) both ways, the record of reference `catalog:<id>` plus convertible `@<s>` records, speed kept while the clamped one plays; resume offer "continue at chapter N, m:ss" on the shelf and book page ("Stay here" declines locally), the book opens at the newest place; `audiobooks`/`listening` lists in Socinus Bible and Studio backups (bookmarks of books not held wait for their import); listening time above the statistics tab (7/30 days, month, year, total; bars, streaks, milestones, books). Vectors `timeline-conversions`, `scenario-clamp-no-echo-studio`; release flow `scripts/release/flows/audiobooksync.mjs` (a synthetic phone through the sync file). The real-phone checks are in `docs/QA-CHECKLIST.md`. | `src-tauri/src/sync/studio.rs`, `docs/sync/SPEC.md`, `docs/sync/catalogue.json`, `docs/sync/vectors/`, `src-tauri/src/user/mobile.rs`, `src-tauri/src/user/backup.rs`, `src-tauri/src/audiobooks/stats.rs`; hotspot: `commands/userlane.rs` | AB1, AB2 | 3 d |
| **AB5** shop, watch, open with | Link mode per build (`cfg(all(feature = "store", target_os = "macos"))` → hint, otherwise link; unit test per cfg), catalogue view states (owned / available), opener restricted to catalogue URLs, Downloads watcher with tag probe and toast, MAS entitlement note for future packaging docs; "Open with" for `.m4b`: file association, `Incoming::Audiobook` in the deep-link classifier, confirmation before import. **Done 2026-12-21**: `audiobooks::shop` (`ShopMode` per build: hint only for `store` on macOS, unit test per cfg; "Shop" opens https://payhip.com/Socinianism, an edition not in the library its product page; the opener takes only catalogue editions and re-checks the address); catalogue states in the library / available ("View in the shop" or, in the MAS edition, the hint sentence and "Not in your library"); `audiobooks::watch` (`notify`, off by default, offered once after the first import, switch in the settings popover; reads only tags: `.m4b` that are MP4 without DRM, `.zip` whose first audio file's tags match a catalogue edition; settles size and mtime, announces once per file within 10 s; the notice asks, the import previews; unavailable where the folder cannot be read, e.g. the MAS sandbox, entitlement note in `docs/RELEASING.md`); "Open with" for `.m4b` (`bundle.fileAssociations` role Viewer, rank Alternate; the MSIX manifest in step), `Incoming::Audiobook` from `file://` URLs and second-launch arguments, the import preview asks and the book opens (a book already held opens at once). Release flow `scripts/release/flows/audiobookshop.mjs`; Finder, Windows and Linux checks in `docs/QA-CHECKLIST.md`. | `src-tauri/src/audiobooks/{shop,watch}.rs`, `src/panels/audiobooks/Catalogue.tsx` (with AB3's owner agreement), `docs/RELEASING.md` (entitlement note); hotspots: `src-tauri/tauri.conf.json` (`fileAssociations`), `src-tauri/src/deeplink.rs` (`classify`), `src/app/deeplinks.ts`, `Cargo.toml` (`notify`, if AB1 did not add it); `windows.rs::route_launch` needs no change (files arrive as `LaunchRoute::Open`) | AB1, AB3 | 2.5 d |
| **AB6** read-along runtime | `Db::Readalong` (`readalong.szdb`, optional), reader for edition/chapter/timing tables, commands `readalong_for`, `readalong_section` (one section, only for an imported edition), packer `--readalong <dir>` and `--only readalong` (anchor resolution, block-text hash check), integrity list; work panel overlay: offsets → DOM ranges, CSS highlights (sentence, word), follow mode with "back to playback" chip, click to seek, "Listen from here", block-level fallback, reduced-motion handling | `src-tauri/src/content/readalong.rs`, `src-tauri/src/commands/readalong.rs`, `src/panels/work/readalong/**`; hotspots: `src-tauri/src/content/mod.rs` (`Db` enum), `src-tauri/src/bin/studio-pack.rs`, `commands/mod.rs`, `commands/userlane.rs` (the import check reads `user.db`), `src/panels/work/WorkPanel.tsx` (mount the overlay, a few lines) | AB1, AB2; data from AB7 for real checks | 5 d |
| **AB7** production | §2.4 steps 0–6: repo guard, inventory, script ↔ work mapping, alignment bake-off, full runs, QA, `readalong.szdb` build, needles for the package check; scripts are public code | `scripts/readalong/**` (Python via `uv run`, paths as arguments; refuses any output path inside the repository), `scripts/check-repo.mjs` (step 0); data in the owner's production folders | AB6 format (step 5) | 7 d + machine time |
| **AB8** system-voice words | Offset map in `speakable()`/`chapterItems`, `boundary` handling with `charIndex` (and length found in the text), CSS highlight `sz-speech-word` in read, continuous and interlinear views, runtime detection of voices without boundaries, settings toggle "highlight words". **Done 2026-12-22**: `speakableMap` (the old `speakable` text, plus the source offset of every spoken character); `chapterItems` gives verse parts their map (headings none), the dossier parts theirs (PH3 hooks); the queue turns `boundary` word starts into words of the source text (`wordAt` finds the end in the text: apostrophes, hyphens, maqaf and combining marks stay inside a word), null at each part and on stop, kept while paused; `src/app/textRanges.ts` matches the source to the rendered text nodes (verse numbers, notes, labels and interlinear originals left out, whitespace on either side passed over) and `wordHighlight.ts` paints one `::highlight(sz-speech-word)` per window, cleared only by its painter. The verse (or dossier section) steps back to a faint wash while its word is marked and stays the only mark for headings, voices without boundaries (detected per voice: a boundary marks it as reporting words, an utterance of three or more words spoken to its end without any as silent; named under the setting), web views without the Highlight API, and with the setting "Highlight spoken words" off (Settings › Reading › Read Aloud, on by default, undoable). A word running below the view is followed. Fixed on the way: in continuous scroll the verse marking also lit the neighbouring chapters' verses of the same number; it is now scoped to the current chapter's page. Split view reads the primary pane (ADR 0012). QA builds only: the bridge logs boundary events and painted words and sets the utterance volume (silent check); release builds speak and paint without them. Real app (QA build, macOS 26): WKWebView sends `word` boundaries with `charIndex` (and `charLength`) for Anna and the English voices; release flow `scripts/release/flows/readaloud.mjs` (14 checks: read, continuous, interlinear, split view, dossier, setting off, screenshots light/dark). Windows and Linux voices are checklist items. | `src/app/speech/{engine,queue,wordHighlight}.ts`, `src/panels/reader/ReadAloud.tsx`; hotspot: `src/panels/reader/ChapterView.tsx` (a ref hook) | after PC3 has landed (reader files, §7.3) | 1.5 d |

**Acceptance (feature 1, all on the real app; macOS Apple silicon and Intel, Windows 11, Linux):**

1. Import the owner's complete M4B of *Über die Kirche*. It is recognised as catalogue edition `ueber-die-kirche`/de: 62 chapters, cover, 5:45:00 within ±2 s.
2. Import the same edition's two MP3 ZIPs instead. They become the same book (record `catalog:<id>`) with the same 62 chapters. "Replace files" keeps the position.
3. Part M4Bs of *Über die heilige Dreieinigkeit* (7 files) form one book with 194 chapters. Its `bookKey` equals the one the app computes for the same files (app fixture vector).
4. Import a foreign M4B with Nero `chpl` chapters only. Its chapters show.
5. Import an MP3 audiobook with ID3 `CHAP` frames. Its chapters show.
6. A folder of Ogg/Opus files plays in track order.
7. A FLAC file plays.
8. A synthetic file with DRM boxes (AAX-like header) is refused with the DRM hint. A ZIP bomb test file is refused by size.
9. Resume rule: pause at 1:23:45. Restart the app after 30 s → it resumes at 1:23:40. After 2 min → 1:23:37. After 61 min (simulated clock) → 1:23:35. It never goes before the start of a part.
10. Speed 0.5×, 1.0×, 2.0× and 3.0× keep the pitch (listening check). CPU stays below 10 % of one core at 2× on the reference Mac.
11. The sleep timer stops after 5 min of playing time (pauses do not count) with a 10 s fade. "End of chapter" stops at the chapter mark.
12. Bookmarks with notes survive a restart.
13. Media keys: play/pause and skip work from the keyboard and from the OS controls on all three platforms (macOS Control Centre, Windows media flyout, Linux MPRIS, e.g. `playerctl`). Title, author and cover show there.
14. Sync with the phone (real phone, Socinus Bible 1.1.x, same sync file):
    - Listen on the phone to chapter 12, 3:10 of *Über die Kirche* (complete M4B).
    - Sync both devices. Studio, holding the MP3 ZIP delivery, offers "continue at chapter 12, 3:10" and plays from the same sentence (±1 s).
    - The reverse direction works too.
    - Bookmarks and statistics days appear on both devices.
    - Parts: the phone holds the 7 part M4Bs of *Über die heilige Dreieinigkeit*, Studio the MP3 ZIPs. A position set on either side arrives on the other at the same chapter and offset (±1 s).
    - A phone record `catalog:<id>@<s>` (a cut with another duration, e.g. a test cut without announcement and credits): Studio resumes from it when it is the newest record and writes its own position back to it converted to that cut's timeline; the phone shows the same chapter and sentence.
15. Studio speed 2.5× is kept in the record, and the phone plays its nearest speed without writing it back (SPEC vector `scenario-clamp-no-echo`).
16. Statistics match the app's rule: 10 min listened at 2× counts 10 min listened and 20 min content. Day, month, year, total and streak views agree with the app for the same records.
17. Website build, macOS and Windows: "Shop" opens `https://payhip.com/Socinianism`, and an edition opens its product page in the system browser. MSIX build: the same. A unit test asserts the mode for each build configuration, including the future Mac App Store configuration (`store` feature on macOS: no link, no price, only the hint line). The real-app check of the hint follows once a Mac App Store build exists; that packaging is outside this plan.
18. Downloads watch (when turned on): dropping the shop's M4B into Downloads shows "New audiobook found – import?" within 10 s. Nothing is imported without a click. When the watch is off, no watcher runs.
19. Read-along accuracy, measured automatically for one book per language (de *Über die Kirche*, one en and one pl edition):
    - The word and sentence boundaries of the shipped timings deviate from the scripted pauses, and on three chapters per language from an independent MFA reference, by median ≤ 40 ms and p95 ≤ 150 ms (AB7 QA report).
    - In the real app, the painted highlight trails the player clock by at most one frame plus 50 ms (QA bridge, 5 min of playback at 1× and 3×).
    - Listening check: 20 random spot checks per language, no word highlighted visibly early or late.
20. Read-along behaviour, German *Über die Kirche*, chapter 3:
    - The work panel follows the audio across the section boundary.
    - Clicking a sentence seeks there.
    - "Listen from here" in a section starts at its first sentence.
21. One audio owner across windows: with two workspace windows, starting read-aloud in window 2 pauses the audiobook started in window 1, and starting the audiobook again stops that read-aloud.
22. "Open with Socinus Studio" on an `.m4b` in Finder/Explorer/the Linux file manager starts or reaches Studio, asks, imports and opens the book. Studio does not appear as the default application for MP3.
23. Read-along also works at 3× speed, and the section read throttle is never hit in a 2 h session at 3×.
24. Content protection:
    - `readalong_section` returns no text.
    - It refuses an edition that is not imported, and it refuses more than one section per call.
    - `scripts/check-package.mjs --needles <private needles file>` (samples of the spoken scripts, §2.4 step 6) finds no script text in the built app, and the usual library samples stay clean.
    - `node scripts/check-repo.mjs --all` passes with the new patterns: no audio outside the synthetic fixtures, no script, alignment export or QA report from the production folders.
25. A foreign audiobook shows the player only. An edition without timings shows "Read along" disabled with a reason.
26. System voice: on macOS (and Windows if its voices send boundaries), read-aloud marks the current word in read, continuous and interlinear mode. Without boundary events it keeps verse marking.

### 2.4 Read-along data production

**Step 0 — Repo guard (first commit of AB7, before any script runs).** `scripts/check-repo.mjs` gets new `FORBIDDEN` patterns: audio files (`.m4b`, `.m4a`, `.mp3`, `.aac`, `.ogg`, `.opus`, `.flac`, `.wav`, `.aax`) except under `src-tauri/tests/fixtures/audio/` (≤ 200 KB each), the production's script and QA file names, alignment exports (`chapters.jsonl`) and the read-along QA reports. Every `scripts/readalong` command refuses an output path inside the repository.

**Step 1 — Inventory (0.5 d, no machine load).** Per edition: catalogue id, language, work slug, the synthesis run behind the shipped package, its script, the complete M4B, part files, MP3 tracks; chapter count of script = chapter marks = MP3 tracks (stop on mismatch); per-chapter durations (`ffprobe`) and the delivery fingerprints. Output: `manifest.json` per edition (durations and fingerprints feed the public catalogue; paths stay private).

**Step 2 — Script ↔ work mapping (3 d, CPU only, no audio).**
- **Chapter ↔ section:** use chapter titles against section headings and their order. The announcement, credits and glossary chapters map to no section.
- **Normalise both sides:**
  - NFKC, case folding and punctuation removed.
  - Numbers and ordinals spelled out per language (de/en/pl).
  - Bible references with the DE/EN/PL book-name tables of `src/core/bibleref`.
  - A small abbreviation table (z. B., d. h., vgl., usw., cf., i.e., np., tzn. …).
  - Brackets that the speech run dropped.
  - Greek and Hebrew in transliteration as spoken.
  - Footnote markers removed.
- **Token alignment:** Needleman–Wunsch with fuzzy token costs (edit-distance ratio), banded per chapter.
- **Gate:** at least 97 % of the spoken tokens of a chapter matched. Runs of more than 8 unmatched tokens are listed for review.
- **Input:** the plaintext library of a local pipeline build of the Socinus Bible checkout. It is never copied into this repository.

**Step 3 — Alignment bake-off (1 d + one night).** 3 chapters per language (≈ 1 h audio). Ground truth for free: the scripted pauses (0.2/0.5/1.2 s) are silences at known chunk boundaries; plus 30 word onsets per language checked by ear in the real app. Candidates:

| Candidate | Forced alignment of a given text | Licence (code / models) | Notes |
|---|---|---|---|
| **CTC alignment** (torchaudio `forced_align`) with wav2vec2 CTC models: en `WAV2VEC2_ASR_BASE_960H`, de `jonatasgrosman/wav2vec2-large-xlsr-53-german`, pl `jonatasgrosman/wav2vec2-large-xlsr-53-polish` | yes | BSD / MIT, Apache-2.0, Apache-2.0 | Character models: no pronunciation dictionary, so Latin and Greek words and names need only romanisation. GPU (CUDA), Apple-silicon MPS or CPU. **Expected primary.** |
| **Montreal Forced Aligner 3.x** | yes (Kaldi, dictionary + G2P) | MIT / CC BY 4.0 (`german_mfa`, `english_mfa`, `polish_mfa`), Polish CV model CC0 | Best published boundary accuracy (MFA 3.0 paper, mean error < 15 ms, measured on English/Japanese/Korean only). CPU. Needs G2P for out-of-vocabulary Latin/Greek terms. **Fallback and accuracy reference.** |
| WhisperX `align` | yes, for given segments | BSD; its default German model (VoxPopuli) is **CC BY-NC 4.0** | Same method as the first row; usable only with the permissive models above, so no separate candidate. |
| `ctc-forced-aligner`, torchaudio `MMS_FA` | yes, 1,130 languages | BSD / **CC BY-NC 4.0** weights | Excluded unless the owner decides otherwise after advice (Q1). |
| whisper-timestamped | no (aligns what Whisper decodes) | AGPL-3.0 / MIT | Excluded: not forced alignment. |
| aeneas, Gentle | yes | — | Excluded: outdated, Gentle English only. |

Gate per language: boundary error at the scripted pauses median ≤ 40 ms, p95 ≤ 150 ms; ≥ 99 % of script words timed; no word longer than 3 s outside pauses.

**Step 4 — Full runs.**

| Where | How | Time | Cost |
|---|---|---|---|
| The owner's Mac (Apple-silicon GPU, outside working hours) | CTC alignment on MPS, chapter by chapter, resumable | 324 h of audio at an assumed 20–50× real time ≈ 7–16 h, i.e. one or two nights (to be measured in the bake-off) | none |
| Rented cloud GPU (RTX 4090 class; third-party price trackers, Nov 2026: about $0.30–0.50 per hour) | Same scripts; the complete M4Bs (≈ 4 GB) and the spoken scripts go to the instance, which is deleted after the run | ≈ 2–4 GPU hours incl. setup (assumed 100–200× real time) | ≈ $1–3, with a fixed cost cap per run |
| MFA (fallback chapters) | CPU, locally | per failed chapter | none |

Recommendation: everything locally (Q2). The spoken scripts are the works' text; a rented instance would put them on a third-party machine. The rented GPU stays a fallback in case the local run proves far slower than estimated, and only with the owner's consent.

**Step 5 — QA and export (1.5 d).** Per chapter: coverage, boundary error at pauses, monotonic times, chapter end within 300 ms of the track end, mapping coverage from step 2; chapters below the gate fall back to **sentence level** (sentence = chunk; times from the alignment's chunk boundaries or, failing that, from the chunk durations of the production QA plus the scripted pauses). For one book per language, three chapters are also aligned with MFA as an independent reference, and the report states median and p95 of the boundary differences (acceptance 19). Export per edition `chapters.jsonl` with stable anchors (ADR 0011 point 12) and the QA metrics; an HTML report per edition for the owner (stays private).

**Step 6 — Package (0.5 d).** `npm run pack -- --reuse --only readalong --readalong <export dir>` builds `readalong.szdb`; expected size 10–15 MB for about 2.7 million words (delta-coded varints: offsets, lengths, times). Check: no string column holds text (packer test), integrity list updated, `check-package.mjs` scan clean. A needles file with samples of the spoken scripts (written with `sealNeedles` of `scripts/release/ci-needles.mjs`, so it is encrypted under the key material) stays outside the repository and is passed to `check-package.mjs --needles` for every release candidate.

### 2.5 Store policy notes

| Channel | Rule | Studio |
|---|---|---|
| Website builds (GitHub releases, mapodev.de; macOS, Windows, Linux) | No store rules | Shop link + product links in the system browser |
| Microsoft Store (MSIX, `store` feature, product 9NQPBBV17BPN) | Microsoft Store Policies **7.20** (published 2026-09-15, effective 2026-10-22), **10.8.1**: only games and Xbox products must use the Microsoft in-product purchase API, and only those "must not direct users to a purchase mechanism other than" it; "Non-game products made available on PC devices may either use a secure third-party purchase API or the Microsoft Store in-product purchase API". 10.8.2 applies to products that themselves run a third-party purchase API ("users may be directed to a browser to complete registration or transactions"). | Link allowed: Studio processes no payment, it only opens the shop in the browser. No prices in the app. Mention the external shop in the Partner Center notes when submitting (cheap insurance). |
| Mac App Store (future `store` edition on macOS) | App Review Guidelines **3.1.1(a)**: outside the United States storefront, "apps and their metadata may not include buttons, external links, or other calls to action that direct customers to purchasing mechanisms other than in-app purchase"; **3.1.3**: such apps "cannot, within the app, encourage users to use a purchasing method other than in-app purchase, except for apps on the United States storefront"; **3.1.3(a)** reader apps may give access to previously purchased audio. The guidelines cover Mac apps (2.4.5). | Owner decision: **no link, only a hint**, as the app outside the US storefront (ADR 0049 no. 7): "Audiobooks of Socinianism – more at socinianism.com", no price, no "buy". Store metadata does not mention the shop. Importing purchased files is the reader-app case of 3.1.3(a). |

Sources: §9. Re-check both policy pages when submitting (policies change; Apple's page shows no date).

### 2.6 Risks

| Risk | Effect | Mitigation |
|---|---|---|
| Rust playback stack weaker than expected (stretch quality, HE-AAC, Linux audio) | AB2 slips | AB0 spike before AB1/AB2; fallback ADR 0011 alternative B. Passed on 2026-12-20; remaining risks: HE-AAC at reduced bandwidth, Windows/Linux output only type-checked |
| `souvlaki` unmaintained / Windows needs the window handle | Media keys missing on one OS | Direct OS calls behind the same module; accept the gap on Linux if MPRIS fails, with a checklist note |
| Script ≠ library text (later corrections, different runs) | Lower mapping coverage | Block-text hash per anchor; block-level fallback; inventory picks the run behind the package |
| Alignment errors on Latin/Greek terms, names, spelled references | Word highlight jumps | Romanisation tables; sentence-level fallback per chapter; QA gate |
| Licence of alignment models | Legal exposure | Only MIT/Apache/CC BY models; NC models excluded (Q1); CC BY attribution in About › Open data licences |
| MP3 encoder padding shifts positions | Sync off by seconds late in a book | Canonical timeline through chapter starts (ADR 0011 point 5), vectors in AB4 |
| Mac App Store review reads the hint as a call to action (once a MAS build exists) | Rejection | Neutral sentence, no link; ready to drop the line in that build |
| A future sandboxed MAS build: Downloads, files kept in place | Feature gaps | Entitlement for Downloads read-only; copy-on-import there; both noted for the MAS packaging work, which is outside this plan |
| Spoken scripts or audio leak into the public repository or the bundle | Protected text exposed | Repo guard patterns (§2.4 step 0), scripts refuse in-repo output, needles check of every release candidate, synthetic test fixtures only |
| Disk use (1.6 GB per book, copied) | User surprise | Size shown before import; "keep in place" option (Q4); delete frees the copy |

---

## 3. Feature 2 — Split view: parallel panes in one panel (ADR 0012)

### 3.1 Current state

- **Aligned parallel mode** (`src/panels/reader/ParallelView.tsx`, `parallel.ts`, `readerModel.ts`): up to 6 editions (`MAX_PARALLEL`, mirrored in `src-tauri/src/commands/reader.rs`), aligned by canon ids with a union-find over `verse_map` (1:n, n:1), one grid that scrolls as one; corresponding-word highlighting across columns (`useSympathetic.ts`); "+ Edition" and × per column. No decoupling, no stacking.
- **Link groups** (`src/app/store.ts` `useLinks`: passage and word per group A/B/C, `quiet` passages without history): other panels follow passages; scroll positions are not shared. The layout preset "Parallel (Luther · RNT · KJV)" (`src/app/layouts.ts`) opens three reader panels in group A.
- **Reader state** lives in panel parameters (`mode`, `parallel`, `version`, …; `ReaderPanel.tsx` `setParams`), so it is saved with layouts and sessions.
- **Phone app:** split view with main reader + up to 2 windows, row when ≥ 350 pt per pane else stacked, chain button per window, "synchronise all / this window", star coupling to the main reader, verse-exact settle, commentary pane following the main reader's top verse (ADR 0045, 0066, 0115; `apps/mobile/src/reader/split/`).

### 3.2 Design

See ADR 0012. In short:
- A reader panel holds 1–6 panes in a **layout tree** of row (side by side) and column (stacked) splits, which can nest into mixed grids.
- Controls: "Split right", "Split down", rotate, presets (2 side by side, 3 side by side, 2 stacked, 2 × 2, 1 + 2 stacked), sashes with mouse and keyboard, maximise or restore a pane, close.
- Pane 1 is the panel's reader in any mode. Companion panes show a Bible edition, an original-language edition, the LXX, a module or a commentary module, in read or interlinear mode. Work panes are optional (PC4).
- Every companion pane has its own coupling (chain button), and the menu has "Synchronise all panes".
- The coupler is the app's algorithm extended to N panes: anchors by KJV canon id and the longest increasing chain, interpolation while scrolling, verse-exact settle at rest, the last touched pane leads, echo suppression. It is **orientation-agnostic**.
- The primary pane owns the link group, history, last-read place, reading progress and read-aloud.
- State is stored in `params.split`.

### 3.3 Packages

| Pkg | Scope | Files (owner) | Depends on | Effort |
|---|---|---|---|---|
| **PC0** spike | Own split tree with sashes inside a dockview panel vs. `GridviewReact` (pointer capture, focus, theme); coupler prototype with 3 panes (LUT1912, KJV, Nestle 1904) measuring follower lag and frame time in row and column layouts on WKWebView | branch only | — | 1 d |
| **PC1** sync core | Pure, tested TypeScript: sync keys, anchor pairs + longest increasing chain, interpolation, settle target, leader/echo rules, N-pane coupler, layout-tree operations (split, close, rotate, resize, presets, minimum-size fallback to the other orientation, serialise/validate) | `src/core/split/{syncPoints,syncOffset,coupler,layoutTree}.ts` + tests | PC0 | 2 d |
| **PC2** split view | `SplitView` with the tree and sashes, `Pane` (chapter loading per source, read/interlinear, continuous scroll), `PaneHeader` (source picker, chain, menu: sync all/this, split right/down, rotate, maximise, close), coupler wiring (`useSplitSync`), navigation coupling with versification translation and "Not in this edition", persistence in `params.split` (tree, sources, modes, coupling and each decoupled pane's own place; the minimum-size orientation flip is computed at render time and never saved), reader toolbar button and preset menu | `src/panels/reader/split/**` (incl. `split.css`, `texts.ts`); hotspots: `src/panels/reader/ReaderPanel.tsx` (branch + params), `ReaderBars.tsx` (button), `readerModel.ts` (types) | PC1 | 5 d |
| **PC3** integration | Pane-aware corresponding-word highlighting, find on page per pane, context menus and verse hover card per pane, visual/grammar filters per pane, keyboard (cycle panes, split shortcuts, chain toggle), palette actions and View-menu items, release-test flow and checklist. The "Parallel" template belongs to PT2; PC3 does not touch `layouts.ts`. **Done 2026-12-22**: corresponding words, find on page (⌘F opens the active pane's own bar), the context menu and verse hover card, visual and grammar filters, and the user's highlights all work per pane. A pane's menu adds Couple, Synchronise, Maximise or Show all, and Close. Keys: ⌥⌘\\ and ⇧⌥⌘\\ split, ⌥⌘] ⌥⌘[ cycle panes (F6 ⇧F6 on Windows and Linux), ⌥⌘L couples. A new View › Split View submenu holds presets, rotate, sync all, maximise and close; all of these are also in the palette. Labels and live announcements read like "Pane 2 of 3, KJV, coupled". New commentary-module panes (`cmt:<id>`) follow the leader's top verse. At rest, a coupled pane held at the end of its window moves on one chapter (KJV Joel 2:30 = WLC 3:3). The QA build's `split-view` flow passes all 67 checks: 20 of 20 alignments at rest in row, column and 2 × 3 layouts, and every §3.5 case. Frame timing and the minimum-size flip need an unlocked screen; see ADR 0012, Integration results. | `src/panels/reader/useSympathetic.ts`, `src/app/find/registry.ts` (pane roots), `src/panels/reader/ctxItems.ts`, `scripts/release/flows/split-view.mjs`, `docs/QA-CHECKLIST.md`; hotspots: `src/app/actions.ts`, `src/app/menu/model.ts` + `src-tauri/src/menu.rs` + `src-tauri/menu.json` | PC2 | 3 d |
| **PC4** work panes (optional in 1.0.0) | A pane showing a Socinian work section; "follow verse" mode jumps to the passages that cite the leader's top verse (reference index, D3 excerpt rules), otherwise free. Every section it shows is a guarded `WorkSection` read and counts against the read throttle (40 per minute, 600 per hour, 3,000 per day) like the work panel; "follow verse" loads a section only when the leader rests (settle), never while scrolling. **Done 2026-12-22**: "Work…" in a pane's edition list opens a chooser (works by language, search, keys); the pane (`work:<id>`, outside the coupler like commentary panes) shows one section at a time. Following, it reacts only to real rests of the leader (`Coupler.resting()`; the coupler's mid-scroll settles after chapter loads do not count): the passages citing the top verse come from the reference index (narrowest first, no whole-book references), a section already loaded is shown without a request, otherwise one guarded `get_work_section` read, at least 2 s apart and at most 300 an hour per pane; a waiting read is dropped when the leader scrolls again, and a guard reading pause holds following. D3: no excerpt lists; a strip names the verse and "passage i of n", and the other passages load only on click. The section name opens the contents; contents or ‹ › switch to reading freely, and the section is kept in `params.split` (`section`). Copy only through `cite_work_quote` (context menu and margin copy menu, 1,200 characters); native copy, cut and drag are refused; no new command. With CW1b differences on, the bar says "not marked". Texts DE/EN/PL; vitest covers follow, settle and throttle with fake timers (30 simulated minutes through Romans stay under 40 a minute and 600 an hour), "scrolling never reads", and the guard path for copy; release flow "work pane (PC4)" in `split-view.mjs`; ADR 0012 "Work panes". Not template-portable: PT2 templates drop commentary and work panes as before | `src/panels/reader/split/WorkPane.tsx` | PC2 | 2 d |

### 3.4 Acceptance

1. A reader panel can be split right and down up to 6 panes. The presets 2 side by side, 3 side by side, 2 stacked, 2 × 2 and 1 + 2 stacked produce the expected arrangement. Rotating a split switches row ↔ column. Sashes move with mouse and keyboard.
2. Minimum sizes: narrowing the panel below the minimums shows a row split stacked; making it short enough shows a column split side by side. Widening (or heightening) it again restores the saved orientation, and the saved layout never changes through this flip (render-only).
3. The layout, sources, modes, coupling and the place of each decoupled pane survive a restart, a saved layout, a session switch and a second window.
4. Coupled scrolling in **row, column and mixed layouts**:
    - Panes: LUT1912 + KJV + Nestle 1904 + LXX (Psalms) + PLBG + an imported MyBible module.
    - Continuous follow while dragging.
    - At rest, the top verse of every coupled pane is the counterpart of the leader's top verse in 20 of 20 checks per layout.
5. Versification test set (§3.5): each case aligns, or holds the pane without a counterpart still, as specified.
6. Decoupling a pane:
    - It scrolls and changes chapter on its own.
    - Other panes and the link group do not move.
    - A passage jump from the lexicon moves only the coupled panes.
    - Re-coupling aligns it once to the leader.
    - "Synchronise all panes" couples every pane.
7. The leader changes with the last touched pane: wheel, drag, keyboard or a find match. Programmatic scrolls (passage jumps, read-aloud follow) never make a follower the leader.
8. Only the primary pane writes the link group, history, last-read place and reading progress. Read-aloud reads the primary pane.
9. Performance (ADR 0012 point 9):
    - 3 panes (row and column) and 6 panes (mixed): frame time p95 ≤ 16.7 ms and follower lag p95 ≤ 1 frame on the reference Mac.
    - Checks on an Intel Mac, Windows (WebView2) and Linux (WebKitGTK).
    - One pane: no split code runs (render-count test).
10. a11y: panes and sashes are reachable by keyboard and labelled ("Pane 2 of 3, KJV, coupled"). The chain button announces its state.
11. Primary pane in the aligned parallel mode (LUT1912 · RNT1630 · KJV as pane 1, Nestle 1904 as pane 2): pane 2 follows the grid's top row verse-exactly, and the grid follows pane 2 when pane 2 leads.
12. A commentary-module pane follows the leader's top verse (the comment on that verse at the top), shows "No comment on this verse" where the module has none, and can be decoupled like any pane.
13. PC4 only (if shipped): a work pane in "follow verse" mode loads at most one section per settle; 30 minutes of continuous scrolling through Romans stay below the `WorkSection` throttle, and copying from the pane goes through the export guard with the usual limits.

### 3.5 Versification test set

Psalm 51 title (LUT1912 verses 1–2 vs KJV superscription), Malachi 3:19–24 LUT = 4:1–6 KJV, 3 John 14/15 (two LUT verses on one KJV key), Romans 16:25–27 (Byzantine placement after 14:23), 1 John 5:7–8 (Comma in TR, absent in critical texts), Acts 8:37 (absent in Nestle 1904), LXX Psalms 9/10 and 113–117 numbering, Joel 2:28–32 = 3:1–5 (Hebrew numbering), a module with its own numbering (MyBible with `verse_map`). Each case names the expected anchor or the expected "hold still" behaviour in a vitest table for PC1 and a release flow for PC3.

---

## 4. Feature 3 — Command palette and workspace templates

### 4.1 Current state

- **⌘K one box** (`src/app/CommandPalette.tsx`, `src/app/palette/`):
  - Built in: passages with pericopes, Strong numbers, intents in DE/EN/PL ("search:", "compare …", "study G26", "copy …", "deck from …", "note on …", "share …", "guide …"), every panel with multilingual keywords, every registered action (`registerAction`, over 40 of them), deep links and recents.
  - Async sources: search hits, saved searches, persons/history, own books, share, cited answers, slides.
- **Shortcut overview:** ⌘/ opens Settings › Shortcuts (`src/panels/shortcuts/`). The menu model is `src/app/menu/model.ts` with the native mirror `src-tauri/src/menu.rs`.
- **Layouts** (`src/app/layouts.ts`):
  - Presets "Study" and "Parallel (Luther · RNT · KJV)".
  - Saved named layouts in local storage, with undo (`src/app/undo/handlers/layout.ts`).
  - Menu items. The action `live-studio` opens the Live Studio window.
- **Missing:**
  - Palette sources for works and their sections, dispute dossiers, topic paths, reading plans, audiobooks and chapters, layouts/templates, and settings pages.
  - A test that every menu command is reachable from the palette.
  - Templates "Sermon preparation" and "Live", and a template gallery.

### 4.2 Packages

| Pkg | Scope | Files (owner) | Effort |
|---|---|---|---|
| **PT1** palette coverage | Sources: works (title/author in all languages; sections by heading on "work: …"), dossiers (index titles, labels, questions; no full text), topic paths, reading plans ("start plan …"), templates/layouts, settings pages; audiobooks and chapters come with AB3. Menu ↔ palette parity test (every menu item with an action id is a palette item, except an explicit deny-list). Shortcut overview: search field, grouping by menu, conflict check, print/PDF of the overview | `src/app/palette/{sources,builtins}.ts` (+ new `src/app/palette/parity.test.ts`), new `palette.ts` in `src/panels/{library,dossier,topics,plans}/`, `src/panels/shortcuts/**`; hotspot: `src/app/actions.ts` (append) | 2 d |
| **PT2** templates | Templates as data (`id`, title keys, thumbnail, `build(api)`), gallery dialog (Window › Workspace Templates…, palette, start page tile, first run), built-ins: **Study** (exists), **Exegesis** (reader with split panes + lexicon + guide + context), **Word study** (reader + word study + search), **Read works** (library + work + reader), **Sermon preparation** (sermon editor + reader + guide + notes + slides), **Live** (reader + run sheet/prompter + slides + preaching log + verse list, and a button "Open Live Studio" running the existing `live-studio` action; no file under `src/live/`), **Parallel** (one reader with three panes, LUT1912 · RNT1630 · KJV; it replaces the old three-panel preset, built with PC1's layout-tree serialiser and checked in the app after PC2); save current workspace as template, rename, delete, export/import as a small JSON file; applying is undoable. PT2 is the only package that edits `layouts.ts`. **Done 2026-12-22**: templates are arrangement trees (`templates/model.ts`: groups of tabs in row/column splits with sizes) that both build the dock (`toSerialized` → `api.fromJSON`) and draw the previews, so a preview is exactly what applying gives (`Thumbnail.tsx`: a schematic SVG window, each group sketched by panel kind, split readers with their editions); the seven built-ins in `templates/builtins.ts` keep the action ids `layout-study`/`layout-parallel` (⌘1/⌘2) and add `layout-exegesis` … `layout-live` (⌘3 … ⌘7, View › Layouts); Parallel is now one reader whose split view (row3) holds RNT1630 and KJV beside LUT1912; old saved layouts and sessions with three reader panels restore unchanged (no migration needed); Exegesis splits the reader into the text and an LUT1912 interlinear pane; Live uses the prompter as run sheet and the verse lists, and offers "Open Live Studio" (`live-studio`) in the gallery and in the notice after applying. Gallery dialog (`TemplateGallery.tsx`, staggered cards, building preview, reduced motion respected) from Window › Workspace Templates…, ⌘K (`workspace-templates`, and every template), a start page tile and a step of the first-steps strip. Own templates are the saved layouts (`sozzini.layouts`): save current workspace, rename (new undo type `layout.renamed`), delete, every change undoable; applying a built-in or own template is one `layout.snapshot` step, own ones checked like a restored session. Export/import as a strict JSON file (`templates/file.ts`, format `socinus-studio-template` v1, at most 64 KiB, depth 6, 16 groups, 24 panels; unknown keys and unknown panel kinds refused, parameters whitelisted to link group, edition and split panes without places; documents and searches never exported); the open dialog is a new command `template_pick` (workspace windows only, `.json`, capped UTF-8 read). Release flow `scripts/release/flows/templates.mjs` (all seven applied with Undo, gallery save/rename/delete, export → import through the real panels, Live Studio window, restart) passed on the QA build; manual checks in `docs/QA-CHECKLIST.md`. | `src/app/templates/**` (moves the presets out of `layouts.ts`, which keeps save/restore), `src/app/menu/model.ts` + `src-tauri/src/menu.rs` + `src-tauri/menu.json` (one item), `src/panels/home/` (tile) | 2.5 d |

### 4.3 Acceptance

1. The parity test passes: every action and every menu command is reachable in ⌘K. Typing an action name in DE, EN or PL finds it.
2. ⌘K finds:
    - a work by title in any of its languages ("Über die Kirche", "De Ecclesia", "O Kościele"),
    - a section by heading,
    - a dossier by its question,
    - a topic path,
    - a reading plan,
    - a template,
    - an audiobook chapter (after AB3).
3. ⌘/ lists every shortcut grouped by menu, filters by typing, flags conflicts, and prints.
4. The template gallery shows 7 templates with previews.
5. Applying "Sermon preparation" builds its panels in group A. Undo restores the previous workspace.
6. "Live" opens its panels, and its button opens the Live Studio window.
7. A saved template survives a restart and exports and imports as a file.

---

## 5. Feature 4 — Translation comparison and word-study report

### 5.1 Current state

- **Compare panel** (`src/panels/compare/`):
  - Shows the group's verse or section in all editions.
  - Word differences between RNT 1630 and Luther 1912 (`rntDiff.ts`).
  - Textual differences among Greek editions against a chosen base (`core/originalText.ts`).
  - A **differences report** for two editions (`DiffReport.tsx`, `textDiff.ts`: LCS, ignore case/punctuation/accents, by lemma, Markdown/CSV through the export guard).
  - Missing: differences for **any** set of editions against a base in the panel itself, and in the split panes or the aligned parallel mode.
- **Word study** (`src/panels/wordstudy/`):
  - Summary figures.
  - Book distribution chart (`BookChart.tsx`, filterable).
  - Renderings per edition with counts and alignment bars.
  - Donut charts with export (`chartExport.ts`).
  - Morphology distribution, paradigm, KWIC concordance, LXX and related words, full lexica.
  - "In Socinian works" (D3 limits).
  - PDF template "Word study" (`src-tauri/src/pdf/data.rs` `word_study`).
  - Missing: a **one-click report** that collects these sections in one printable view and file, and a renderings chart across editions.

### 5.2 Packages

| Pkg | Scope | Files (owner) | Effort |
|---|---|---|---|
| **CW1a** differences, compare panel (F2) | "Mark differences against …" base picker for all editions; same-language pairs by word (LCS of `textDiff.ts`, options shared with the report), cross-language pairs by lemma where both editions carry Strong links, otherwise no marks and a note; legend and counts per edition; all logic in a shared `src/core/diff/` module | `src/panels/compare/**`, new `src/core/diff/**` (pure functions moved from `textDiff.ts` with re-exports) | 1.5 d |
| **CW1b** differences in the reader (F3) | The same marking as an option in the aligned parallel mode and in split panes (base = a chosen pane), using `src/core/diff/`; lands last in the reader order PC2 → PC3 → AB8 → CW1b **Done 2026-12-22**: `diffMarks.ts` marks the aligned parallel columns (from their own Strong rows) and the split panes (each pane publishes its chapter window; the others compare the verses whose canon chapters the base pane has loaded, links from `chapterLinks`) against a base edition (`params.diffBase`, options in `params.diffOptions`, persisted with the panel). Same language by word, another language by original word where both sides link, otherwise "not marked" with its note. The marks are CSS Custom Highlights (`sz-diff-word` tinted, `sz-diff-lemma` fainter, below find and read-aloud) over the rendered text (`src/app/textRanges.ts`), repainted when a pane redraws; each column head and pane bar shows "base", the count or the note. Toggles: the ± button in a column head, a pane's ⋯ menu (base entry plus a Comparison options submenu), View › Mark Differences (checked while on, against the primary edition; in the palette). Release flow: split-view "differences against a base pane and column (CW1b)" (RNT1630 is German, so all three panes compare word by word; KJV against LUT1912 checks the lemma mode). | `src/panels/reader/diffMarks.ts` (new); hotspots: `src/panels/reader/ParallelView.tsx`, `src/panels/reader/split/Pane.tsx` (a few lines each) | 1 d |
| **CW2** word-study report | "Report" button: one scrollable report (summary, book distribution for OT/NT, renderings per edition as a table and a stacked bar chart, morphology, the first 50 KWIC lines, Socinian works within D3), export as PDF (extend the existing template) and Markdown; palette intent "report G26" | `src/panels/wordstudy/**` (new `Report.tsx`), `src-tauri/src/pdf/data.rs` (`word_study`), `src-tauri/src/pdf/templates/word-study.typ`, `src/app/palette/intents.ts` (one intent, coordinate with PT1) | 1.5 d |

### 5.3 Acceptance

1. Compare John 1:1–18 with base LUT1912: ELB1905 shows marked word differences. KJV vs BSB do too. KJV vs LUT1912 marks by lemma. A note explains where no marking is possible. Ignore-case, punctuation and accent toggles change the marks.
2. In a split view LUT1912 | ELB1905 | RNT1630 with LUT1912 as base, the other panes mark differences. The same works in the aligned parallel mode.
3. "Report" for G26 and H430 renders in DE/EN/PL with all sections. The PDF embeds its fonts (existing PDF tests extended). The Markdown export of the works section stays within D3 and the export guard.

---

## 6. Feature 5 — Persons, timeline, map, dispute dossiers, meaning search, reading plans

### 6.1 Current state (audit 2026-12-19)

| Topic | Studio today | Phone app today | Gap |
|---|---|---|---|
| Persons & history | `src/panels/persons/` with `history.json` imported from the app at `42ee9a8b`: 9 persons, 31 events, 14 places, 5 map items, 4 portraits (Rijksmuseum, Public Domain Mark); palette source | 9 persons, **32** events, 14 places, portraits (ADR 0082, 0099) | Refresh data (one event, any text fixes) |
| Timeline | Persons timeline + **interpretation timeline** (`src/panels/timeline/`, pre-Nicene citations by author; Studio's own open data) | ADR 0105 uses Studio's data | None beyond refresh |
| Map | **Atlas** (`src/panels/atlas/`): Natural Earth outlines, 1,342 OpenBible.info places (CC BY 4.0), offline SVG; persons map | Hand-drawn schematic map (own work) | None |
| Dispute dossiers | 63 dossiers in 8 groups: index `src-tauri/data/dossiers.json`, full texts in encrypted `dossiers.szdb` with read throttle (ADR 0002), panel, objection trainer, rebuttal builder, document check | 63 dossiers, **read aloud** (ADR 0100); some items await the owner's proofreading | Dossier read-aloud; rebuild `dossiers.szdb` from the current app data |
| Meaning search | `src-tauri/src/commands/semantic.rs` over `semantic.szdb` (Model2Vec `potion-multilingual-128M`, MIT), concept search, verses like this, cited answers, echoes | ADR 0086, acceptance set `pipeline/src/semantic/acceptance.json` (hit@10 23/27) | Run the app's acceptance set in Studio's tests |
| Reading plans | 7 bundled plans (`src/panels/plans/plans.json`), custom plan builder (V7), reading progress and coverage panel; `planState`/`planDay` **synced both ways** | Same 7 plans, custom and imported plans (`customPlan` with `readings` = per day `{morning, evening}` canon ranges) | Studio shows the app's plans read-only with their progress and writes `readings` for its own (PH2, SPEC §7.10); the app still ignores plans with `origin: studio` (Q8) |

Licences and protection: persons, timeline, map texts and dossier texts are the owner's own summaries, not works; the dossier full texts stay in `dossiers.szdb` behind the throttle (ADR 0002). Atlas data keeps its CC BY attribution (About › Open data licences); the Ante-Nicene Fathers quotes of the interpretation timeline are CC BY-SA 4.0 with attribution.

### 6.2 Packages

| Pkg | Scope | Files (owner) | Effort |
|---|---|---|---|
| **PH1** data refresh | Re-import persons/timeline/places (`scripts/import-study.mjs`), witnesses (`scripts/import-witnesses.py`), dossier index and `dossiers.szdb` (`scripts/import-dossiers.mjs`, `--reuse --only dossiers`) from the current app checkout; update the source hashes in the data files; licence screen check | data files under `src/panels/persons/`, `src-tauri/data/dossiers.json`, scripts above | 1 d |
| **PH2** custom plans both ways | Project the app's `customPlan` records (`origin` custom/import, `readings`) into Studio as read-only plans with progress; write `readings` for Studio's own plans next to `studioSpec`; SPEC §7.9 closed with the entry shape; the app showing Studio's plans needs an app change (Q8) | `src-tauri/src/sync/studio.rs`, `src-tauri/src/user/custom_plans.rs`, `src/panels/plans/**`, `docs/sync/SPEC.md` (with AB4: one SPEC minor for both); hotspot: `commands/userlane.rs` for new plan commands | 2.5 d |
| **PH3** dossier read-aloud + parity tests | "Read aloud" on a dossier page through the speech engine: it speaks the dossier text the page already shows, so it makes no new dossier read and is not charged again against the dossier allowance (20 per hour, 60 per day); nothing is exported; section marking, word highlight from AB8. Vitest/cargo test over the app's meaning-search acceptance set (hit@10 ≥ 23/27) | `src/panels/dossier/**`, `src-tauri/src/commands/semantic.rs` tests | 1.5 d |

### 6.3 Acceptance

1. After PH1 the timeline shows 32 events. The About screen lists the data versions. Every dossier of the app opens in Studio with the same title and question.
2. A custom plan made on the phone appears in Studio with its days after one sync cycle. Ticking day 3 in Studio shows on the phone. A Studio-made plan keeps syncing its progress.
3. A dossier can be read aloud in DE/EN/PL with offline voices, marking the current section. Reading an open dossier aloud leaves the dossier allowance counter unchanged (QA bridge reads it before and after). Copy and export limits are unchanged.
4. The meaning-search acceptance set passes in `cargo test` with the same threshold as the app.

---

## 7. Waves, coordination with the Live Studio, hotspots

### 7.1 Live Studio waves (from `docs/livestream/PLAN.md` §12.2–12.3)

- Wave 1 (A, B, C) has landed on develop (`7fb1051`, `1bdd854`, `cadf4c1`).
- Wave 2 (D, E, F, G, H, J, M): no Live package touches `commands/mod.rs` (§12.3). That rule binds the Live packages; it leaves the file free for the feature packages, and F1 uses that window (AB1).
- Wave 3 (I, K, L, N): **K** owns `commands/mod.rs` for the Live side. L owns only `src/live/hotkeys.ts` and `ui/HotkeysPanel.tsx`.
- Wave 4 (O, P): Live files only.
- Outside `src/live/**` the Live packages touch `commands/mod.rs` (C, K), `src-tauri/src/commands/live*.rs`, `src-tauri/src/live/**` and `src/ipc/live.ts`. The feature packages never edit those Live files; on the shared `commands/mod.rs` they follow §7.3.
- The Live packages S1–S9 and SW (Studio content on air, livestream PLAN §13) also append to shared files outside `src/live/**`:
  - S1: `commands/mod.rs` and `src/ipc/api.ts` (one at a time with AB1, wave 2), and `commands/slides.rs`;
  - S9: `src/panels/registry.tsx` (after AB3);
  - S4, S8: one button or a few lines in `src/panels/sermon/RunSheetPane.tsx`, `src/panels/bookbuilder/ctxItems.ts` and `src/panels/prompter/`;
  - S6, S7: one mount line in the word study, compare, dossier, plans and persons panels (after CW2, CW1a, PH3, PH2, PH1).

  They follow §7.3 (rows below).

### 7.2 Feature waves

| Wave | Runs alongside | Packages | Shared files taken in this wave |
|---|---|---|---|
| **F0** | Live wave 2 | AB0, PC0, AB7 steps 0–3 (repo guard, inventory, mapping, bake-off at night), PH1 | AB7: `scripts/check-repo.mjs` (step 0); otherwise none (branches, data, scripts) |
| **F1** | Live wave 2 | **AB1** (first), PC1, PT1, CW2 | AB1: `commands/mod.rs`, `commands/userlane.rs`, `user/schema.rs` (V26), `Cargo.toml`/`Cargo.lock`, `src/ipc/api.ts`, `modules/import.rs`; PT1: `src/app/actions.ts` |
| **F2** | Live wave 3 | **AB2**, AB3, PC2, PT2, CW1a | AB2: `commands/mod.rs` and `userlane.rs` (land **before K starts** or after K has landed), `src-tauri/src/lib.rs`; AB3: `registry.tsx`, `App.tsx`, menu files; PC2: `ReaderPanel.tsx`, `ReaderBars.tsx`, `readerModel.ts`; PT2: `layouts.ts`, menu files (after AB3) |
| **F3** | Live wave 4 | AB4, AB5, AB6, PC3, AB8, CW1b, PH2, PH3, PC4 (optional) | AB4/PH2: `sync/studio.rs`, `docs/sync/SPEC.md` (one SPEC minor, AB4 first), `userlane.rs`; AB5: `tauri.conf.json`, `deeplink.rs`, `src/app/deeplinks.ts`; AB6: `content/mod.rs`, `studio-pack.rs`, `commands/mod.rs`, `userlane.rs`, `WorkPanel.tsx`; reader files in the order PC3 → AB8 → CW1b; PC3: menu files after PT2 |
| **F4** | after Live wave 4 | AB7 steps 4–6 (full runs, QA, package), integration QA | `docs/QA-CHECKLIST.md`, release flows |

Suggested order inside the critical path: AB0 → AB1 → AB2 → AB6 → (AB7 data) → final read-along acceptance. The split view (PC0 → PC1 → PC2 → PC3) runs in parallel by a second agent; palette/templates, comparison and the parity work fill the remaining slots. In the reader files the order is fixed: **PC2 → PC3 → AB8 → CW1b**.

### 7.3 Hotspot rules

| File | Who (wave) | Rule |
|---|---|---|
| `src-tauri/src/commands/mod.rs` | AB1 (F1), AB2 (F2, not while K holds it), AB6 (F3); Live: S1 (wave 2, one at a time with AB1), K (wave 3) | Append `pub mod` and handler lines in the `// 1.0.0 features` block; land one at a time; second lander rebases |
| `src-tauri/src/commands/userlane.rs` (`COMMANDS`) | AB1, AB2, AB4, AB6, PH2 | Every new plain command that takes `State<UserStore>` is appended here, or `every_sync_user_store_command_runs_on_the_lane` fails; same landing order as `mod.rs` |
| `src-tauri/src/user/schema.rs` | AB1 only (V26) | One migration for all audiobook tables |
| `src-tauri/Cargo.toml`, `Cargo.lock` | AB1 (all audio deps), AB5 (`notify` if missing) | Rebase on any Live dependency change; never reorder |
| `src-tauri/src/lib.rs` | AB2 | Two lines (start/stop service); check the Live packages' changes before landing (G's native capture bridge may need it) |
| `src-tauri/src/modules/import.rs` | AB1 | `unpack_limited` becomes `pub(crate)`; nothing else |
| `src-tauri/tauri.conf.json` (`fileAssociations`), `src-tauri/src/deeplink.rs`, `src/app/deeplinks.ts` | AB5 | One association (`m4b`, role Viewer), one `Incoming` variant; `windows.rs::route_launch` unchanged |
| `src-tauri/src/qahook.rs` | nobody expected | Audio drops go through the existing `drop.txt`, the resume clock through AB2's debug-only command; a package that still needs a new request file appends it and documents it in the module header |
| `src/panels/registry.tsx` | AB3; Live: S9 (after AB3) | One entry + texts import |
| `src/app/App.tsx` | AB3 | One line in the top bar |
| `src/ipc/api.ts` | AB1; Live: S1 (after AB1) | One re-export line |
| `src/app/actions.ts`, `src/app/menu/model.ts`, `src-tauri/src/menu.rs`, generated `src-tauri/menu.json` | PT1 → AB3 → PT2 → PC3 | Append only; regenerate `menu.json` with `npm run menu:json` in the same commit (`model.test.ts` fails when stale); menu ids checked by `menuIds.release.test.ts` |
| `src/app/layouts.ts` | PT2 only | Presets move to `src/app/templates/`; save/restore stays |
| `src/panels/reader/ReaderPanel.tsx`, `ReaderBars.tsx`, `ChapterView.tsx`, `ParallelView.tsx`, `split/Pane.tsx` | PC2 (F2) → PC3 → AB8 → CW1b (F3) | Serial; each keeps its change to a few lines and puts logic in its own module |
| `src/app/speech/*` | AB8 only | AB3's audio-owner bridge uses the existing `claimSpeech`/`releaseSpeech` without editing these files |
| `src/panels/work/WorkPanel.tsx` | AB6 | Mount the read-along overlay only |
| `src-tauri/src/sync/studio.rs`, `docs/sync/SPEC.md` | AB4 → PH2 | One SPEC minor (3) for both |
| `src-tauri/src/content/mod.rs`, `src-tauri/src/bin/studio-pack.rs` | AB6 | `Db::Readalong` + `--readalong` |
| `scripts/check-repo.mjs` | AB7 (step 0, F0) | New patterns only; AB1's fixtures path is the one exception |
| `docs/QA-CHECKLIST.md` | every package | Own section, appended |

---

## 8. Effort and order

| Pkg | Effort | Wave | Order |
|---|---|---|---|
| AB0 playback spike | 1.5 d | F0 | 1 |
| PC0 split spike | 1 d | F0 | 1 |
| AB7 steps 0–3 (repo guard, inventory, mapping, bake-off) | 4.5 d (+1 night) | F0 | 1 |
| PH1 data refresh | 1 d | F0 | 2 |
| AB1 library + import | 4 d | F1 | 2 |
| PC1 sync core | 2 d | F1 | 2 |
| PT1 palette coverage | 2 d | F1 | 3 |
| CW2 word-study report | 1.5 d | F1 | 3 |
| AB2 player | 5 d | F2 | 3 |
| AB3 UI | 4 d | F2 | 4 |
| PC2 split view | 5 d | F2 | 3 |
| PT2 templates | 2.5 d | F2 | 5 |
| CW1a differences, compare panel | 1.5 d | F2 | 5 |
| AB4 sync + stats | 3 d | F3 | 5 |
| AB5 shop, watch, open with | 2.5 d | F3 | 6 |
| AB6 read-along runtime | 5 d | F3 | 5 |
| AB8 system-voice words | 1.5 d | F3 | 7 |
| PC3 integration | 3 d | F3 | 6 |
| PC4 work panes (optional) | 2 d | F3 | 8 |
| PH2 custom plans | 2.5 d | F3 | 7 |
| PH3 dossier read-aloud + parity | 1.5 d | F3 | 8 |
| CW1b differences in the reader | 1 d | F3 | 8 |
| AB7 steps 4–6 (runs, QA, package) | 2.5 d (+1–2 nights locally) | F4 | 8 |
| Integration QA (three platforms) | 3 d | F4 | 9 |
| **Total** | **≈ 63 d** (61 without PC4) | | |

---

## 9. Sources

- Microsoft Store Policies 7.20, §10.8.1–10.8.2: https://learn.microsoft.com/en-us/windows/apps/publish/store-policies (fetched 2026-12-19)
- Apple App Review Guidelines 3.1.1, 3.1.1(a), 3.1.3, 3.1.3(a), 2.4.5: https://developer.apple.com/app-store/review/guidelines/ (fetched 2026-12-19; the page carries no date)
- Socinus Bible ADR 0049 no. 7 (shop link per storefront), ADR 0098 (statistics), ADR 0045/0066/0115 (split view); `apps/mobile/src/audiobooks/catalog.json`
- Web Speech `boundary` event: https://developer.mozilla.org/en-US/docs/Web/API/SpeechSynthesisUtterance/boundary_event; WebKitGTK speech via libspiel: https://bugs.webkit.org/show_bug.cgi?id=270742; voice quirks: https://readium.org/speech/docs/WebSpeech.html
- Montreal Forced Aligner: https://github.com/MontrealCorpusTools/Montreal-Forced-Aligner, models: https://mfa-models.readthedocs.io/en/latest/acoustic/index.html, MFA 3.0 paper: https://arxiv.org/abs/2606.18466
- torchaudio model licences: https://docs.pytorch.org/audio/stable/generated/torchaudio.pipelines.WAV2VEC2_ASR_BASE_960H.html (MIT), https://docs.pytorch.org/audio/stable/generated/torchaudio.pipelines.VOXPOPULI_ASR_BASE_10K_DE.html (CC BY-NC 4.0), https://docs.pytorch.org/audio/stable/generated/torchaudio.pipelines.MMS_FA.html (CC BY-NC 4.0)
- XLSR models: https://huggingface.co/jonatasgrosman/wav2vec2-large-xlsr-53-german, https://huggingface.co/jonatasgrosman/wav2vec2-large-xlsr-53-polish (Apache-2.0)
- WhisperX: https://github.com/m-bain/whisperX; ctc-forced-aligner: https://github.com/MahmoudAshraf97/ctc-forced-aligner; whisper-timestamped: https://github.com/linto-ai/whisper-timestamped
- Rust crates: https://github.com/pdeljanov/Symphonia (codec table; Opus via `symphonia-adapter-libopus`), https://github.com/Sinono3/souvlaki, https://docs.rs/id3 (CHAP/CTOC frames), https://docs.rs/mp4ameta (chapters)
- Custom-protocol range requests in wry (macOS/Windows only): https://docs.rs/crate/wry/0.56.0/source/examples/streaming.rs
- Cloud GPU prices (third-party trackers, unverified against the providers): https://computeprices.com/providers/vast/gpus/rtx4090, https://markaicode.com/pricing/vast-ai-pricing/

---

## 10. Open questions for the owner

Each with the recommendation the plan assumes until decided.

| # | Question | Recommendation |
|---|---|---|
| Q1 | May alignment models with a non-commercial licence (Meta MMS, VoxPopuli; CC BY-NC 4.0) be used to compute the timings? | No. Use MIT/Apache/CC BY models only (CTC with XLSR models, MFA). |
| Q2 | Full alignment run on the owner's Mac (one or two nights, no cost) or on a rented cloud GPU (≈ $1–3, but the spoken scripts, i.e. the works' text, leave the owner's machines)? | Locally, including the bake-off. The rented GPU only as a fallback with the owner's consent, a cost cap and the instance deleted after the run. |
| Q3 | Read-along in 1.0.0 only for the 25 editions with a local script, or also for the 16 catalogue editions without one (scripts missing locally)? | 25 now; the rest in 1.0.x once their scripts are found (or sentence level from the work text). |
| Q4 | Imported audiobooks: copy into Studio's folder or keep them where they are? | Copy by default (robust, like the app); "keep in place" as an option in the website and Microsoft Store builds (a future sandboxed Mac App Store build copies only). |
| Q5 | Microsoft Store edition: show the shop link and product links like the website build? | Yes. Policy 10.8.1 allows it for non-game apps; no prices in the app. |
| Q6 | A Mac App Store edition does not exist yet; when it comes: hint only everywhere (decided), or also the US-storefront link like the iPhone app? | Hint only; the switch is built and unit-tested now, the real-app check follows with that build. |
| Q7 | Downloads watch: off until turned on, or on by default? | Off by default; offered once after the first import. |
| Q8 | Studio's own reading plans on the phone need an app change (the app ignores `origin: studio`). Schedule it for the next app version? | Yes. Studio already projects the phone's plans in 1.0.0 (PH2). |
| Q9 | Work panes in the split view (PC4) in 1.0.0, or after? | After, unless an agent is free in wave F3. |
| Q10 | The catalogue lacks newer editions (e.g. *Über die Obrigkeit*, Diogenes). Update the app's `catalog.json` first (one source), or keep a Studio supplement? | Studio supplement now; merge into the app catalogue with its next release. |
| Q11 | "Open with": register Studio for `.m4b` only, or also for MP3 and other audio files? | `.m4b` only, as a viewer (never the default app); other formats come in by dialog, drag and drop or the Downloads watch. |

---

## 11. Owner decisions (2026-12-19)

The owner answered the open questions of §10 on 2026-12-19. These decisions override the package tables, waves and acceptance items above where they differ.

- **Q1, Q2, Q3: read-along for audiobooks is dropped from 1.0.0.** No forced alignment runs, locally or on rented machines, and no `readalong.szdb` is built.
  - **AB6** (read-along runtime) and **AB7** (read-along data production, all steps including the repo guard of step 0) are removed. Their hotspots in §7.3 (`content/mod.rs`, `studio-pack.rs`, `WorkPanel.tsx`, `scripts/check-repo.mjs`) are no longer claimed by these packages.
  - Acceptance items 19, 20, 23 and 25 of §2.3, the read-along part of item 24, and decisions 12 and 13 of ADR 0011 do not apply.
  - The critical path becomes AB0 → AB1 → AB2 → AB3. The effort drops by AB6 (5 d) and AB7 (7 d plus machine time).
- **AB8 stays.** It marks the current word while the system voice reads aloud. It needs no alignment and uses the speech engine's `boundary` events.
- **Q4–Q9 and Q11: the recommendations of §10 are accepted as written.**
  - Imported audiobooks are copied by default. "Keep in place" is an option in the website and Microsoft Store builds.
  - Shop and product links appear in the website and Microsoft Store builds, without prices. A Mac App Store build shows a hint only.
  - The Downloads watch is off until turned on and is offered once after the first import.
  - Studio's own reading plans on the phone wait for the next app version.
  - Work panes in the split view (PC4) are built only if an agent is free in F3.
  - "Open with" is registered for `.m4b` only, as a viewer.
- **Q10: no Studio catalogue supplement.** Studio uses the app's catalogue as it is. Editions missing there are imported like foreign audiobooks.
