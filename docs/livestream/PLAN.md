# Live streaming from Socinus Studio — plan for 0.4.2

**Status:** 2026-12-19: the Live Studio becomes OBS-like for **1.0.0** in waves of parallel packages, see §12 (supersedes the 0.4.2 release column of §2 and the order of §9). 2026-12-14: plan, feasibility spike and owner decisions (§11). W0–W3 implemented on branch `feat/livestream` (first end-to-end stream: camera + verse lower third → RTMP(S)); the hand tests of `docs/livestream/TESTING.md` (real YouTube stream with the owner's key, TCC prompts, `getDisplayMedia` in the app, minimised window) are still open.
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
2. **Protected works** (texts, footnotes, glossaries from `library.szdb`/`studio.szdb`) reach the Live Studio only through a new guard export kind `ExportKind::Stream` (`guard::check_export`). One "put on air" (or "add to the run sheet") is one export action; per action the v2 limits apply (≤ 40 sections, ≤ 30,000 characters, ≤ 25 % of a work) and the hourly/daily rate limit counts it. The grant's `citation` is drawn on the card and cannot be switched off (`citation_required`).
3. The Live Studio stores work quotes **only as references** (work, block, character range), like slide decks (`deck.ts` `WorkQuoteRef`) and re-requests the text through the guard when the show is loaded.
4. Text is painted on canvas, never put into the DOM of the Live Studio (as in the presentation window), so DOM scraping of the window yields nothing.
5. **Recording** uses the frames already granted for the stream; no second charge, no extra text path.
6. **Capturing Studio's own windows** with the screen source (for example a work panel) cannot be prevented technically, just as OS screenshots cannot (`docs/PLAN.md` §7 no. 3). The screen source does not offer Studio windows in its own list where the API allows filtering, and the docs say that work texts on air belong in work quote cards. Owner decision O6 (§11) covers whether to go further.
7. The Live Studio window gets its own command allow-list (`commands::command_allowed`, like `quick` and `present`): `live_*` commands, bounded Bible reads, the guarded quote command; nothing else.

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

### 12.3 Conflict rules

- `engine/worker.ts`, `engine/gl.ts` (and `engine/fit.ts`, `engine.ts`): only **A** in wave 1, only **M** in wave 2, only **I** in wave 3, only **O** in wave 4. Sources of D, E, F, G go through the v2 messages and need no worker change; if one does, it waits for the next wave. A keeps the current `LiveEngine` methods (`setCamera`, `setMirror`, `setMicrophone`, `setLowerThird`) working on top of v2, so `DevicesPanel` and `VersePanel` need no change in wave 1.
- `LiveStudio.tsx` is shell-only after P0: a package adds at most the line that mounts its panel; logic goes into its panel, its own module, `store.ts` or `broadcast.ts`.
- `src-tauri/src/commands/mod.rs`: only **C** in wave 1, only **K** in wave 3; nobody in wave 2 (G's native bridge, if needed, registers through C's module or waits).
- `store.ts`: append-only (new fields and helpers; no renames or removals in waves 1–3).
- `broadcast.ts`: in wave 2 **J** owns the `destinations` and **M** the `outputs` of `liveApi.start`; whoever lands second rebases.
- `src/live/scene/*`: additive changes only (new fields with defaults in `checkShow`, new source kinds); a breaking change bumps `SHOW_SCHEMA` with a migration in `checkShow` (C reviews it, the Rust validation follows).
- UI texts with `addTexts` in the package's own module and CSS in its own file next to its panel, not appended to `texts.ts`/`live.css`.
- Destination routes are canvas format ids (`LiveDestination.output`); until M, Rust streams only `landscape` and `portrait`.
