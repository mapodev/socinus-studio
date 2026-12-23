# Live streaming — test checklist (0.4.2, W0–W3)

What the automated tests cover and what needs a person at the machine. Plan: `docs/livestream/PLAN.md`.

## Automated

| Check | Command |
|---|---|
| FLV tags, AMF0, RTMP chunking, handshake and publish against an in-test mock server, session queue/reconnect, key redaction, keychain paths (mocked), settings, permission handler, command allow-list of the `live` window | `cd src-tauri && cargo test --lib live:: commands::` |
| Real H.264/AAC through the session into a real RTMP server, checked with `ffprobe` (codecs, 1280×720, 48 kHz stereo, A/V start offset < 40 ms, key frames every 2 s) | `cd src-tauri && cargo test --lib live::ffmpeg_tests -- --ignored --nocapture` (needs `ffmpeg` and `ffprobe` on `PATH`) |
| Batch format, frame and audio clocks, encoder settings, push backlog drop-to-key-frame, encoder start refusal/rebuild/failure in the worker (fake WebCodecs), outputs (one encoder per active format, each fed from a copy of its own region, preview-only formats, frame thinning, lag fallback), placement, lower-third layout, support check, verse pages, error texts | `NODE_OPTIONS=--no-experimental-webstorage npx vitest run src/live` |

## Local server by hand (no account needed)

1. In a terminal: `ffmpeg -listen 1 -i rtmp://127.0.0.1:1935/live/test -c copy /tmp/live-test.flv`
2. Live Studio → Platform "Custom RTMP server", Server URL `rtmp://127.0.0.1:1935/live`, key `test` → Save key → Go live.
3. After a minute: End stream. `ffprobe /tmp/live-test.flv` shows h264 + aac; the file plays in QuickTime/VLC with picture, sound and lower third.

The warning "Unencrypted RTMP" is expected for `rtmp://`.

### Dual output (16:9 + 9:16) against two local servers (1.0.0, package M)

1. Two terminals: `ffmpeg -listen 1 -i rtmp://127.0.0.1:1935/live/wide -c copy /tmp/live-wide.flv` and `ffmpeg -listen 1 -i rtmp://127.0.0.1:1936/live/tall -c copy /tmp/live-tall.flv`.
2. Two destinations, both "Custom RTMP server": `rtmp://127.0.0.1:1935/live` with key `wide` for the 16:9 format and `rtmp://127.0.0.1:1936/live` with key `tall` for the 9:16 format.
3. Output formats: 16:9 1920×1080 and 9:16 1080×1920, 30 fps. Each format's line says "Goes live to …" with its destination (a format no ready destination is routed to stays off air). The eye of each format shows it in the preview; switching it while live changes only the preview.
4. Go live. Each format's line in "Output formats" counts encoded and dropped frames; after 30 minutes the dropped share stays below 1 % (PLAN §12.2 acceptance) and no format says "reduced" or "stopped".
5. End stream. `ffprobe /tmp/live-wide.flv` shows h264 1920×1080 + aac, `ffprobe /tmp/live-tall.flv` h264 1080×1920 + aac; both play with the same picture laid out for their format.
6. Encoder too slow (a weaker machine, or 60 fps on both): after 4 seconds over 5 % dropped frames the 9:16 output drops to 720×1280 (status line and its format line say so); if it still lags, it stops and 16:9 goes on alone. The 16:9 output is never touched.

### Audio mixer against the local server (1.0.0, package H)

1. `ffmpeg -listen 1 -i rtmp://127.0.0.1:1935/live/test -c copy /tmp/live-mix.flv`, destination as above.
2. Audio mixer (dock under the canvas) → "+" → "Test tone (1 kHz, −18 dBFS)" twice; set the second one to 440 Hz in its settings. Both meters move (peak −18 dBFS, RMS −21); mute, fader and solo change the meter of the master (solo only the monitor). Go live for a minute, changing them.
3. Tone 1: "Add filter …" → Noise gate with "Open above" −10 dB (the tone stays closed: its channel and the master fall silent); Tone 2: Compressor, threshold −30 dB, ratio 10 (the sheet shows about −11 dB reduction).
4. End stream. `ffmpeg -i /tmp/live-mix.flv -af astats=metadata=1:reset=48000,ametadata=print:key=lavfi.astats.Overall.RMS_level -f null -` shows the levels second by second: −21 dBFS RMS for one tone, −18 for two, silence with the gate closed, the compressed tone about 11 dB lower; the peak never exceeds −1 dBFS (master limiter).
5. Close and reopen the Live Studio: the channels, their filters and fader positions are back.
6. Microphones (hand test, permission once): "+" → "Microphone or audio device" with two devices; note whether WebKit captures both at once. Voice chain on a microphone: speech stays clear, fan noise goes; "Monitor and output" shows the echo warning.
7. Video sound: a video source with sound appears as a mixer channel while it plays; its own volume and mute in the video properties act before the fader.
8. Windows: screen source with "Share system audio" ticked in the picker → a channel for the screen's sound.

### Studio mode and transitions (1.0.0, package I, `STUDIO.md`)

Automated: `npx vitest run src/live/studio.test.ts src/live/broadcast.test.ts src/live/engine src/live/ui/TransitionPanel.test.tsx` (take, swap, panic, outgoing scene, fade/slide draw calls, preview region and program view, transition frame times, a secondary encoder failing again, resume, halted destinations) and `cargo test --lib live::show` (`studio` in the shared cases).

By hand, with the two local servers of "Dual output" above (both formats on air):
1. Three scenes (e.g. a colour, a video, a screen capture) and the dock "Transitions": quick mode, a click on a scene puts it on program at once.
2. Studio mode on: the left view (blue frame) is the preview, the right one (red frame) the program. A click on a scene cues it in the preview; edit it there (move, add a source): both received streams keep showing the program unchanged. "Transition" with Cut, Fade 1000 ms and Slide 1000 ms: the program changes with that transition in both received files (extract frames around the change: `ffmpeg -ss <t> -i /tmp/live-wide.flv -vf fps=10 /tmp/f-%03d.png`); the scenes swap.
3. A video in the preview stands still on its first frame; after "Transition" it plays from its in point.
4. A screen capture keeps its picture (no new picker, no restart) through several transitions.
5. Panic: "Create a 'Be right back' scene", then the panic hotkey (default Cmd+Shift+P, Ctrl+Shift+P): the program cuts to it at once; the preview stays.
6. The frame time next to "Transition" (average of the frames that drew a transition) stays near the usual frame time; the stream drops no frames during transitions (format lines in "Output formats").
7. Second output failing (debug build, QA hook: `store.getState().engine.qaFailOutput('portrait')` twice in the Live Studio): the first time it is rebuilt ("The encoder was restarted"), the second time only 9:16 stops, the 16:9 stream goes on, the 9:16 destination is turned off (its server sees the publisher go) and the line under the preview offers "Resume"; after "Resume" the 9:16 server receives again from a key frame.

Last run 2026-12-19 (debug build, driven through the QA hook): all seven as described; what the received files showed and the frame times are in `STUDIO.md` "Real app".

## Hotkeys (package L, `STUDIO.md` "Hotkeys")

Automated: `npx vitest run src/live/hotkeys.test.ts src/live/ui/HotkeysPanel.test.tsx src/live/ui/TransitionPanel.test.tsx` (every action, key forms, reserved and shared keys, moving a key, two keys per action, cleaning a stored map, keys in text fields and on buttons, repeat, dialogs, system-wide registration answers, the panel) and `cargo test --lib -- live::hotkeys commands::` (checks of system-wide keys, allow-list of `live_hotkeys_set`).

By hand:
1. "Hotkeys" → "Edit …": every action is listed by group; bind Scene 2 to `2`, Next scene to Cmd+Alt+F9 (Ctrl+Alt+F9). Binding `2` to another action moves it and says from where; Cmd+C, Tab, Esc and (macOS) Cmd+, are refused with the reason; an arrow key is allowed with the warning.
2. Close the sheet: `2` puts scene 2 on program (cues it in studio mode); in the name field of the scene collection `2` types a 2 and does nothing else.
3. The globe of Cmd+Alt+F9: switch to another app and press it: the Live Studio takes the next scene. A key another app holds says so and still works in the window. Closing the Live Studio frees the key (another app can take it).
4. Go live / end, record, mute channel 1, run sheet PageDown/PageUp, verse box keys: each does what its button does; failures show in the message line.
5. Reopen the Live Studio: the keys are back; "Reset" restores the defaults.

Last run 2026-12-20 (debug build, QA hook): 1 (recording, globe), 2 and the panic key in the window; the system-wide registration was accepted by the OS. Pressing it from another app (3) and 4 are open for the owner.

## Templates (package N, `SHOWS.md` "Templates")

Automated: `npx vitest run src/live/templates src/live/ui/TemplatesPanel.test.tsx src/live/ui/LibraryPanel.test.tsx src/live/sources/text.test.ts src/live/scene/showParity.test.ts` (every template valid without repairs, text inside the safe area in 16:9 and 9:16 also with TikTok's zones, shared cameras/verse/windows, panic scene, platform settings and destination plan, own templates, countdown) and `cargo test --lib live::show` (countdown in the shared cases, export/import of a show file).

By hand:
1. "Templates" → "Scene from a template …": eleven templates, each sketched in 16:9 and 9:16 (red: what the apps cover); "9:16" hides the landscape-only ones. Add "Sermon": a new scene on program (cued in studio mode), one undo step; its title, verse lower third and camera can be edited like any scene. Check each template in both formats in the preview, with "Safe areas" and the TikTok zone on in 9:16: no text under the apps' buttons.
2. "Starting soon": the countdown runs from 5:00 once the scene is in the program and starts again from 5:00 when you go live; in the preview of studio mode it stands at 5:00; in "Service" it counts to 10:00 (text source → "Countdown").
3. "Scene collection" → "New …" → "YouTube and TikTok at once" with "Set up destinations": a new collection with both formats on (1080p30), the starting-soon scene on program, "Destinations" shows YouTube (16:9) and TikTok (9:16) without keys.
4. "Scene as a template" / "Collection as a template": they appear under "Own templates" in the gallery and in "New …"; deleting removes them.
5. "Export …" writes a `.json` file through the save dialog; "New …" → "From a file …" opens it as a new collection (on another machine pictures and videos stay empty until imported).

Last run 2026-12-20 (debug build, QA hook, dialogs answered by `live-show-file.txt`): 1, 2 (duration), the dialog of 3 without creating (a template show uses the default microphone, which a QA run does not open) and 5; every template's screenshot in both formats was checked by eye.

## Owner's hand tests (a signed dev or release build on the Mac)

Open the Live Studio from the one box ("Open Live Studio") or from the context menu of a verse ("Show on stream").

1. **Permissions (W0).** Opening the Live Studio starts camera and microphone (system default devices): macOS asks once for the camera and once for the microphone, with the text in the system language (German, Polish or English, `src-tauri/locales/*.lproj/InfoPlist.strings`). Note whether a second prompt appears (wry #1195). The app must not crash. In System Settings › Privacy, Socinus Studio is listed under Camera and Microphone. No other Studio window can use the camera (the handler denies them).
2. **Screen capture (package G, `SCREEN.md`).** Side bar "Screen capture" → "Add screen or window …". macOS shows its system picker (windows and screens); choose a window: it appears over the whole canvas on top of the scene, the panel says "Capturing" with name, size and frame rate. Note **whether and when macOS asks for "Screen & System Audio Recording"** (and the text it shows). Then, while live to the local server ("Local server by hand"): "Pick another …" a different window (the stream goes on, the picture changes); close the captured window ("Ended", the last picture stays); pick again and stop sharing with the menu-bar icon (same); Options 15 fps / 720p (size line changes at once); "Remove" (the layer goes). Once: open the picker and wait over a minute without choosing (the panel says to cancel the picker; press "Cancel" there). Windows: the same with WebView2's picker, and "Show mouse pointer" off. Write the results into `SCREEN.md`.
3. **YouTube (W3 acceptance).** In YouTube Studio create an *unlisted* broadcast ("Go live" → "Stream"), copy server URL (`rtmps://a.rtmps.youtube.com/live2`) and stream key. In the Live Studio: Platform YouTube, paste the key → Save key ("The key is in the keychain" appears, the field is empty again) → Go live.
   - YouTube Studio shows the stream within ~10 s; health "Excellent" or "Good".
   - Load "Joh 3,16" in the verse box → Show: the lower third appears in the preview at once and on YouTube after the stream delay.
   - Let it run **30 minutes**: no stalls on the YouTube player; the health line keeps showing the destination as "live", dropped frames stay near 0.
   - End stream, Go live again — three times without restarting the app.
4. **Minimised window.** While live, minimise the Live Studio (and cover it with another window) for **10 minutes**. The YouTube stream keeps moving (clock in the picture/your camera), no freeze.
5. **Reconnect.** While live, switch Wi-Fi off for ~10 s and on again. The health line shows "reconnecting", then "live"; YouTube resumes (a short gap is normal).
6. **Key hygiene.** Paste the full URL with the key (`rtmps://a.rtmps.youtube.com/live2/<key>`) into the server field and press Enter: the note "…moved to the keychain" appears, the field shows the URL without the key, "The key is in the keychain" appears. After saving the key: it is not visible in the field, not in `live.json` (app data folder), not in the log files (`~/Library/Logs/<app identifier>/`), not in any error text. Remove key → "No key stored"; Go live stays disabled.
7. **Encoder failure.** Not reproducible on purpose; if the encoder fails while live, the Studio rebuilds it once ("The encoder was restarted…") and on a second failure ends the broadcast with "The encoder failed…" — the button must show "Go live" again, never stay on "End stream" with a frozen picture.
8. **macOS 14** (if a machine is available): the Live Studio opens and streams. On macOS 13 or older the window shows the "needs macOS 14" explanation instead.
9. **TikTok** (not an acceptance criterion, O1): Platform TikTok shows the hint that a key from LIVE Producer is needed; with such a key the stream works like a custom server.
10. **Video files in the installed app.** Import an MP4 (H.264), a MOV and a WebM (VP8/VP9) into the media library, put each in a scene and take it to program: each plays in the preview and in a recording (in QA builds this was checked in the debug app with the embedded frontend, whose origin and CSP are those of the release build).
11. **Several cameras (1.0.0).** With two cameras connected (e.g. the built-in one and a USB camera or an iPhone as Continuity Camera): "Templates" → "Interview (two cameras)". Both halves show a live camera, each a different one; "Cameras" in the side bar lists "Camera" and "Camera 2", each "Automatic (<device>)". Choose the other device for "Camera": the two swap. Unplug the USB camera: only its half goes to the test picture and the message line says so; plug it in again: it comes back within a few seconds. "Off" shows the test picture; "Mirror camera" flips only that camera, and with "In the studio window only" (the default of the first camera) a book held up reads reversed in the Live Studio window and the studio-mode preview, but the right way round in the studio-mode program view, the stream and the recording; "In the studio window and on air" reverses all of them. Restart the app: the choices are kept. Note how long macOS takes to switch, and whether the green camera light behaves.

## Slides in portrait 9:16 (package S2)

- **Automated:** `npx vitest run src/panels/slides`. Every slide kind in all eight themes, laid out in 9:16:
  - stays on the 1080×1920 canvas;
  - keeps its text out of the TikTok and Shorts zones (`PLATFORM_ZONES`);
  - sets no text over other text;
  - keeps the main text at or above the theme's smallest step.

  16:9 and 4:3 keep their draw operations (snapshot `formats.test.ts`).
- **By eye:** `node scripts/slides-sheet/run.mjs --out <dir>` paints the sheets with the app's `drawSlide` in headless WebKit. Add `--browser chromium` for the engine of WebView2.
  - Sheets: `portrait-sheet.png` (every kind × theme), `portrait-limits.png`, `portrait-zones.png` (covered zones tinted) and `portrait-colourways.png`.
  - Check: no text cut off, small or cramped; sources and headings wrap; comparisons are stacked; the QR code sits below the text.
- **In the Live Studio:** with the slide source (S5) on a 9:16 output.

## Not covered yet

- Dual output on an Intel Mac (package M was measured on Apple silicon only).
- Scenes, multistreaming UI (W4–W11); screen capture: choosing a real surface in the system picker (owner's consent; the rest ran in the real app with a stand-in track, `SCREEN.md`).
- Windows (WebView2) and Linux (greyed out, O3).

## Studio content on air: bridge (package S1, PLAN §13.5)

Automated: `cargo test --lib -- live::bridge commands::live_bridge live::media` (bounds, sequence numbers and acknowledgements, coalescing, window checks and allow-list, picture puts) and `npx vitest run src/ipc/liveBridge.test.ts`.

In the real app (debug build with the QA hook, `src-tauri/src/qahook.rs`; until S3 lands, the Live Studio's part is played by `@live` scripts). The Live Studio cannot emit events, so its scripts report through `live_publish` (summaries in entry labels) and a `main` script reads them back with `live_state` and reports them as `qa-result`:
1. Live Studio closed: `live_send(…, open: true)` twice from `main` (the second while the window loads) opens it; in `@live`, `live_take_pending({ after: 0 })` returns both messages once, in order; `after: <last seq>` returns none; after a `live_publish` with that `ack`, none at all. A quote entry carrying `text` arrives without it.
2. Live Studio open: a message from `main` arrives as `live:item` within 200 ms (measured in `@live`).
3. A state published in `@live` arrives in `main` as `live:state` and through `live_state()`, with unknown fields (`notes`) dropped. 100 publishes in one second arrive as at most 10 events per second, the last one included.
4. Refusals: a 2 MB message and one nested 9 levels deep (with a reason); `live_publish` and `live_take_pending` from `main`; `live_send`, `live_state`, `live_media_put` and `qa_guard_units` from `@live`. `slides_list` and `slides_load` answer `@live`; `slides_save` does not.
5. `live_media_put` from `main`: a PNG is stored with its name and a thumbnail (`live_media_list` in `@live`, thumbnail over `livemedia:`); the same PNG again gives the same id; a JPEG is taken; SVG, HEIC, a text file, a picture wider than 8192 pixels and 17 MB are refused.
6. `qa_guard_units` from `main` reads the counters; a `live_quote` in `@live` raises the export units.
7. `live_close` in `@live`: `main` gets `live:state` null, and `live_state()` returns null.

## Studio content on air (package S3, PLAN §13.5)

Automated: `npx vitest run src/live/content src/live/scene/showParity.test.ts src/live/sources/verseCard.test.ts` (cleaners, receiver contract, slots and safe areas for every card kind with short and long content in 16:9 and 9:16, take/clear/next/prev, the guard charged once per quote, no quote text in the saved show, the bridge payload and state, the session log or `localStorage`) and `cargo test --lib live::show` (parity of the cleaners).

In the real app (debug build with the QA hook, fresh identifier, no stream keys):
1. Live Studio closed: "Add to run sheet" on a verse in the reader, then on a search hit: the Live Studio opens and both entries arrive in that order.
2. A point card and a text card taken on air, in 16:9 and in 9:16: inside the safe areas (9:16 above the apps' captions, left of their buttons).
3. Next, Back and Clear in the drawer "Studio content"; the palette actions "Live: next entry", "Live: previous entry", "Live: take the next entry", "Live: clear overlays".
4. A quote entry taken: the text comes through `live_quote` at that moment (`qa_guard_units` export rises once; a second take does not raise it), and the saved show file contains no quote text.
5. Restart: the run sheet is back.

## Sermon, notes and books on air (package S4, PLAN §13.5)

Automated: `npx vitest run src/live/content` (builders for a sermon with five points, typed references and reading/song/announcement cues, a note document and a book-builder project; personal-book passages; outline paging at the 8th point; recap with the passages read; the dossier excerpt charged when taken, never ahead, once per window, under its attribution; the linked run: 20 alternating moves without oscillation, no take with "Auto take" off, no echo of a move from Live) and `cargo test --lib commands::live` (the excerpt cut, the three guard counters for `live_dossier`, the allow-list).

In the real app (debug build with the QA hook, fresh identifier, no stream keys):
1. A sermon with points, chips and a reading: "Live Studio" in its run sheet; the Live Studio shows outline, one group per cue and recap.
2. Take point by point with one key, in 16:9 and 9:16: the point lower third, then its verses; the outline card highlights the current point (second page from the 8th point).
3. A dossier entry taken: `qa_guard_units` rises once in all three counters; a second take does not raise them; the saved show contains no excerpt.
4. Prompter key in the workspace: the matching group is next in Live (nothing on air); a take in Live moves the prompter. With "Auto take" on, a prompter key takes the group.
5. A selection in an own book: "Show on stream" puts a text card with title and author on air; the rights notice shows once.

## Slides on air (package S5, PLAN §13.5)

Automated: `npx vitest run src/live/sources/slide.test.ts` (follow frames carry no quote text, protected Bible text or notes; frames checked again in the Live Studio; receiver → painter for an unsaved deck and live mode; the same layout and placement as the presentation; a 12-slide deck with two quote slides walked from the run sheet, each quote fetched once; a clear while the deck loads changes nothing; 9:16 text anchors inside the TikTok and Shorts safe regions; letterbox placement; "Send deck to run sheet" asks before saving), `npx vitest run src/live/scene/showParity.test.ts` and `cargo test --lib live::` (the `slide` source fields, only the newest slide frame waits on the bridge).

In the real app (debug build with the QA hook, fresh identifier, no stream keys):
1. Add a slide source (follow), present a deck in the workspace: the program follows each key; edit the current slide without saving: the program follows.
2. Compare the presentation window with the program frame of a recording (≤ 1 % of pixels differ by more than 8/255).
3. "Send deck to run sheet" for a 12-slide deck with two quote slides; take through it: `qa_guard_units` rises once per quote slide, not again when taken a second time; the citation is on the slide.
4. 9:16: portrait layout clear of the zones; with "Whole, with bars" the 16:9 slide letterboxed.

## Presenter and clicker (package S8, PLAN §13.5)

Automated: `npx vitest run src/live/content/presenter.test.ts` (on air, next, notes of the entry or its cue; the run clock per cue, kept over a clear, the overrun; blank and restore by the action and its default keys, of exactly what was on air (not the cued entry; an aside card; a take still waiting), a stale blank falling back to the position; the clock's group leaving the run sheet; notes in no card page, no painted call and no engine call on the take path; the live line from labels only), `src/live/hotkeys.test.ts` (B and "." as default keys, bare keys never system-wide) `src/live/ui/PresenterPanel.test.tsx` (the dock: on air, next, notes kept while blanked, the overrun, Blank turning into Restore, keys on the buttons) and `src/panels/prompter/liveLine.test.tsx` (the line with its red dot in the view and in the second-screen frame).

In the real app (debug build with the QA hook, fresh identifier, no stream keys):
1. A sermon sent to the Live Studio: the presenter dock shows on air, next, the cue's notes and the clock; past the planned time it turns carmine.
2. With the Live Studio focused, PageDown/PageUp step through the run sheet, B blanks and restores.
3. The prompter (panel or second screen) shows on air and next, with a red dot while live.
4. Notes open during a local recording: none of them in the recorded frames.

## "On air" dock and dragging (package S9, PLAN §13.16)

Automated: `npx vitest run src/live/content/drag.test.ts src/live/content/drop.test.ts src/panels/onair` (payload cleaning and bounds, typed passages vs prose in DE/EN/PL, own text vs text a panel only shows, embeds, reader selections by edition, pointer drags and Escape; drop reading, drag enter/leave bookkeeping, the Live Studio window's targets; the dock's mirror, controls, HTML5 and pointer drops, the field; the grip's drag, click and Windows path) and `src/live/content/receiver.test.ts` (`local`). Release flow `scripts/release/flows/onair.mjs` (QA build; alone with `--only onair`): dock and Live Studio, mirror within 200 ms, Take/Next/Back/Clear, a reader selection and a slide grip dropped onto the dock, typed passages; on macOS a text drag through the web view onto the dock and onto the Live Studio window, and a payload dropped onto the Live Studio window.

In the real app (debug build with the QA hook, fresh identifier, no stream keys):
1. Open "On air" from the palette with the Live Studio closed: note and "Open Live Studio"; the button opens it and the dock fills in.
2. Send a sermon (S4): the dock shows its cues under the sermon's title; Take/Next/Back/Clear in the dock and PageDown/PageUp in the Live Studio move the same marks in both, at once.
3. macOS: select two verses in the reader and drag them onto each of the three targets of the dock and of the Live Studio window: on air at once, after the current entry, at the end. Drag a slide of a saved deck by its grip; with the deck unsaved the dock says to save it first.
4. macOS: try to drag a selection of a work's text (Library: no drag starts), a search hit or a quote embedded in a note onto the dock: refused with the reason, nothing in the run sheet. Drag text from another app (TextEdit): no reaction (file-drop handler).
5. Windows 11: drag a slide's grip onto the dock (a chip follows the pointer, the target under it lights up; Escape cancels); the Live Studio window shows no targets; typed passages in the dock's field queue verses.
6. Linux (WebKitGTK): as 3; if the Live Studio window does not take the drop, note it here and in STUDIO.md.

## Per-format pictures (package SW, PLAN §13.11)

Automated: `npx vitest run src/live/engine/worker.scene.test.ts src/live/sources/feed.test.ts src/live/sources/pictures.test.ts src/live/sources/verse.test.ts src/live/content/cardPainter.test.ts` (per-format lookup and fallback, flow control per format, painting per painted format, forgetting a format).

In the real app (debug build with the QA hook, record-only (K) or two local `ffmpeg -listen 1` servers):
1. 16:9 and 9:16 active, "Every output format, one file each"; a scene with a text lower third and a verse lower third (or a card taken from the run sheet). Record, show a verse, stop.
2. Extract a frame of each file (`ffmpeg -ss 3 -i … -frames:v 1 x.png`): 16:9 shows the band across the bottom, 9:16 its own layout (more lines, above the apps' captions), both text sharp at the file's size (no stretched or blurred letters).
3. Switch the editor between 16:9 and 9:16 while recording: nothing is repainted and neither file changes.

## Teaching cards (package S6, PLAN §13.15)

Automated: `npx vitest run src/live/content/cards/teaching.test.ts src/live/content/run.test.ts src/live/content/OnAirButton.test.tsx src/panels/work/live.test.ts src/panels/wordstudy/live.test.ts src/panels/compare/live.test.ts` (quote, word and compare cards inside the safe area of 16:9, 9:16 and 1:1 in every slot; quote pages at sentence ends with author and work from the guard on every page, never built ahead, re-taken without asking the guard again, a refusal changes nothing, the attribution painted whole beside a long quote; word fields G26/H430, the Hebrew lemma right to left in its face, the licence line whole in every slot; compare only with two free editions, word marks against the first edition in its language, side by side in a wide box and stacked in a tall one; the "On air" button sends, says so and refuses an empty entry; the panels' entries).

Release flow `scripts/release/flows/livecards.mjs` ("teaching cards on air (S6)", macOS, QA build; snapshots into `SOZZINI_LIVECARDS_SHOTS`): word cards G26 and H430 from the word study, John 1:1 in LUT1912 · RNT1630 · KJV from the compare panel and a work paragraph from its menu go on air; the quote's first take raises `qa_guard_units`, paging, clearing and sending it again do not; the quote text is nowhere in the Live Studio's DOM.

In the real app (debug build with the QA hook, fresh identifier, no stream keys):
1. Word study G26 › On air › Show on stream: the Live Studio opens with the word card in the side slot (lemma, transliteration, gloss, meaning, licence line); 16:9 and 9:16 each clear of the zones. H430: the lemma right to left in the Hebrew face.
2. Compare panel John 1:1–3, On air menu: tick LUT1912, RNT1630, KJV; Show on stream: one page per verse, side by side in 16:9, stacked in 9:16; RNT1630's differing words in the rubric colour, KJV unmarked; PageDown steps through the verses.
3. A long paragraph of a work › Show on stream: pages of at most 280 characters ending at sentence ends, "author, work" under each; the session log names only author and work. Add to run sheet: the entry waits unpainted until taken.
4. Studio mode: cue the quote in the preview, take it, step back: nothing is asked of the guard again (`qa_guard_units`).
5. Light and dark: the On air button in the word study and compare heads, a pulse after a send, a red dot while live; with reduced motion no animation.

## Reference cards (package S7, PLAN §13.17)

Automated: `npx vitest run src/live/content/cards/reference.test.ts src/panels/persons/live.test.ts src/panels/timeline/live.test.ts src/panels/atlas/live.test.ts src/panels/dossier/live.test.ts src/panels/plans/live.test.ts` (person, timeline, picture and plan cards inside the safe area of 16:9 and 9:16 in every slot; portrait with its credit or a monogram, the credit whole under a long role; at most seven events around the focus, years in one row across 16:9 and in one column down 9:16, the focus larger; a picture whole in its aspect with caption and credit, a missing one refused; plan readings as references, lower third up to three; the panels' entries carry free fields only, the timeline never an excerpt or a father's quote; the atlas's inline styles, embedded fonts and snapshot size).

Release flow `scripts/release/flows/livecards.mjs` ("reference cards on air (S7)", macOS, QA build; snapshots into `SOZZINI_LIVECARDS_SHOTS`): Sozzini (portrait) and Wiszowaty (monogram) from the history panel, Sozzini's life and John 1:1's voices as timelines, the atlas view as a picture (sent and queued: the same media id), the dossier John 1:1 queued without a change of `qa_guard_units`, a running plan's card and "Add today's readings" (the plan card, then verse entries).
The Live window's snapshots show its docks only while the window is on a lit display: a hidden or covered window lays out no docks (package P), and its snapshot then shows empty dock frames. The checks themselves (on air, painted without an error, media stored once, counters) do not depend on it.

In the real app (debug build with the QA hook, fresh identifier, no stream keys):
1. History panel › Fausto Sozzini › On air › Show on stream: portrait in its ring, dates, role, the credit line; a person without a portrait shows the monogram.
2. On air › "Life on the stream as a timeline": across in 16:9, down in 9:16, the focus in the rubric colour; the timeline panel on John 1:1 sends "John 1:1 through the centuries" (authors and works only).
3. Atlas on John 2 (Cana): On air › Show on stream: the map as in the panel (colours of the theme, labels in Inter), whole, with the places credit; send it again: the media library holds one picture.
4. Dossier John 1:1 › Add to run sheet: `qa_guard_units` unchanged; taking it shows title, question and passage (and the excerpt through the guard, O9).
5. Plans: a running plan › On air › Show on stream: plan, day and readings; "Add today's readings" queues the card and the readings as verses.

## Recording (package K, `RECORDING.md`)

Automated: `cargo test --lib -- live::fmp4 live::record live::session live::exit commands::live_record`, `npx vitest run src/live/ui/SessionPanel.test.tsx` (close and quit hand over the last batches), `cargo test --lib live::ffmpeg_tests -- --ignored --nocapture` (fMP4 through `ffprobe`/`ffmpeg`, crash copy) and `npx vitest run src/live/record.test.ts src/live/LiveStudio.record.test.tsx src/live/broadcast.test.ts` (an output stopped while recording).

In the real app (debug build with the QA hook; test picture "No camera (test picture)"; no stream keys of other builds, a fresh app identifier):
1. **Record only, 2 min.** "Start recording" off air: the panel shows REC, the time, size, free space and time left; "Recording only, not on air". Stop: the file is in `~/Movies/Socinus Studio` (or the folder set through `live-record-folder.txt`). `ffprobe` shows h264 at the format's size and rate, AAC 48 kHz stereo, about 120 s; QuickTime plays it with picture and sound.
2. **Recording and stream independently.** A local `ffmpeg -listen 1` server as destination ("Local server by hand"). Record, go live, end the stream (the recording goes on), go live again, stop the recording (the stream goes on), end the stream. The recorded file covers the whole time; the received FLV files cover the stream times.
3. **Both formats.** 16:9 and 9:16 active, "Every output format, one file each": two files (`… 16x9.mp4`, `… 9x16.mp4`), each at its own size.
4. **Crash.** `kill -9` the app while recording: the file plays up to its last fragment (at most about 2 s lost); `ffprobe` reads it.
5. **Disk space.** `live-record-free.txt` with `1500000000`: the start is refused with the free space. With `4000000000` while recording: the low-disk warning; `900000000`: the recording stops within 2 s by itself, "The file is saved completely".
6. **10 minutes.** Frame time steady, no dropped frames or fragments; the file's frame count matches 10 min at the format's rate.
7. **Studio mode.** Studio mode on, an empty scene in the preview, the test picture in the program: the recording shows the test picture, never the preview. "Transition": from then on the file shows the new program (with the fade).
8. **Sound.** A test tone (1 kHz, −18 dBFS) in the audio mixer instead of the microphone: `ffmpeg -af volumedetect` shows about −18 dB peak, the AAC frames follow each other at 21.3 ms without gaps.
9. **Close and quit while live and recording.** Live to a local `ffmpeg -listen 1` server and recording, with a clock on screen: close the window and confirm; again, then quit the app (Cmd+Q). Each time the received FLV and the recorded file end within about a second of the moment of the close or quit (compare their last frame's clock with the log line), and both play to the end.
10. **Hung window.** While live, run a busy loop in the Live Studio (QA hook `@live`, `for(;;){}`) and close the window: within about 8 s the log says the page did not answer, the window closes, the session stops and the files are complete.
11. **Damaged media.** Import a cut-off MP4 (`head -c 300000 good.mp4`) and one whose header is followed by noise (`(head -c 32 good.mp4; head -c 200000 /dev/urandom) > noise.mp4`): both are refused with "damaged or incomplete"; the library stays unchanged.

## Video filters (package O, `SHOWS.md` "Video filters")

Automated: `npx vitest run src/live/filters src/live/engine/filters.test.ts src/live/engine/worker.filters.test.ts src/live/ui/FiltersPanel.test.tsx src/live/scene` (schema and repairs, parameter maths, `.cube` parsing, the files sent to the engine, GL passes and state restore on a fake WebGL2, the worker's filter cache, the dock, undo), `cargo test --lib live::show live::media` (Rust mirror, `.cube` import check). Release flow `scripts/release/flows/livefilters.mjs` (macOS, QA build): chroma key from the dock, `.cube` import through the library dialog, pixels of both formats, undo.

By hand (or through the QA hook: `@live` scripts reach the store through the React tree and read program pixels with `store.getState().engine.qaPixels(format, points)`, debug and QA builds only):
1. A red colour background, a green colour box on its left half, a test video (`ffmpeg -f lavfi -i testsrc2=size=1920x1080:rate=30 -t 12 -c:v libx264 -pix_fmt yuv420p testvid.mp4`) on its right half; formats 16:9 1920×1080 and 9:16 1080×1920 at 30 fps.
2. Select the box, Filters → "Chroma key": the box shows the red background in the preview and in both formats.
3. Background → "LUT" → "Import .cube …" with an inverting 2³ table: red turns cyan; "Amount" blends it.
4. Video → colour correction (saturation −1), sharpen, blur 4 px: grey and soft in both formats; an image mask (PNG, left half opaque, "Stretch") hides its right half; scroll moves it and loops.
5. Go live to two local servers (dual output above) with these filters: the stats' frame time stays well under 33 ms and dropped frames stay as without filters.

Last run 2026-12-22 (debug build, QA hook, Apple silicon, the machine shared with other builds): 1–4 as described, read back from the compositor in both formats (9:16 shown in the editor, so it is drawn even after the lag fallback stopped its encoder). Both outputs were encoded for real (the window's batches counted instead of sent: the throw-away profile has no keychain for stream keys, so no server). Frame time with both encoders: without filters 10.7 ms average (p95 12.5 ms, 0 of 1,392 frames dropped) at load 8; at load 18–34, filters off and on in turn three times for 10 s each, 14.5 ms off and 16.7 ms on (p95 at most 22 ms). At that load the encoder's lag fallback reduced and then stopped 9:16 with and without filters alike (the hardware encoder, not the compositor). Not run yet: 5 against real servers, Windows and Linux.

## Docks and stats (package P, `STUDIO.md` "Docks", "Stats")

Automated: `npx vitest run src/live/layout.test.ts src/live/stats.test.ts src/live/ui/StudioLayout.test.tsx src/live/ui/StatsPanel.test.tsx src/live/ui/ControlsPanel.test.tsx` (presets hold every dock once, saved layouts cleaned, docks closed and reopened without unmounting, dock menu by keyboard, lock, restore, layout hotkeys, stats figures), `cargo test --lib -- commands::live_stats live::session::tests::status_has_each_outputs_video_bitrate`, and the release flow `scripts/release/flows/livestudio.mjs` (macOS, QA build: `node scripts/release/ui-flows.mjs <debug binary> --only live-studio`; SOZZINI_UI_SHOTS=<folder> keeps its snapshots).

In the real app (debug build with the QA hook):
1. **Standard layout.** A tab per dock, the program top left without a tab; the tab strips, the empty area and the sashes are dark in the dark studio.
2. **Rearrange and restart.** Move "Stats" left of "Scenes", float "Hotkeys", close "Templates"; quit, start, open the Live Studio: the same groups, "Hotkeys" floating, "Templates" closed.
3. **Presets and reset.** "Production": the program across the whole width; "Restore the standard layout": every dock back.
4. **Stats.** Record without a stream (test picture): CPU and frame time measured, the output's measured bitrate and the recording's average bitrate shown; stop.
5. **Appearance.** "Like the app": the window takes the workspace scheme; "Dark studio" back.
