# Live Studio: saved shows and media library (1.0.0, package C)

What the Live Studio keeps between sessions: its **show** (scenes, sources, canvas formats; the scene model of `src/live/scene/model.ts`) and the **media library** (pictures, videos and audio files the user imported). Plan: `PLAN.md` §12; security rules: §6.3.

| Part | Where |
|---|---|
| Show files, validation (Rust port of `checkShow`) | `src-tauri/src/live/show.rs` |
| Media library, `livemedia:` protocol | `src-tauri/src/live/media.rs` (registered in `lib.rs`) |
| Commands (Live Studio window only) | `src-tauri/src/commands/live_show.rs`, allow-list in `commands/mod.rs` |
| Typed calls | `src/ipc/live.ts` (`liveApi.show*`, `liveApi.media*`, `liveMediaUrl`) |
| Load, autosave, quality ↔ formats | `src/live/persist.ts` |
| UI ("Scene collection", "Media") | `src/live/ui/LibraryPanel.tsx` (also starts the persistence) |
| Cases both validations agree on | `src/live/scene/check-show.cases.json` (`showParity.test.ts`, `live::show` tests) |

## Shows

- **Files**: `<app data>/live-shows/<id>.json` = `{ "name", "updatedAt", "show" }`, compact JSON, at most 8 MB; ids like every model id (`[a-z0-9-]{1,64}`, the window uses `crypto.randomUUID()`). `<app data>/live-shows/last` names the show opened last; without it the newest show opens. The UI calls a show a **scene collection** (OBS term; DE "Szenensammlung", PL "Kolekcja scen").
- **Validation**: every show Rust writes went through `show::check_show`, a line-by-line port of `checkShow` (same limits, ids, even sizes 160–3840, repairs). What is not in the model is dropped, so a show file can hold no paths, no stream keys and no protected text (verse sources never carry their verse; a text source holds only what the user typed, at most 2,000 characters). Loading checks in Rust and again with `checkShow` in the window.
- **Keeping both in step**: `check-show.cases.json` holds inputs and the results of `checkShow`; the TS test and the Rust test both compare against it, and a Rust test compares the `MAX_*` limits and `SHOW_SCHEMA` with `model.ts`. A package that changes `checkShow` (a new field with its default, a new source kind) regenerates the results with `UPDATE_SHOW_CASES=1 npx vitest run src/live/scene/showParity.test.ts`, reviews the diff and ports the change to `show.rs` until `cargo test --lib live::show` passes — otherwise Rust drops the new field on every save.
- **Newer schemas**: a file whose `show.schema` is above the app's `SHOW_SCHEMA` was written by a newer Socinus Studio. It is listed (read-only, disabled in the list), never loaded, saved over or renamed; deleting it stays possible. When it was the last show, the window starts a new show and says so.
- **Autosave** (`persist.ts`): 1 s after the last change of `store.show`, at the latest 5 s after the first unsaved change (a long drag is still written), and when the window is hidden or closed. Rust writes through a synced temporary file and renames it (`fileio::write_durable`): a crash leaves the old or the new file. Failures are reported once per run of failures in the panel. Programmatic loads are not saved back.
- **Switching** collections, creating and deleting them is locked while on air; renaming is not.

## One source of truth for picture formats

**The show's canvas formats** (`show.formats`: base, output size, fps, bitrate, active) are the source of truth. `settings.config.video` in `live.json` (the 0.4.x quality preset `720p30`/`1080p30`) stays only as:

1. **Migration seed**: the first show of an installation is built from it (`createLiveStore` → `defaultShow`) and saved as the first scene collection.
2. **Legacy control** until package M's formats panel replaces the quality select of the destination panel: picking a preset applies it to every format of the current show (`withQuality`: output size with the shorter side 720/1080 in the base's aspect, fps, bitrate; the base — the editor's coordinates — stays, so layouts and text sizes keep their look) and the show is autosaved.
3. **Follower**: when a loaded show matches a preset (`qualityOf`), the store's preset is set to it (in memory), so code that still reads the preset until package M (`formatVideo` in `engine/composition.ts` for the 16:9 and 9:16 formats, `broadcast.ts`) agrees with the show. A show with custom formats leaves the preset as it is.

When M lands: the formats panel edits `show.formats` directly, `broadcast.ts` builds `outputs` from `activeFormats(show)`, the quality select goes; then `withQuality`/`qualityOf` and the subscription in `persist.ts` can go too, and `config.video` only seeds new shows.

## Media library

- **Import**: `liveApi.mediaImport(kind?)` — Rust opens the system file dialog (several files; filters for pictures, videos, audio), copies each file into `<app data>/live-media/<sha256>.<ext>` while hashing it, and indexes it in `live-media/index.json`. The same content is stored once (`existing` in the result). Files are copied right away, so the library works in the Mac App Store sandbox (the store edition needs `com.apple.security.files.user-selected.read-only`, or read-write, in its entitlements for the open dialog; `src-tauri/Entitlements.plist` has only camera and microphone today).
- **Ids, not paths**: the window gets the media id (SHA-256 of the content), kind, format, original file name, size, picture size (EXIF or MP4 display rotation applied), duration (MP4/MOV/M4A, WAV), date and whether a thumbnail exists. Never a path.
- **Formats** (from the content, not the file name): pictures PNG, JPEG, GIF, WebP; videos MP4/M4V, MOV, WebM (not other Matroska); audio M4A/AAC, MP3, AAC (ADTS), WAV, Ogg, FLAC. Refused: SVG (scripts), HEIC/AVIF (WebView2), anything else.
- **Limits** with a reason per refused file: picture 50 MB, audio 512 MB, video 4 GB, library 20 GB in total and 2,000 files.
- **Thumbnails**: pictures only, longest side 320 px, JPEG (PNG with transparency) in `live-media/thumbs/`. No video posters yet (that needs a decoder; package F can paint one in the window from the first frame).
- **Testing the dialog** (debug builds with the QA hook, `src-tauri/src/qahook.rs`): write a file path to `$SOZZINI_QA_DIR/live-media-hint.txt`, press "Import media …" (AX press in the app's own window), then `ok` into `panel.txt`; the dialog opens at that file with it selected.
- **Delete**: `liveApi.mediaDelete(id)` refuses while saved shows use the item (any string equal to the id counts, also in shows of newer apps) and returns those shows; `force` deletes anyway (their sources then show nothing). The panel writes pending changes of the current show first and asks twice.

### The `livemedia:` protocol (for packages D, F, H)

- URL: `liveMediaUrl(id)` for the file, `liveMediaUrl(id, true)` for the thumbnail — `livemedia://localhost/<id>` on macOS/Linux, `http://livemedia.localhost/<id>` on Windows (`convertFileSrc`).
- Only the Live Studio window gets answers (by webview label); every other window gets 403. Only ids resolve; `index.json` and anything else gives 404.
- `GET`/`HEAD` with byte ranges (`Range: bytes=…`, 206 with `Content-Range`); one answer carries at most 4 MB, a file without a range request is answered whole up to 64 MB, larger ones in parts. Media elements continue by themselves.
- CORS: `Access-Control-Allow-Origin` echoes the app's own origins (`tauri://localhost`, `http(s)://tauri.localhost`, the dev server in debug builds), with `Content-Range` exposed. So a worker may `fetch` it and pictures/videos with `crossOrigin = 'anonymous'` stay usable on a WebGL canvas.
- CSP (`tauri.conf.json`, release and dev): `livemedia: http://livemedia.localhost` in `img-src`, `media-src` and `connect-src` only.

What the next packages need:

- **D** (image, slideshow sources): pick from `store.media` (kind `image`), store `mediaId(s)` in the source, load with `fetch(liveMediaUrl(id))` → `createImageBitmap(blob)` (or an `<img crossOrigin="anonymous">`) and send the bitmap to the worker (`sourceBitmap`). Large pictures: `createImageBitmap(blob, { resizeWidth })` to the canvas size.
- **F** (video source): `<video crossOrigin="anonymous" src={liveMediaUrl(id)} muted playsInline loop>`; ranges and `media-src` are in place; frames through `requestVideoFrameCallback`/`VideoFrame`. Duration and display size are in the item.
- **H** (audio files, later): kind `audio`, same URL for `<audio crossOrigin="anonymous">` or `fetch` → `decodeAudioData`.
- **E**: verse sources keep no text in the show; a new source kind or field goes through `checkShow`, the case file and `show.rs` (see above).
- **K**: `commands/mod.rs` is K's in wave 3; recordings do not belong in `live-media/` (the library counts its own files only).
- **M**: see "One source of truth" above.

## Picture sources (package D)

Image, slideshow, colour and text sources (`src/live/sources/`, properties in `ui/SourcesPanel.tsx`).

- **Painting**: `pictures.ts` runs one painter per such source that a scene uses and sends its bitmaps with `LiveEngine.sourceBitmap` (`sourceBitmap` of protocol v2). A painter paints only when what it shows changed (source fields, the item's box, the media library) or the engine is new; slideshows and tickers also on their own clock, and only while their scene is on air. Store changes are handled in a microtask, after the engine declared a new source.
- **Sizes**: text and painted gradients at the item's box in the displayed output (output pixels; the box of the item in the scene on air, else of its first item; widened by its crop), pictures decoded at most at the largest active output side (at least 1280), every bitmap within 3840×2160 pixels and 4096 per side (`paint.ts`). One bitmap per source serves every format: a format whose box has another aspect shows it fitted (text items start with `fit`).
- **Colours**: solid and two-colour linear gradients are drawn by the worker (`feed: 'colour'`); radial gradients or stops in between make the source a bitmap source (`isPaintedColour`, same CSS conventions as the shader).
- **Slideshows**: only the picture on air is in the compositor and at most one more is decoded ahead; pictures deleted from the library are skipped; shuffle draws a new order each round without repeating the last picture.
- **Text**: font size in base pixels of the format, app fonts (`--font-*`), outline, shadow, background box (the whole item box), wrap at the box width; a ticker repaints at most 30 times a second while on air. Only what the user typed (no works, `MAX_TEXT`).
- **Show fields** (defaults in `checkShow` and `show.rs`): slideshow `order` (`sequence`/`shuffle`), `transition` (`fade`/`cut`), `transitionMs` 100–5000; colour `shape` (`linear`/`radial`), `stops` (≤ `MAX_COLOUR_STOPS` = 8, `at` 0–1); text `size` 8–400, `bold`, `outline`, `outlineWidth` 0–40, `shadow`, `wrap`, `ticker`, `tickerSpeed` 10–2000, font also `hebrew`.
- **For E, F, G**: `provideSourceKind(kind, make)` adds a kind to the "Add source" menu and `provideSourceProperties(kind, View)` its properties view (both at module load of the package's own module), so `SourcesPanel.tsx` does not change.

## Commands

All refuse calls from any window but `live` (`require_live` and `WINDOW_COMMANDS`).

| Command | Does |
|---|---|
| `live_show_list` | Saved shows, newest first (`id`, `name`, `updatedAt`, `scenes`, `readOnly`) |
| `live_show_load(id?)` | A show (checked and repaired); without id the last one; `null` without shows |
| `live_show_save(id, name?, show)` | Checks and writes; `name` null keeps the saved name; refuses newer schemas |
| `live_show_rename(id, name)` | Renames (not a newer-schema file) |
| `live_show_delete(id)` | Deletes |
| `live_media_list` | Items, total size, limits |
| `live_media_import(kind?)` | Dialog + import; `added`, `existing`, `failed` (`unsupported`, `tooLarge`, `libraryFull`, `tooMany`, `unreadable`, with the limit) |
| `live_media_delete(id, force)` | Deletes, or `deleted: false` with the shows that use it |
