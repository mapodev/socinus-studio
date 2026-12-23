# Live Studio: saved shows and media library (1.0.0, package C)

What the Live Studio keeps between sessions: its **show** (scenes, sources, canvas formats, studio mode and transition (package I, `STUDIO.md`); the scene model of `src/live/scene/model.ts`) and the **media library** (pictures, videos and audio files the user imported). Plan: `PLAN.md` §12; security rules: §6.3.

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
- **Autosave** (`persist.ts`): 1 s after the last change of `store.show`, at the latest 5 s after the first unsaved change (a long drag is still written), and when the window is hidden or closed. Rust writes through a synced temporary file and renames it (`fileio::write_durable`): a crash leaves the old or the new file. Failures are reported once per run of failures in the panel; the changes stay pending and are tried again with the next change, on hiding, closing and switching. Switching to another collection or creating one while they still cannot be saved asks first (`loseChanges`); "Cancel" keeps the current one open. Programmatic loads are not saved back.
- **Switching** collections, creating and deleting them is locked while on air; renaming is not.
- **Backup**: the complete backup carries the shows, but not the files of the media library (`live-media/`): on another computer, sources that use them stay empty until the files are imported there. A restore never overwrites a show here; another state of it is added beside, and an open Live Studio lists the restored shows at once (ADR 0004).

## One source of truth for picture formats

**The show's canvas formats** (`show.formats`: base, output size, fps, bitrate, active) are the source of truth since package M: the formats panel (`src/live/ui/FormatsPanel.tsx`) edits them. Going live puts on air the formats that ready destinations are routed to (`goLiveFormats` in `destinations.ts`, at most two, in the show's order; it sets `active`), `broadcast.ts` starts one output per active format (`startOutputs`) and the worker encodes exactly those. `settings.config.video` in `live.json` (the 0.4.x quality preset `720p30`/`1080p30`) only seeds the first show of an installation (`createLiveStore` → `defaultShow`); changing it later leaves the show alone. Old shows load unchanged: their formats already carry sizes, rates and bitrates.

## Media library

- **Import**: `liveApi.mediaImport(kind?)` — Rust opens the system file dialog (several files; filters for pictures, videos, audio), copies each file into `<app data>/live-media/<sha256>.<ext>` while hashing it, and indexes it in `live-media/index.json`. The same content is stored once (`existing` in the result). Files are copied right away, so the library works in the Mac App Store sandbox (the store edition needs `com.apple.security.files.user-selected.read-only`, or read-write, in its entitlements for the open dialog; `src-tauri/Entitlements.plist` has only camera and microphone today).
- **Ids, not paths**: the window gets the media id (SHA-256 of the content), kind, format, original file name, size, picture size (EXIF or MP4 display rotation applied), duration (MP4/MOV/M4A, WAV), date and whether a thumbnail exists. Never a path.
- **Formats** (from the content, not the file name): pictures PNG, JPEG, GIF, WebP; videos MP4/M4V, MOV, WebM (not other Matroska); audio M4A/AAC, MP3, AAC (ADTS), WAV, Ogg, FLAC; colour tables `.cube` (kind `lut`, package O: text without a magic number, so taken by its name and checked in full, see "Video filters"). Refused: SVG (scripts), HEIC/AVIF (WebView2), anything else.
- **Damaged files** are refused on import (`damaged`), so they never fail only on air: an MP4/MOV/M4A must have its boxes up to the end of the file and a movie header with a track (a fragmented file cut in its last fragment still plays and is taken), a WebM its EBML header and a segment that fits, a WAV a readable header, a PNG/JPEG must decode (GIF and WebP: header only). A video that still cannot be played says why on air (damaged, codec not supported, not readable) instead of a bare media error code.
- **Limits** with a reason per refused file: picture 50 MB, colour table 16 MB, audio 512 MB, video 4 GB, library 20 GB in total and 2,000 files.
- **Thumbnails**: pictures only, longest side 320 px, JPEG (PNG with transparency) in `live-media/thumbs/`. No video posters yet (that needs a decoder; package F can paint one in the window from the first frame).
- **Testing the dialog** (debug builds with the QA hook, `src-tauri/src/qahook.rs`): write a file path to `$SOZZINI_QA_DIR/live-media-hint.txt`, press "Import media …" (AX press in the app's own window), then `ok` into `panel.txt`; the dialog opens at that file with it selected.
- **Delete**: `liveApi.mediaDelete(id)` refuses while saved shows use the item (any string equal to the id counts, also in shows of newer apps) and returns those shows; `force` deletes anyway (their sources then show nothing). The panel writes pending changes of the current show first and asks twice.

### The `livemedia:` protocol (for packages D, F, H)

- URL: `liveMediaUrl(id)` for the file, `liveMediaUrl(id, true)` for the thumbnail — `livemedia://localhost/<id>` on macOS/Linux, `http://livemedia.localhost/<id>` on Windows (`convertFileSrc`).
- Only the Live Studio window gets answers (by webview label); every other window gets 403. Only ids resolve; `index.json` and anything else gives 404.
- `GET`/`HEAD` with byte ranges (`Range: bytes=…`, 206 with `Content-Range`); one answer carries at most 4 MB, a file without a range request is answered whole up to 64 MB, larger ones in parts. Media elements continue by themselves.
- CORS: `Access-Control-Allow-Origin` echoes the app's own origins (`tauri://localhost`, `http(s)://tauri.localhost`, and in debug builds the origin of the configured `build.devUrl`, which QA builds move to another port), with `Content-Range` exposed. Without it a `<video crossOrigin>` fails with `MediaError` 4 and a `fetch` with "Load failed" (QA 2026-12-20: a QA build on port 5191 played no video). So a worker may `fetch` it and pictures/videos with `crossOrigin = 'anonymous'` stay usable on a WebGL canvas.
- CSP (`tauri.conf.json`, release and dev): `livemedia: http://livemedia.localhost` in `img-src`, `media-src` and `connect-src` only.

What the next packages need:

- **D** (image, slideshow sources): pick from `store.media` (kind `image`), store `mediaId(s)` in the source, load with `fetch(liveMediaUrl(id))` → `createImageBitmap(blob)` (or an `<img crossOrigin="anonymous">`) and send the bitmap to the worker (`sourceBitmap`). Large pictures: `createImageBitmap(blob, { resizeWidth })` to the canvas size.
- **F** (video source): `<video crossOrigin="anonymous" src={liveMediaUrl(id)} muted playsInline loop>`; ranges and `media-src` are in place; frames through `requestVideoFrameCallback`/`VideoFrame`. Duration and display size are in the item.
- **H** (audio files): kind `audio`, played by the mixer's music channels through `<audio crossOrigin="anonymous">` on the same URL (see "Audio mixer" below).
- **E**: verse sources keep no text in the show; a new source kind or field goes through `checkShow`, the case file and `show.rs` (see above).
- **K**: `commands/mod.rs` is K's in wave 3; recordings do not belong in `live-media/` (the library counts its own files only).
- **M**: see "One source of truth" above.

## Picture sources (package D)

Image, slideshow, colour and text sources (`src/live/sources/`, properties in `ui/SourcesPanel.tsx`).

- **Painting**: `pictures.ts` runs one painter per such source that a scene uses and sends its bitmaps with `LiveEngine.sourceBitmap` (`sourceBitmap` of protocol v2). A painter paints only when what it shows changed (source fields, the item's box, the media library) or the engine is new; slideshows and tickers also on their own clock, and only while their scene is on air. Store changes are handled in a microtask, after the engine declared a new source.
- **Sizes**: text and painted gradients are painted once per painted format (package SW: every active format and the one shown in the editor, `paintedFormats`) at the item's box in that format's output (output pixels; the box of the item in the scene on air, else of its first item; widened by its crop) and sent with that format, so each output gets a picture laid out and sharp for its own box. Pictures (image, slideshow) are decoded once, at most at the largest active output side (at least 1280), and every format shows that bitmap fitted. Every bitmap stays within 3840×2160 pixels and 4096 per side (`paint.ts`).
- **Colours**: solid and two-colour linear gradients are drawn by the worker (`feed: 'colour'`); radial gradients or stops in between make the source a bitmap source (`isPaintedColour`, same CSS conventions as the shader).
- **Slideshows**: only the picture on air is in the compositor and at most one more is decoded ahead; pictures deleted from the library are skipped; shuffle draws a new order each round without repeating the last picture.
- **Text**: font size in base pixels of the format, app fonts (`--font-*`), outline, shadow, background box (the whole item box), wrap at the box width; a ticker repaints at most 30 times a second while on air. Only what the user typed (no works, `MAX_TEXT`).
- **Show fields** (defaults in `checkShow` and `show.rs`): slideshow `order` (`sequence`/`shuffle`), `transition` (`fade`/`cut`), `transitionMs` 100–5000; colour `shape` (`linear`/`radial`), `stops` (≤ `MAX_COLOUR_STOPS` = 8, `at` 0–1); text `size` 8–400, `bold`, `outline`, `outlineWidth` 0–40, `shadow`, `wrap`, `ticker`, `tickerSpeed` 10–2000, font also `hebrew`.
- **For E, F, G**: `provideSourceKind(kind, make)` adds a kind to the "Add source" menu and `provideSourceProperties(kind, View)` its properties view (both at module load of the package's own module), so `SourcesPanel.tsx` does not change.

## Video sources (package F)

A video file of the media library as a scene source (`src/live/sources/video.ts`; menu entry, properties and the runner `VideoSources` in `ui/VideoSourcePanel.tsx`).

- **Playing**: a `<video crossOrigin="anonymous">` on `liveMediaUrl(id)` plays the file (MP4/H.264, MOV, WebM — what the webview decodes). Each new frame (`requestVideoFrameCallback`, else polled at the output rate) is drawn into a bitmap and sent with `LiveEngine.sourceBitmap`, like the picture sources: at most at the highest frame rate of the active outputs (paced by media time: WebKit delivers frame callbacks on display refreshes, 33/17/50 ms apart for a 30 fps file) and at most at their largest side (never enlarged). A video source is therefore declared `feed: 'bitmap'` (`workerSourceOf`): before its first frame and after a "hide" end it shows nothing (no test picture), and a hidden end fades out. No worker or GL change.
- **Only on air**: a player opens its file when its scene first goes on air (an item drawn in the program scene on an active format) and plays only then; off air it is paused (no decoding). With "restart" on (default, like OBS) it seeks back to its in point when leaving the air, so the first frame is ready when the scene comes back. **Pre-roll** (quick mode too): the videos of the cued scene and of up to `PREROLL_SOURCES` (4) scenes after the program scene open paused on their first frame, which goes to the compositor as soon as it is decoded (`loadeddata`; WebKit lands the first seek with metadata only), so a cut shows the video at once instead of the other layers on black (QA 2026-12-20: 5–7 frames, ~200 ms, before; none after). A source that no scene uses, another file or the end of the window closes the element (`removeAttribute('src')`, `load()`).
- **Part and end**: `inS`/`outS` (seconds; `outS` null = the end). A whole file loops natively (no gap), a part by seeking back at its out point; without loop the last frame stays (`end: 'hold'`) or fades out over 300 ms (`'hide'`). Play, pause and restart are runtime controls (not saved); the properties show position and length and set in/out points from the current position.
- **WebM**: WebKit plays WebM from `livemedia:` but treats its frames as foreign despite CORS (the canvas is tainted, the compositor would refuse the bitmaps, and no frame callbacks come). A WebM file up to 256 MB (`MAX_WEBM_BYTES`) is therefore read whole and played through Media Source Extensions (`webmType` reads the codecs from the file's head; VP8/VP9 with Opus/Vorbis): data the page appends is its own in every origin. A `blob:` URL is only the fallback (AV1, or MSE refused the file): its frames are foreign as well in the app's origin `tauri://localhost`, i.e. in every installed build, and drawable only from a dev server's `http://localhost` (QA 2026-12-20; the CSP's `media-src` also lacked `blob:` until then). A larger file is refused and the properties ask to convert it to MP4. As a safety net the first frame drawn of every file is checked (`ForeignFramesError` → error state with a message instead of a silent empty picture).
- **GIFs**: where the webview has WebCodecs `ImageDecoder`, animated GIFs of the library can be picked too and play frame by frame (only the frame shown is decoded; in/out points and sound do not apply). Without it they are not offered (the image source shows their first frame). WKWebView on macOS has no `ImageDecoder` (checked in the app), and an `<img>` GIF drawn into a canvas does not advance there (measured, in and out of the DOM), so on the Mac GIFs stay first-frame-only for now.
- **Hidden window**: frame callbacks stop when the webview stops rendering; a watchdog then sends a frame every 250 ms while playing (and checks the out point), so the picture slows down but does not freeze.
- **Show fields** (defaults in `checkShow` and `show.rs`): `restart` (true), `inS` 0–`MAX_VIDEO_S` (24 h), `outS` null or above `inS` (else null), `end` `hold`/`hide`, `muted` (false), `volume` 0–1 (1).

### Video sound (for package H)

Without a running audio mixer every video element stays **muted**: no video sound reaches the stream or the speakers (a looped video would otherwise also feed the microphone). The properties say so. The mixer (package H) takes over with `provideVideoAudio(sink)` from `sources/video.ts` as soon as it runs (`MixerPanel.tsx` provides `mediaElementAudio(store)` of `audio/inputs.ts`, and withdraws it when the window closes):

| `VideoAudio` member | Called |
|---|---|
| `attach(sourceId, element) → boolean` | once per element when it opens (or for all open ones when the sink is provided): route it into the program mix, e.g. `ctx.createMediaElementSource(element)` in the mixer's `AudioContext` (the element is CORS-clean). `true` = routed: the player unmutes the element (its sound no longer reaches the speakers directly). |
| `level(sourceId, muted, volume)` | after `attach` and on every change of the source's `muted`/`volume` (0..1). |
| `detach(sourceId)` | the element goes away (source removed, other file, window closed). |

The track offered is the `<video>` element itself (muted until `attach` says it is routed; CORS-clean, WebM from a `blob:` URL), so the mixer wires it with `createMediaElementSource`; WKWebView has no `HTMLMediaElement.captureStream`. Providing or withdrawing a sink reopens every open element at its position (an element can be routed only once). The mixer also decides monitoring (OBS "monitor off/only/and output") and shows the video as an input with a meter.

### Open points

- **Cheaper frames** (M/I/O): `VideoFrame`s through `sourceFrame` would skip the 2D draw per frame (zero-copy into WebGL). That needs a way to empty a `video` feed without the test picture (e.g. `sourceFrame` with `frame: null`, or a `blank` flag on the `video` declaration) and a fade like bitmaps have; then `video.ts` can switch its sink.
- **Preview scene** (I): done; a video of the preview scene stands paused on its first frame and starts on program (`STUDIO.md`).
- **Video posters**: the library has no thumbnails for videos yet; a poster could be painted from the first frame when imported.
- **WebM metadata** (media library): the import reads picture size and length only from MP4/MOV, so WebM files show neither in the library (the player learns them from the element).
- **GIFs on the Mac**: would need frames decoded outside the webview (e.g. by the Rust core) or `ImageDecoder` in WebKit.

## Bible layers (package E)

Verse lower thirds, full-screen verses and quiz cards as scene sources; the verse box, quiz card and run sheet in the studio's side drawer.

| Part | Where |
|---|---|
| What is on air (verse, page, quiz, recent verses, run-sheet actions) | `src/live/sources/bible.ts` (`BibleLayers`, one per studio window; `bibleLayersOf(store)` finds it) |
| Painters of the verse and quiz layers, layouts | `src/live/sources/verse.ts` (`startBibleLayers`, `bibleLayout`, `switchVerseLayout`) |
| Verse card and quiz card (share-card look) | `src/live/sources/verseCard.ts` |
| Lower third (band in a layer's box) | `src/live/overlay.ts` (`drawLowerThird`, `lowerThirdBox`) |
| Verse pages, references, neighbouring verses, recent verses, quiz labels | `src/live/verses.ts` |
| Drawer UI, source kinds and properties views | `src/live/ui/VersePanel.tsx` (+ `.css`) |

- **Layers**: a verse source (`layout` `lowerThird` or `fullScreen`, `style` `paper`/`ink`/`ultramarine`/`carmine`, default `ink`) and a quiz source (`style`) are bitmap sources like D's: painted at the item's box in the displayed output, sent with `sourceBitmap`, faded in and out (250 ms) and cross-faded on a new page (150 ms). Every verse layer shows the same verse box: a lower third as a band at the bottom of its box (type scaled to the format's 1080p unit, smaller when the box is low; three lines of text in a 16:9-wide band, up to six in a narrow 9:16 band, `maxTextLines` in `overlay.ts`), a full-screen verse as a share card (format nearest to the box, text, reference with the part of a split verse "Joh 3,17 (1/2)", edition, wordmark). Several verse layers may sit in one scene; each item is positioned, sized and hidden per scene and format as any other. "Add source" puts a new lower third in the title-safe band at the bottom, with its own band in every format (a band derived from 16:9 would be a thin strip in 9:16); switching a verse source between lower third and full screen gives its unlocked items the natural box of the new layout in every format.
- **Quiz card**: question, two to six options with letters, the right one marked on "Reveal" (filled in the rubric colour with ✓, the others dimmed). Kept simple on purpose: no timer, no audience answers; the workspace Bible quiz (`live:quiz`) still sends its own card, which wins over the studio's. When the scene on air has no visible quiz layer, the card goes to the lower thirds as text (`quizLowerThird`). One Bible item is on air at a time: showing the quiz takes the verse off and the other way round.
- **Verse box**: reference in DE/EN/PL forms and ranges ("Joh 3,16", "John 3:16", "J 3,16-18", "Röm 8,28; 1 Kor 13"), Enter shows it; parts of long verses (`MAX_SLIDE_CHARS`), previous/next verse beyond the passage (crossing chapters, stopping at the end of the book), automatic paging by reading time (stops at the last part), show/hide, edition switch on air (same passage and part). Recent passages (references only, at most 12) are kept in the window's `localStorage`, not in the show.
- **Run sheet** (`show.runSheet`, saved with the scene collection): at most 200 entries, verse entries as canon-id ranges (≤ 16) plus edition code, quiz entries as question (≤ 300), options (2–6, ≤ 120 each) and right answer. Never verse text. `checkShow` and `show.rs` drop broken entries and leave the field out when the list is empty. Drawer: click to show, previous/next entry, drag or Alt+↑/↓ to reorder, Delete to remove.
- **Adding a run-sheet kind** (e.g. studio content on air, PLAN §13): every entry is an envelope `{ id, kind }` plus the payload of its kind (`RunBase<K>` in `model.ts`). A new kind adds its interface to the `RunItem` union, a cleaner to `RUN_KINDS` (every payload field gets a default when missing or broken; `null` only when the entry cannot be repaired) and the same arm to `clean_run_item` in `show.rs`; then regenerate the parity cases and add one for the new kind. Payloads hold references (ids, canon ranges) or what the user typed, never protected text: text from works goes on air only through the guard when the entry is shown. Unknown kinds are dropped by `checkShow`, so an older app would lose such entries when it saves: raise `SHOW_SCHEMA` (older apps then open the show read-only) unless losing them is acceptable. In the window, `BibleLayers.goRun` puts an entry on air (one `kind` branch per kind; studio-content kinds go to `takeContent`, package S3) and `runLabel` in `VersePanel.tsx` names it in the list (`contentLabel` for studio content).
- **Content protection**: the edition picker and every way in (typed passage, cue from a workspace window, recent verse, run-sheet entry) accept only free editions (`isFreeEdition`: not an imported module, not protected); an imported module (`U_…`) is refused with a message. Works, footnotes and glossaries have no way onto a Bible layer.
- **Session log**: every page shown while live is marked with its verse, as before.
- **Engine**: the drawer no longer calls `LiveEngine.setLowerThird`. `setComposition` still empties the show's first lower-third verse source when its id changes (`composition.lowerThird`); the runner notices and sends both layers again. Package M can drop `setLowerThird` and `composition.lowerThird` from `engine.ts`/`composition.ts`.

Open for later packages:

- **SW** (per-format pictures, done): every Bible layer is painted once per painted format (`paintedFormats`: the active formats and the one shown in the editor) with `layerEnvs(show, formats)`, and each picture goes to the worker with its format. So with 16:9 and 9:16 on air at once, 16:9 gets a band lower third and a landscape card, 9:16 a narrower band with more lines and a story card, each sharp at its output size; switching the view repaints nothing. PLAN §13.11.
- **L** (hotkeys): `bibleLayersOf(store)` → `page(±1)`, `verseStep(±1)`, `stepRun(±1)`, `setShown`, `reveal`, `hideQuiz`.
- **N** (templates): `newVerseSource`/`newQuizSource` and `bibleLayout` give sources and items with their natural boxes.
- Slides and scene changes as run-sheet entries; a timer or audience answers for the quiz card.

## Audio mixer (package H)

The program sound is mixed in the Live Studio window (`src/live/audio/`, panel `ui/MixerPanel.tsx`, settings sheet `ui/MixerSettings.tsx`), like OBS's mixer: channels with meter (peak, RMS, peak hold, clip light), fader in dB, mute, solo, gain, balance, mono, sync offset, monitoring and a filter chain each; a master with fader and limiter.

- **Graph**: one `AudioContext` at 48 kHz per studio window. Each channel is an `AudioWorkletNode` (`live-mix-channel`, `audio/worklet.ts`: gain → filters → mono/stereo → delay → balance and fader → meter → program and monitor sends); the master (`live-mix-master`) sums the program, limits it and hands 1024-sample blocks to the engine (`LiveEngine.setAudioFeed`/`pushAudio`), which the compositor worker encodes to AAC as before. No DSP on the main thread; meters arrive every 50 ms and are drawn without React renders. The monitor bus goes to the system output.
- **Inputs**: microphones and other audio devices (`getUserMedia` per channel, the system's voice processing on or off per channel), test tone (oscillator), music from the media library (kind `audio`, `<audio crossOrigin="anonymous">` on `liveMediaUrl`, play/pause/restart and loop in the sheet), and the sound of show sources (below). Devices open only once the saved show is loaded. A microphone that is unplugged is named in the message line; its channel takes it again when the system lists it again (a channel on the system default takes the current default meanwhile). A device that fails again within 10 s of opening is not opened over and over, and a channel the user has switched to another device is left alone.
- **Sound of sources** (`audio/inputs.ts`): a source offers its sound with `audioOffersOf(store).offer({ sourceId, track })` (a live `MediaStreamTrack`) or `{ sourceId, element }` (a media element, taken with `createMediaElementSource`, once per element; offer an element only while `routesElements` is true), sets its own level and mute with `level(sourceId, muted, volume)` (applied before the channel's fader) and withdraws with the returned function. The mixer shows a channel for every offering source in the show (defaults until edited, then saved). Users: video sources (F, through `provideVideoAudio`) and the screen source (G) where the webview captures system sound (WebView2 on Windows: "Share system audio" in the picker; `ScreenDeps.systemAudio`). WebKit has no system sound in `getDisplayMedia`: desktop sound on macOS needs the native ScreenCaptureKit helper (`SCREEN.md`, later); the add menu says so.
- **Filters** per channel, in an editable order, each on/off: noise suppression (RNNoise), noise gate (open/close threshold, attack, hold, release, as OBS), compressor (ratio, threshold, attack, release, output gain), limiter (ceiling, release; instant attack, no overshoot), gain, 3-band EQ (low shelf 200 Hz, peak 1 kHz, high shelf 5 kHz). "Voice chain" adds suppression, gate, compressor and limiter at once. The sheet shows each filter's live gain reduction or gate state.
- **Noise suppression**: RNNoise 0.1 (Xiph.Org/Mozilla, BSD 3-Clause) as the WebAssembly build of `@jitsi/rnnoise-wasm` 0.2.1 (Apache 2.0), 112 KB, pinned in `package.json`, loaded lazily (only when a suppression filter is on) by `audio/rnnoise.ts` without the Emscripten glue and compiled in the worklet; 480-sample frames, 10 ms latency, 48 kHz only. Measured: 0.19 ms per frame in Node on the reference Mac (≈ 2 % of a core per channel), white noise −32 dB. The CSP allows `'wasm-unsafe-eval'` in `script-src` for this (compiling WebAssembly only, never JavaScript text; `navlock.rs` checks it). Where WebAssembly cannot run, the filter passes the sound through and the sheet says so. Licences: `src/live/audio/RNNOISE-LICENSE.txt`, `LICENSING.md`.
- **Monitoring** per channel as OBS: off, monitor only (not in the stream), monitor and output. Solo puts only the soloed channels on the monitor (the stream is unchanged; not saved). A monitored or soloed microphone shows the echo warning (use headphones).
- **Show fields** (`show.audio`, optional; absent = the default mix, one channel for the system default microphone; defaults and limits in `audio/model.ts::cleanAudioMix`, checked by `checkShow` and mirrored in `show.rs::clean_audio`): `channels` (at most 16; `id`, `kind` `device`/`source`/`media`/`tone`, `name`, `volumeDb` −100…+10, `gainDb` −20…+30, `muted`, `monitor` `off`/`monitor`/`both`, `pan` −1…1, `mono`, `syncMs` 0…2000, `filters` (at most 12; `id`, `kind`, `on` and the parameters of `FILTER_PARAMS`); per kind `deviceId` + `processing`, `sourceId` (one channel per source; dropped with its source), `mediaId` + `loop`, `frequency` + `levelDb`) and `master` (`volumeDb`, `limiter`, `limitDb` −20…0, `monitorDb`). Fader drags act at once and are saved once they stop (150 ms); mixer edits are not canvas undo steps.
- **Cameras** (`sources/camera.ts`, panel `ui/DevicesPanel.tsx`): every camera source of the show is captured at once, each with its own `getUserMedia({ video: { deviceId: { exact } } })` at the primary format's size, and its track goes to its own source (`LiveEngine.sourceTrack`, else frames pumped from the window). The device of each source is chosen per computer ("Off", "Automatic" or a device; `localStorage` `sozzini.live.cameras`, `{ choices: { <sourceId>: deviceId | '' | null } }`; device ids are local, so it does not travel with the settings backup; the single choice of before, `sozzini.live.camera`, becomes the first camera's), else the source's `deviceId` from the show. Automatic cameras take the devices no other camera uses, in the system's order, and keep theirs while the list changes; before the first permission the system lists no ids, so only the first automatic camera opens (the default device) and the others follow once it is allowed. A chosen device that is not connected is never replaced by another camera: the source shows its test picture and says so. Unplugged (the track ends): that source goes back to its test picture and the message line says so; it opens again when the device list changes. A camera that could not be opened (in use by another app) has "Try again" in the panel. **Mirror** (per source, saved with the show; the picker "Mirror camera": not mirrored, in the studio window only, in the studio window and on air): `mirror` flips the camera only where the operator looks (the window's canvas, the studio-mode preview, the editor), as video calls show the self-view; the studio-mode program view shows the true picture on air; stream and recording stay the right way round, so text held up to the camera reads correctly. `mirrorOutput` (written only when set, mirrored in `show.rs`) flips the encoded picture too, an explicit choice with a note. Shows saved before keep `mirror` and now mirror the preview only. The worker draws an output nobody encodes for the operator; while the displayed output is encoded and its scene shows a camera mirrored for the operator only, in quick mode it draws the window's picture once more into a region of its own after the outputs (`worker.ts`, `monitorRegion`, only when the window takes a picture), so the encoders never see it. Cameras open only once the saved show is loaded; a source removed from the show stops its camera.
- **Engine**: the old single microphone path (`LiveEngine.setMicrophone`, `capture-worklet.ts`) stays for now but nothing calls it; the mixer's feed replaces it.

### Open points

- **F**: done (video sound through `provideVideoAudio`). A video's channel appears once its element plays; a paused video shows "no sound".
- **I** (studio mode): monitoring of the preview scene's sources (OBS "monitor only" on preview) and audio fades with transitions are not built.
- **K** (recording): take the program sound from the same feed (`pushAudio`); a separate recording mix (tracks per channel like OBS) would need a second master.
- **L** (hotkeys): mute/unmute and push-to-talk per channel, with `setMix` + `patchChannel` (`audio/plan.ts`).
- **P** (layout): the mixer is a dock panel (`.live-dock-panel.live-mixer`) and can move as it is; the settings sheet is fixed next to the side bar.
- **WebKit**: whether WKWebView captures two microphones at once (owner's hand test); desktop audio on macOS needs the ScreenCaptureKit helper.

## Studio content on air (package S3)

Everything made in Studio reaches the stream as **run-sheet entries** (PLAN §13.3): the show model has all fourteen kinds (`RunItem` in `scene/model.ts`, cleaners in `RUN_KINDS`, the same arms in `show.rs`, parity cases for each), the envelope fields `group` (`{ docId, cueId, title, plannedS }`) and `notes` (private, ≤ 4,000 characters), the `card` source kind (`placement: 'lowerThird' | 'side' | 'full'`, `style`) and `show.look` (`{ style, lowerThirdS }`). Later packages do not touch `model.ts`, `show.rs` or the parity file for their kinds. `SHOW_SCHEMA` stays 1: no released version reads `runSheet` (v0.5.0 has none).

- **Take** (`content/run.ts`, one controller per window): E's `goRun` hands every kind but `verse` and `quiz` to `takeContent`. The controller builds the entry's pages, finds or makes its slot in the scene on air (`content/slots.ts`: a `card` source of the placement the kind wants, with a box in every format), puts the card on air (`contentStateOf(store).card`), takes the verse and quiz layers off and moves E's run-sheet position (`runItem`). A verse or quiz going on air takes the card off. A take that fails (the guard refuses, no card for the kind, the scene is full) changes nothing on air and says why.
- **Next / Back / Take / Clear**: next and back turn the card's or the verse's pages first, then step through the run sheet; take puts the cued entry on air (`cue(id)`: verb `next`, S4's "Follow the sermon"), else the position again after a clear, else the next entry; clear takes cards, verse and quiz off with their fade and keeps the position (`contentStateOf(store).clears` counts clears for sources of other kinds). Lower-third cards hide themselves after `look.lowerThirdS` seconds (0 = never). Every take is one session-log mark: the label, "author, work" for a quote (a protected card's `mark` never gets its pages). The newest take wins across layers: a card take drops a passage E is still loading (`BibleLayers.cancelPending()`), clear does too, and a verse take drops a card still waiting for the guard. A document sent again (same `group.docId`) replaces its entries in place and keeps their ids; when the ids change, the position, the cue and the card on air follow the entry of the same `cueId` (`follow(moved)`). The bridge state cuts labels as Rust does and leaves out entries past 64 KB, so the acknowledgement always gets through.
- **Slots and safe areas** (`content/safe.ts`, the only place that says where text may sit): title-safe (5 % of the shorter side) everywhere; in portrait formats also clear of the vertical-video apps' parts (`PLATFORM_ZONES`), of the platforms whose destinations are routed to that format, all of them when none is. The union equals S2's `PORTRAIT_COVERED` (`safe.test.ts`). Default slots: lower third = `lowerThirdBox`, side = the right 40 % of the safe area (16:9) or its lower part (9:16), full = the whole canvas with the text kept clear by the painter. E's default 9:16 lower third (`lowerThirdBox`, used for new verse layers and `bibleLayout`) now sits above the apps' captions and left of their buttons; 16:9 is unchanged and saved layouts are never moved.
- **Cards** (`content/cards/draw.ts` on E's card code): a band for lower thirds (E's lower-third band: ground at 90 %, rubric bar, type scaled to the 1080p unit, kicker, main text, foot) and a panel for side and full slots (E's verse card: share-card ground, margin strip with the wordmark, type steps of the nearest share format). An attribution kicker is never cut: the main text gives way. The page is painted on a canvas and sent as a bitmap; no text reaches the worker or the DOM.
- **Free entries** next in line get their pages built ahead; protected ones never.

Registration API for S4–S7 (all at module load of the package's own module, imported once by the Live Studio):

```ts
// A card kind (S4 outline/recap, S6 quote/word/compare, S7 person/timeline/picture/dossier/plan):
import { provideCard } from '../content/cards';
import { drawCard } from '../content/cards/draw';
provideCard('word', {
  placement: (e) => 'side',                       // 'lowerThird' | 'side' | 'full'
  pages: async (e, ctx) => [{ kicker: e.strong, main: e.lemma, foot: e.gloss }], // plain data; throw to refuse
  draw: (c2d, page, env) => drawCard(c2d, page as never, env), // or an own painter; returns text boxes
  protected: false,                               // true: never built ahead (protected text via ctx.quote only)
  mark: (e) => e.lemma,                           // session-log label (default: the run-sheet label)
});
// A kind that is not a card (S5 `slide`): put it on air yourself.
import { provideTaker } from '../content/cards';
provideTaker('slide', async (entry, ctx) => { /* ctx.live, ctx.show, ctx.quote */ return true; });
// A painted source kind (S5's slide source): D's picture runner makes one painter per source.
import { providePainter } from '../sources/pictures';
providePainter('slide', ({ store, sink, deps, onError }) => painter); // env: box, unit, format, layout, onAir …
// Bridge messages of another type (S5 `slide`):
import { provideMessageHandler } from '../content/receiver';
provideMessageHandler('slide', (message, live) => { … });
```

`TakeContext.quote(ref)` reads a work quote through the guard (`live_quote`, `ExportKind::Stream`): the first take of a reference in a window session is one export action, later takes and pages come from the window's memory (`content/quotes.ts`, at most 64 references, never written anywhere). S3's plain quote card (`cards/text.ts`, `provideFallbackCard`) shows "author, work" from the guard's answer and the text in pages until S6 registers its own.

From a workspace panel (`content/send.ts`, light enough for the start chunk):

```ts
import { sendToLive, verseEntry } from '../../live/content/send';
import { newId } from '../../live/scene/model';
await sendToLive({ type: 'items', verb: 'queue', entries: [
  verseEntry('LUT1912', canonIds, { group: { docId, cueId, title, plannedS: null }, notes }),
  { id: newId(), kind: 'point', number: '1', title: 'Gott ist einer', sub: '' },
  { id: newId(), kind: 'quote', workId, blockId, start, end, author, work }, // never the text
] }, true); // true: opens a closed Live Studio, which takes the message when it has loaded
await sendToLive({ type: 'control', action: 'next' }); // 'next' | 'prev' | 'take' | 'clear'
```

Verbs: `queue` appends, `next` inserts after the position and cues the first entry, `show` inserts after the position and takes the first entry. Entries of a document already on the run sheet (same `group.docId`) replace that document's entries in place. Entries are cleaned with the show's cleaners before they travel and again when the Live Studio takes them; verse entries in an edition that may not go on air fall back to the studio's edition, with a message. Labels are plain text and are only ever rendered as text.

**Receiver and state** (`content/receiver.ts`, `content/publish.ts`): the Live Studio listens to `live:item` first and holds the events until persistence has loaded the show (at most 5 s), then takes the pending messages and applies everything once, in `seq` order; a gap takes the pending ones again, messages Rust dropped are skipped. The state for the workspace (`live_publish`, at most every 100 ms when it changed) holds the phase, `ack`, the entry on air and the next one, and each entry's id, kind, label and group: never payloads, notes or text.

**UI**: the drawer "Studio content" under the run sheet (`ui/ContentPanel.tsx`) with Back, Take, Next and Clear, on air and up next, the entry's notes (here only), the look (colourway of new layers, "Apply to all layers", lower-third hiding time); `card` sources in the Sources panel (placement and style). Workspace: "Add to run sheet" next to "Show on stream" for verses and search hits; palette actions "Live: next entry", "Live: previous entry", "Live: take the next entry", "Live: clear overlays" (with the Live Studio closed they say so).

Open for later packages:

- **I** (studio mode, landed): a take puts its slot into the **program** scene in both modes (`slots.ts` `slotSceneId`), so a run entry goes on air at once and the preview stays the user's to edit. A card source in the preview scene shows the same picture (one picture per source, like D's and E's). When the program goes to a scene without the card's slot, the card goes off; the next take adds the slot to that scene.
- **S4** (landed, see "Sermon, notes and books on air" below): the Presenter dock (S8) reads `contentStateOf`, `nextId()`, `onAirId()` and the entry's notes (`notesOf` in `ui/ContentPanel.tsx`: its own, else its group's first).
- **S5**: `provideTaker('slide', …)`, `providePainter('slide', …)`, `provideMessageHandler('slide', …)`; clear: watch `contentStateOf(store).clears`.
- **S6** (landed, see "Teaching cards" below): `provideCard('quote' | 'word' | 'compare', …)`; `quote` replaces S3's plain card.
- **S7** (landed, see "Reference cards" below): `provideCard('person' | 'timeline' | 'picture' | 'plan', …)`; the `dossier` card is S4's.
- **SW** (done): card painters run once per painted format, each with the format it paints for (`ProvidedPaintEnv.format`, `layout`, `unit`); the 9:16 card keeps clear of that format's platform zones. PLAN §13.11.
- **N** (templates): `slotLayout(placement, format, destinations)` gives a slot's natural box; `applyStyleToAll(show, style)` the look.


## Sermon, notes and books on air (package S4)

Documents become run-sheet entries in the workspace with pure builders (`content/from/`), are queued with `sendToLive` and replace themselves in place when sent again (same `group.docId`):

| Source | `group.docId` | Groups (`group.cueId`) | Entries |
|---|---|---|---|
| Sermon run sheet (`from/sermon.ts`, button "Live Studio" in the run sheet) | `sermon:<document id>` | one per cue (the cue's id) | point cue: a `point` (number and title as in the editor), then `verse` entries from the chips of its items and from references typed in their text, in speaking order, each passage once per group (notes to self are not read); reading: its `verse` entries; illustration: a `text`; song, prayer, announcement …: a `point` with the cue kind as number. Cue notes and note items go to `notes` of the group's first entry. |
| Note document (`from/note.ts`, "Send to Live Studio" in the note's menu; a sermon document sends its run sheet) | `note:<document id>` | `top`, then `h1`, `h2` … per heading | heading: `point`; passage link and Bible embed: `verse` (the embed's edition, else the default); work-quote embed: `quote` (reference only, `listWorks` maps slug + language to `workId`); dossier embed: `dossier` (index fields only) |
| Book-builder project (`from/book.ts`, button in the project head) | `book:<project id>` | as notes | heading: `point`; own text: `text` (Markdown markers stripped); Bible block: `verse` (first edition); quote block: `quote` |

A document with points gets an `outline` entry first (`cueId` `outline`, its points as the editor numbers them, at most 40) and one last (`cueId` `recap`), within the run sheet's 200 entries. Ids shared by builders and Live Studio are in `from/ids.ts` (no imports of panel code).

- **Outline card** (`cards/outline.ts`, side slot, built when taken: `fresh`; `aside`: taken in the middle of the document it leaves the run-sheet position where it is): the current point is the nearest point entry of the same document at or before the run's position that the outline lists; highlighted with the rubric bar, the next one in the quote colour, the others dimmed. At most 7 points per page; the page holding the current point is shown, with "i/n" and, when the next point is on the next page, "Next: …" in the foot. A lower third shows the current point and the next in its foot.
- **Recap** (an `outline` entry with `cueId` `recap`): all points (7 per page) and the passages of the document that went on air in this window session (`RunView.aired`, in run-sheet order, each once; up to 6 under the last points, more on pages of their own).
- **Dossier card** (`cards/dossier.ts`, owner decision O9, protected): `TakeContext.dossier(id)` → `live_dossier` (workspace label `live` only): title, question, passage and an excerpt of at most 600 characters of the Socinian answer, cut at a sentence end. One take in a window session charges the guard once (`check_dossier` read throttle, `check_export_chars`, `check_dossier_export`; `content/quotes.ts` `dossierCache`, at most 32, refusals not kept); without the dossier package only the index fields. The kicker "Socinus Studio · Dispute dossier: <title>" is on every page and is never cut.
- **Personal books** (O10, `from/book.ts` `personalPassageEntry`): a selection in the reader of an own book → "Show on stream" (verb `show`) or "Add to run sheet" (`queue`): a `text` entry with the book's title, the source "author: title" and at most 1,200 characters (cut at a word, with "…"). The first time a notice says the user is responsible for the rights.
- **Linked run** (`content/follow.ts`, `panels/prompter/run.ts`): a cue change of the prompter by key or click, of the presented deck, or of the running prompter sends `live:run-cue` with `{ label, docId, cueId }` (`label` only while the run clock runs: the session log; manual scrolling sends no link). With "Follow the sermon" on (drawer "Studio content", per computer, on by default) the Live Studio cues the group's first entry; with "Auto take" on for that sermon it takes it (one at a time, the latest of a quick run of keys). A cue whose group is on air or holds the position changes nothing, except that a cue left from an earlier move of the same document is dropped. The other way, the workspace hears `live:state` and, when the cue on air changes, moves its prompter there (`liveCueIndex`) as a move from `live`, which also moves the deck and is never sent back. The sermon's run sheet must be saved (built in the sermon editor): its cue ids link the two sides.

```ts
import { sermonEntries } from '../../live/content/from/sermon';
const entries = sermonEntries(doc, sheet, { docId, title, edition: 'LUT1912', t });
await sendToLive({ type: 'items', verb: 'queue', entries }, true);
// In the Live Studio, a card that depends on the run: built when taken, never ahead.
provideCard('outline', { placement: () => 'side', fresh: true, pages: (e, ctx) => outlinePages(e, ctx.run, ctx.t), draw });
```

## Slides on air (package S5)

A `slide` source shows a deck of the slides panel with the slides' own renderer (`drawSlide`), so the program shows what the presentation window shows (`src/live/sources/slide.ts`, properties in `ui/SlideProperties.tsx`):

| Field | Values | Meaning |
|---|---|---|
| `follow` | `true` (default) | the slide the workspace presents: deck, live mode, unsaved edits, blackout and the black end screen |
| | `false` with `deckId` | a saved deck with its own cursor: run-sheet `slide` entries put a slide on air, Back and Next in the properties move it; a clear, or a card, verse or quiz going on air, takes it off until the next slide take |
| `design` | missing / `'theme'` | the deck's design / the Socinus theme in the show look's colourway |
| `portrait` | missing / `'letterbox'` | in portrait formats the slides' 9:16 layout (text clear of the TikTok and Shorts zones) / the deck's format whole, with black bars |

- **Follow frames:** while presenting, every change of the picture goes over the bridge as a `slide` message (`content/from/slides.ts` `slideMessage`: speaker notes, quote text, protected Bible text and protected compare columns emptied; Rust empties them again). When the presentation ends a frame with `count: 0` takes the picture off. The bridge keeps only the newest waiting slide frame, so a run of slide changes never pushes run-sheet entries out; a Live Studio opened later gets the current picture again.
- **Quote slides** get their text in the Live Studio through `live_quote` (the guard) while their source is in the program (a deck rehearsed in the preview charges nothing), from the window's quote cache shared with the run sheet (`quoteCacheOf`): one charge per quote and window session, whether the slide comes by take or by follow. Author and work come from the guard's answer, with "…" when the text was cut. A refusal leaves the slide's "text not loaded" line and is asked again only when the slide comes back. Protected Bible text and protected columns are never fetched: those slides show what the deck file holds.
- **Run sheet:** "Send deck to run sheet" (button in the slides panel head) queues one `slide` entry per slide (`deckEntries`, group `deck:<id>`, the slide's speaker notes as private `notes`). The Live Studio reads the saved deck, so a deck with unsaved changes or never saved is saved first when the user agrees. A `slide` take reads the deck again, puts it on an own-cursor slide source of the program scene (one of this deck first, else any, else a new one filling the canvas in every format) and takes the card off.

```ts
import { deckEntries } from '../../live/content/from/slides';
await sendToLive({ type: 'items', verb: 'queue', entries: deckEntries(deck) }, true);
```

## Presenter and clicker (package S8)

- **Presenter dock** (`ui/PresenterPanel.tsx`, model `content/presenter.ts`): on air and next, the notes of the entry on air (else of its cue's first entry), the run clock of its cue (`group.docId` + `cueId`, an entry without a group on its own) against `group.plannedS`, the overrun in carmine, and big Back, Next and Blank buttons. The clock starts when an entry of another cue goes on air; a clear between two entries keeps it running. The dock is for the speaker's eyes only: notes and the clock never reach a painter or the worker (the take path builds pages from payload fields), and no source shows the dock. Do not capture the Live Studio window with a screen source (the system picker cannot hide it, O6).
- **Clicker keys** go through L's hotkey map: PageDown and PageUp run `run-next` and `run-prev`; `presenter-blank` (default keys B and ".") takes everything of the content off (`ContentController.showing`: an aside card, a Verse-panel verse, a take still waiting) and, pressed again, puts exactly that back (`blankOf`); when something else went on air and off since, the entry at the run's position. The dock's buttons name their keys from the window's map (`title`, `aria-keyshortcuts`). Bare keys act only while the Live Studio has the focus (never while typing); system-wide keys need a modifier (`cleanMap` refuses others).
- **Prompter live line:** the workspace turns `live:state` into `{ onAir, next, live }` labels (`from/ids.ts` `liveLineOf`); the prompter panel and the second-screen window show them above the text, with a red dot while the stream is live. The prompter already follows takes (package S4).

## Teaching cards (package S6)

Quote, word and compare cards (`content/cards/{quote,word,compare}.ts`, PLAN §13.15), painted on E's card code like every card (a panel in side and full slots, S3's band in a lower third; one picture per painted format, so 16:9 and 9:16 each get their own layout) and sent from the workspace with the panels' "On air" button (`content/OnAirButton.tsx`: "Show on stream", "Add to run sheet", the panel's own entries; a pulse confirms the send, a red dot shows while the stream is live):

| Card | Entry from | Slot | What it shows |
|---|---|---|---|
| `quote` | paragraph menu of the work reader (`panels/work/live.ts`, `contribute` on `workBlock`): the whole block by reference, author and work as labels | side (lower third for a known range up to 220 characters) | a hanging quotation mark, the quote in pages of at most `MAX_SLIDE_CHARS` at sentence ends ("2/3"), then the rule with author and work **from the guard's answer** and "…" when the guard cut the text |
| `word` | word study head (`panels/wordstudy/live.tsx`): `get_strong` in the interface language → `from/word.ts` `wordEntry` | side | "Word study · G26", the lemma in its script and direction (Hebrew right to left in the Hebrew face), transliteration, gloss, the meaning cut at a sentence end (260 characters), the licence line ("Strong's Dictionary; STEPBible.org, CC BY 4.0", with the machine-translation note for German and Polish explanations) |
| `compare` | compare head (`panels/compare/live.tsx`): the passage as canon ids and two or three free editions, chosen in the button's menu (panel parameter `liveEditions`; default: the base of "Mark differences against …", then the panel's order) | full | one page per verse: the reference, the editions side by side in a wide box and stacked in a tall one (9:16, side slots), the words that differ from the first edition in the rubric colour (`src/core/diff/`, word by word for editions in its language), the legend "Differences from … marked" and "2/5" |

- **Protection:** the quote card is `protected` (never built ahead, pages kept only while on air, session-log mark "author, work" from the labels). Its text comes only through `TakeContext.quote` (`live_quote`, the window's quote cache): the first take in a window session is one export action, paging, a re-take and a recording cost nothing more; a refusal shows the guard's reason and changes nothing on air. The attribution block is laid out before the quote and never shrinks or is cut (panel: below the quote after the rule; band: the never-cut kicker); the card source's properties have nothing to hide it. Word and compare cards are free: the word's fields come resolved from the workspace, the compare card reads its verses in the Live Studio with `getChapter` and refuses with fewer than two installed free editions (E's `isFreeEdition`; imported modules and protected editions are left out).
- **Never-cut lines:** `CardText.footAttribution` (S6) makes a band's foot a wrapped, never-cut licence or credit line (the word card's licence in a lower third), like `attribution` does for the kicker.
- **Differences in the Live Studio:** editions in another language than the base would need the reader's Strong links, which the Live Studio cannot read; they stay unmarked and the legend appears only when something was compared.

```ts
import { OnAirButton } from '../../live/content/OnAirButton';
<OnAirButton build={() => [entry]} extras={() => [{ id, label, checked, enabled, run }]} disabled={!entry} />
import { sendEntries } from '../../live/content/OnAirButton'; // from a menu: builds, sends, says so
await sendEntries(() => [quoteEntry(target, works)], 'show');
```

## Reference cards (package S7)

Person, timeline, picture and plan cards (`content/cards/{person,timeline,picture,plan}.ts`, PLAN §13.17) and the "On air" button in the history, timeline, atlas, dossier and plans panels (`panels/<panel>/live.tsx`, one mount line in each head). All are free data of the app: built ahead, painted per format like every card.

| Card | Entry from | Slot | What it shows |
|---|---|---|---|
| `person` | history panel, a person's page (`persons/live.tsx` `personEntry`): name, life dates, the summary as the role, the portrait id when one is shipped | side | portrait (`/history/<id>.jpg`, cover in a rubric ring) or a monogram ("FS"), name, dates, role; under a portrait its credit (Rijksmuseum Amsterdam, public domain), never cut. A lower third gets the band (dates · role, the name as the title). |
| `timeline` | history panel menu "Life on the stream as a timeline" (the person's events), timeline panel (`timeline/live.tsx`: fathers by author and year, Socinian voices by author and work, focus on the first Socinian voice; labels only, never an excerpt or a father's quote) | full | at most 7 events around the focus (`timelineWindow`), across in a wide box and down in a tall one (`horizontal`): years on a ruled axis, a dot per event, the focus larger in the rubric colour with a ring; labels wrapped to their share, cut only when nothing smaller fits |
| `picture` | atlas (`atlas/live.tsx`): the map as shown, snapshot to PNG and `live_media_put` (content-addressed: the same view is stored once); caption = the selected place or the linked passage; credit = `atlas.attribution` | full | the picture whole (never cropped) in the panel column, the caption (two lines at most), the credit after the rule, never cut; a picture no longer in the library refuses the take |
| `plan` | plans panel (`plans/live.tsx`): today's reading of each running plan, or of the open plan | lower third up to 3 readings, else side | "Reading plan", "<plan>, day <n>", the readings as references; "Add today's readings" queues the plan card and then each reading as a verse entry in the default edition |
| `dossier` | dossier page (`dossier/live.tsx` `dossierEntry`): title, question, passage | side | S4's card (O9): the excerpt comes through the guard when taken; sending or queueing costs nothing |

- **Pictures in cards:** `cards/images.ts` decodes a card's picture while its pages are built (`loadPicture`: `fetch` + `createImageBitmap`, same origin or `livemedia:`) and keeps at most 12 for the synchronous painters (`pictureOf`), each at most 1920 px on its longer side (`MAX_PICTURE_SIDE`, the largest canvas); the one used longest ago is closed first, never one of the card on air (`holdPictures`, from the run controller), so a repaint never loses it (QA2 #5). A person whose portrait cannot be loaded gets the monogram. A word wider than its column on a person or timeline card (a long name, a URL-like label) first makes the type smaller, then ends in an ellipsis; a person card in a very small slot cuts the role, then the dates, then the name, never the credit (QA2 #6).
- **Dragging:** the history, timeline, dossier and plans panels carry S9's grip (`LiveDragHandle`) next to "On air"; the atlas does not (its snapshot is uploaded before it can be an entry).
- **Map snapshot:** every presentation property the stylesheet gives the map's elements is written inline with its computed value (the theme's `--c-*` colours as they are now), the `@font-face` files of the label font are embedded as data URLs, and the copy is drawn at 1920 px on its longer side (`svgToPng`), keeping the panel's proportions of strokes and labels.

## Templates (package N)

Ready-made shows and scenes, each laid out for 16:9 and 9:16 at once. Code: `src/live/templates/` (`frame.ts` safe-area geometry, `scenes.ts` scene templates, `shows.ts` platform setups, `own.ts` the user's own templates), UI `src/live/ui/TemplatesPanel.tsx` (side section "Templates": scene gallery, save as template), `NewShowDialog.tsx` ("New …" of the scene collection), `TemplatePreview.tsx` (drawn sketches, nothing captured).

- **Scene templates**: starting soon (countdown), just talking, sermon (camera + verse lower third + title), Bible study (verse full screen + camera picture-in-picture), slides + camera, screen + camera, interview (two cameras), portrait talk (TikTok), just chatting (Twitch, chat column/band), be right back, ending. "Scene from a template …" adds one as an **editable copy** (new ids, one undo step; off air it goes on program, in studio mode it is cued). A camera, the verse layers and window captures are shared with the scenes that already use them (a second camera only for the interview; it takes the next free camera, "Cameras" in the side bar chooses each one's device); titles and backgrounds are the scene's own. "Be right back" becomes the panic scene when the show has none.
- **Safe areas** (`frame.ts`): every text box lies inside the title-safe area (5 %) and, in 9:16, outside what the apps cover (`content/safe.ts`: the zones of the destinations routed to the format, else the default zones covering TikTok, Shorts and Reels). The tests check this for every template in both formats, also with TikTok's own zones. The gallery sketches show the covered parts in red.
- **Window captures** for chat and presentation are screen sources whose id names their role (`chat-…`, `slides-…`), so later templates use the same capture. The window is picked in the source's properties (the system picker opens only from a click, package G); until then the capture shows the test picture on a dark frame. The presentation is a window capture until the slide source paints (package S5).
- **Countdown**: a text source may carry `countdown: { mode: 'duration' | 'until', seconds, at }`; its text shows `{time}` as m:ss (h:mm:ss from an hour) counting down from the moment its scene comes into the program (`duration`, 1 s – 24 h) or to a time of day (`until`, "HH:MM": 0:00 for an hour after it, before that the next day's), never below 0:00. A duration starts again when the broadcast goes live, or a recording without a stream starts, with the scene in the program; an engine restart on air does not start it again. In the preview of studio mode it stands at its full time; a time of day runs there too. Set in the text source's properties; mirrored in `show.rs` (`clean_countdown`).
- **Platform setups** ("New …"): YouTube 1080p, YouTube and TikTok at once (16:9 + 9:16), Twitch 1080p60, TikTok/Shorts/Reels (9:16), Service (countdown to 10:00), Bible study (16:9 + 9:16). Each sets the formats with the first platform's recommended setting from `platforms.ts` (`applySetting`, kept within every routed platform's limits), its scenes, the starting-soon scene on program, the next scene cued, panic scene and transition. "Set up destinations" (on by default) adds the missing platforms as destinations without keys (switched on, routed to their format) and routes an existing destination of the same platform to the template's format; the keys are entered in "Destinations" afterwards. The blank choice is the old default show.
- **Own templates**: "Scene as a template" saves the scene being edited with its sources and layouts, "Collection as a template" the whole show (without its run sheet); both in the Live window's `localStorage` (`sozzini.live.templates`, at most 24 of each, 2 million characters in all; broken entries are dropped when loading). An own scene is added like a template (cameras, verse layers, windows shared; layouts by format id, else by orientation); an own show appears in "New …".
- **Show as a file**: "Export …" writes the current show through the system save dialog (`live_show_export`, pretty JSON in the library's file format); "New …" → "From a file …" reads one through the open dialog (`live_show_import`: an exported file, a library file or a bare show; checked by `check_show`, refused when not a show or from a newer schema) and saves it as a new collection. Media are referenced by their library id, not embedded: items missing from this library stay empty until imported. Debug builds with the QA hook take the path from `$SOZZINI_QA_DIR/live-show-file.txt` instead of a dialog.

## Video filters (package O)

Filters per source like OBS, in a list on the source (`filters`, at most 16, applied in order). They act on the source wherever it appears: in every scene, in both formats (16:9 and 9:16), in the preview and in transitions. Code: `src/live/filters/` (`model.ts` schema and edits, `maths.ts` parameter maths, `lut.ts` `.cube` parser, `assets.ts` files to the engine), `src/live/engine/filters.ts` (shaders), `src/live/ui/FiltersPanel.tsx` (the dock).

- **Schema** (additive, no `SHOW_SCHEMA` bump; `checkShow` and Rust `show.rs` clean it the same way, shared cases in `scene/check-show.cases.json`): `filters?: VideoFilter[]` on every source, written only when not empty. Each filter has `id`, `kind`, `on` and its fields; numbers out of range are clamped, unknown kinds, broken entries and duplicate ids dropped (with a repair), a broken list leaves none.
- **Kinds and ranges** (`VIDEO_FILTER_PARAMS`, defaults in brackets; the same table in Rust):
  - `correction` (colour correction): gamma −3…3 (0), contrast −4…4 (0), brightness −1…1 (0), saturation −1…5 (0), hue −180…180° (0), opacity 0…1 (1). Order as in OBS: brightness, contrast, saturation, hue (one 4×3 matrix), then gamma (0 → exponent 1; +g → 1/(g+1), −g → g+1), then opacity.
  - `chromaKey`: `keyColour` (`#00ff00`), similarity 1…1000 (400), smoothness 1…1000 (80), key colour spill reduction 1…1000 (100). Distance in BT.709 Cb/Cr, averaged over 3×3 texels like OBS.
  - `colourKey`: `keyColour`, similarity 1…1000 (80), smoothness 1…1000 (50); RGB distance.
  - `lut`: `mediaId` of a `.cube` in the library (null = no effect yet), amount 0…1 (1).
  - `sharpen`: amount 0…1 (0.08). `blur`: radius 0…64 px (8), separable Gaussian in source pixels, at most 24 taps per side (wider radii sample further apart).
  - `mask` (image mask/blend): `mediaId` of a library picture, `mode` `alpha` | `luma` | `multiply` | `add` | `subtract`, `stretch` (false: fitted inside, centred), opacity 0…1 (1).
  - `scroll`: speedX/speedY −500…500 px/s (100, 0), `loop` (true: wraps around; false: moves out and leaves transparency).
- **Active**: a switched-off filter, a LUT or mask without a file and settings that change nothing (neutral correction, amount 0, radius under 0.5 px, speed 0) are left out of the chain the worker gets (`workerFilters`). A colour source with a switched-on filter is painted as a picture so the worker can filter it.
- **In the worker**: a source's picture is filtered once when it changes (a new video frame, a new bitmap, other filter settings or files), at its own size (longest side at most 4096), through two ping-pong render targets; every output, the preview and transitions draw the filtered texture. A scroll filter re-renders every frame. `Compositor.runFilters` restores the compositor's program, bound target (a transition's `renderTo` or the canvas), blending, scissor and viewport afterwards. A shader that does not compile is reported once in the log and its pass skipped; a chain that throws is reported once and the source drawn unfiltered (tried again with its next picture).
- **`.cube` files** (LUT): import through the media library (the "Import media …" dialog lists them; the filter's "Import .cube …" opens the dialog for LUTs only). Checked on import in Rust (`check_cube`) and parsed again in the window (`lut.ts`, same rules): 3D size 2…65 or 1D size 2…4096, `DOMAIN_MIN`/`DOMAIN_MAX` (or `LUT_*_INPUT_RANGE`) before the data, exactly size³ (size) lines of three finite numbers, an optional byte order mark, `#` comments, `TITLE` and other keywords before the data. 1D tables become a 33³ cube. The worker gets a 3D texture (RGBA8, trilinear); output values are clamped to 0…1. At most 16 MB per file.
- **Files to the engine**: `assets.ts` sends each used LUT and mask picture to the worker once per engine (mask pictures decoded to at most 4096 px), takes them back when no switched-on filter uses them, and reports a file that fails (deleted, broken) once in the message line until the library changes.
- **Undo**: filter edits are editor steps (ADR 0003): `HistoryEntry.sources` keeps the sources before the step; a slider drag merges into one step (1.5 s), the switch, order, remove and files are a step each.
- **The dock** ("Filters"): the filters of the selected layer's source; an empty list shows a gallery of the eight kinds; each row has a switch, the name (Alt+↑/↓ moves it), up/down/remove and its properties (sliders with the default marked, double-click resets; key colour presets green/blue/magenta or any colour; file list with import). Motion: rows expand, a new or moved row lights up, the gallery staggers in; all of it off with reduced motion.

## Commands

All refuse calls from any window but `live` (`require_live` and `WINDOW_COMMANDS`).

| Command | Does |
|---|---|
| `live_show_list` | Saved shows, newest first (`id`, `name`, `updatedAt`, `scenes`, `readOnly`) |
| `live_show_load(id?)` | A show (checked and repaired); without id the last one; `null` without shows |
| `live_show_save(id, name?, show)` | Checks and writes; `name` null keeps the saved name; refuses newer schemas |
| `live_show_rename(id, name)` | Renames (not a newer-schema file) |
| `live_show_delete(id)` | Deletes |
| `live_show_export(name, show)` | Save dialog, checks and writes the show to the chosen file; `false` when cancelled (package N) |
| `live_show_import` | Open dialog, reads and checks a show file; `{ name, show, repairs }` or `null` when cancelled (package N) |
| `live_media_list` | Items, total size, limits |
| `live_media_import(kind?)` | Dialog + import; `added`, `existing`, `failed` (`unsupported`, `tooLarge`, `libraryFull`, `tooMany`, `unreadable`, with the limit) |
| `live_media_delete(id, force)` | Deletes, or `deleted: false` with the shows that use it |
