# Live Studio: screen and window capture (1.0.0, package G)

How the screen source works on each platform, why it needs no native bridge for the picture, what the Mac App Store build needs, and what is left for later. Plan: `PLAN.md` §6.1 (c), W8, §12.

| Part | Where |
|---|---|
| Captures (pick, re-pick, ended tracks, caps, engine hand-over) | `src/live/sources/screen.ts` |
| Panel "Screen capture" in the side bar (replaces the W0 probe) | `src/live/ui/ScreenProbePanel.tsx` |
| Source options in the show (`surface`, `fps`, `maxHeight`, `cursor`) | `src/live/scene/model.ts` (`ScreenSource`, `checkShow`), Rust mirror `src-tauri/src/live/show.rs` |
| Hand-over to the compositor | `LiveEngine.sourceTrack` / `sourcePump` / `sourceReset` (`src/live/engine.ts`) |
| "Add source" menu of the layer list and the properties of a selected screen layer (package D's `provideSourceKind` / `provideSourceProperties`) | registered by `ScreenProbePanel.tsx` |
| Other panels | `screenCapturesOf(store)?.pickNew(name)` / `.pick(id)` / `.pickSource(source)`, called inside the click; the captures belong to the screen panel and stop when it unmounts |

## What works where (2026-12-19)

| | macOS 14+ (WKWebView, wry 0.58) | Windows 10/11 (WebView2) | Linux (WebKitGTK) |
|---|---|---|---|
| Path | `getDisplayMedia` → WebKit shows ScreenCaptureKit's system picker (`SCContentSharingPicker`) | `getDisplayMedia` → WebView2's own picker | Live Studio greyed out (O3) |
| Whole screen / single window | both, chosen in the picker | both | — |
| "Offer first" (`displaySurface` hint) | ignored: WebKit always offers windows and screens | preselects the tab of the picker | — |
| Mouse pointer on/off | always shown (WebKit sets `showsCursor = YES`, no `cursor` constraint); the panel says so | the `cursor` constraint where Chromium knows it; the panel reads the result back | — |
| Frame rate and size caps | honoured (`frameRate`, `height` max), changed while running with `applyConstraints` | honoured | — |
| Pick another surface while live | yes: the old capture runs until the new track is in the worker | yes | — |
| System audio | no (later, native, O7) | yes: `getDisplayMedia` with `systemAudio: 'include'` ("Share system audio" in the picker); the track becomes a mixer channel of the screen source (package H) | — |

**Why the W0 spike "hung" and why no native bridge is needed for the picture.** In WebKit (`Source/WebKit/UIProcess/Cocoa/UIDelegate.mm`, `decidePolicyForUserMediaPermissionRequest`) a display-capture request never reaches wry's public `requestMediaCapturePermission` delegate, so `live::permission` is not asked. Without the private `_webView:requestDisplayCapturePermissionForOrigin:…` delegate method WebKit goes straight to `promptForGetDisplayMedia(UserChoose)` → `DisplayCaptureSessionManager` → `ScreenCaptureKitSharingSessionManager::promptWithSCContentSharingPicker`: the macOS system picker for windows and screens (macOS 14+). It waits for a choice and cancels itself after 60 s (`userPromptWatchdogInterval`). The spike harness had nobody to choose, hence "no answer within 40 s". Capture then runs in WebKit's GPU process with ScreenCaptureKit. Verdict for W8: **webview path on macOS and Windows**; `capture_macos.rs` is not needed for video.

**Permission (TCC).** Choosing a window or screen in the system picker is the user's consent for that capture; Apple names the picker as the alternative to the "Screen & System Audio Recording" permission. Whether macOS 15/26 still asks for that permission the first time WebKit's GPU process captures for Socinus Studio is part of the owner's hand test (`TESTING.md` step 2); if it does, the owner allows *Socinus Studio* in System Settings › Privacy & Security › Screen & System Audio Recording. A cancelled picker and a refused permission look the same to the page (`NotAllowedError`); the panel names both and the settings path.

**Mac App Store and signed builds.** No entitlement: screen recording has none (`com.apple.security.screen-capture` is not a real key and App Store ingestion refuses it; the managed `com.apple.developer.persistent-content-capture` is for remote-desktop products and not wanted here), ScreenCaptureKit works in the App Sandbox, and `src-tauri/Entitlements.plist` is unchanged. Apple's ScreenCaptureKit documentation asks for an `NSScreenCaptureUsageDescription`; this package adds it to `src-tauri/Info.plist` with the translations in `src-tauri/locales/{en,de,pl}.lproj/InfoPlist.strings` (macOS shows it if it asks for the permission).

**Windows.** wry does not hook WebView2's `ScreenCaptureStarting`, so WebView2's default (its picker) applies to every window. Only the Live Studio calls `getDisplayMedia`; a hardening follow-up could cancel it for other windows through `ICoreWebView2_27::add_ScreenCaptureStarting`.

**Studio's own windows (O6).** The web path cannot filter the picker, so Socinus Studio windows appear in it like any other window: accepted like screenshots (`PLAN.md` §3 item 6). The panel's empty state says so.

## Behaviour

- **Add**: "Add screen or window …" opens the picker inside the click (`getDisplayMedia` needs the user gesture and a visible window). Only when a surface was picked does the source join the show: on top of the edited scene, over the whole canvas (`fit`), selected, as one undo step. Cancelled → nothing added, the panel says so.
- **Add source → Screen** (layer list): adds the layer at once, like the other kinds of that menu, and opens the picker in the same click; cancelled → the layer stays with the test picture and "Pick …" in its properties. The properties of a selected screen layer are the same controls as its row in the panel.
- **Sessions**: the show saves the source and its options, never the surface (it cannot be reopened without the picker). After a restart the layer shows the test picture until "Pick …".
- **Re-pick** while live: the running capture stays on air until the new track reaches the worker, then stops; the stream never restarts. A cancelled re-pick keeps the running capture.
- **Ended** (captured window closed, "Stop sharing" in the menu bar, permission withdrawn): the track ends; the worker keeps its last frame (the source stays on air frozen) and the panel shows "Ended" with "Pick another …"/"Stop". Where frames go through the window (no track transfer), the pump stops and the layer shows the test picture.
- **Muted** (window minimised, other desktop, screen locked): the panel says the system sends no pictures; the last frame stays.
- **Stop** ends the capture; the layer shows the test picture. **Remove** takes the source and its layers out of every scene.
- **One picker at a time** (WebKit takes one display request per page): all pick buttons are disabled while it is open.
- **Nothing chosen within a minute**: WebKit rejects the request after 60 s (`NotAllowedError`), but on macOS 26 the system picker stays open; choosing in it then does nothing. A rejection that late gets its own text ("… press Cancel there, then pick again") instead of "Nothing shared".
- **New engine** (another frame size off air, a replaced worker): running captures are handed to it again.
- **Caps**: frame rate (1–60, default 30) and size ("at most" 720p/1080p/1440p/2160p or original, default 1080p) apply at once; pointer and "offer first" apply at the next pick.

## Real app (2026-12-19, macOS 26, debug build, three displays)

- "Add screen or window …" pressed through accessibility (a user gesture): WebKit opened the macOS system picker on every display (Control Center: "Cancel", "Share <display>", per-window "Share window …"), the panel said "Choose … in the system picker". No Screen Recording prompt appeared. Nothing was chosen in the picker (owner's consent).
- After 60 s the page got `NotAllowedError` and the panel showed "Nothing shared"; the system picker was still open on all displays, also after the app quit, until its own "Cancel" was pressed (hence the timeout text above).
- With a canvas track standing in for the picker (`getDisplayMedia` replaced in the page): capture, "Pick another …" while on air to a local RTMP sink (73 s, 2199 frames at 30 fps, largest gap 34 ms, picture switched without a restart), "ended" (last frame kept, stream on air), "Add source → Screen" with the properties view, frame rate cap applied to the running track (`getConstraints()` = 15 fps max).
- Open for the owner's hand test (`TESTING.md` step 2): choosing a real window and screen, closing the captured window, "Stop sharing" in the menu bar, and whether macOS asks for Screen & System Audio Recording at that point.

## Later (native ScreenCaptureKit helper)

Needed only for what the web path cannot do on macOS: desktop audio (O7), hiding the pointer, and keeping Studio's own windows out of the picker. Sketch, to be built when the owner wants one of these:

1. `src-tauri/src/live/capture_macos.rs` with `objc2-screen-capture-kit`, `objc2-core-media`, `objc2-video-toolbox` (MIT/Apache-2.0, build for `x86_64` and `aarch64`, macOS 14+ behind a runtime check): `SCContentSharingPicker` (with `excludedBundleIDs` = Studio) → `SCStream` (`showsCursor`, `minimumFrameInterval`, `width`/`height`, `capturesAudio`).
2. Video: `VTCompressionSession` H.264 (real time, short GOP) → AVCC chunks through a Tauri `ipc::Channel` (raw bodies) to the Live window → `VideoDecoder` → `VideoFrame` → the existing `sourceFrame` message (no worker change). Audio: PCM 48 kHz → the mixer of package H.
3. Commands through `src-tauri/src/commands/live_show.rs` (C's module) or in K's wave of `commands/mod.rs`; the live window's allow-list.
4. Size: M (about a week with tests), most of it the picker/stream delegates and the encoder.
