# Live Studio: saved shows and media library (1.0.0, package C)

What the Live Studio keeps between sessions: its **show** (scenes, sources, canvas formats; the scene model of `src/live/scene/model.ts`) and the **media library** (pictures, videos and audio files the user imported). Plan: `PLAN.md` §12; security rules: §6.3.

| Part | Where |
|---|---|
| Show files, validation (Rust port of `checkShow`) | `src-tauri/src/live/show.rs` |
| Media library, `livemedia:` protocol | `src-tauri/src/live/media.rs` (registered in `lib.rs`) |
| Commands (Live Studio window only) | `src-tauri/src/commands/live_show.rs`, allow-list in `commands/mod.rs` |
| Typed calls | `src/ipc/live.ts` (`liveApi.show*`, `liveApi.media*`, `liveMediaUrl`) |
| Load, autosave | `src/live/persist.ts` |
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

**The show's canvas formats** (`show.formats`: base, output size, fps, bitrate, active) are the source of truth since package M: the formats panel (`src/live/ui/FormatsPanel.tsx`) edits them. Going live puts on air the formats that ready destinations are routed to (`goLiveFormats` in `destinations.ts`, at most two, in the show's order; it sets `active`), `broadcast.ts` starts one output per active format (`startOutputs`) and the worker encodes exactly those. `settings.config.video` in `live.json` (the 0.4.x quality preset `720p30`/`1080p30`) only seeds the first show of an installation (`createLiveStore` → `defaultShow`); changing it later leaves the show alone. Old shows load unchanged: their formats already carry sizes, rates and bitrates.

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

## Video sources (package F)

A video file of the media library as a scene source (`src/live/sources/video.ts`; menu entry, properties and the runner `VideoSources` in `ui/VideoSourcePanel.tsx`).

- **Playing**: a `<video crossOrigin="anonymous">` on `liveMediaUrl(id)` plays the file (MP4/H.264, MOV, WebM — what the webview decodes). Each new frame (`requestVideoFrameCallback`, else polled at the output rate) is drawn into a bitmap and sent with `LiveEngine.sourceBitmap`, like the picture sources: at most at the highest frame rate of the active outputs (paced by media time: WebKit delivers frame callbacks on display refreshes, 33/17/50 ms apart for a 30 fps file) and at most at their largest side (never enlarged). A video source is therefore declared `feed: 'bitmap'` (`workerSourceOf`): before its first frame and after a "hide" end it shows nothing (no test picture), and a hidden end fades out. No worker or GL change.
- **Only on air**: a player opens its file when its scene first goes on air (an item drawn in the program scene on an active format) and plays only then; off air it is paused (no decoding). With "restart" on (default, like OBS) it seeks back to its in point when leaving the air, so the first frame is ready when the scene comes back. A source that no scene uses, another file or the end of the window closes the element (`removeAttribute('src')`, `load()`).
- **Part and end**: `inS`/`outS` (seconds; `outS` null = the end). A whole file loops natively (no gap), a part by seeking back at its out point; without loop the last frame stays (`end: 'hold'`) or fades out over 300 ms (`'hide'`). Play, pause and restart are runtime controls (not saved); the properties show position and length and set in/out points from the current position.
- **WebM**: WebKit plays WebM from `livemedia:` but treats its frames as foreign despite CORS (the canvas is tainted, the compositor would refuse the bitmaps, and no frame callbacks come). A WebM file up to 256 MB (`MAX_WEBM_BYTES`) is therefore read whole into a `blob:` URL; a larger one is refused and the properties ask to convert it to MP4. As a safety net the first frame drawn of every file is checked (`ForeignFramesError` → error state with a message instead of a silent empty picture).
- **GIFs**: where the webview has WebCodecs `ImageDecoder`, animated GIFs of the library can be picked too and play frame by frame (only the frame shown is decoded; in/out points and sound do not apply). Without it they are not offered (the image source shows their first frame). WKWebView on macOS has no `ImageDecoder` (checked in the app), and an `<img>` GIF drawn into a canvas does not advance there (measured, in and out of the DOM), so on the Mac GIFs stay first-frame-only for now.
- **Hidden window**: frame callbacks stop when the webview stops rendering; a watchdog then sends a frame every 250 ms while playing (and checks the out point), so the picture slows down but does not freeze.
- **Show fields** (defaults in `checkShow` and `show.rs`): `restart` (true), `inS` 0–`MAX_VIDEO_S` (24 h), `outS` null or above `inS` (else null), `end` `hold`/`hide`, `muted` (false), `volume` 0–1 (1).

### Video sound (for package H)

Until the audio mixer exists every video element stays **muted**: no video sound reaches the stream or the speakers (a looped video would otherwise also feed the microphone). The properties say so. The mixer takes over with `provideVideoAudio(sink)` from `sources/video.ts`:

| `VideoAudio` member | Called |
|---|---|
| `attach(sourceId, element) → boolean` | once per element when it opens (or for all open ones when the sink is provided): route it into the program mix, e.g. `ctx.createMediaElementSource(element)` in the mixer's `AudioContext` (the element is CORS-clean). `true` = routed: the player unmutes the element (its sound no longer reaches the speakers directly). |
| `level(sourceId, muted, volume)` | after `attach` and on every change of the source's `muted`/`volume` (0..1). |
| `detach(sourceId)` | the element goes away (source removed, other file, window closed). |

The track offered is the `<video>` element itself (muted until `attach` says it is routed; CORS-clean, WebM from a `blob:` URL), so the mixer wires it with `createMediaElementSource`; WKWebView has no `HTMLMediaElement.captureStream`. Providing or withdrawing a sink reopens every open element at its position (an element can be routed only once). The mixer also decides monitoring (OBS "monitor off/only/and output") and shows the video as an input with a meter.

### Open points

- **Cheaper frames** (M/I/O): `VideoFrame`s through `sourceFrame` would skip the 2D draw per frame (zero-copy into WebGL). That needs a way to empty a `video` feed without the test picture (e.g. `sourceFrame` with `frame: null`, or a `blank` flag on the `video` declaration) and a fade like bitmaps have; then `video.ts` can switch its sink.
- **Preview scene** (I): players run only for the program scene; with a preview scene they should also show (paused, first frame) there.
- **Video posters**: the library has no thumbnails for videos yet; a poster could be painted from the first frame when imported.
- **WebM metadata** (media library): the import reads picture size and length only from MP4/MOV, so WebM files show neither in the library (the player learns them from the element).
- **GIFs on the Mac**: would need frames decoded outside the webview (e.g. by the Rust core) or `ImageDecoder` in WebKit.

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
