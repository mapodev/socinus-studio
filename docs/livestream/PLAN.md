# Live streaming from Socinus Studio — plan for 0.4.2

**Status:** 2026-12-19: the Live Studio becomes OBS-like for **1.0.0** in waves of parallel packages, see §12 (supersedes the 0.4.2 release column of §2 and the order of §9); §13 plans Studio content on air (packages S1–S9, SW; ADR 0013). 2026-12-14: plan, feasibility spike and owner decisions (§11). W0–W3 implemented on branch `feat/livestream` (first end-to-end stream: camera + verse lower third → RTMP(S)); the hand tests of `docs/livestream/TESTING.md` (real YouTube stream with the owner's key, TCC prompts, `getDisplayMedia` in the app, minimised window) are still open.
**Decided:** 2026-12-11 (`docs/PLAN.md` §11). **Owner brief (2026-12-14):** stream to TikTok, YouTube and every other live platform; overlay many things; stream the camera, the desktop/screen, a slide or a composed canvas; OBS Studio is the inspiration.

> **In one paragraph.** Studio gets a *Live Studio* window that works like a small OBS built for Bible teaching: scenes made of layers (camera, screen, slides, verses, images, text, backgrounds), a preview/program pair, transitions, an audio mixer, local recording and streaming to several platforms at once, in 16:9 and 9:16. The recommended pipeline has **no ffmpeg**: the picture is composed on an `OffscreenCanvas` (WebGL2) in a worker of the Live Studio webview, encoded there with **WebCodecs** (H.264 + AAC, hardware encoder), and the encoded chunks go to Rust as raw IPC bodies; Rust muxes FLV and pushes **RTMP/RTMPS** to every destination and writes the recording. The spike (§5) shows that the macOS WebKit used by Tauri supports the core of this today (secure context, camera/microphone API, H.264 and AAC encoding, worker frame access, two 1080p encoders at once); screen capture through the webview is the one unreliable piece on macOS and has a native fallback (§6.1 c).

---

## 1. Goals, non-goals, constraints

**Goals for 0.4.2**
- A preacher or teacher goes live from Studio alone, without OBS: camera + microphone + verses on screen, to YouTube (and other RTMP platforms) in minutes.
- Bible content is the star: any verse from the reader, the search, a collection or a prepared list is on air in one click or one hotkey, as a lower third or full screen, in the share-card design (`docs/PLAN.md` §2, §5.11).
- Slides from the slides panel (`src/panels/slides/`) are a first-class source; the same renderer (`render.ts` `drawSlide`) paints them, so stream, projector and PDF look identical.
- OBS-like composition: scenes, layers, drag/resize/crop, studio mode, transitions, mixer, recording, multistreaming.
- Portrait 9:16 (TikTok, YouTube Shorts, Instagram) with its own layout, and both formats at once when the machine can carry it.

**Non-goals (0.4.2)**
- Chat, alerts, donations, viewer interaction (see §2.9; read-only chat later at most).
- A plugin system, browser sources that load remote web pages, scripting.
- Video editing, replay/highlight editing, VOD upload.
- Platform account logins (OAuth) to create broadcasts; 0.4.2 works with server URL + stream key.

**Constraints**
- `CLAUDE.md`: commands only through `src/ipc/api.ts`, panels in `src/panels/<name>/`, UI texts DE/EN/PL, colours only via `--c-*`, content protection through `src-tauri/src/guard/`.
- Offline and private (FEATURES B34): the only new network traffic is the outbound stream to destinations the user configured; the webview never connects anywhere (CSP `connect-src` stays as it is).
- No GitHub Actions beyond the release build; no new background services, no open local ports.
- Licence: the app is AGPL-3.0-or-later; every new dependency must be compatible and small.

---

## 2. Feature set

Legend: **0.4.2** = in the release; **0.4.x** = follow-up patch/minor right after; **later** = 0.5+ or post-1.0. Sizes S/M/L refer to the work packages in §9.

### 2.1 Scenes and sources

| Feature | Notes | Release |
|---|---|---|
| **Scenes** (list, add, duplicate, rename, reorder, delete) | Saved as JSON in the app data directory like slide decks (`commands/slides.rs` pattern: validated ids, sanitised on load) | 0.4.2 |
| **Camera source** | `getUserMedia`; device picker, resolution/frame rate, mirror, crop; several cameras possible | 0.4.2 |
| **Screen / window capture source** | `getDisplayMedia` (system picker) where it works (Windows; macOS if W0 confirms it under wry), otherwise native ScreenCaptureKit bridge (§6.1 c); crop; fit/fill | 0.4.2 Windows; macOS 0.4.2 if W0 is green, else 0.4.x |
| **Slide source** | A deck from the slides panel; follows the presentation state or runs its own cursor; 16:9 decks letterboxed or cropped in 9:16 | 0.4.2 |
| **Verse lower third** | From reader (selection, context menu "Show on stream"), search hits, collections, prepared verse list; edition chooser; reference + text + edition line | 0.4.2 |
| **Full-screen verse** | Same sources; long verses split like slides (`MAX_SLIDE_CHARS`) and paged with a hotkey | 0.4.2 |
| **Verse queue / run sheet** | Prepared list of verses, slides and scene changes for a service or lesson; next/previous by hotkey; saved with the show | 0.4.2 |
| **Text source** | Free text, title, speaker name; share-card typography (`--font-*`) | 0.4.2 |
| **Image source** | PNG/JPEG/WebP/SVG picked through the system dialog (Rust reads the file, webview never sees the path) | 0.4.2 |
| **Colour / gradient background** | Palette colours of `src/theme/colors.ts` plus custom | 0.4.2 |
| **Countdown / "starting soon" / "back soon" / end card** | Built-in scene templates with timer to a clock time or duration, optional background loop | 0.4.2 |
| **Clock / timer** | Wall clock, stopwatch, sermon timer | 0.4.2 |
| **Word-study card** | Original word, transliteration, Strong number, meaning (same model as the slide `word` kind) | 0.4.x |
| **Work quote card** | Quote from a protected work, through the guard (§3) with mandatory citation line | 0.4.x |
| **Sermon outline point** | Current point of the sermon editor (§5.10 of the main plan) as lower third | later |
| **Video file / loop** | Background loops, intro clip (`<video>` → `VideoFrame`) | 0.4.x |
| **Media from phone (N23)** | Phone remote sends verses/slides (FEATURES N23) | later |
| **Web overlay without a browser source** | Instead of loading remote pages: built-in overlay widgets (lower third, ticker, logo bug, QR code to a link, social handle) rendered by the compositor; no remote HTML | 0.4.2 (logo, ticker, QR) |
| **Picture-in-picture** | Any source as an inset; presets (corner, side-by-side, 1/3–2/3) | 0.4.2 |
| **Linked scenes for 9:16** | One scene, two layouts (16:9 and 9:16); sources shared, positions per format | 0.4.2 (with dual output) |

### 2.2 Composed canvas (editor)

| Feature | Release |
|---|---|
| Layers with z-order, visibility, lock, rename, group | 0.4.2 |
| Drag, resize (corner/edge, keep aspect with Shift), rotate in 90° steps, free rotate | 0.4.2 (free rotate 0.4.x) |
| Crop (Alt-drag like OBS) and "fit to canvas" / "fill" / "stretch" | 0.4.2 |
| Snapping to edges, centre and safe areas; title-safe/action-safe guides; 9:16 platform UI-safe zones (TikTok/Shorts buttons) | 0.4.2 |
| Opacity, rounded corners, border, drop shadow | 0.4.2 |
| Chroma key / colour key for camera | 0.4.x |
| Blur/background replacement for camera | later |
| Per-layer show/hide transition (fade, slide-in) | 0.4.2 (fade, slide) |
| Undo/redo in the editor (existing `undo` model, ADR 0003) | 0.4.2 |

### 2.3 Program control

| Feature | Release |
|---|---|
| **Studio mode**: preview (edit/prepare) and program (on air); "Transition" button and hotkey | 0.4.2 |
| Quick mode (no preview) for single-person use | 0.4.2 |
| Transitions: cut, fade, fade-through-colour, slide, wipe; duration | 0.4.2 (cut, fade, slide) |
| Stinger transitions (video with alpha) | later |
| Hotkeys: go live/stop, record, scene 1–9, next/previous verse, clear overlay, mute mic, transition; app-local and optional global (`tauri-plugin-global-shortcut`, already a dependency) | 0.4.2 |
| Stream Deck / MIDI control | later |
| Panic button: switch program to a safe scene and mute all | 0.4.2 |
| **Session log (A4)**: every verse put on air (and every slide of a presentation) with its time offset; after Stop a dialog offers YouTube chapter lines (00:00 first, ≥ 10 s apart, repeats merged), a description with full references and "Save as verse list"; the session becomes a preaching-log entry (FEATURES N20). References and titles only, work quotes as "author, work" | shipped (Unreleased) |

### 2.4 Output formats

| Feature | Release |
|---|---|
| Landscape 16:9: 1280×720 and 1920×1080, 30 fps (60 fps optional) | 0.4.2 |
| Portrait 9:16: 720×1280 and 1080×1920, 30 fps | 0.4.2 |
| **Dual output**: 16:9 and 9:16 at the same time, each to its own destinations (spike: two 1080p encoders ran at ~3× real time on an M4, §5) | 0.4.2, auto-disabled when the encoder cannot keep up |
| Square 1:1 | later |
| HEVC/AV1 over Enhanced RTMP (YouTube) | later |

### 2.5 Audio

| Feature | Release |
|---|---|
| Microphone input(s) with device picker | 0.4.2 |
| Mixer: level meters (peak + RMS, dBFS), fader, mute, solo-to-monitor | 0.4.2 |
| Filters: gain, noise gate, noise suppression, compressor, limiter (on the master by default to avoid clipping) | 0.4.2 (gate, suppression via the WebKit/Chromium `noiseSuppression` constraint, limiter); RNNoise-quality suppression 0.4.x |
| Audio of video files / screen capture | 0.4.2 on Windows (`getDisplayMedia` system audio); macOS later (needs ScreenCaptureKit, §6.3) |
| Desktop audio on macOS | later (native ScreenCaptureKit audio, macOS 13+) |
| Audio monitoring on headphones | 0.4.x |
| A/V sync offset per source | 0.4.2 |
| Background music source with ducking under speech | later |

### 2.6 Outputs: streaming and recording

| Feature | Release |
|---|---|
| **Destinations** with presets: YouTube (RTMPS), Facebook (RTMPS), Twitch, TikTok (only with a key from TikTok, §8), Instagram (when Instagram offers a key), Kick, X Media Studio, Vimeo, Restream, custom RTMP/RTMPS | 0.4.2 |
| **Multistreaming**: one encode, many destinations at once, each with its own connection, queue, state and reconnect | 0.4.2 |
| Stream keys in the OS keychain (`keyring` crate, already used by sync: `src-tauri/src/sync/machine.rs`); never in JSON, logs or the webview after entry | 0.4.2 |
| **Health**: per destination bitrate, queue depth, dropped frames, reconnects, uptime; encoder fps and encode time; traffic light in the toolbar | 0.4.2 |
| **Reconnect**: automatic with backoff, restart at the next key frame, headers resent; the stream continues on the other destinations | 0.4.2 |
| Pre-flight check: test connection to each destination without publishing; bandwidth estimate | 0.4.2 (connect test), 0.4.x (bandwidth) |
| **Local recording**: same encoded stream, fragmented MP4 (crash-safe) in a folder the user picks; record without streaming | 0.4.2 |
| SRT output | later (needs libsrt or a Rust SRT stack; §6.4) |
| WHIP (WebRTC ingest) | later (low-latency targets; Rust `str0m`/`webrtc`) |
| Virtual camera (Studio as a camera for Zoom/Teams) | later (system extension on macOS, signed) |
| NDI | later (proprietary SDK) |
| Replay buffer | later |

### 2.7 Bible- and teaching-specific extras (the reason to use Studio instead of OBS)

| Feature | Release |
|---|---|
| "Show on stream" in the reader/search/collections context menus and in the command palette | 0.4.2 |
| Live verse box in the Live Studio: type a passage (same parser as the slides `LiveView`), Enter puts it on preview or program | 0.4.2 |
| Edition switcher on the fly (verse stays, edition changes), parallel two-edition lower third (e.g. DE/EN) | 0.4.2 (switch), 0.4.x (parallel) |
| Run sheet from a sermon/slide deck: verses and slides of a deck become the queue | 0.4.2 — sermon side done (FEATURES A5): the run sheet model (`src/panels/sermon/runsheet.ts`, stored in the sermon) and its slides exist; cue changes reach the Live Studio's session log (`live:run-cue`). Putting a cue's verses or slides on air from the run sheet is W5 |
| Hebrew/Greek word on screen from the word study panel | 0.4.x |
| Bilingual stream (DE + PL lower thirds) | 0.4.x |
| Teleprompter view for the speaker (FEATURES N22) next to the program | done outside the Live Studio (A5): Teleprompter panel and `prompter` window on a second screen; showing it inside the Live Studio window is later |

### 2.8 Live Studio window layout (OBS-inspired)

Preview (left) and program (right) in studio mode, one big canvas otherwise; below: scenes list, layers list with eye/lock, sources library, audio mixer, controls (Go live, Record, Studio mode, Settings) and health. A format switch (16:9 / 9:16 / both) above the canvases. Right drawer: verse box, verse queue/run sheet, slide picker. Same design language as the workspace (`docs/PLAN.md` §2), dark scheme by default in this window.

### 2.9 Out of scope (and why)

- **Chat**: reading YouTube chat needs the YouTube Data API with OAuth and an API key; TikTok chat has no public API for third parties. Not "trivial", so not in 0.4.2. Revisit as read-only YouTube chat later.
- **Browser sources**: loading remote HTML would add a web-content attack surface and conflicts with the CSP and the offline principle; built-in widgets cover lower thirds, tickers and logos.
- **Platform OAuth** (create a YouTube broadcast, set title, thumbnail, auto-start): later, together with an allow-list entry and a privacy note.

---

## 3. Content protection on air

The stream is a public output. It follows the same rules as every other export (`CLAUDE.md`, ADR 0001 export rule v2, `src-tauri/src/guard/`):

1. **Bible text** of every edition is free (ADR 0010); no guard charge, but the overlay always shows reference and edition.
2. **Protected works** (texts, footnotes, glossaries from `library.szdb`/`studio.szdb`) reach the Live Studio only through a new guard export kind `ExportKind::Stream` (`guard::check_export`). One "put on air" is one export action (adding a reference to the run sheet costs nothing; the first take of a quote in a window session is the action, §13.4); per action the v2 limits apply (≤ 40 sections, ≤ 30,000 characters, ≤ 25 % of a work) and the hourly/daily rate limit counts it. The grant's `citation` is drawn on the card and cannot be switched off (`citation_required`).
3. The Live Studio stores work quotes **only as references** (work, block, character range), like slide decks (`deck.ts` `WorkQuoteRef`) and requests the text through the guard when it goes on air (first take in a window session, §13.4), never ahead.
4. Text is painted on canvas, never put into the DOM of the Live Studio (as in the presentation window), so DOM scraping of the window yields nothing.
5. **Recording** uses the frames already granted for the stream; no second charge, no extra text path.
6. **Capturing Studio's own windows** with the screen source (for example a work panel) cannot be prevented technically, just as OS screenshots cannot (`docs/PLAN.md` §7 no. 3). The screen source does not offer Studio windows in its own list where the API allows filtering, and the docs say that work texts on air belong in work quote cards. Owner decision O6 (§11) covers whether to go further.
7. The Live Studio window gets its own command allow-list (`commands::command_allowed`, like `quick` and `present`): `live_*` commands, bounded Bible reads, the guarded quote command; nothing else. §13 adds the deck reads `slides_list`/`slides_load` (deck files hold no quote text, `sanitize_deck`) and the bridge commands `live_take_pending`/`live_publish` (§13.3, §13.4).

---

## 4. Platform facts that shape the plan

See §8 for each destination with sources. In short:

- **YouTube** accepts RTMP and RTMPS with H.264 + AAC (also HLS, and HEVC/AV1 over Enhanced RTMP); its "dual format" takes a second stream key for a 9:16 stream next to the 16:9 one, which is exactly Studio's dual output. Stream key from YouTube Studio; needs a verified channel with live streaming enabled.
- **TikTok** gives RTMP server URL + stream key only to accounts it has granted third-party streaming access (LIVE Center → Producer), on top of the LIVE requirements (18+, follower threshold); the rules are unpublished and keys are reported to change per session. Studio can stream to TikTok only for users who see a key in TikTok's LIVE Producer. This is a TikTok policy, not a technical limit. Details and sources in §8.
- **Facebook** requires RTMPS. **Twitch** (also dual format since 2026-06), **Kick**, **X**, **Vimeo**, **Restream**: RTMP(S) with H.264 + AAC. **Instagram**: per-session key for professional accounts (Live Producer), regional.

---

## 5. Feasibility spike (2026-12-14)

**Setup.** Throw-away harness outside the repo (`/private/tmp/…/scratchpad/wkspike`, not committed): a Swift program that hosts a `WKWebView` and serves the probe page through a custom URL scheme handler on `tauri://localhost`, exactly as wry does for Tauri apps (`wry-0.58.2/src/wkwebview/mod.rs`, `setURLSchemeHandler`). Machine: Apple M4, macOS 26.7.1 (WebKit of Safari 26).

**Results.**

| Probe | Result |
|---|---|
| `isSecureContext` on `tauri://localhost` | **true** (needed for `getUserMedia`, `getDisplayMedia`, WebCodecs) |
| `navigator.mediaDevices.getUserMedia` | present; `enumerateDevices()` lists `audioinput`, `videoinput` |
| `navigator.mediaDevices.getDisplayMedia` | present; without a user gesture it rejects (`InvalidStateError: getDisplayMedia must be called from a user gesture handler`). First run, harness **without** the media-capture delegate, after a real (synthesised) click: no rejection, waits for picker/permission. Second run, harness **with** a wry-like `requestMediaCapturePermissionFor` delegate: no answer within 40 s; a repeat of the first harness then also hung. **Unreliable**: it is not an official WKWebView embedding feature, and answering the delegate has broken it before (wry #1195, WebKit 274896/271688, §8). W0 decides with the real app; the native fallback is in §6.1 (c). |
| `VideoEncoder` / `VideoFrame` / `AudioEncoder` / `AudioData` | all present |
| `VideoEncoder.isConfigSupported` | H.264 Main 720p ✔, H.264 High 1080p ✔, **1080×1920 portrait** ✔, HEVC 1080p ✔, AV1 1080p ✔ (`prefer-hardware`, `latencyMode: realtime`) |
| Real H.264 encode, 60 frames 1280×720 from a canvas | 60 chunks, 1 key frame, 243 KB, **284 ms** including drawing; `decoderConfig.description` = 34-byte `avcC` (ready for the FLV AVC sequence header) |
| **Two encoders at once**, 1920×1080 + 1080×1920, 150 frames each (5 s of 30 fps), gradient + text drawn on two `OffscreenCanvas` | **1,568 ms** → about **96 frame pairs/s, ~3× real time**; ~2.7 and ~2.2 Mbit/s at 6/5 Mbit/s targets on this easy content |
| `AudioEncoder` AAC-LC (`mp4a.40.2`, 48 kHz stereo, 160 kbit/s) | supported; 1 s of audio → 49 chunks. **Finding:** WebKit's `decoderConfig.description` is a 39-byte MPEG-4 **ES_Descriptor**, not the bare AudioSpecificConfig; the 2-byte ASC (`11 90` = AAC-LC, 48 kHz, stereo) sits in its DecoderSpecificInfo (tag `0x05`). The FLV muxer must accept both forms (Chromium/WebView2 hands out the bare ASC). |
| `AudioEncoder` Opus | supported (useful for WHIP later) |
| `MediaStreamTrackProcessor`, `VideoTrackGenerator` | **absent on the main thread, present in a dedicated worker** → camera frames can be read inside the compositor worker |
| `OffscreenCanvas`, WebGL2, `AudioWorkletNode`, `canvas.captureStream`, `MediaRecorder` (MP4 H.264/AAC) | all present |

**Read from the Tauri/wry sources (versions in `Cargo.lock`: tauri 2.13.0, wry 0.58.2).**
- wry implements `webView:requestMediaCapturePermissionForOrigin:…` and, **when no handler is set, grants camera/microphone requests automatically** (`wry_web_view_ui_delegate.rs`, branch without handler → `WKPermissionDecision::Grant`). The OS (TCC) prompt still appears once. Today every Studio window would get camera/microphone if a page asked; the plan adds an explicit handler (W0): allow only the Live Studio window, deny all others. Tauri exposes it as `WebviewWindowBuilder::on_permission_request` (`tauri-2.13.0/src/webview/webview_window.rs`).
- Tauri 2 window option **`backgroundThrottling: "disabled"`** (macOS 14+) stops WebKit from suspending a hidden/minimised webview (`tauri-utils-2.11.0` `BackgroundThrottlingPolicy`). The Live Studio window must use it, otherwise the stream freezes when the window is covered or minimised.
- Raw binary IPC bodies already work in the app (`commands/slides.rs` `slides_export_write` takes `tauri::ipc::InvokeBody::Raw` with headers) — the same mechanism carries encoded chunks.

**Repo state relevant to the feature.**
- `src-tauri/Info.plist` has only `CFBundleIconName`; **no `NSCameraUsageDescription` / `NSMicrophoneUsageDescription`**. Without them macOS terminates the app on first camera/microphone access.
- No entitlements file; `docs/BUILD-INSTALLERS.md` notes "no entitlements file: WKWebView needs none". With the hardened runtime, camera and microphone need `com.apple.security.device.camera` and `com.apple.security.device.audio-input` (§7).
- CSP (`tauri.conf.json`) needs no change: the webview never opens a network connection; `blob:` is already allowed for images (worker scripts are bundled files, `'self'`).
- `keyring` 3 is already a dependency (keychain / Credential Manager / Secret Service).
- The slides renderer accepts `OffscreenCanvasRenderingContext2D` (`render.ts` `Ctx`), so slides can be painted inside the compositor worker without changes to their layout code.

**W0 in the repo (2026-12-14, branch `feat/livestream`).** Done without a throw-away branch, because every piece stays: `NSCameraUsageDescription` / `NSMicrophoneUsageDescription` in `src-tauri/Info.plist`; `src-tauri/Entitlements.plist` (`com.apple.security.device.camera`, `com.apple.security.device.audio-input`) wired in through `bundle.macOS.entitlements`; an app-wide `on_permission_request` handler (`live::permission`: the `live` window gets camera and microphone, display capture falls back to the system prompt, every other window is denied); the Live Studio window with `backgroundThrottling: disabled` and its own capability `capabilities/live.json`. Camera frames reach the compositor worker by transferring a clone of the `MediaStreamTrack` (read there with `MediaStreamTrackProcessor`); if the transfer fails, the window pumps `<video>` frames as `VideoFrame`s (the Studio says so).

**`getDisplayMedia` result (honest):** a probe button "Test screen capture" sits in the Live Studio; it calls `getDisplayMedia` from the click (user gesture) with a 20 s timeout and shows success (label, size), the error, or the timeout. It was **not run** in this session: it needs a signed build, a human at the machine to click and to answer the macOS picker/TCC prompt. With the explicit handler the permission request now comes back as `Prompt` instead of wry's silent grant, which is the configuration the spike saw hanging once. Verdict stays **open**; until the owner's probe says "works", the macOS screen source (W8) plans for the native ScreenCaptureKit bridge (§6.1 c).

**Verdict 2026-12-19 (package G): webview.** WebKit answers `getDisplayMedia` in a WKWebView without the private display-capture delegate with ScreenCaptureKit's system picker (`SCContentSharingPicker`, macOS 14+) and gives up after 60 s without a choice — what the spike saw as a hang (on macOS 26 the picker itself then stays open until "Cancel"). Confirmed in the real app the same day: the picker opens from the panel's button. The screen source uses `getDisplayMedia` on macOS and Windows; the native helper is only for desktop audio, hiding the pointer and excluding Studio windows (later). Details: `SCREEN.md`.

**Still open (checked in W0, needs a signed Tauri build and a human at the machine):** real camera capture with the TCC prompt under the hardened runtime (and whether wry's delegate causes a second prompt, wry #1195); `getDisplayMedia` in the real app with wry's delegate and with an explicit `on_permission_request` handler; transferring a `MediaStreamTrack` from the window to the worker; IPC throughput with 30–60 raw invokes per second; behaviour on macOS 14/15 and on Windows (WebView2) and Linux (WebKitGTK).

---

## 6. Architecture

### 6.1 Options evaluated

**(a) Webview compositor + WebCodecs + Rust FLV/RTMP (no ffmpeg) — recommended.**
- Composition: WebGL2 (Canvas 2D for text and slides, uploaded as textures) on an `OffscreenCanvas` in a dedicated worker; camera/screen frames via `MediaStreamTrackProcessor` in the worker.
- Encoding: `VideoEncoder` H.264 (VideoToolbox on macOS, Media Foundation/GPU in WebView2) and `AudioEncoder` AAC-LC, both hardware-backed or platform codecs, no codec licence or binary of our own.
- Transport: encoded chunks (a few KB to ~200 KB) to Rust through raw-body `invoke`; at 6 Mbit/s that is ~750 KB/s and ~80 calls/s — far below what the existing raw IPC path handles.
- Rust: FLV tag muxing (small: AVC/AAC sequence headers + NALU/AAC frames), RTMP client (handshake, `connect`, `releaseStream`/`FCPublish`, `createStream`, `publish`, chunking, acknowledgements), TLS for RTMPS via the existing `rustls`, fan-out to N destinations, fMP4 recording.
- **Pros:** reuses the existing canvas slide renderer and share-card design; one picture for preview, program, projector and stream; small (no extra binary); everything signed in one bundle; AGPL-compatible; works the same on macOS and Windows. **Cons:** depends on WebKit/WebView2 feature levels (feature detection and a clear "not available on this system" state); desktop audio on macOS not reachable from the webview; Linux WebKitGTK lags behind (see 6.5).

**(b) ffmpeg sidecar.**
- ffmpeg would need either raw frames from the webview (1080p30 RGBA ≈ 250 MB/s over IPC — not workable) or its own capture and composition (filter graphs, `avfoundation`/`dshow` input) — then the compositor, editor and slide renderer move out of the webview and the app would maintain two renderers.
- As a pure muxer/pusher for already-encoded chunks it adds nothing that ~1,500 lines of Rust do not.
- Licensing: FFmpeg is LGPL-2.1+ by default; an LGPL build without x264 (hardware encoders only) is fine as a separate process. `--enable-gpl` (libx264) makes the binary GPL; GPLv3 and AGPLv3 may be combined (section 13 of each), and a sidecar is aggregation anyway, but it needs a legal check and brings patent questions for H.264 software encoding. `--enable-nonfree` (fdk-aac) is not redistributable. Size: a reduced static build is tens of MB per architecture (universal macOS doubles it), must be signed and notarised as `externalBin` and kept patched for CVEs.
- **Verdict:** reject for 0.4.2. Keep as a fallback only if a platform lacks WebCodecs entirely (Linux) — and even then prefer GStreamer or a native encoder (6.5).

**(c) Native capture (ScreenCaptureKit, Windows Graphics Capture) vs. `getUserMedia`/`getDisplayMedia` in the webview.**
- Native capture gives desktop audio on macOS (ScreenCaptureKit audio, macOS 13+), excluding Studio's own windows, better performance for 4K screens and cursor control. But native frames (IOSurface / D3D textures) cannot be handed into WKWebView/WebView2 cheaply; using them means a native compositor (Metal/D3D) and native encoder — a second rendering stack.
- Webview capture covers camera and microphone on macOS and Windows, and screen/window video on Windows, with system pickers and no new native code. On macOS `getDisplayMedia` is unreliable in WKWebView (§5).
- **Native bridge without a second renderer:** if W0 shows `getDisplayMedia` failing under wry, the macOS screen source becomes ScreenCaptureKit (`SCContentSharingPicker`, macOS 14+; permission behaviour of picker-based capture checked in W0) → VideoToolbox H.264 in Rust (low-latency, all-intra or short GOP) → chunks to the compositor worker as events → WebCodecs `VideoDecoder` → `VideoFrame` in the scene graph. The IPC carries a few Mbit/s instead of raw frames; the webview stays the only compositor. The same helper delivers **desktop audio** (ScreenCaptureKit audio, macOS 13+, PCM → `AudioData`, ~384 KB/s).
- **Verdict:** 0.4.2 uses webview capture for camera and microphone everywhere and for the screen on Windows; the macOS screen source uses whichever path W0 proves; macOS desktop audio follows with the native helper (O7).

### 6.2 Recommended pipeline

```
 Workspace windows (main, win-*)                 Live Studio window  (label "live", backgroundThrottling: disabled)
 ┌───────────────────────────┐   event           ┌──────────────────────────────────────────────────────────────┐
 │ reader / search / slides  │ ── live:cue ────▶ │ UI (React): scenes, layers, editor, mixer, run sheet, health │
 │ "Show on stream"          │                   │   │ getUserMedia / getDisplayMedia (tracks transferred)       │
 └───────────────────────────┘                   │   ▼                                                           │
                                                 │ Compositor worker                                            │
                                                 │   MediaStreamTrackProcessor → VideoFrame ┐                    │
                                                 │   slides/verses/text (Canvas 2D) ─────────┼▶ WebGL2 scene graph│
                                                 │   images, backgrounds ────────────────────┘   ├─ preview canvas │
                                                 │                                               └─ program canvas │
                                                 │   program 16:9 ─▶ VideoEncoder H.264 ┐                         │
                                                 │   program 9:16 ─▶ VideoEncoder H.264 ┼─▶ chunk batches (raw)    │
                                                 │   AudioWorklet mixer ─▶ AudioEncoder AAC ┘                       │
                                                 └──────────────────────────────┬───────────────────────────────┘
                                                        invoke('live_push', bytes, headers)  ▲ live:stats / live:keyframe events
 Rust core (src-tauri/src/live/)                                                ▼            │
 ┌────────────────────────────────────────────────────────────────────────────────────────────┴─┐
 │ session: tracks (16:9, 9:16, audio), A/V interleaver by timestamp, sequence headers           │
 │ flv:  AVCDecoderConfigurationRecord, AudioSpecificConfig (bare or from ES_Descriptor), tags   │
 │ rtmp: client per destination (tokio task, TCP or rustls TLS), bounded queue, drop-to-keyframe │
 │ record: fragmented MP4 writer (moof/mdat per GOP) → user folder                                │
 │ keys: stream keys in keychain (keyring), destinations in live.json without keys               │
 │ guard: ExportKind::Stream for work quotes                                                      │
 └───────────────────────────────────────────────────────────────────────────────────────────────┘
```

**Clock and sync.** The compositor worker owns the frame clock (`setTimeout` drift-corrected to 30/60 fps; not `requestAnimationFrame`, which stops when the window is hidden). Video timestamps come from the clock, audio timestamps from sample counts of the AudioWorklet; both in microseconds from the same origin (`performance.now()` at start). Rust converts to FLV milliseconds and interleaves.

**Encoder settings.** H.264 High (Main for 720p), `bitrateMode: "constant"` where supported. Defaults inside YouTube's ranges but sized for ordinary upload links: 720p30 4.5 Mbit/s, 1080p30 8 Mbit/s, 1080×1920 (9:16) 8 Mbit/s, 1080p60 12 Mbit/s; presets "low upload" (720p30 3 Mbit/s) and "YouTube recommended" (14 Mbit/s at 1080p30). Key frame every 2 s (YouTube: never more than 4 s), `latencyMode: "realtime"` (no B-frames → composition time 0), `avc.format: "avc"` (length-prefixed NALUs, `avcC` description). AAC-LC stereo 128–160 kbit/s at 48 kHz (44.1 kHz selectable). Encoder queue bounded (`encodeQueueSize`); when it grows, frames are skipped and counted as dropped.

**Fan-out.** One encode per format; every destination of that format gets the same tags. Each destination runs as an independent tokio task with a bounded queue (e.g. 3 s); on overflow it drops until the next key frame (never blocks the encoder or other destinations). On reconnect it sends `onMetaData` and both sequence headers again and starts at a key frame (Rust asks the worker for a forced key frame through an event).

**IPC.** `live_push` takes a raw body: a small binary batch format `[track u8, flags u8, ts_us i64, len u32, bytes…]*` per frame tick; `live_start`, `live_stop`, `live_destinations_*`, `live_key_set`/`live_key_delete` (write-only from the UI: keys are never returned), `live_record_*`, `live_quote` (guarded), `live_stats` events. All registered in `commands/mod.rs::handler()` and allowed only for the `live` window label.

**Why a separate window.** The Live Studio needs its own throttling policy, its own permission handler (camera/mic only here), its own command allow-list, and stays open while the user works in the workspace. A docked "Live" panel in the workspace can mirror the program picture and the verse box later.

### 6.3 Security and privacy

- **Stream keys**: keychain entry per destination (`<identifier>.live.<destination-id>`, analogous to `sync::machine::keyring_service`), written from the UI once, read only by Rust when connecting; redacted in logs (`applog`) and crash reports; destinations file holds only server URL, name and preset.
- **Network**: only outbound TCP/TLS to user-configured hosts, started by an explicit "Go live" or "Test"; add "livestream" to the network allow-list documentation (FEATURES B34 already names it). RTMPS validates certificates (webpki roots / platform verifier); plain RTMP only when the user chooses it (YouTube/Twitch accept it; warning shown).
- **Permissions**: explicit `on_permission_request` for every window: Live Studio → allow camera/microphone; all other windows → deny (today wry's default grants them, §5).
- **Input validation**: scene/show JSON sanitised like decks (`slides::sanitize_deck`), sizes bounded; image files read by Rust through the dialog; the `live_push` parser bounds every length.
- **Content protection**: §3.

### 6.4 Rust building blocks

- RTMP: **own minimal client** (simple handshake, AMF0 commands, chunk stream, acknowledgements; roughly 1,000–1,500 lines with tests). `rml_rtmp` (MIT, sans-IO client session) is the obvious crate but has had no release since 2023-04 (§8); use it as a reference and as a test peer (its server session) rather than as a dependency. The FLV muxer is our own as well (few hundred lines, fully unit-testable).
- TLS: `rustls` 0.23 with `ring` (already in the tree) plus roots (`webpki-roots` or `rustls-platform-verifier`).
- Recording: own fragmented-MP4 writer or a small crate (`mp4`/`muxide`-class); fMP4 so a crash leaves a playable file.
- Later: SRT (`srt-tokio`, pure Rust, or libsrt bindings), WHIP (`str0m`, sans-IO WebRTC), ScreenCaptureKit audio (`screencapturekit` crate or `objc2-screen-capture-kit`).

### 6.5 Platform matrix

| | macOS (WKWebView) | Windows (WebView2) | Linux (WebKitGTK) |
|---|---|---|---|
| Camera / mic (`getUserMedia`) | ✔ (Info.plist keys + entitlements) | ✔ (`PermissionRequested`) | media stream enabled in GTK builds; distro flags vary — check |
| Screen (`getDisplayMedia`) | ✔ WebKit shows ScreenCaptureKit's system picker (§5 verdict, `SCREEN.md`); pointer always shown | ✔ (WebView2 picker; `ScreenCaptureStarting` not hooked) | Live Studio greyed out (O3) |
| WebCodecs H.264 + AAC | ✔ with the WebKit of Safari 26 (`AudioEncoder` since 26.0; H.264 since 16.4) on macOS 14+; feature-detect | ✔ (AAC via Media Foundation; **missing on Windows N** without the Media Feature Pack) | WebCodecs since WebKitGTK 2.44 (GStreamer); AAC encoder depends on installed GStreamer plugins — feature-detect |
| Background throttling off | ✔ macOS 14+ | not needed in the same way (WebView2 keeps running; verify) | n/a |
| Desktop audio | later (ScreenCaptureKit) | ✔ via `getDisplayMedia` audio | later |

**Minimum for live streaming: macOS 14 with current Safari/WebKit updates, Windows 10/11 with current WebView2.** Linux: the Live Studio checks features at start and shows "Live streaming is not available on this system yet" when WebCodecs H.264/AAC is missing (owner decision O3).

---

## 7. Configuration changes the implementation will need

- `src-tauri/Info.plist` (Tauri merges it into the generated plist): `NSCameraUsageDescription` and `NSMicrophoneUsageDescription` in English, saying that the Live Studio window uses camera and microphone as soon as it opens and sends them only when live; translations in `src-tauri/locales/{en,de,pl}.lproj/InfoPlist.strings`, copied to `Contents/Resources/` by `bundle.macOS.files` (Tauri 2 has no other way to bundle `.lproj` folders), and `CFBundleLocalizations` lists en/de/pl. Screen recording: `NSScreenCaptureUsageDescription` (added with the screen source, package G; `SCREEN.md`), no entitlement; macOS shows its own "Screen & System Audio Recording" permission.
- New `src-tauri/Entitlements.plist` with `com.apple.security.device.camera` and `com.apple.security.device.audio-input`, referenced from `bundle.macOS.entitlements` in `tauri.conf.json`; update `docs/BUILD-INSTALLERS.md` (the "no entitlements file" note).
- Live Studio window created in Rust (like the presentation window) with `background_throttling(Disabled)` and `on_permission_request`; new capability `src-tauri/capabilities/live.json` (events only; app commands gated by `commands::command_allowed` for label `live`).
- Second Vite entry `live.html` (like `present.html`, `vite.config.ts`).
- CSP unchanged. If the compositor worker is a separate bundled file it is covered by `'self'`; if Vite inlines it as `blob:`, add `worker-src 'self' blob:` explicitly.
- Windows: no manifest changes; WebView2 permission handler in the same Rust code path. Linux: none until support is decided.

---

## 8. Destinations (facts with sources)

Checked 2026-12-14. Platforms change their rules often; the destination presets carry the server URL only as a default the user can edit, and where a platform hands out the URL per broadcast the user pastes it.

**2026-12-19 (package J):** the presets now live in `src/live/platforms.ts` — YouTube, YouTube Shorts (9:16 key of dual format), TikTok, Twitch (default ingest `rtmps://ingest.global-contribute.live-video.net/app` from Twitch's ingest list, 1080p60 at 6,000 kbit/s at most, 2 s key frames), Facebook (RTMPS only, per-broadcast URL, ranges per size), Instagram, Kick, LinkedIn, X, custom — each fact re-read from the platform's own documentation and cited there with its URL and date; that file supersedes the notes below where they differ. Destinations are switched on and off while live without touching the others (`live_settings_set` syncs the running session; a new key reconnects a destination).

**YouTube**
- Ingest protocols: RTMP/RTMPS (H.264), HLS (H.264, HEVC, HDR), DASH (H.264, VP9); SRT and WHIP are not listed. <https://developers.google.com/youtube/v3/live/guides/ingestion-protocol-comparison>
- Encoder settings: up to 60 fps, key frame every 2 s (never more than 4 s), CBR; H.264 recommended 720p30 ≈ 8 Mbit/s (min 3), 1080p30 ≈ 14 Mbit/s (min 5), 1080p60 ≈ 17 Mbit/s (min 6); HEVC/AV1 also accepted over RTMP(S) (Enhanced RTMP); audio AAC or MP3, 128 kbit/s stereo recommended. <https://support.google.com/youtube/answer/2853702>
- RTMPS: `rtmps` scheme, port 443, SNI; the address comes from YouTube (`rtmpsIngestionAddress`). <https://developers.google.com/youtube/v3/live/guides/rtmps-ingestion>
- Vertical: YouTube "dual format" takes a **second stream key for 9:16** from a third-party encoder over RTMP(S); Shorts-feed viewers see the vertical stream, both share one chat; the vertical format must be set before going live. This maps directly onto Studio's dual output (W10). Live streaming needs age 16+ and a verified channel. <https://support.google.com/youtube/answer/2474026>

**TikTok** — restricted, honestly:
- LIVE itself needs age 18+ "and certain other criteria, including follower requirements" (TikTok newsroom). The often quoted 1,000 followers comes from third-party guides and varies by region. <https://newsroom.tiktok.com/tiktoklive>
- A **server URL + stream key** for third-party encoders appears only for accounts TikTok has granted access to, in LIVE Center → Producer (`livecenter.tiktok.com/producer`); TikTok has never published the rules; access often goes through agencies or LIVE creator networks. <https://support.streamyard.com/hc/en-us/articles/360051974452>, <https://docs.castr.com/en/articles/14107182>
- Keys are per session (reported by third parties, not confirmed by TikTok). Restream reports a 2025 rule that third-party access requires mainly gaming content (not confirmed by TikTok). <https://restream.io/blog/how-to-go-live-on-tiktok/>
- No official resolution/bitrate spec found; 720×1280 or 1080×1920, 30 fps, H.264/AAC is common practice.
- **Consequence:** Studio offers a TikTok preset and a clear note ("Only works if TikTok shows you a stream key in LIVE Producer; Studio cannot request one"). TikTok cannot be the acceptance gate for 0.4.2 (O1).

**Facebook** — RTMPS mandatory since 2019; use the secure stream URL Facebook shows (official examples `rtmps://live-api.facebook.com/rtmp/`, `rtmps://rtmp-api.facebook.com/rtmp/`; `live-api-s.facebook.com:443` appears only in third-party guides). <https://developers.facebook.com/docs/live-video-api/getting-started>, <https://developers.facebook.com/docs/live-video-api/changelog>

**Twitch** — RTMP(S) ingest; Enhanced Broadcasting (multitrack over Enhanced RTMP, H.264/HEVC); since 2026-06-17 2K and **dual format (vertical)** for Partners/Affiliates. <https://dev.twitch.tv/docs/video-broadcast/>, <https://blog.twitch.tv/en/2024/01/08/introducing-the-enhanced-broadcasting-beta>, <https://blog.twitch.tv/en/2026/06/17/introducing-dual-format-and-2k-streaming-on-twitch/>

**Instagram** — Live Producer: URL + key per session for professional accounts; rollout by region unconfirmed. <https://about.instagram.com/blog/tips-and-tricks/instagram-live-producer/>

**Kick** — stream URL + key in the dashboard, RTMPS. <https://help.kick.com/en/articles/7066931-how-to-stream-on-kick-com>

**X** — "Live Studio" (successor of Media Studio Producer), RTMP/RTMPS, key per source, reportedly Premium only. <https://help.x.com/en/using-x/live-studio>

**Vimeo, Restream, custom** — standard RTMP(S) with H.264/AAC (not checked individually; custom preset covers them).

**Enhanced RTMP** — FourCC signalling for HEVC, AV1, VP9, Opus and others; v2 adds multitrack. Accepted by YouTube (HEVC/AV1), Twitch (multitrack, HEVC), Amazon IVS; OBS since 29.1. Later for Studio. <https://github.com/veovera/enhanced-rtmp>

**Webview and OS facts used in §5–§7**
- WebCodecs in Safari/WebKit: `VideoEncoder` since 16.4; **`AudioEncoder`/`AudioDecoder` since Safari 26.0**. <https://developer.apple.com/documentation/safari-release-notes/safari-26-release-notes>, <https://caniuse.com/webcodecs>
- `MediaStreamTrackProcessor`/`VideoTrackGenerator` in Safari 18+, dedicated workers only. <https://blog.mozilla.org/webrtc/unbundling-mediastreamtrackprocessor-and-videotrackgenerator/>
- `WKUIDelegate` `requestMediaCapturePermissionFor` (macOS 12+). <https://developer.apple.com/documentation/webkit/wkuidelegate>
- `getDisplayMedia` in WKWebView is not an official embedding feature; answering the media-capture delegate has broken it before (WebKit bug 274896, fixed; picker bug 271688); wry issue #1195 (open) describes the trade-off between double camera prompts and a working `getDisplayMedia`. <https://bugs.webkit.org/show_bug.cgi?id=274896>, <https://bugs.webkit.org/show_bug.cgi?id=271688>, <https://github.com/tauri-apps/wry/issues/1195>
- Codec support per platform (AAC encoding in Chromium needs Media Foundation on Windows, missing on Windows N and Linux). <https://developer.mozilla.org/en-US/docs/Web/API/WebCodecs_API/Codec_selection>
- WebView2: `PermissionRequested` (camera/microphone), `ScreenCaptureStarting` for `getDisplayMedia`. <https://learn.microsoft.com/en-us/dotnet/api/microsoft.web.webview2.core.corewebview2permissionkind>, <https://learn.microsoft.com/en-us/dotnet/api/microsoft.web.webview2.core.corewebview2screencapturestartingeventargs>
- WebKitGTK: WebCodecs since 2.44 (GStreamer), media stream enabled in GTK builds; WebRTC off in stock builds. <https://webkitgtk.org/2024/03/27/webkigit-2.44.html>, <https://bugs.webkit.org/show_bug.cgi?id=245636>
- Tauri: `src-tauri/Info.plist` is merged into the generated one; entitlements through `bundle.macOS.entitlements`. <https://v2.tauri.app/distribute/macos-application-bundle/>; camera entitlement: <https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.security.device.camera>
- Screen recording on macOS is a TCC permission without entitlement (`CGPreflightScreenCaptureAccess`). <https://developer.apple.com/documentation/coregraphics/cgpreflightscreencaptureaccess()>; ScreenCaptureKit audio macOS 13+, `SCContentSharingPicker` macOS 14+: <https://developer.apple.com/documentation/screencapturekit/sccontentsharingpicker>
- Crates: `rml_rtmp` 0.8.0 (MIT, last release 2023-04) <https://lib.rs/crates/rml_rtmp>; `screencapturekit` (MIT/Apache) <https://docs.rs/screencapturekit>; `srt-tokio` marked not production ready <https://lib.rs/crates/srt-protocol>; `str0m` <https://docs.rs/str0m>.
- FFmpeg licensing (LGPL default, `--enable-gpl` for x264, `--enable-nonfree` not redistributable) <https://ffmpeg.org/doxygen/8.0/md_LICENSE.html>; GPL/AGPL combination (section 13) <https://www.gnu.org/licenses/license-list.html>; Tauri sidecars <https://v2.tauri.app/develop/sidecar/>.
- OBS feature reference (scenes, sources, studio mode, filters) <https://obsproject.com/kb/OBS-Studio-Overview>; vertical canvas plugin Aitum Vertical <https://github.com/Aitum/obs-vertical-canvas>.

---

## 9. Work packages

Order: W0 → W1 ∥ W2 → **W3 = first end-to-end stream (camera + verse lower third → YouTube RTMPS)** → the rest by value. Sizes: S ≤ 2 days, M ≤ 1 week, L ≤ 2 weeks (one developer with agents).

### W0 — Platform spike in a real Tauri build (S)
**Status 2026-12-14:** configuration and probe done in the repo (§5 "W0 in the repo"); the manual results (TCC, `getDisplayMedia`, minimised 10 min, IPC p99) come from the owner's run of `docs/livestream/TESTING.md`.
Originally planned as a throw-away branch. Minimal Live window in a signed dev build with Info.plist keys + entitlements + `backgroundThrottling: disabled` + permission handler.
- **Acceptance:** camera and microphone frames reach a worker (track transfer or fallback `<video>` → `VideoFrame`); TCC prompt appears once (or the double prompt of wry #1195 is documented) and the app does not crash; `getDisplayMedia` tested with wry's default delegate and with an explicit `on_permission_request` handler — verdict "webview" or "native bridge" for the macOS screen source; 60 raw `invoke`s/s with 200 KB bodies have p99 < 5 ms; the window keeps encoding for 10 min while minimised; results recorded in this file (§5) for macOS 14 or 15 if a machine is available, macOS 26, and Windows 11 (VM).
- **Test:** manual on the machines; numbers logged by the spike page.

### W1 — Rust FLV muxer and RTMP(S) client (M)
`src-tauri/src/live/{mod,flv,rtmp,session}.rs`.
**Status 2026-12-14:** done. Own RTMP client (handshake, chunking both ways, AMF0, connect → releaseStream/FCPublish → createStream → publish, ack/ping/set-peer-bandwidth, FCUnpublish/deleteStream), RTMPS through rustls + the OS certificate store (`rustls-platform-verifier`), FLV tags incl. WebKit's ES_Descriptor → ASC, one thread per destination with a bounded queue (drop to the next key frame, headers kept), reconnect with backoff 1 → 30 s and per-connection timestamp rebasing. Unit tests run against an in-test mock RTMP server; the ignored test `live::ffmpeg_tests` publishes H.264/AAC to `ffmpeg -listen 1` and checks the received FLV with `ffprobe` (passed: 1280×720, 48 kHz stereo, A/V start offset 0, key frames at 0/2/4 s). Not yet against YouTube (owner's key, TESTING.md).
- **Acceptance:** muxes WebCodecs output (avcC; AAC as bare ASC **and** as ES_Descriptor); publishes to a local test server and to a YouTube test stream key; RTMPS with certificate validation; handles server chunk-size/ack/ping; clean `FCUnpublish`/`deleteStream` on stop.
- **Test:** unit tests for FLV tags, AMF0 encoding, handshake and chunking against recorded byte fixtures; an ignored-by-default integration test against a local RTMP server (e.g. MediaMTX run by hand) with `ffprobe` validating the received stream (codec, resolution, key frame interval, A/V drift < 40 ms); `cargo test --lib` stays green.

### W2 — Compositor worker and encoders (M)
`src/live/engine/` (worker), `src/live/encode.ts`.
**Status 2026-12-14:** done: WebGL2 compositor in a worker on a transferred `OffscreenCanvas`, own frame clock with skip counting, H.264 (`avc` format, CBR, realtime, key frame every 2 s and on request from Rust after a reconnect) and AAC-LC from an AudioWorklet with a sample-count clock, bounded encoder queue, batches as raw IPC bodies (`live_push`). Vitest covers batch format, clocks, encoder settings, placement, lower-third layout. The dev-only "encode 10 s" page was not built; the same checks run in Rust against real encoder output (ffmpeg test) and in the hand test.
**Dual output (O2) is prepared:** the batch format has a track for the portrait picture (`TRACK_VIDEO_PORTRAIT`), destinations carry `output: landscape | portrait`, `live_start` accepts two outputs and the session routes each destination to its format; the second canvas/encoder pair in the worker is the remaining step (W10).
- **Acceptance:** worker draws a test scene at 30 fps from its own clock; H.264 + AAC with the settings of §6.2; key frame every 2 s and on request; bounded queues with drop counting; batches sent through `api.livePush`; works with the window minimised (W0 policy).
- **Test:** vitest for the batch format, clock drift correction and A/V timestamp mapping (pure functions); a dev-only page that encodes 10 s and checks chunk counts/key-frame spacing.

### W3 — First end-to-end stream (M) — **milestone M1**
Live Studio window (`live.html`), one fixed scene: camera full frame + verse lower third; microphone; one destination (YouTube RTMPS) with key in the keychain; Go live/Stop; minimal health line. Reader context menu "Show on stream" and a verse box.
- **Acceptance:** a 30-minute stream to an unlisted YouTube broadcast plays without stalls; YouTube Studio shows "Excellent/Good" health; lower third appears < 1 s after the click; stop/start three times without restarting the app; key never appears in logs, files or the webview after entry.
- **Test:** manual stream checklist (documented in `docs/livestream/TESTING.md` when W3 starts); unit tests for key storage paths (mocked keyring) and command allow-list for label `live`.
- **Status 2026-12-14:** implemented (`live.html`, `src/live/LiveStudio.tsx`, `src-tauri/src/commands/live.rs`): camera/microphone selection with mirror and level meter, verse box (edition + passage, pages like slides, show/hide with a 250 ms fade), "Show on stream" in the context menus of verses and search hits, destination with preset YouTube/TikTok/custom, write-only key field (keychain), quality 720p30/1080p30, Go live/Stop, health line. Protected works on screen would go through `live_quote` (guard `ExportKind::Stream`); Bibles incl. RNT1630 are free. The 30-minute YouTube acceptance run is the owner's hand test (`TESTING.md`).

### W4 — Scene model and canvas editor (L)
Scenes, sources library, layers, drag/resize/crop/rotate, snapping, safe areas, opacity/border/shadow, undo/redo, persistence (`live.json` and shows), images, text, colour/gradient, logo bug, ticker, QR, PiP presets.
- **Acceptance:** OBS-equivalent basic editing; a show with 10 scenes reloads identically; editor actions undoable.
- **Test:** vitest for scene model, transforms, hit-testing, snapping, sanitising; Rust tests for show validation.

### W5 — Bible overlays and run sheet (M)
**Status 2026-12-16:** the run sheet's model is in place from the sermon side (FEATURES A5): `src/panels/sermon/runsheet.ts` (cues with kind song/prayer/reading/point/illustration/announcement, planned durations, start time; stored in the sermon document and checked in `user/structured.rs`), slides from it (`runSlides.ts`, cue per slide id), the run store `src/panels/prompter/run.ts` (current cue, run clock; follows the presented deck), and cue marks in the session log of presentations and — through the event `live:run-cue` — of the Live Studio while on air. Still open for W5: the run sheet drawer in the Live Studio (scene/verse/slide cues on air by hotkey), the full-screen verse styles, countdown templates and the pixel comparison.
Verse lower third + full-screen verse in the four share-card styles, edition switch, long-verse paging, run sheet (verses, slides, scene cues), slide source from decks, countdown/starting-soon/end templates, clock/timer, "Show on stream" in search and collections, command-palette entries.
- **Acceptance:** a prepared run sheet of 20 items runs by hotkey without touching the mouse; slides look identical to the presentation window.
- **Test:** vitest for run-sheet model and verse paging; visual check against `drawSlide` output (pixel comparison of a rendered frame).

### W6 — Studio mode, transitions, hotkeys (M)
Preview/program, cut/fade/slide transitions, quick mode, panic scene, app hotkeys and optional global hotkeys.
- **Acceptance:** transition at constant frame rate (no dropped frames on the M-class reference machine); hotkeys configurable and conflict-checked.
- **Test:** vitest for transition timing and hotkey map; manual frame-drop check in health stats.

### W7 — Audio mixer (M)
Multiple inputs, meters (AudioWorklet), faders, mute/solo, gain, noise gate, noise suppression (constraint-based first), compressor, master limiter, sync offset; Windows desktop audio from `getDisplayMedia`.
- **Acceptance:** levels in dBFS match a reference tone ±1 dB; gate and limiter audibly correct; no clipping on the master with the limiter on.
- **Test:** unit tests of the DSP worklets with synthetic signals (offline `AudioContext` where available, else pure functions).

**Status 2026-12-19 (package H):** done (`SHOWS.md` "Audio mixer"). Several inputs (devices, test tone, music from the media library, the sound of video sources through F's `provideVideoAudio`, Windows system audio of screen captures), per channel meter (peak, RMS, hold, clip), fader in dB, mute, solo (monitor only), gain, balance, mono, sync offset, monitoring off/only/both with the echo warning, filters noise suppression (RNNoise WebAssembly), gate, compressor, limiter, gain, 3-band EQ in any order; master with limiter; all in `show.audio`, mirrored in `show.rs`. Real app (debug build, Apple M4, shared machine at load average 9–28), measured on the stream received by a local `ffmpeg -listen 1` RTMP server (left channel, per second):
- 1 kHz tone at −18 dBFS: RMS −21.03 dBFS (sine −21.01), peak −17.7 (AAC); the strip's meter −18.0. Second tone (440 Hz) unmuted: RMS −18.01, peak −11.8; fader −10 dB, second tone muted: RMS −31.07; solo: program unchanged.
- Noise gate (open −10, close −12) on the −18 dBFS tone: silence (−∞); off again −21.06. Compressor −30 dB, 10:1: −9.8 dB reduction shown, RMS −30.84 on the stream.
- Gain +30 dB (+12 dBFS into the master): master limiter at −1 dBFS, peak on the stream −0.54 to −0.72 dBFS (AAC adds ~0.4 dB), never clipped; the master meter shows −13 dB reduction.
- RNNoise on white noise from a media-library file: RMS −29.3 → −75 … −87 dBFS after 3–4 s, back to −29.3 when turned off.
- Restart of the app: channels, filters, faders, mutes and the master come back unchanged; the camera choice "none" too. A video source's sound appears as its own channel (meter −39.0 for a file peaking at −38.5 dBFS).
- CPU: Node, per 128-sample block at 48 kHz: channel without filters 0.6 % of one core, with gate + compressor + limiter + EQ 0.8 %, voice chain with RNNoise 4.7 %, master with limiter 0.3 %. In the app (live window off air, preview running): WebContent 12.0 % → 14.0 % of one core with the voice chain added to one of three channels; GPU process ~10 %.

### W8 — Screen and window capture (S; M with the native bridge)
**Status 2026-12-19:** done as package G through `getDisplayMedia` (`SCREEN.md`); native bridge not needed for video.
`getDisplayMedia` source with crop, fit modes, cursor setting where supported; permission-denied states with guidance (System Settings link on macOS). If W0 says "native bridge": ScreenCaptureKit picker → VideoToolbox H.264 in Rust → `VideoDecoder` in the worker (§6.1 c), in `src-tauri/src/live/capture_macos.rs`.
- **Acceptance:** screen and single window capture on macOS and Windows; re-picking without restarting the stream.
- **Test:** manual matrix; unit tests for crop math.

### W9 — Multistreaming, destination manager, health and reconnect (M)
Destination presets (§8), N destinations per format, per-destination enable/disable while live, connect test, reconnect with backoff (1 s → 30 s, up to 10 min), stats events, traffic light.
- **Acceptance:** YouTube + Facebook + custom RTMP at once for 30 min; pulling the network cable for 20 s recovers all destinations automatically; one failing destination never affects the others.
- **Test:** Rust tests with a local fake server that drops connections and stalls reads; queue/drop policy unit tests.

### W10 — Portrait 9:16 and dual output (M)
Linked scenes with per-format layouts, platform UI-safe zones for TikTok/Shorts, second encoder, routing destinations to formats (YouTube dual format: the vertical key goes on the 9:16 output; Twitch dual format likewise), automatic fallback to single output when the encoder falls behind.
- **Acceptance:** 16:9 → YouTube and 9:16 → second destination at the same time for 30 min at 30 fps on the reference machine with < 1 % dropped frames.
- **Test:** encoder load test page; health stats.

### W11 — Local recording (S)
fMP4 writer from the same tags; record-only mode; file naming; disk-space check.
- **Acceptance:** a recording killed with `kill -9` still plays up to the last fragment; QuickTime and VLC open the files.
- **Test:** Rust unit tests for box structure; `ffprobe` check in the manual checklist.

### W12 — Protected works, hardening, docs, release (M)
`ExportKind::Stream` and `live_quote`; Info.plist/entitlements in the release build; i18n DE/EN/PL; error and permission UX; independent security review (keys, network, permissions, guard); FEATURES rows; README/CHANGELOG; `docs/BUILD-INSTALLERS.md` update.
- **Acceptance:** guard tests for stream exports (limits, rate, citation required); notarised build streams on a fresh macOS account; review findings closed.
- **Test:** `npx tsc --noEmit`, `npx vitest run`, `cargo test --lib`; release checklist (`docs/RELEASING.md`).

**Later (0.4.x and after):** work quote and word-study cards if not in W12; macOS desktop audio (ScreenCaptureKit); chroma key; video file sources; RNNoise suppression; audio monitoring; SRT; WHIP; HEVC/AV1 via Enhanced RTMP; YouTube OAuth (broadcast creation, read-only chat); phone remote (N23); teleprompter inside the Live Studio window (the panel and second-screen prompter shipped with A5); virtual camera; Stream Deck; Linux support.

---

## 10. Risks

| Risk | Mitigation |
|---|---|
| WebKit on older macOS lacks `AudioEncoder` or hardware H.264 in WebCodecs | Feature detection at Live Studio start; minimum macOS 14 with current WebKit; fallback AAC encoder in Rust via AudioToolbox only if the owner wants older systems (O4) |
| WebKit throttles the webview when hidden | `backgroundThrottling: disabled` (macOS 14+), worker-owned clock, W0 10-minute minimised test |
| `MediaStreamTrack` transfer to the worker unsupported in WebKit | Fallback: `<video>` element in the window + `new VideoFrame(video)` posted to the worker (transferable) |
| `getDisplayMedia` broken in WKWebView under wry's permission delegate (spike, wry #1195) | W0 verdict; native ScreenCaptureKit bridge (§6.1 c) as planned fallback; Windows unaffected |
| Encoder overload on weaker machines (dual output, 1080p60) | Encoder-lag detection, automatic downgrade (single output, 720p), presets per machine class |
| TikTok key not available to most users | Honest UI text and docs (§8); 9:16 still useful for YouTube Shorts and Instagram |
| RTMP edge cases per platform (Facebook RTMPS, chunk sizes) | W1 integration against each platform's test path before W9 sign-off |
| Content leaks via screen capture of Studio windows | §3 item 6, owner decision O6 |
| Scope creep (OBS is huge) | Strict 0.4.2 column in §2; everything else goes to "later" |

---

## 11. Owner decisions (2026-12-14)

Decided by the owner on 2026-12-14; O3, O5, O6 and O7 take the plan's recommendation as the **default, the owner may change it**.

- **O1 — TikTok:** the owner's account has no stream key. TikTok stays a destination preset with an honest hint ("only works if TikTok shows you a server URL and key in LIVE Producer"); it is **not** an acceptance criterion of 0.4.2. Sign-off: YouTube + custom RTMP.
- **O2 — Dual output:** yes, 16:9 + 9:16 at the same time in 0.4.2. W0–W3 are built so a second encoder/output fits (portrait track, per-destination output format, two outputs in `live_start`); the second encoder itself may follow in a later work package (W10).
- **O3 — Linux:** default: the Live Studio is greyed out on Linux in 0.4.2 with an explanation; no GStreamer path.
- **O4 — Minimum macOS:** macOS 14 with the WebKit of Safari 26. Older systems (or a webview without the needed WebCodecs features) see the live feature greyed out with an explanation.
- **O5 — Recording format:** default: fragmented MP4.
- **O6 — Studio windows in screen capture:** default: accepted like OS screenshots (current policy `docs/PLAN.md` §7 no. 3); the screen source hides Studio windows from its own list where the API allows.
- **O7 — Desktop audio on macOS:** default: together with the native ScreenCaptureKit bridge, i.e. only if W8 needs that bridge anyway; otherwise later.
- **O8 — Window:** a dedicated Live Studio window (`backgroundThrottling` disabled, own capability); only this window gets camera and microphone through `on_permission_request`.

### Questions as asked before the decisions

- **O1 — Platforms for 0.4.2 sign-off:** YouTube + Facebook + custom RTMP tested end to end; TikTok only if a TikTok account with LIVE Producer key access is available for testing. Does Marcin's TikTok account have a stream key?
- **O2 — Dual output in 0.4.2** (16:9 + 9:16 at once) or 9:16 as a single-output mode first?
- **O3 — Linux:** ship the Live Studio hidden on Linux in 0.4.2 (recommended) or invest in a GStreamer path?
- **O4 — Minimum macOS for live streaming:** macOS 14 with current updates (recommended) vs. older systems with a Rust AAC fallback.
- **O5 — Recording format:** fragmented MP4 (recommended) or MKV.
- **O6 — Studio windows in screen capture:** accept (like OS screenshots, current policy §7 no. 3) or mark work panels as content-protected so they appear black in any capture (also in OBS and screenshots).
- **O7 — Desktop audio on macOS** (needs the native ScreenCaptureKit helper and the screen-recording permission): 0.4.2 or later? If W0 forces the native screen bridge anyway, desktop audio costs little extra.
- **O8 — Window or panel:** dedicated Live Studio window (recommended) plus a small workspace panel later, or a workspace panel only?

---

## 12. 1.0.0 plan (2026-12-19)

Owner decisions of 2026-12-19: the Live Studio of 1.0.0 is a small OBS — a fully equipped, freely editable general live studio, tailored to TikTok, YouTube, Twitch and other platforms, with many options and ready-made templates. **All waves below ship in 1.0.0** (studio mode, transitions, recording and hotkeys included), and **16:9 and 9:16 go out at the same time** (e.g. YouTube landscape and TikTok portrait in one session). One scene serves every output format; each item has a layout per format (§12.1).

### 12.1 Foundation (wave 0, done)

- **Scene model** `src/live/scene/` (pure, tested): `model.ts` (sources apart from scenes, items with name/visible/locked/opacity/z-order = index, canvas formats with base and output resolution, fps, bitrate, `active`, encoder track per active format; layouts keyed by format id, derived from the format with the nearest aspect until edited; schema-versioned show JSON with `checkShow` validation/repair; canvas presets 1920×1080, 1280×720, 1080×1920, 720×1280, 1080×1080 and custom even sizes), `transform.ts` (fractions ↔ canvas pixels, rotation, preview viewport, crop, fit/fill/stretch, layout derivation), `snap.ts` (edges, centre, EBU safe areas, TikTok/Shorts UI zones as data), `hit.ts` (topmost visible unlocked item, handles).
- **Worker protocol v2 types** in `src/live/engine/protocol.ts`: `canvas` (1..n outputs, each with base size, encoder settings and batch track), `scene` (layers per format id), `sources`, `sourceTrack`, `sourceFrame`, `sourceBitmap`, `sourceRemove`; replies `sourceTrack`, `sourceSize`; per-output stats. The v1 messages stay until package A switches the window over. `workerLayers(show, scene)` resolves a scene for the worker.
- **Window split**: `LiveStudio.tsx` is the shell (platform check and layout); the studio store `src/live/store.ts` (settings, show, phase, engine, stats, health, message line, session log; one per window, by context); `src/live/broadcast.ts` (go live, end, engine failure, health); panels in `src/live/ui/`: `PreviewPanel` (canvas + engine), `StatusPanel` (on-air badge, health line, message line, health poll), `DevicesPanel` (camera, microphone, meter), `VersePanel` (verse box, cues, quiz card, session marks), `DestinationPanel` (destination, key, quality), `GoLivePanel`, `ScreenProbePanel`, `SessionPanel` (session log, close request).

### 12.2 Packages and waves

| Wave | Package | Scope | Files (owner) |
|---|---|---|---|
| 1 | **A** compositor v2 | Worker draws `scene` layers per output (rotation, crop, fit, opacity, fades), `sources`/`source*` messages, sizes reported; window feeds sources and switches from v1 | `engine/worker.ts`, `engine/gl.ts`, `engine/fit.ts`, `engine.ts`, `src/live/sources/feed.ts`, `ui/PreviewPanel.tsx` |
| 1 | **B** canvas editor | Selection, handles, drag/resize/crop (Alt)/rotate, snapping with guides, layer list (eye, lock, rename, order), scene list, editor undo (ADR 0003) | `ui/CanvasEditor.tsx` (overlay mounted next to the preview), `ui/LayersPanel.tsx`, `ui/ScenesPanel.tsx`, `src/live/scene/edit.ts` |
| 1 | **C** shows + media library | Rust: shows saved/loaded/validated like slide decks (mirror of `checkShow` limits), media library (import through the system dialog, ids only to the webview, thumbnails); autosave of `store.show` | `src-tauri/src/commands/live_show.rs` (new), `src-tauri/src/live/show.rs`, `commands/mod.rs`, `src/ipc/live.ts`, `src/live/persist.ts` |
| 2 | **D** picture sources | Image, slideshow, colour/gradient, text sources: painters (bitmap feed) and property panels | `src/live/sources/{image,slideshow,colour,text}.ts`, `ui/SourcesPanel.tsx` |
| 2 | **E** Bible layers | Verse lower third and full-screen verse as sources (share-card styles, paging), quiz card, run-sheet drawer | `src/live/sources/verse.ts`, `overlay.ts`, `verses.ts`, `ui/VersePanel.tsx` |
| 2 | **F** video file | Video/loop source from the media library (`<video>` → frames), loop/restart | `src/live/sources/video.ts` |
| 2 | **G** screen capture | Screen/window source (`getDisplayMedia`, native ScreenCaptureKit bridge if W0 says so), re-pick while live; replaces the W0 probe | `src/live/sources/screen.ts`, `ui/ScreenProbePanel.tsx`, `src-tauri/src/live/capture_macos.rs` |
| 2 | **H** audio mixer | Several inputs, meters, faders, mute, gain, audio filters like OBS (noise suppression, noise gate, compressor, limiter, gain), monitoring; microphone part of `DevicesPanel` moves here | `src/live/audio/`, `capture-worklet.ts`, `ui/MixerPanel.tsx`, `ui/DevicesPanel.tsx` |
| 2 | **J** destinations + platforms | N destinations (Rust takes 16), each routed to a format id, enable/disable while live, health and stats per destination (bitrate, dropped frames, reconnects). **Platform presets** (owner 2026-12-19): YouTube (16:9 and Shorts 9:16), TikTok (9:16), **Twitch** (16:9, 60 fps option, bitrate cap and 2 s keyframe interval as Twitch recommends), Facebook, Instagram (9:16), Kick, LinkedIn, X, custom RTMP(S). Each preset sets server (RTMPS where offered), recommended format, fps, bitrate cap, keyframe interval and shows the platform's own hints (where the stream key comes from, eligibility limits). Take the current ingest URLs and limits from each platform's own documentation at implementation time and cite them in the code | `ui/DestinationPanel.tsx`, `ui/StatusPanel.tsx`, `src/live/platforms.ts`, `broadcast.ts` (the `destinations` of `liveApi.start`) |
| 2 | **M** dual output | Second (n-th) encoder in the worker, outputs from the active formats, Rust outputs by format id/track beyond `landscape`/`portrait`, formats panel (presets incl. 9:16, custom, on/off), encoder-lag fallback to one output | `engine/worker.ts`, `engine/gl.ts`, `engine.ts`, `src-tauri/src/live/session.rs`, `src-tauri/src/commands/live.rs` (`check_start`), `src/ipc/live.ts`, `ui/FormatsPanel.tsx`, `broadcast.ts` (the `outputs`) |
| 3 | **I** studio mode | Preview and program scenes, transitions (cut, fade, slide), quick mode, panic scene | `engine/worker.ts`, `engine/gl.ts`, `ui/PreviewPanel.tsx`, `ui/TransitionPanel.tsx` |
| 3 | **K** recording | fMP4 recording of the program (and record-only mode), disk-space check | `src-tauri/src/live/record.rs`, `commands/mod.rs`, `src-tauri/src/commands/live.rs`, `ui/RecordPanel.tsx` |
| 3 | **L** hotkeys | App and optional global hotkeys (scenes, verses, go live, record, transition, mute), conflict check | `src/live/hotkeys.ts`, `ui/HotkeysPanel.tsx` |
| 3 | **N** templates | **Ready-made templates** (owner 2026-12-19: "fertige Schablonen für TikTok, YouTube, Twitch"): platform setups (format + destinations + encoder settings in one click: "YouTube 1080p", "YouTube + TikTok at once", "Twitch 1080p60", "TikTok/Shorts/Reels portrait" …) and scene templates, each laid out for 16:9 and 9:16: starting soon (countdown), just talking (camera), Bible study (camera + verse lower third), screen + camera picture-in-picture, slides + camera, interview (two cameras), be right back, ending card. Template gallery when creating a show; save own scenes/shows as templates; import/export a show as a file (media included or referenced) | `src/live/templates/`, `ui/TemplatesPanel.tsx`, `ui/NewShowDialog.tsx` |
| 4 | **O** video filters | Per-source filters like OBS: chroma key, colour key, colour correction (brightness, contrast, saturation, gamma, hue), LUT, sharpen, blur, image mask/blend, scroll; filter list per source (add, order, toggle) | `engine/gl.ts` (filter shaders), `engine/worker.ts`, `src/live/filters/`, `ui/FiltersPanel.tsx` |
| 4 | **P** studio layout | OBS-like docks in the Live Studio window (scenes, sources, mixer, transitions, controls, stats, verses), rearrangeable and saved; stats dock (CPU, frame time, dropped/lagged frames, bitrate per output and destination) | `LiveStudio.tsx`, `ui/StatsPanel.tsx`, `src/live/layout.ts` |

**M acceptance** (besides §9 W10): 16:9 1080p + 9:16 1080p at 30 fps for 30 min with < 1 % dropped frames on the Apple-silicon reference machine, **and a check on an Intel Mac** (x86_64 build; WebKit may have no hardware H.264 for two streams there): if it cannot keep up, the studio drops to 720p portrait or one output on its own and says so.

**M status (2026-12-19):** going live encodes every canvas format a ready destination is routed to (`goLiveFormats`; at most `MAX_ACTIVE_FORMATS` = 2, Rust `MAX_OUTPUTS`; those become the active formats), each with its own H.264 encoder and batch track (`assignTracks`); Rust routes outputs by format id and track (`OutputSpec`), destinations name the format id they take (any format id since M; J's `start_destination` refuses one whose format is not encoded in the running session). The formats panel (`ui/FormatsPanel.tsx`) sets size (presets or custom even sizes), fps, bitrate and which format the preview shows, and says per format where it goes live; it replaces the quality preset (`config.video` only seeds new shows). Findings and design:
- **WebKit ignores `VideoFrame.visibleRect` when encoding** (measured in WKWebView, macOS 26: both encoders got the whole atlas scaled, also for a `new VideoFrame(frame, { visibleRect })` clone). So the worker composes all outputs into a hidden GL atlas, copies each encoded output's region into a 2D canvas of exactly its size (`drawImage`, < 0.1 ms) and makes its `VideoFrame` from that; the window's canvas gets a 2D copy of the displayed output (no CSS cropping). Measured alternatives per 1080p+1080p tick: separate GL contexts 12.2 ms, atlas + 2D copies 12.1 ms, `transferToImageBitmap` 17.4 ms, `createImageBitmap` crops 28.9 ms; `new VideoFrame(canvas)` (~4 ms per 1080p frame) dominates.
- The clock runs at the highest output fps; slower outputs take every n-th frame (`outputFrameSlot`). Only the displayed output is drawn off air; a format that is off but open in the editor is drawn for the preview only (never encoded). The display may change while live; the encoded outputs may not.
- **Lag fallback**: an output with more than 5 % (and at least 2) dropped frames for 4 s in a row (lag in the first 5 s after the start or a step does not count) makes the secondary output drop to 720p (new encoder configuration and key frame, new AVC sequence header to its destinations), then stop; the primary output is never touched. The window says so (status line, the format's line in the formats panel).
- **Acceptance run (2026-12-19, debug build, Apple silicon, shared machine at load average 5–7):** the real app with a live camera, 16:9 1920×1080 and 9:16 1080×1920 at 30 fps and 8 Mbit/s each to two local `ffmpeg -listen 1` RTMP servers (one destination per format) for **30 min 36 s**: 55,064 frames per output, **1 dropped per output (0.002 %)**, frame time 9.4–9.5 ms (both outputs; the preview switched between 16:9 and 9:16 while live), no fallback step. Both received files: h264 1920×1080 resp. 1080×1920, 30 fps, AAC 48 kHz stereo, 1840 s, 55,202 video frames each, the 9:16 picture laid out for 9:16 (not a squeezed atlas).
- After rebasing on J (2026-12-19, same machine): a fresh show with only 16:9 on air and two ready destinations (16:9, 9:16) went live with both formats; the 9:16 destination turned off while live (16:9 untouched, encoders went on with 0 dropped), on again and it rejoined at a key frame (the received file starts with an I frame, 1080×1920).
- Harness with the real worker in WKWebView and a synthetic 1080p camera painted on the main thread: 1080p + 1080p for 60 s 0.06 % dropped, frame time 21 ms (one output: 11 ms). **Rosetta approximation** (harness host built for x86_64 and run translated; the media engine stays Apple silicon's and WebKit's helper processes may run natively, so this is no Intel check): 120 s with 1.06 % dropped, frame time 22 ms; after 47 s the fallback reduced 9:16 to 720×1280 as designed. **A real Intel Mac check is still open** (owner).
- Open for later packages: bitmap sources (text, painted gradients, the verse lower third) are one bitmap per source painted for one format; other formats show it fitted or stretched. Per-format bitmaps need a format on `sourceBitmap` and one picture per source and format in the worker (done in SW, §13.11). After a lag stop, the stopped format's destinations still get audio only until the user turns them off (no automatic `stop_destination` yet; done in I: they are turned off and "Resume" brings both back, `STUDIO.md`). After a reduction, `onMetaData` keeps the old size (players go by the SPS).

**I status (2026-12-19):** studio mode (preview edited while the program stays on air, "Transition" with the OBS swap), quick mode (default), transitions cut/fade/slide with length and direction (rendered in the worker for every output; fade through a render target, slide through shifted viewports), panic scene with button and key and a "be right back" helper, all saved in `show.studio` (Rust mirror). The worker draws the preview into its own atlas region (never encoded) and the program into a second canvas of the window. Videos in the preview stand cued on their first frame; scenes going out keep their players until the transition is over; screen captures run through every switch. M's open points: a secondary encoder failing again stops only its output, and a stopped output's destinations are turned off through J's path with "Resume" (and back on at the end). The engine's own lower-third path (`setLowerThird`, `composition.lowerThird`) is gone (E paints Bible layers). Details, real-app results and open points for SW, K, L, N, O, P: `STUDIO.md`.

**K status (2026-12-19):** recording of the program into fragmented MP4 (`RECORDING.md`): the session's encoded packets go to one file per recorded format (own fMP4 writer `live/fmp4.rs`, no second encode); record-only sessions without destinations; stream and recording start and stop independently; pause without a gap in the timeline; disk-space check before and while recording; folder through the system dialog, names from date and show; "Show in Finder / Explorer". Real app (debug build, test picture, local `ffmpeg -listen 1` receiver):
- Record-only 2 min: h264 High 1920×1080 30 fps + AAC-LC 48 kHz stereo, 121.5 s, 3,646 frames (no gap over 33.3 ms), 61 fragments plus index, `ffmpeg` decodes it without an error.
- Recording while streaming: start recording, go live, end the stream, go live again, stop recording (the stream went on), end the stream: one 78.9 s file without a frame gap; the two received FLV files 23.8 s and 31.6 s.
- Both formats: two files `… 16x9.mp4` (1920×1080) and `… 9x16.mp4` (1080×1920), 28.2 s each, the 9:16 one laid out for 9:16.
- `kill -9` after 30.5 s: the file plays 30.0 s (900 frames, 15 fragments, no index), decodes without an error.
- Disk space (QA hook): start refused at 1.4 GB free with the message; at 3.7 GB the low warning; at 0.86 GB the recording stopped 1.5 s later by itself, file complete with index.
- Pause 8 s after 11.5 s: the file goes on at 11.5 s with a key frame, no gap; 23.5 s in all.
- Studio mode (after rebasing on package I): preview an empty scene, program the test picture: the file shows the test picture; after "Transition" (fade 300 ms) it is black from 13.9 s on, as the program. Sound from the audio mixer (package H) with a 1 kHz test tone at −18 dBFS: peak −17.6 dB, AAC frames every 21.3 ms without a gap.
- Found in the real app: WebKit's AAC timestamps jitter by up to ±20 ms; frames are now laid end to end (1024 samples) and only drift beyond 100 ms moves the timeline.
- 10 minutes record-only, twice (shared machine, load average 5–9 resp. 12–25): every encoded frame is in the file (594 s with 17,449 frames; the 367 missing frames are exactly the engine's dropped count), AAC regular at 21.33 ms per frame apart from one 1.9 s stall of the whole window, 295 fragments plus index, no decode error, no fragment dropped by the writer. The engine dropped 2 % of its frames in bursts (frame time otherwise 6–11 ms); a stream-only control run of 5 min at the same time dropped too (0.1 %), so the bursts come from the machine's load, not from writing.
- A third run (after the rebase on H and I, load average up to 13) had no engine drops, but `live_push` fell behind for seconds at 3–4 min: the window's push queue dropped 1,121 batches (37 s of picture and sound, drop-to-key-frame of `backlog.ts`), so the file has the same gaps. The status poll then took the session lock and asked the volume for its free space, which can block on a busy disk; whether that was the cause could not be confirmed. Now only the writer threads measure the free space (every 2 s, also while paused) and the status makes no system call; the recording commands are `async` and never run on the main thread.
- Fourth run with that change (load average 3–7; `statvfs` measured alongside: at most 0.3 ms): 593.0 s, 17,787 frames, i.e. 1 frame dropped by the engine and nothing else (no batch dropped, writer queue never full); 27,792 AAC frames all 21.33 ms; frame time 5.2–7.9 ms (max 15 ms); 297 fragments plus index, no decode error.

**L status (2026-12-20):** hotkeys for every program action (`STUDIO.md` "Hotkeys"): transition and cut, studio mode, panic, next/previous scene and scenes 1–9, go live/end, record start/stop/pause, mute channels 1–8, run sheet next/back/take/clear, verse box show/next/previous; up to two keys per action, conflict check (a key moves with a note; reserved window, edit and app-menu keys refused; keys lists and the canvas use allowed with a warning), saved app-wide. Keys work while the Live window has the focus (bare keys never while typing); system-wide keys only with Cmd/Win, Ctrl or Alt, registered in Rust (`live::hotkeys`, `live_hotkeys_set`, freed when the window closes). The fixed panic key of I moved into the map (default unchanged). S8 adds its actions with `registerHotkeyAction`; default keys for them (B, '.') go into `defaultMap`. Real app (debug build, QA hook, 2026-12-20; camera off, no destinations): the panic key (Cmd+Shift+P sent to the window) cut to the safe scene; a key recorded in the sheet (`2` for scene 2) put that scene on program; Cmd+Alt+F9 switched to system-wide was registered with the OS (no warning) and saved. Pressing a system-wide key from another app is the owner's check (no keystrokes go to the desktop in QA runs).

**N status (2026-12-20):** templates (`SHOWS.md` "Templates"): eleven scene templates laid out for 16:9 and 9:16 at once inside the safe areas (title-safe and the vertical apps' zones, checked by tests for every template), added as editable copies; six platform setups in "New …" (formats with the platforms' encoder settings, destinations without keys, scenes, opening scene, panic scene, transition); own scene and show templates; show export/import as a JSON file (media referenced by library id); a countdown on text sources (`{time}`, from going on air or to a time of day; Rust mirror). The slides template captures the presentation window until S5 paints slides. Real app (same run): one show with all eleven templates and both formats on air, each scene on program in 16:9 and in 9:16 with TikTok's zone shown: texts inside the safe areas, the countdown running; the gallery (22 sketches), adding a template from it, the new-show dialog, export to a file and "From a file …" opening it as a new collection. Several cameras (2026-12-20): every camera source is captured at once, each with its own device (`SHOWS.md` "Cameras"), so the interview's second camera takes the next free camera. Open: window captures show the test picture until a window is picked; two real cameras at once are the owner's check (`TESTING.md`).

**O status (2026-12-22):** video filters per source like OBS (`SHOWS.md` "Video filters"): chroma key, colour key, colour correction (brightness, contrast, saturation, gamma, hue, opacity), LUT (`.cube` imported through the media library, checked in Rust and in the window, at most 16 MB, 3D up to 65³ or 1D up to 4096), sharpen, blur, image mask/blend (alpha, luma, multiply, add, subtract) and scroll; up to 16 per source in a "Filters" dock (gallery, switch, order, remove, properties with live sliders, key colour presets, file list with import), every edit an undo step (a slider drag one). Schema additive (`filters` on every source, cleaned the same way in `checkShow` and `show.rs`, shared cases; no `SHOW_SCHEMA` bump). The worker filters a source's picture once per new picture at its own size (two ping-pong targets, shaders compiled on first use) and every output, the preview and transitions draw the result; `Compositor.runFilters` restores the compositor's GL state (the open point in `STUDIO.md`). Real app (QA build, both formats 1080p30 encoded): chroma key, LUT, correction/sharpen/blur, mask and scroll checked by program pixels in 16:9 and 9:16; frame time 10.7 ms without filters at load 8, 14.5 ms off and 16.7 ms on in turn at load 18–34 (`TESTING.md` "Video filters"). Open: going live to real servers with filters, Windows and Linux.

**P status (2026-12-22):** OBS-like docks in the Live Studio window (`STUDIO.md` "Docks", "Stats"): every panel is a dockview dock (preview and program, scenes, layers, properties, filters, audio mixer, transitions, controls, stats, Bible, studio content, presenter, cameras, output formats, destinations, recording, library, templates, hotkeys, screen capture) that can be moved, split, tabbed, floated, maximized, closed and reopened; panels never unmount (portals into elements moved between the docks and a hidden parking place), so closing a dock never stops what it runs. Four presets (Standard, Bible and teaching, Production, Compact), "Restore the standard layout", "Lock docks", layout hotkeys; the layout is saved per computer (`sozzini.live.layout`, cleaned on restore, not in the full backup) and docks added by a later version open next to their neighbours. A dock menu (right click, "…", Shift+F10 on a tab) moves, floats, maximizes and closes docks without a mouse. Every dock colour comes from the `--c-*` tokens with `color-scheme` from the palette; "Like the app" lets the window follow the workspace scheme (dark studio stays the default). Controls dock: go live, record, studio mode with their keys. Stats dock: CPU of the computer (`live_cpu`), frame time against the budget, frame rate, dropped frames, per output the bitrate Rust measures (`SessionStatus.outputs`), per destination bitrate, drops, reconnects, queue; the recording's average bitrate. Release flow `livestudio.mjs`.

### 12.3 Conflict rules

- `engine/worker.ts`, `engine/gl.ts` (and `engine/fit.ts`, `engine.ts`): only **A** in wave 1, only **M** in wave 2, only **I** in wave 3, only **O** in wave 4. Sources of D, E, F, G go through the v2 messages and need no worker change; if one does, it waits for the next wave. A keeps the current `LiveEngine` methods (`setCamera`, `setMirror`, `setMicrophone`, `setLowerThird`) working on top of v2, so `DevicesPanel` and `VersePanel` need no change in wave 1.
- `LiveStudio.tsx` is shell-only after P0: a package adds at most the line that mounts its panel; logic goes into its panel, its own module, `store.ts` or `broadcast.ts`. Since P a panel mounts as a dock instead: an entry in `ui/docks.tsx` and its place in the presets of `layout.ts` (`STUDIO.md` "Docks").
- `src-tauri/src/commands/mod.rs`: only **C** in wave 1, only **K** in wave 3; nobody in wave 2 (G's native bridge, if needed, registers through C's module or waits).
- `store.ts`: append-only (new fields and helpers; no renames or removals in waves 1–3).
- `broadcast.ts`: in wave 2 **J** owns the `destinations` and **M** the `outputs` of `liveApi.start`; whoever lands second rebases.
- `src/live/scene/*`: additive changes only (new fields with defaults in `checkShow`, new source kinds); a breaking change bumps `SHOW_SCHEMA` with a migration in `checkShow` (C reviews it, the Rust validation follows).
- UI texts with `addTexts` in the package's own module and CSS in its own file next to its panel, not appended to `texts.ts`/`live.css`.
- Destination routes are canvas format ids (`LiveDestination.output`); since M, Rust routes any format id on its own batch track.

---

## 13. Studio content on air (plan 2026-12-19)

**Owner brief (2026-12-19).** What is made in Studio (sermons, notes, books, slides, word studies, quotes, persons, maps, plans) goes into the Live Studio broadcast "in a smart and beautiful way".

**Scope of this plan.**
- Decision record: [ADR 0013](../adr/0013-studio-content-on-air.md).
- Packages: **S1–S9** and **SW** (§13.5).
- They build on package E: its run sheet (`show.runSheet`, `RunItem`), its Bible layers (`sources/bible.ts`, `verse.ts`) and its cards (`verseCard.ts`, `overlay.ts`).
- They add to the conflict rules of §12.3 (§13.6).

### 13.1 What Studio makes and how it can reach the stream

| Content | Where it lives | Class | Path to the Live Studio |
|---|---|---|---|
| Bible verses | `get_chapter` (already in the `live` allow-list) | free, except imported modules and protected editions, which E refuses (`isFreeEdition`) | E's run entry `verse` (`ranges` + `edition`); the Live Studio reads the text |
| Sermon: outline, points, passage chips, run sheet, the running service | `src/panels/sermon/model.ts` (`SermonDoc`, `parseChips`), `runsheet.ts` (`Cue`: song, prayer, reading, point, illustration, announcement; `refs`), `src/panels/prompter/run.ts` (`useRun`) | own text | points and titles as text; passages as ranges |
| Note and study documents | `note_document` (TipTap JSON: `passageLink`, `verseEmbed`, work `Anchor` with `workSlug`/`lang` and character offsets, `dossierEmbed`), `src/panels/study/model.ts` | own text + anchors | headings and paragraphs as text; verses and work quotes as references |
| Books made in Studio (book builder) | `src/panels/bookbuilder/model.ts` (blocks hold references only) | own text + references | headings and own text as text; passages and quotes as references |
| Personal books (imported files: PDF, EPUB, DOCX …) | `mybooks` | third-party files | a page or passage as a text/quote card with attribution (O10, decided 2026-12-19) |
| Slide decks | `commands/slides.rs` `slides_list`/`slides_load` (`sanitize_deck` strips quote text on load and save); the presenting window sends `PresentFrame`s; `render.ts` `drawSlide` (2D or offscreen context) | own data; quote slides protected | saved decks by id; the presented slide as a frame without protected text; quote slides through the guard |
| Work quotes | `guarded_quote` (`commands/slides.rs`), `live_quote` (`ExportKind::Stream`, ≤ 1,200 characters); paragraph menu `workBlock` (`workId`, `blockId`) | **protected** | reference `{workId, blockId, start, end}` only |
| Footnotes, glossaries | library tables | **protected** | not offered (no stream command reads them) |
| Word study | `get_strong`, `word_study`, `src/share/quote.ts` `wordQuote` | free; licence line (STEPBible CC BY 4.0, open lexica per source) | resolved fields |
| Comparison of editions | compare panel; word differences `src/core/diff/` (CW1a) | free | ranges + edition codes |
| Persons, persons timeline | `src/panels/persons/history.json`, portraits `public/history/*.jpg` | own summaries, public-domain portraits | resolved fields; portrait by id (same-origin asset) |
| Atlas map | `atlas_map`, drawn as SVG in the panel | open data (Natural Earth; places OpenBible.info CC BY 4.0) | PNG snapshot into the media library |
| Interpretation timeline | `verse_timeline` | guarded Socinian excerpts | labels only (author, year, work) |
| Dispute dossiers | index `src-tauri/data/dossiers.json`; full texts in `dossiers.szdb` behind `check_dossier` (ADR 0002) | index free; full text protected | index fields plus a short guarded excerpt (O9, decided 2026-12-19) |
| Reading plans, memory verses | `todayReadings` (`src/panels/plans/plans.ts`), `memory_due` | own data + references | plan, day, ranges |
| Bible quiz | `live:quiz` (workspace), E's `quiz` entries | own text | exists (E) |
| Prayer list | `prayer_today` | own data, often about other people | **not offered** (privacy) |
| Cited answers, echoes | Excerpt-throttled commands | guarded excerpts | not offered |

**What is missing after E:**
- The Live Studio receives only `live:cue`, `live:quiz` and run-cue labels (`live:run-cue`). It cannot send anything back: its capability allows listening only.
- It cannot load decks.
- The `slide` source kind has been in the scene model since wave 0, but nothing paints it.
- The run sheet knows `verse` and `quiz` only. E names "studio content on air" as the next kinds (SHOWS.md "Adding a run-sheet kind").

### 13.2 Ideas, ranked by value for a preacher or teacher who streams

1. **Sermon on air.** A "Live Studio" button in the sermon's run sheet. Every cue becomes a group of run entries:
   - a point gets its title as a lower third, then its passages in speaking order: chips, and references typed in the text, found with `parseTypedReferences`;
   - a reading becomes its verses;
   - an illustration becomes a text card;
   - songs, prayers and announcements become title lower thirds.

   The preacher goes point by point with one key.
2. **One verb everywhere.** "Show on stream" (now) and "Add to run sheet" (queue, or "play next"), offered in context menus, panel buttons, the palette and by dragging. Studio picks the layer and the layout itself (slots, §13.3).
3. **Linked run.** The run in the workspace (prompter, presented slides) and the Live run sheet stay in step both ways:
   - advancing the prompter makes the matching group next in Live;
   - taking an entry in Live moves the prompter.
4. **Outline card with auto-paging.** The sermon outline with the current point highlighted and the next one hinted. It pages as the run moves and ends with a recap card (points and passages read).
5. **Private presenter view.** It is never on air.
   - A Presenter dock in the Live Studio: on air, next, the cue's own notes, and the run clock with overrun.
   - The teleprompter window follows the Live run.
   - Presentation clickers drive the run sheet.
6. **Slides as a source.** The deck being presented, followed slide by slide (also unsaved decks), or any saved deck with its own cursor. The same `drawSlide` paints projector, PDF and stream. 9:16 gets a portrait layout.
7. **Work quote card.** From a paragraph's menu in the work panel. It goes through the guard, carries its attribution and is counted on its first take. Long quotes page like verses.
8. **Word-study card.** Lemma (Greek or Hebrew), transliteration, Strong number, gloss, a short meaning and the licence line.
9. **Compare card.** One verse in 2–3 editions, side by side (stacked in 9:16), with differences marked once CW1a has landed.
10. **One look per show.**
    - A show colourway (the four share-card styles E uses) for new layers, and "apply to all layers".
    - Each item gets its own layout per format.
    - TikTok and Shorts safe zones are respected.
11. **Chapters from points.** Every take is a session-log mark with its title. After Stop, A4 turns these marks into YouTube chapters ("Introduction", "1. …", "2. …").
12. **Notes and books to the run sheet.** Headings become points, embedded verses and passage links become verse entries, work-quote anchors become quote entries, and dossier embeds become dossier cards.
13. **Reference cards.** A person (portrait, dates, role), a timeline segment, a map snapshot, a dossier (index fields) and the reading plan "today".
14. **"On air" dock in the workspace.** A mirror of the Live run sheet with Next, Take and Clear, and a drop target. Items can also be dragged onto the Live Studio window where the platform allows it (§13.3).

**Left out on purpose:**
- prayer requests (privacy);
- dossier full texts beyond the short guarded excerpt of O9, and the Socinian excerpts of the interpretation timeline (protected, and no stream path exists for them);
- cited answers and echoes;
- footnotes and glossaries.

### 13.3 Design

**Roles.**
- The workspace window is the library and the speaker's desk: documents, prompter, presented slides.
- The Live Studio is the vision mixer. E's run sheet decides what is on air.
- Content enters that run sheet as **run entries** of new kinds: small, bounded, free data or references. Never protected text.

```
 Workspace window (main, win-*)               Rust (S1)                        Live Studio (label "live")
 ┌────────────────────────────┐  live_send   ┌─────────────────────┐ live:item  ┌──────────────────────────────────┐
 │ sermon, notes, books,      │ ───────────▶ │ bounds: size, rate  │ ─────────▶ │ check → run sheet (E: RunItem)    │
 │ reader, word study,        │              │ sequence numbers,   │            │ take → slot source → painter      │
 │ compare, persons, atlas,   │              │ unacknowledged kept │ ◀───────── │   get_chapter, slides_load (free) │
 │ plans, slides, prompter    │ ◀─────────── │ last state          │ take_pend- │   live_quote (guard, Stream)      │
 │ (useRun), "On air" dock    │  live:state  │ media put (PNG/JPEG)│ ing,       │ presenter dock (private)          │
 └────────────────────────────┘              └─────────────────────┘ publish    └──────────────────────────────────┘
```

**Channels (S1).**
- **Workspace → Live: `live_send(message, open)`**, workspace windows only.
  - Rust bounds the message: JSON of at most 1 MB, nested at most 8 levels deep.
  - Rust gives it a sequence number and emits it as `live:item`. It also keeps every unacknowledged message: at most 16, for at most 60 s, the oldest dropped first.
  - With `open` set, Rust opens the Live Studio when it is closed.
  - At start the Live Studio takes the unacknowledged messages with `live_take_pending`. It acknowledges the last sequence number it applied in its next `live_publish`, and ignores numbers it has already applied.
  - So a message emitted while the window is still loading is not lost, and none is applied twice. The readiness of the window is never guessed.
  - Message types:
    - `items`: verb `show`, `queue` or `next`; run entries.
    - `control`: `next`, `prev`, `take` or `clear`.
    - `slide`: the presented slide as a frame (below).
  - `live:cue`, `live:quiz` and `live:run-cue` stay. `LiveRunCue` gains optional `docId` and `cueId` (S4).
- **Live → Workspace: `live_publish(state)`**, Live Studio only. The Live Studio cannot emit events (capability `live`), so Rust relays.
  - The state is at most 64 KB, with labels cut to 120 characters.
  - Bursts are coalesced to at most 10 events per second; the last state of a burst is always delivered.
  - Rust emits it as `live:state` to every workspace window and keeps it.
  - `live_state()` hands it to panels that open later. It returns `null` when no `live` window exists (checked when called).
  - The state holds labels only: phase, acknowledged sequence number, the entry on air, the next entry, and the entries (id, kind, label, group).
- **Pictures: `live_media_put(bytes)`**, workspace only. It takes a raw PNG or JPEG body of at most 16 MB, checks it like an import, stores it in the media library and returns its id. Used for map snapshots.
- **Decks.**
  - The Live Studio loads saved decks itself: `slides_list` and `slides_load` join its allow-list. `sanitize_deck` keeps quote text out of deck files.
  - Follow mode uses the presented slide instead. On every change the presenting workspace window sends a `slide` frame: deck id, index, count, design, and the `Slide`, with the text of quote slides and of protected compare columns emptied.
  - This also covers unsaved decks and the slides panel's live mode, which exist in no file.
- **State in Rust:** module statics in `live/bridge.rs`. No new field on `LiveState`, no line in `lib.rs`.
- **QA:** a debug-only `qa_guard_units` command reads the export and dossier counters for the acceptance checks.
- **Dragging.**
  - macOS and Linux: HTML5 drag and drop with the MIME type `application/x-socinus-live-item`.
  - Windows: pointer events, as `tabDrag.ts` does. There the file-drop handler replaces WebView2's drop target, so no HTML5 drop reaches the page.
  - The workspace "On air" dock takes both kinds of drag.
  - A drop onto the Live Studio window is offered on macOS and Linux only, after S9 has checked it (`dragroute.rs` covers workspace windows today).

**Run entries (S3).** New `RunItem` kinds follow SHOWS.md "Adding a run-sheet kind":
- an interface in `model.ts`;
- a cleaner in `RUN_KINDS` and the same arm in `show.rs`;
- parity cases;
- a branch in `BibleLayers.goRun` that hands the kind to `src/live/content/`;
- a branch in `runLabel`.

E's envelope `{ id, kind }` gains two optional fields, cleaned for every kind:
- `group`: `{ docId, cueId, title, plannedS }`, the document and cue an entry was built from;
- `notes`: own text for the speaker, at most 4,000 characters.

```ts
// E: { kind: 'verse'; ranges: [number, number][]; edition: string } | { kind: 'quiz'; question; options; answer }
| { kind: 'point'; number: string; title: string; sub: string }                    // own text
| { kind: 'outline'; title: string; points: string[]; active: number | null }      // own text
| { kind: 'text'; title: string; text: string }                                    // own text, ≤ MAX_TEXT
| { kind: 'quote'; workId: number; blockId: number; start: number | null; end: number | null; author: string; work: string }
| { kind: 'word'; lemma: string; hebrew: boolean; translit: string; strong: string; gloss: string; meaning: string; licence: string }
| { kind: 'compare'; ranges: [number, number][]; editions: string[] }              // 2–3 free editions
| { kind: 'person'; name: string; dates: string; role: string; portrait: string | null }
| { kind: 'timeline'; title: string; events: { year: number; label: string }[]; focus: number }
| { kind: 'picture'; mediaId: string; caption: string; credit: string }
| { kind: 'dossier'; dossierId: string; title: string; question: string; reference: string }
| { kind: 'plan'; plan: string; day: number; readings: [number, number][] }
| { kind: 'slide'; deckId: string; index: number }
```

- **Saved with the show**, like E's entries. They hold references, the user's own text and free fields, never protected text.
  - `author` and `work` of a quote are labels for the list. The card's attribution comes from the guard's answer (`QuoteText.author`, `workTitle`).
  - Sending a document again replaces its entries (same `group.docId`) in place instead of adding them twice.
  - `SHOW_SCHEMA` rises if a release that reads `runSheet` has shipped before S3 lands (SHOWS.md rule).
- **Verse entries** come only in free editions (E's `isFreeEdition`). A sermon in a module edition falls back to the Live Studio's current edition, and says so.
- **`notes` are private.** The run sheet, the Presenter dock and the prompter show them. No painter or worker message receives them: painters take the payload only.

**Take (S3).** A take puts the entry into a **slot** of the scene on air: the program scene, in studio mode too (a take of the run sheet goes on air at once; the preview stays the user's to edit). A switch to a scene without the slot takes the card off; the next take adds the slot there.
- Slots by kind:
  - `verse` and `quiz` go to E's layers;
  - `slide` goes to a slide source;
  - every other kind goes to a `card` source, a new kind: `placement: 'lowerThird' | 'side' | 'full'`, `style: VerseStyle`, and no saved content.
- A scene without the needed slot gets one, with a default layout per format:
  - 16:9: a lower third inside title-safe (E's `lowerThirdBox`); side = the right 40 %; full = the whole canvas.
  - 9:16: inside the platform-safe region (`src/live/content/safe.ts`), i.e. without the `PLATFORM_ZONES` of the platforms the destinations of that format use (J), TikTok's when none.
- Layout edits to a slot stay in the show.
- Free entries next in line are painted ahead, so a take shows within one frame. Protected entries are never fetched ahead.
- `clear` hides the content slots with the source's fade. Lower thirds can hide themselves after a set time (per show, off by default).
- Every take is one mark in the session log: its label, a range for verses, "author, work" for quotes.

**Cards and look.**
- Card painters build on E's card code:
  - full cards and side cards: `verseCard.ts` (share geometry of the nearest format scaled to the box, type steps, margin strip with the wordmark, `share/canvasText`);
  - lower thirds: `overlay.ts` (`drawLowerThird`, `lowerThirdBox`).

  If E keeps a helper private, S3 exports it (an additive edit). `src/share/*` does not change.
- Look: `show.look?: { style: VerseStyle }`.
  - It is the default style of new verse, quiz and card sources.
  - "Apply to all layers" sets the style of every such source (E's sources always carry their own `style`).
  - A slide source shows the deck's own design, or the Socinus theme in the look's colourway (the slide colourways have the same four names).

**Per-format pictures (SW).**
- Painted sources send one bitmap per source today (D and E). A format whose box has another aspect shows that bitmap fitted. E lists this as open: "Per-format bitmaps need a worker-protocol change".
- SW adds an optional `format` to `sourceBitmap`. The worker keeps one bitmap per source and format, and falls back to the bitmap without a format.
- `pictures.ts` and E's runner then paint card, slide, verse and text sources once per active format.

**Linked run (S4).**
- Groups come from the sermon's run sheet (`buildRunSheet`), one per cue of every kind:
  - **point:** the point entry, then verse entries from the chips of its items and from references typed in their text, in speaking order, each passage once per group;
  - **reading:** its verse entries;
  - **illustration:** a text entry;
  - **song, prayer, announcement:** a `point` entry with the cue kind as number and the title.

  Cue notes go to `notes`. Notes and books map as in §13.2 item 12.
- **Workspace → Live:** a cue change of `useRun` (prompter key, presented slide) sends `live:run-cue` with `docId` and `cueId`. With "Follow the sermon" on, the Live run sheet makes the first entry of that group *next*. It takes only when "Auto take" is on (O11).
- **Live → Workspace:** taking an entry with a group publishes it, and `useRun.goToCue(i, 'live')` moves the prompter. The presented deck moves too, as with a key.
- A move caused by the other side is not sent back (it is tagged with its source), so the two sides never oscillate.

**Presenter (S8).**
- **Presenter dock** in the Live Studio:
  - on air and next;
  - the current entry's notes;
  - the run clock: elapsed against `group.plannedS`, with the overrun in carmine;
  - big Next, Back and Clear buttons.
- **Teleprompter window:** gains a line with on air, next, and a red dot while live.
- **Clickers:** they send PageDown, PageUp, B and '.' (`keyAction`, `slides/sync.ts`). While the Live Studio has focus, L's hotkey map binds these bare keys to next, previous and blank. Global hotkeys always need a modifier, so typing in another app never blanks the stream.
- **Not on air:** nothing of the presenter is a source. The screen source cannot hide Studio windows from the system picker (O6), so the docs say not to capture the Live Studio window.

### 13.4 Content protection on air (in addition to §3)

1. **No protected text in transit.** Protected text never travels in a message, a slide frame, a drag payload, a run entry, a show file, a session-log mark, the presenter view or `live:state`.
   - Quote entries hold `{workId, blockId, start, end}` and two labels.
   - The checks drop any other field. Tests cover a `text` field on a quote entry and a filled quote slide in a frame.
   - Note anchors are character offsets with `workSlug`/`lang`. They map to `workId` as `workQuoteSlides` does (`slides/gather.ts`); the offsets stay as they are.
   - A paragraph's menu gives the whole block (`start`/`end` null). `live_quote` clamps it to 1,200 characters.
2. **Only `live_quote` brings protected text in**, as `ExportKind::Stream`.
   - The **first take** of a quote in a window session is one export action under rule v2: at most 1,200 characters, counted in the hourly and daily units.
   - The grant stays in the window's memory, keyed by its reference. Taking it again in the same session, paging through a long quote (parts of at most `MAX_SLIDE_CHARS` at sentence boundaries) and recording it (§3 no. 5) cost nothing more. Closing the window drops it.
   - Adding a quote to the run sheet costs nothing (§3 no. 2 as amended).
   - A refused take shows the guard's reason and puts nothing on air.
3. **No bulk.**
   - A message carries at most 40 quote references (`MAX_FRAMES`).
   - Decks resolve their quote slides one at a time, as each is taken.
   - Nothing protected is fetched ahead.
4. **Attribution is drawn, not optional.**
   - Quote cards print author and work from the guard's answer, plus an ellipsis when it reports `truncated`. The painter places this line first; when space is short it shrinks the quote, never the line.
   - Verse entries show reference and edition.
   - Word cards show the lexicon licence.
   - Map pictures show the data credit.
5. **Canvas only.** Text on air is painted on canvas. The Live Studio's DOM (run sheet, presenter) shows quote labels, never quote text.
6. **Not on air in 1.0.0:** dossier full texts, footnotes, glossaries, interpretation-timeline excerpts, cited answers and echoes. Dossier cards use the free index fields plus, per owner decision O9, one excerpt of at most 600 characters of the Socinian answer, charged on the guard when taken (`live_dossier`, §13.12). Passages of personal books go on air per O10 (at most 1,200 characters per entry, the user's responsibility).
7. **Bridge commands check the window:** `live_send`, `live_state` and `live_media_put` accept workspace windows only; `live_take_pending` and `live_publish` accept the Live Studio only. They bound sizes, counts and rates.
8. **The two deck reads add no path to work text:** the files they read are the user's own decks, which `sanitize_deck` keeps free of quote text. S1 gets a security review.

### 13.5 Packages

Effort in agent-days (d), as in `docs/PLAN-1.0.0-FEATURES.md`. "Hotspots" are shared files; §13.6 says who touches them and when.

| Pkg | Scope | Files (owner); hotspots | Depends on | Effort | Wave |
|---|---|---|---|---|---|
| **S1** bridge | Commands: `live_send`, `live_take_pending`, `live_publish`, `live_state`, `live_media_put`, debug-only `qa_guard_units`. Sequence numbers and acknowledgements, bounds, window checks, trailing coalescing. `slides_list` and `slides_load` open to the `live` window. Typed calls and event names. Rust tests for bounds, acknowledgements and the allow-list. | `src-tauri/src/live/bridge.rs` (new), `src-tauri/src/commands/live_bridge.rs` (new), `src/ipc/liveBridge.ts` (new). Hotspots: `commands/mod.rs` (`pub mod`, handler lines, `WINDOW_COMMANDS`), `commands/slides.rs` (`require_main` → main or live, in the two deck reads), `src-tauri/src/live/mod.rs` (`pub mod bridge`, append), `src-tauri/src/live/media.rs` (one `pub(crate)` import-from-bytes entry using the existing checks), `src/ipc/api.ts` (one re-export) | — | 2 d | 2, **can start now** |
| **S2** portrait slide layouts | Layout format `SlideFormat \| '9:16'` (1080×1920) in `layoutSlide` and `drawSlide` (`DrawOptions.format`, `FORMAT_SIZE`), paddings per theme. Deck formats, Rust deck checks and PDF stay as they are. Vitest over a fixture deck (every kind × 8 themes). A QA flow writes the PNG sheet. | `src/panels/slides/{layout,themes,render}.ts` (+ tests) | — | 1.5 d | 2, **can start now** |
| **S3** content in the run sheet | **Run entries:** all new kinds of §13.3 at once (interfaces, cleaners, `group`/`notes` in the envelope, Rust arms, parity cases); the `card` source kind and `show.look`. **In the Live Studio:** receiver (`live:item`, `live_take_pending`, acknowledgement); take, clear, next/prev; slots with default layouts per format and `safe.ts`; card painters for `point` and `text` on E's card code (other kinds get their painters in S4–S7 through the registry); the quote cache (`live_quote`, in memory); session-log marks; a `providePainter` registry in `pictures.ts`. **In the workspace:** `sendToLive` API; "Add to run sheet" next to "Show on stream" for verses and search hits; palette actions (next, previous, take, clear). | `src/live/content/**`. Hotspots: `src/live/scene/model.ts` + `check-show.cases.json` + `src-tauri/src/live/show.rs` (new kinds, `card`, `look`), E's `sources/bible.ts` (`goRun` branch), `ui/VersePanel.tsx` (`runLabel` branch), `sources/verseCard.ts`/`overlay.ts` (exports only), `src/live/sources/pictures.ts` (registry), one import each in `src/live/action.ts` and `src/live/ctxItems.ts` | **E**, S1, G (model.ts), J (platform routing) | 5 d | **first package after E has landed** (end of wave 2) |
| **S4** sermon, notes and books on air | Pure builders: `from/sermon.ts` (groups per cue, §13.3), `from/note.ts` (headings → points, `passageLink`/`verseEmbed` → verses, work anchors → quotes via `listWorks`, `dossierEmbed` → dossier entries), `from/book.ts` (book-builder headings, own text, passages, quotes). Linked run both ways (`follow.ts`). Outline card with auto-paging (at most 7 points per page) and the recap card. Buttons: "Live Studio" in the sermon run sheet; "Send to Live Studio" for note documents (`note` target) and book-builder projects. | `src/live/content/from/**`, `src/live/content/follow.ts`, `src/live/content/cards/{outline,recap}.ts`. Hotspots: `src/panels/sermon/RunSheetPane.tsx` (one button), `src/panels/bookbuilder/ctxItems.ts` (one entry), `src/panels/prompter/run.ts` (`CueSource` `'live'`; `initRun` sends `docId`/`cueId`), `src/ipc/live.ts` (`LiveRunCue` optional fields) | S3 | 3.5 d | 3 |
| **S5** slide source | Painter for the `slide` kind via `drawSlide` (deck design, or the Socinus theme in the look's colourway; 9:16 portrait layout or letterbox, per source). Follow mode from `slide` frames (the workspace subscribes to `useSlides` while presenting; quote text stripped, with a test). Own cursor for saved decks (`slides_load`). Quote slides through the S3 cache. Add-source entry and properties (deck picker via `slides_list`, follow, format handling). "Send deck to run sheet": one `slide` entry per slide; a deck with unsaved changes is saved first (asked). | `src/live/sources/slide.ts`, `src/live/ui/SlideProperties.tsx`, `src/live/content/from/slides.ts` | S3, S2 | 2.5 d | 3 |
| **S6** teaching cards | **Done 2026-12-22** (§13.15): quote card through the guard with the attribution laid out first and pages at sentence ends, word card with the never-cut licence line, compare card side by side/stacked with CW1a word marks against the first edition; paragraph menu of works, "On air" button in word study and compare; checked in the QA build (live-cards flow). Plan: Quote card (attribution reserved first; long quotes page). Word card (lemma script and direction, licence line). Compare card (side by side or stacked; CW1a differences when present). All on E's card code. "Show on stream" and "Add to run sheet" in the paragraph menu of works (`contribute` on `workBlock`), the word study and the compare panel. | `src/live/content/cards/{quote,word,compare}.ts`, `src/panels/work/live.ts`, `src/panels/wordstudy/live.ts`, `src/panels/compare/live.ts` (new). Hotspots: one mount line each in word study (after CW2) and compare (after CW1a); the work entry registers through `contribute` (no `WorkPanel.tsx` edit) | S3 | 2.5 d | 3 |
| **SW** per-format pictures | `sourceBitmap.format`; bitmaps per source and format in the worker, with fallback; per-format painting in `pictures.ts` and E's runner for card, slide, verse and text sources | `src/live/engine/{protocol,worker}.ts`, `src/live/engine.ts`, `src/live/sources/pictures.ts`, E's `sources/verse.ts` (runner) | I, S3 | 1 d | 3, right after I |
| **S7** reference cards | **Done 2026-12-22** (§13.17): person card with portrait or monogram and the portrait credit, timeline segment (at most 7 around the focus, across in 16:9, down in 9:16), picture card for atlas snapshots (inline styles and fonts → PNG → `live_media_put`, stored once) with the places credit, plan card and "Add today's readings"; "On air" in history, timeline, atlas, dossier and plans; checked in the QA build (live-cards flow). Plan: Person (portrait or monogram, dates, role). Timeline segment (3–7 events, vertical in 9:16). Picture card for map snapshots: atlas SVG with its CSS variables and fonts inlined → canvas → PNG → `live_media_put`, with the data credit. Dossier card (index fields). Reading plan "today" ("Add today's readings" queues the verses too). Entries in each panel. | `src/live/content/cards/{person,timeline,picture,dossier,plan}.ts`, `src/panels/{persons,timeline,atlas,dossier,plans}/live.ts` (new). Hotspots: one mount line per panel (dossier after PH3, plans after PH2, persons after PH1) | S6 | 3 d | 4 |
| **S8** presenter and clicker | Presenter dock (§13.3); clicker keys through L's hotkey map (bare keys only while focused, global ones only with modifiers); the prompter frame gets a live line and follows takes | `src/live/ui/PresenterPanel.tsx` (+ css), `src/live/content/presenter.ts`. Hotspots: `src/panels/prompter/{sync.ts,PrompterView.tsx,run.ts}` (after S4), L's registration API in `src/live/hotkeys.ts`, one mount line (`LiveStudio.tsx`, or P's dock list once P has landed) | S4, L | 2.5 d | 4 |
| **S9** "On air" dock, dragging | Workspace panel mirroring `live:state` (Next, Previous, Take, Clear), reachable from the palette like every panel. Drop zone: HTML5 on macOS and Linux, pointer drags on Windows. Plain text that parses as a passage → verses; other text → text card. Drag handles on word, person and compare cards. Drop onto the Live Studio window on macOS and Linux after a check (left out where it fails). **Done 2026-12-22**: panel `onair` (program, preview = the next entry, position, the run with document headings, phase with a live dot; Back/Take/Next/Clear; "Open Live Studio" when closed; a field for typed passages or own text); three drop targets (Show now, Play next, Add to the end) on the dock and over the Live Studio window (macOS, Linux; checked in the macOS app); drag sources: reader selections, typed passages, own text, slides of a saved deck by a grip (`LiveDragHandle`), and by grips beside S6's "On air" buttons the studied word (word card) and the comparison (compare card); pointer drags on Windows (dock only); dropped text without a payload counts only as passages (own text becomes a card at the source). The person card's grip waits for S7 (not landed when S9 landed); `LiveDragHandle` takes its entry. Outside the listed files: `Receiver.local` and one mount line in `ContentPanel.tsx` (Live Studio drops), `data-live-edition` on the reader, the grips in `SlideList.tsx`, `wordstudy/live.tsx` and `compare/live.tsx`. Notes: §13.16. | `src/panels/onair/**` (new), `src/live/content/drag.ts`, `src/live/content/drop.ts`. Hotspot: `src/panels/registry.tsx` (one entry, after AB3) | S3 | 2 d | 4 |
| | **Total** | | | **25.5 d** | |

Critical path: S1 → (E) → S3 → S4 → S8. S2 fills the time until E lands.

**Acceptance.** Each list is checked in the real app: a QA build (`SOZZINI_QA_BUILD=1`), the QA hook with `@live` for checks inside the Live Studio, `qa_guard_units` for guard counters, a local RTMP server or a local recording (K) for frame checks, on macOS (Apple silicon) and Windows 11. Each package also passes `npx tsc -p tsconfig.json --noEmit`, `npx vitest run` and `cargo test --lib`, and adds its manual items to `docs/livestream/TESTING.md`.

**S1**
1. Live Studio closed: "Add to run sheet" opens it, and the entries arrive exactly once. This also holds when a second message is sent while the window is still loading.
2. Live Studio open: entries arrive within 200 ms.
3. A taken entry shows up in a workspace window's `live:state` within 200 ms. After the Live Studio closes, `live_state` returns `null`.
4. Bounds:
   - a 2 MB message is refused with a reason;
   - 100 publishes per second reach the workspace as at most 10 events per second, and the last one always arrives;
   - a 17th unacknowledged message drops the oldest.
5. Allow-list:
   - the `live` window can call `live_take_pending`, `live_publish`, `slides_list` and `slides_load`, and nothing else new;
   - `live_send`, `live_state` and `live_media_put` refuse it;
   - `command_allowed` tests and the registered-commands test pass;
   - `qa_guard_units` exists only in QA builds.
6. `live_media_put`:
   - refuses SVG, HEIC, a renamed text file and 17 MB;
   - a PNG shows up in the media library with its thumbnail;
   - the same PNG again is stored once.
7. The security review finds no new path to work text.

**S2**
1. The fixture deck (all 9 slide kinds) lays out in 9:16 for all 8 themes:
   - every draw operation stays inside the canvas;
   - no text falls below the theme's smallest step.
2. 16:9 and 4:3 decks give the same draw operations as before (snapshot test), and their PDF and PNG exports pass their tests.
3. The QA flow's PNG sheet is checked by eye.

**S3** (first after E)
1. "Show on stream" on a verse puts it on air within 300 ms (within 1 s when it has to open the Live Studio).
2. "Add to run sheet" on a verse and on a search hit, and a point sent through `sendToLive`, appear in this order. "Play next" inserts after the current entry.
3. Next, previous, take and clear from the palette of a workspace window act on the Live run sheet.
4. Taking a point in a scene without a card slot adds one:
   - 16:9: lower third inside title-safe;
   - 9:16: the card clears the TikTok zone.

   Moving the slot is saved with the show.
5. The saved show holds the new entries with their references and own text, and no quote text (checked in the file). It reloads identically.
6. Sending the same document twice leaves one set of its entries.
7. Every take is one mark in the session log. After Stop, the chapter lines name the points.
8. "Apply to all layers" changes the style of every verse, quiz and card source; the cards repaint within 100 ms.
9. Safe zones, for every card kind with short and long content and each platform zone: no text box intersects the covered insets of the 9:16 format (vitest over the layout boxes).
10. Cases and checks:
    - `showParity` and `cargo test --lib live::show` pass with every new kind, `card` and `look`;
    - the entry checks drop unknown fields, a `text` field on a quote entry, over-long strings and more than 40 quote references (vitest).

**S4**
1. A sermon with 5 main points, passage chips, two references typed in the text ("Röm 5,8", "Joh 3,16") and a reading, song and announcement cue goes to the Live Studio:
   - one group per cue;
   - every point's passages under it in speaking order, the typed references included, each passage once per group;
   - the reading as verses;
   - the song and the announcement as title lower thirds.
2. Shown point by point with one key, a point lower third precedes its verses.
3. The outline card highlights the current point and hints the next. It pages from the 8th point on.
4. The recap card lists the points and the passages actually read.
5. Linked run:
   - a prompter key makes the matching group next in Live;
   - taking an entry in Live moves the prompter and the presented deck;
   - 20 alternating moves from both sides end in the same place, with no oscillation (QA flow);
   - with "Auto take" off, a prompter move never puts anything on air by itself.
6. A note document with 3 headings, 2 verse embeds, a passage link, a work-quote anchor and a dossier embed gives 3 points, 3 verse entries, 1 quote entry (reference only, checked in the message) and 1 dossier entry.
7. A book-builder project with 2 headings, a passage and a quote block maps the same way.
8. After an app restart the entries are still in the run sheet (saved with the show), still linked: the prompter follows again.

**S5**
1. Follow mode:
   - presenting a deck in the workspace moves the slide source within 200 ms, also for an unsaved deck and for the slides panel's live mode;
   - frames carry no quote text (test).
2. A rendered program frame matches the presentation window's picture of the same slide: at most 1 % of pixels differ by more than 8/255 (the pixel comparison planned in W5).
3. Own cursor: a saved deck of 12 slides with 2 quote slides runs page by page.
4. Quote slides:
   - each one's first take raises the guard's export units once (`qa_guard_units`), a second take in the same session does not;
   - the citation is on the slide.
5. 9:16:
   - the portrait layout (S2) keeps text out of the TikTok zone;
   - letterbox mode shows the 16:9 slide whole.
6. "Send deck to run sheet" makes 12 entries; with unsaved changes it asks to save first.

**S6**
1. A quote card from a work paragraph's menu:
   - author and work (from the guard's answer) are on screen in 16:9 and 9:16;
   - the properties offer no way to hide them;
   - the first take raises the export units once;
   - paging through a long quote and taking it again raise nothing more;
   - at the export limit the take is refused with the guard's reason and the program is unchanged;
   - a DOM scan of the Live Studio (`@live`) never finds the quote text.
2. Word cards for G26 and H430: lemma in the right script and direction, transliteration, Strong number, gloss, meaning cut at a sentence boundary, licence line.
3. Compare card John 1:1 in LUT1912, RNT1630 and KJV: side by side in 16:9, stacked in 9:16, with differences marked once CW1a has landed.
4. Share-card output is unchanged: `src/share/*` is not edited.

**SW**
1. With 16:9 and 9:16 on air, a card is a lower third in 16:9 and a centred card in 9:16, both sharp at output size (frame check).
2. Text and verse sources keep working.
3. Worker tests cover the per-format lookup and the fallback.

**S7**
1. Person card for Sozzini: portrait, dates, role. A person without a portrait gets a monogram.
2. Timeline: 5 events around the focus, horizontal in 16:9 and vertical in 9:16.
3. Map:
   - "Show on stream" in the atlas puts the current view on air as a picture with the places credit (OpenBible.info, CC BY 4.0);
   - its colours and labels match the panel;
   - the library holds the snapshot once.
4. Dossier card: title, question and passage only. The dossier counter is unchanged by sending it (`qa_guard_units`).
5. Plan "today": plan, day and readings. "Add today's readings" queues the verses.

**S8**
1. The Presenter dock shows on air, next, the current entry's notes and the run clock (elapsed against planned); the overrun turns carmine.
2. A presentation clicker (PageDown, PageUp, B) moves forward, moves back and blanks while the Live Studio has focus. Global hotkeys accept only combinations with a modifier.
3. The prompter window on a second screen shows on air and next, and follows takes.
4. Privacy:
   - entry notes never reach the worker or a painter (unit test on the take path: no `ToWorker` message and no painter input carries `notes`);
   - a 5-minute local recording (K) with notes open shows none of them.

**S9**
1. The "On air" dock mirrors the run sheet within 200 ms; Next, Previous, Take and Clear work.
2. Dropping onto the dock, on macOS and on Windows 11:
   - a passage typed as text queues verses;
   - a word card handle queues a word card.
3. Dragging onto the Live Studio window works on macOS, or the docs say it is not available. Windows does not offer it.

### 13.6 Waves and conflict rules (additions to §12.3)

| Wave | Live packages | S packages |
|---|---|---|
| 2 (running) | M, J, G, E, then F, H | S1 and S2 start now. **S3 starts when E has landed** (S1 landed). |
| 3 | I, K, L, N | S4, S5 and S6 in parallel after S3; SW right after I |
| 4 | O, P | S7, S8 (after S4 and L), S9 |

The feature waves of `docs/PLAN-1.0.0-FEATURES.md` §7.2 run alongside:
- S1–S3 next to F1;
- S4–S6 and SW next to F2;
- S7–S9 next to F3.

**File rules:**
- **`commands/mod.rs`:** S1 is the only S package that touches it. S1 appends in wave 2, one lander at a time with AB1 (the second rebases). It never lands while K holds the file in wave 3. This is an exception to "nobody in wave 2" (§12.3).
- **Append-only, second lander rebases:**
  - `src-tauri/src/live/mod.rs`: M in wave 2, K in wave 3.
  - `src-tauri/src/live/media.rs`.
  - `src/ipc/api.ts`: after AB1.
- **`commands/slides.rs`:** S1 only (two guard calls).
- **E's files** (`sources/{bible,verse,verseCard}.ts`, `sources/add.ts`, `overlay.ts`, `verses.ts`, `ui/VersePanel.tsx`): no S package touches them until E has landed. After that:
  - S3 adds the `goRun` and `runLabel` branches and exports;
  - SW adds per-format painting to E's runner;
  - all of it is additive.
- **`src/live/scene/model.ts`, `check-show.cases.json`, `src-tauri/src/live/show.rs`:** S3 only, after G and E (both change them in wave 2). S3 adds all S kinds at once, so later S packages do not touch these files.
- **`src/live/sources/pictures.ts`:** S3 (registry), then SW (per format). Later packages only register.
- **Worker files** (`engine/worker.ts`, `engine/protocol.ts`, `engine.ts`): SW lands right after I in wave 3, and O starts after SW. This amends "only I in wave 3". No other S package touches the worker.
- **`src/panels/slides/{layout,themes,render}.ts`:** S2 only.
- **Sermon and prompter files:** S4 first, then S8. Each adds one button or a few lines; the logic lives in `src/live/content/`.
- **Mount lines in panels:** one line each; the logic sits in the panel's new `live.ts`.
  - word study: after CW2;
  - compare: after CW1a;
  - dossier: after PH3;
  - plans: after PH2;
  - persons: after PH1;
  - atlas and timeline: free;
  - book builder: `ctxItems.ts`, one entry;
  - work panel: through `contribute` only.
- **`src/panels/registry.tsx`:** S9, one entry, after AB3. S9 needs no menu entry: the palette lists every panel.
- **`src/live/hotkeys.ts`:** belongs to L. S8 registers its actions through L's API.
- **`LiveStudio.tsx`:** shell rule of §12.3. Once P has landed, panels mount through P's dock list.
- **N's templates:** they may use `card` and `slide` slots once S3 and S5 have landed. S packages do not edit `src/live/templates/`.

### 13.7 Open questions for the owner

Each has the recommendation the plan assumes until the owner decides.

| # | Question | Recommendation |
|---|---|---|
| O9 | **Dossiers on air.** Show only the free index fields (title, question, passage), or also a short excerpt of the answer? The excerpt needs a new guarded stream path for dossier texts. | Index only in 1.0.0. |
| O10 | **Personal books.** These are imported third-party files (PDF, EPUB, DOCX). Should a page or passage of them be offered on air, at the user's own responsibility for the rights? Books made in Studio's book builder are offered either way. | Not in 1.0.0. |
| O11 | **Following the sermon.** Should a prompter or slide move in the workspace put the matching entry on air by itself, or only make it next for the operator to take? | Only next. "Auto take" is an opt-in per linked sermon. |

### 13.8 Owner decisions (2026-12-19)

These override the recommendations of §13.7 and the package rows above where they differ.

- **O9: dossiers on air with a short excerpt.** Besides the index fields, the dossier card may show a short excerpt of the answer.
  - S7 adds a guarded stream command for dossier texts next to `live_quote` (`ExportKind::Stream`, the same per-action limits as work quotes, counted against the dossier allowance and export rule v2 when first shown).
  - The card always shows the attribution. Queueing costs nothing.
  - The command registers in `commands/mod.rs` only after K has landed (wave 4).
  - S7 effort +1 d.
- **O10: personal books in 1.0.0.** A page or passage of an imported third-party file (PDF, EPUB, DOCX …) can be put on air as a text/quote card.
  - The card shows title and author from the file's metadata, or the file name.
  - A one-time hint says the user is responsible for the rights.
  - At most one passage of up to 1,200 characters per action; no bulk.
  - These files are not protected works, so the guard does not count them.
  - Entry point: "Show on stream" and "Add to run sheet" in the personal-book reader's selection menu. This is part of S6 (quote card); S6 effort +1 d.
- **O11: following the sermon as recommended.** A prompter or slide move only makes the matching entry *next*. "Auto take" is an opt-in per linked sermon.

### 13.9 S1 notes (bridge, landed 2026-12-19)

What S1 built, where it differs from §13.3, and what S3 needs to know. Code: `src-tauri/src/live/bridge.rs` (state, bounds, coalescing), `src-tauri/src/commands/live_bridge.rs` (commands, window checks), `src/ipc/liveBridge.ts` (typed calls, events, limits; re-exported by `api.ts`).

**Deviations (the smallest sound ones):**
- **`qa_guard_units` reads the guard.** The counters are private to `src-tauri/src/guard/`, which is not in S1's file list. Two small edits there: `guard::qa_units()` (compiled into debug builds only) and `Bucket::recorded` available in debug builds. Release builds have no reader; the command refuses there. It answers workspace windows only: `{ export, dossier, dossierExport }` (units held by the export, dossier-read and dossier-export counters).
- **`live_take_pending(after)`** takes the last sequence number the Live Studio applied (0 at start) and returns only later messages. Taking does not remove them; the acknowledgement in `live_publish` does. Besides 16 messages and 60 s, the waiting messages are bounded to 4 MB in all (the oldest dropped first).
- **Rust also drops protected text** from messages: an object of kind `quote`, or one flagged `protected: true`, loses its `text` field (the rule of `sanitize_deck`), and more than 40 objects of kind `quote` refuse the message. This is defence in depth, not the boundary: workspace windows could emit to the Live Studio directly. S3's checks stay as planned.
- **Messages are opaque except for `type`**: an object with a `type` of 1–32 ASCII letters, digits or hyphens. Rust does not know the type list.
- **Rates:** at most 30 sends per second, and 10 pictures per minute and 60 per hour (a looping caller cannot fill the library); more are refused with a reason.
- **The state is typed in Rust** (labels only, §13.3): `{ phase, ack, onAir, next, entries: [{ id, kind, label, group: { docId, cueId, title, plannedS } | null }] }`. `onAir` and `next` are entry ids. Unknown fields are dropped, so nothing else (no notes, no text) can reach a workspace window. Labels and group titles are cut to 120 characters, ids to 64, kind and phase to 32. A state still over 64 KB after cutting is refused. A package that needs more fields adds them to `State` in `live/bridge.rs` (append) and to `LiveBridgeState`.
- **Close:** `live.rs` builds the Live Studio window and is not S1's file, so the bridge watches the window from its first `live_take_pending` or `live_publish`. Starting to watch drops a state an earlier window left. When the window is destroyed, the kept state is dropped and every workspace window gets `live:state` with `null` (emitted off the main thread). `live_state()` and every `live:state` also check that the window exists; a publish from a window that is closing is ignored. Unacknowledged messages stay (60 s) for the next window.
- **`live_send` with `open`** calls `live_open` (without a cue) only when no Live Studio exists, before numbering, so a refused message opens nothing. It answers `{ seq, windowOpen }`.
- **`live_media_put`** takes a raw body; the optional request header `x-media-name` (URI-encoded) names the picture in the library list. It answers the library item (`added`, or `existing` for the same content). A refused picture is an error `[live] media: <reason>` with the reasons of the import (`unsupported`, `tooLarge`, `libraryFull`, `tooMany`, `unreadable`). Only PNG and JPEG, at most 16 MB and 8192 pixels per side (read from the header before anything is decoded; `media::import_bytes`, then the import path of picked files). The Live Studio learns of new items through `live_media_list`; there is no event.

**Receiver contract for S3** (also in `liveBridge.ts`):
1. Listen to `LIVE_ITEM` first and hold the events.
2. Call `takePending(applied)` (`applied` is 0 at start).
3. Apply everything in `seq` order and skip `seq <= applied`.
4. A `seq` above `applied + 1` means a gap (sent while the window was loading): take the pending messages again.
5. Acknowledge with `ack: applied` in the next `publish`.

`live:item` events leave Rust in sequence order (numbering and emitting share one lock).

**Events and listening:** the Live Studio listens to `live:item` with `listenHere`. Workspace windows listen to `live:state` with `listenHere`: Rust emits it to each workspace window by label, not to all windows. Publishing on every run-sheet change is fine: Rust coalesces to 10 events per second and always delivers the last state.

**State budget:** 200 entries with short labels and no group fit in about 15 KB. Group titles repeat per entry, so keep them short.

**For S9 and every reader of the state:** labels come from the Live Studio and are only cut, not cleaned of control or bidirectional characters. Show them as plain text (React text nodes), never as HTML.

**Security review (2026-12-19, independent reviewer):** no new path to work text, footnotes or glossaries. Deck ids cannot leave the decks folder, and `sanitize_deck` runs on every load. Fixed after the review: `live_take_pending` runs off the main thread and the waiting messages are capped at 4 MB; the close handler emits off the main thread; the close watcher survives a publish in flight while the window closes; puts are capped per hour; pictures over 8192 pixels per side are refused before a thumbnail is made. Left as it is: Rust drops only `text` on quote objects. It keeps no allow-list of their fields, because the Live Studio's cleaners check the shape.

**For E:** S1 changes none of E's files. The two deck reads are on the `live` allow-list. `live:cue`, `live:quiz` and `live:run-cue` stay as they are.

### 13.10 S3 notes (studio content in the run sheet)

What S3 built and where it differs from §13.3; the registration API for S4–S7 is in `SHOWS.md` ("Studio content on air").

- **Safe areas have one source**, `src/live/content/safe.ts`, derived from `PLATFORM_ZONES`; its union equals S2's `PORTRAIT_COVERED` (test). E's default 9:16 lower third (`lowerThirdBox` default argument) now keeps clear of the apps' captions and buttons; 16:9 is unchanged, saved layouts are not moved.
- **`show.look`** also holds `lowerThirdS` (lower thirds hide themselves after that many seconds, 0 = off; §13.3 "per show, off by default").
- **Painter registry**: `providePainter(kind, factory)` in `sources/pictures.ts`. Provided kinds get `format`, `layout` and `unit` besides D's surroundings. Since SW one painter runs per painted format (§13.11); before, they were painted for E's `paintFormat` only.
- **Two more extension points**: `provideTaker` (kinds that are not cards, S5's `slide`) and `provideMessageHandler` (bridge messages of other types, S5's `slide`).
- **Take after a clear** puts the entry of the run-sheet position on air again; **next/back** turn pages first (cards and verses), like a clicker.
- **Quote grants** stay in the window's memory per reference (at most 64), so a re-take does not charge the guard again; nothing of them is written.
- **No `SHOW_SCHEMA` raise**: v0.5.0 (main) does not read `runSheet`.

### 13.11 SW notes (per-format pictures)

What SW built (acceptance SW 1–3; code: `engine/protocol.ts`, `engine/worker.ts`, `sources/feed.ts`, `engine.ts`, `sources/pictures.ts`, `sources/verse.ts`):
- **Protocol:** `sourceBitmap` takes an optional `format`; `sourceForget { id, format }` drops one format's picture when the window stops painting that format; the `sourceTaken` receipt names the format.
- **Worker:** a bitmap source keeps one picture per format, each with its own cross-fade. An output draws the picture of its own format, else the picture without a format, else the first format's (fitted, as before SW). A format emptied with `null` shows nothing there (no fallback). Transitions and the preview region pick the picture by the format being drawn.
- **Flow control:** `MAX_IN_FLIGHT` counts per source and format, so a waiting picture of one format never replaces another format's.
- **Painted formats:** `paintedFormats(show, shownFormatId)` = the compositor's outputs (every active format and the one shown in the editor). Text, painted colours, the provided kinds (`card`, later `slide` …) and E's verse and quiz layers are painted once per painted format, each at the item's box in that format's output and sent with that format (`formatEnvs`, `layerEnvs(show, formats)`). Images and slideshows stay one bitmap without a format, decoded once (`paintEnvs`). E's `paintFormat` rule is gone: a broadcast no longer decides which format gets the sharp picture.
- **Cost:** with 16:9 and 9:16 on, every such source paints twice per change (tickers twice per step). A painter is made per source and format when the format joins and disposed when it leaves.

### 13.12 S4 notes (sermon, notes and books on air)

What S4 built (acceptance S4 1–8; API in `SHOWS.md` "Sermon, notes and books on air") and where it differs from §13.3:
- **No model change.** Outline and recap are `outline` entries told apart by `group.cueId` (`outline`, `recap`); the outline's current point is derived from the run when taken (`fresh` cards are never built ahead), so `active` stays as sent.
- **Dossier excerpt (O9):** a new command `live_dossier` (label `live` only) gives the index fields and at most 600 characters of the Socinian answer, charged on the dossier read throttle, the export units and the dossier export pot. The Live Studio keeps it in memory per dossier and language (at most 32), so a re-take does not charge again; nothing of it is written.
- **Recap card** lives in `cards/outline.ts` (one painter for both). **Book-builder** entry point is a button in the project head: the context menu has no target kind for projects.
- **Outline aside:** an outline taken in the middle of a document leaves the run-sheet position where it is (`CardDef.aside`), so "next" goes on with the sermon; the current point is the nearest point entry at or before the position.
- **Follow** switches are per computer (`sozzini.live.follow`, not in the full backup): "Follow the sermon" on, "Auto take" off by default, per sermon. `live:run-cue` now goes on every cue change by key, click, slide or the running prompter (not manual scrolling), with an empty label while the run clock is stopped (the session log skips those). The Live Studio applies one cue at a time and, of cues arriving meanwhile, only the latest. The prompter follows a take only when the cue on air changes, so taking the next verse of a cue leaves it where the preacher is. A sermon sent without a saved run sheet cannot be followed (its cue ids are made for that send); the notice says so.
- **Personal books (O10):** the selection menu in the reader of own books; at most 1,200 characters per entry; a one-time notice about rights.

### 13.13 S5 notes (slides on air)

What S5 built (acceptance S5 1–5; API in `SHOWS.md` "Slides on air") and where it differs from §13.3:
- **Model:** `SlideSource` gains `design: 'theme'` and `portrait: 'letterbox'`, written only when set (TS cleaner, Rust `show.rs`, a parity case).
- **Bridge:** Rust keeps only the newest waiting `slide` frame (a closed Live Studio gets the current picture, entries are never pushed out); the workspace sends a frame only when the picture changes and once with `count: 0` when the presentation ends, and again when a Live Studio appears.
- **Quote cache per window** (`quoteCacheOf`): the run sheet and the slide painter share it, so a quote slide is charged once however it comes on air.
- **Takers and "on air":** an entry put on air by a taker (`slide`) counts as on air until a clear or the next take, so "Next" goes on from it; a card, verse or quiz going on air takes the slide off (`ContentState.clears` counts all of these); a taker whose take was overtaken (a clear, a newer take, a quiz) changes nothing (`superseded`).
- **Quote slides on air only:** a slide source fetches quote text only while it is in the program, with the guard's author and work (§13.4 no. 4); a refusal is asked again when the slide comes back.
- **Live mode** frames carry no deck id; **protected Bible slides** (module editions) and protected compare columns show the deck file's state in the Live Studio (no fetch path for them).

### 13.14 S8 notes (presenter and clicker)

What S8 built (acceptance S8 1–4; API in `SHOWS.md` "Presenter and clicker") and where it differs from §13.3:
- **Blank** is a toggle (`presenter-blank`) instead of §13.3's Clear button (the content panel keeps Clear): the first press takes everything of the content off (like Clear: an aside card, a verse from the Verse panel and a take still waiting too, `ContentController.showing`); the second puts exactly that back (`blankOf` remembers it per window), and the dock's button turns into "Restore" (`aria-pressed`) meanwhile. When something else went on air and off in between, the entry at the run's position comes back. Putting back is a take: a card starts at its first page again and a recording logs its mark again; protected text comes from the window's caches (no new export). There is no black frame of its own.
- **The run clock** is per cue (`group.docId` + `cueId`) and lives in the Live Studio window's memory; it starts when an entry of another cue goes on air and keeps running over a clear. The prompter's own run clock (A5) is unchanged.
- **Prompter line:** labels from `live:state` only (`liveLineOf`), so nothing new crosses the bridge; the red dot follows `phase === 'live'` (not a recording).
- **Default keys** B and "." join PageDown/PageUp in `defaultMap`; a saved hotkey map keeps its own keys (the defaults apply to a new map or after "Defaults" in the hotkey list).

### 13.15 S6 notes (teaching cards)

What S6 built (acceptance S6 1–4; API in `SHOWS.md` "Teaching cards") and where it differs from §13.3:
- **Quote card** (`cards/quote.ts`, replaces S3's plain card): side slot for a whole block or a range over 220 characters, a lower third for shorter ranges. Pages of at most `MAX_SLIDE_CHARS` at sentence ends; author and work from the guard's answer, laid out before the quote (panel: under the quote after the rule; band: S3's never-cut kicker), "…" when the guard cut the text. Charging is S3's quote cache: the first take is one export action, paging and re-takes are free.
- **Word card** (`cards/word.ts`): the fields come resolved from the workspace (`from/word.ts` `wordEntry`, `get_strong` in the interface language); the meaning is cut at a sentence end to 260 characters on the card (600 in the entry). The licence line ("Strong's Dictionary; STEPBible.org, CC BY 4.0", with the machine-translation note for German and Polish explanations) is never cut: a new `CardText.footAttribution` makes a band's foot wrap instead of ending in "…".
- **Compare card** (`cards/compare.ts`): full slot; one page per verse; editions side by side when the column is clearly wider than high, else stacked (so a side slot stacks too). Differences are computed in the Live Studio with `src/core/diff/` word by word against the first edition for editions in its language; cross-language marks would need the reader's Strong links, which are not on the Live Studio's allow-list, so those editions stay unmarked and the legend only appears when something was compared. Editions not installed or not free are left out; fewer than two refuse the take.
- **Entry points:** the work reader's paragraph menu through `contribute` (`panels/work/live.ts`, imported by the panel's `ctxItems.ts`; no `WorkPanel.tsx` edit); one "On air" button in the heads of the word study and the compare panel (`OnAirButton`, `live.tsx` because they render it). The compare panel's editions are chosen in the button's menu (panel parameter `liveEditions`).
- **O10** (personal books) was built by S4 (`passageToLive`); S6 adds nothing there.

### 13.16 S9 notes ("On air" dock and dragging)

What S9 built (acceptance S9 1–3; user side in `STUDIO.md` "On air dock and dragging") and where it differs from §13.3:
- **Preview** is the Live Studio's next entry (`live:state.next`); the state has no preview field and none was added.
- **Payload** `application/x-socinus-live-item` (`{ v: 1, entries, hint }`), cleaned with `cleanRunItem` when written and when read, at most 50 entries, 40 quotes and 256 KB, without `group`: a dragged entry must never replace a document's entries in the receiver. `hint: 'saveDeck'` carries the reason an unsaved deck's slide cannot go.
- **Protection is decided at the source.** One `dragstart` listener per workspace window (`installLiveDragSources`, registered with the panel's texts) turns a drag into entries; own text (a text field, or an editor without embeds in the selection) becomes a text card there. A drop without a payload is read as passages only, never as a text card (the row's "other text → text card" holds for own text only): a drop cannot tell another app's text from text another Studio window shows (the prompter's verses, an excerpt).
- **WebKit drag data:** WebKit fills a drag's data only after `dragstart` and only when the page wrote none. The source reads the dragged text from the page (selection, field) and, when it adds a payload, writes the text and the selection's HTML itself; drags without entries stay untouched (dragging reader text into a note keeps working).
- **Typed passages** are text that consists of references only (`parseTypedReferences` plus separators, at most 300 characters); prose that names a passage stays text.
- **Live Studio drops** go through `Receiver.local` (serialised with the bridge's messages, held until the show is loaded, no sequence number, nothing to acknowledge), since the Live Studio cannot call `live_send`. Its drop targets ignore drags it started itself.
- **Bible verses embedded in notes** are not draggable on their own (the embed's node view carries no anchor in the DOM); a note goes on air whole through S4's menu.
- **Windows** gets pointer drags from grips into the dock (`livedrop` events on `[data-live-drop]`), no drops onto the Live Studio window and no selection drags; the dock's field covers typed passages there. Not checked on Windows or Linux yet (TESTING.md).
- **Word, compare and person cards**: S6 landed just before S9, so the word study and the comparison got a grip beside their "On air" button (the word's entry is resolved ahead from the lexicon, since a drag needs it at once). S7 (person card) had not landed: its view gets the grip by mounting `LiveDragHandle` with its entry. Quotes from the work reader stay on S6's paragraph menu (a quote entry carries only block references, but its menu is the reviewed path).

### 13.17 S7 notes (reference cards)

What S7 built (acceptance S7 1–5; API in `SHOWS.md` "Reference cards") and where it differs from §13.3:
- **Person card** (`cards/person.ts`): side slot; the portrait is loaded while the pages are built (`cards/images.ts`, kept for the synchronous painters) and drawn as a cover crop in a rubric ring, with its credit (Rijksmuseum Amsterdam, public domain) as a never-cut line; without a shipped portrait, or when it cannot be loaded, a monogram of the first and last name. The role is the app's own summary, cut at a sentence end to 200 characters.
- **Timeline** (`cards/timeline.ts`): full slot; the entry holds up to 12 events, the card shows at most 7 around the focus (3–7 as the entry has them), across when the column is wider than high and down otherwise. Two sources: a person's life from the history panel's menu, and the interpretation timeline of a verse (fathers by author and year, Socinian voices by author and work, focus on the first Socinian voice; labels only).
- **Map snapshot** (`panels/atlas/live.tsx`): the panel's SVG copied with computed presentation properties inline and the label font's faces embedded, drawn at 1920 px on the longer side (the word study's `svgToPng`) and stored with `live_media_put`: content-addressed, so the same view is kept once. Caption: the selected place, else the linked passage; credit: the atlas's attribution line (OpenBible.info CC BY 4.0, Natural Earth, Wikidata). The picture card shows it whole and refuses the take when the library no longer has it.
- **Dossier**: S4 built the card with the guarded excerpt (O9); S7 adds the entry on the dossier page (index fields only, queueing costs nothing).
- **Plan card** (`cards/plan.ts`): a lower third for up to three readings, else a side panel. "Add today's readings" queues the plan card and then one verse entry per reading in the default edition.
- **Dragging (S9)**: the history, timeline, dossier and plans panels have S9's grip (`LiveDragHandle`) next to their "On air" button, the entries built again for each drag. The atlas has none: its snapshot is rendered and uploaded first, and a drag needs its entries at once.

