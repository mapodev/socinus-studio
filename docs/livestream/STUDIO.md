# Live Studio: studio mode, transitions and the panic scene (1.0.0, package I)

OBS-like program control in the Live Studio: a **preview** scene that is edited freely while the **program** scene stays on air, and **transitions** between them. Plan: `PLAN.md` §12.2 (wave 3, package I); W6 in §9.

| Part | Where |
|---|---|
| Model: `show.studio` (`StudioMode`, `Transition`), `studioOf`, `checkShow` | `src/live/scene/model.ts`, Rust mirror `src-tauri/src/live/show.rs` (`clean_studio`) |
| Scene edits that keep preview and panic scene valid; `editedScene` | `src/live/scene/edit.ts` (`setStudio`, `setPreviewScene`, `removeScene`, undo) |
| Program control on the store: quick mode, preview, take, panic, "be right back" | `src/live/studio.ts` |
| What the worker draws (`preview`, `transition`) | `src/live/engine/composition.ts` (`compositionOf(show, format, take)`) |
| Drawing: preview region, cross-fade, slide, program view | `src/live/engine/worker.ts`, `engine/gl.ts` (render targets, shifted viewports), `engine/fit.ts` (`slideOffsets`) |
| UI: preview and program side by side, "Transition" | `src/live/ui/PreviewPanel.tsx` (`ProgramView`) |
| UI: dock "Transitions" (mode, transition, panic), stopped outputs | `src/live/ui/TransitionPanel.tsx` (`TransitionPanel`, `HaltedOutputs`) |
| An output stopped while live | `src/live/broadcast.ts` (`outputHalted`, `resumeOutput`) |

## Modes

- **Quick mode** (studio mode off, the default; old shows have no `studio` field and stay in it): a click on a scene puts it on program at once, with the show's transition (a cut unless the user chose a fade or a slide). The canvas editor edits the scene on air.
- **Studio mode** (`studio.on`): the canvas editor, the layers list and adding sources work on the **preview** scene (`editedScene`); the program stays on air untouched. A click on a scene cues it in the preview; a new or duplicated scene is cued there too. **"Transition"** (between the two views) takes the preview to program with the transition; the scene that was on air then stands in the preview (OBS swaps them). Turning studio mode on puts the program into the preview; turning it off keeps `previewSceneId` for the next time.
- **Panic** (`studio.panicSceneId`): the button "Panic: <scene>" or its hotkey (default **Cmd+Shift+P**, Ctrl+Shift+P on Windows/Linux; anywhere in the window, also while typing; rebindable, see "Hotkeys") cuts to the safe scene at once, whatever the transition, in both modes; the preview stays. "Create a 'Be right back' scene" adds a scene with a dark gradient and a centred line of text, laid out in every format (one undo step), and makes it the panic scene.
- Program changes (switch, take, panic, mode, transition) are not undo steps; scene edits are. Undoing a step that took away the preview or panic scene cues the program instead, or clears the panic scene.

## Saved with the show

`show.studio = { on, previewSceneId, transition: { kind: 'cut' | 'fade' | 'slide', ms, direction: 'left' | 'right' | 'up' | 'down' }, panicSceneId }`, written only when the show has studio settings (older shows keep their shape). `checkShow` and `check_show` repair it the same way (`check-show.cases.json`): an unknown preview scene becomes the program scene, an unknown panic scene `null`, kind and direction fall back to `cut`/`left`, the length is rounded and clamped to 50–5,000 ms (default 300).

## How a take reaches the picture

1. `studio.ts` changes `show.programSceneId` and sets `store.take = { sceneId, transition, seq }` (a new `seq` per take). For a fade or slide it also sets `store.outgoing = { sceneId, until }` for the length of the transition.
2. `compositionOf(show, format, take)` attaches the transition to the program scene's composition only when the take is for that scene and not a cut. `LiveEngine.setComposition` sends it with the `scene` message once per new scene and new `seq`; later edits of the same scene, or the same take again, go out without it (a cut). The preview (`{ sceneId, layers }` for the displayed format) goes out as its own `preview` message when it changed.
3. The worker keeps the layers of the scene going out (`running.from`) and draws every output, encoded or shown, with the transition until it is over (`fadeAlpha`, smoothstep):
   - **Fade**: the scene going out is drawn into a render target of the output's size (a texture framebuffer per format, made on first use, freed when the format goes), the scene coming in into the output's region, then the target over it at `1 − e` (both opaque, so the result is `in·e + out·(1 − e)`).
   - **Slide**: both scenes are drawn with shifted viewports (`slideOffsets`) and the scissor box clipped to the region, so neither leaks into another output of the atlas. `left` moves both to the left (the new scene comes in from the right).
   - A cut, a scene without a transition, or a transition before the first scene switches at once. A new take while one runs ends it at once and starts from the scene that was coming in.
4. Sources of the scene going out stay "used" until the transition ends: video and slideshow players keep running (`runningSceneIds`), their textures stay.

## Preview and program in the window

With studio mode on, the worker appends a **preview region** to the atlas after the outputs (the displayed format's size), draws the preview scene there and copies it onto the window's canvas (the editor overlay sits on it); the program region of the displayed format is copied onto a second canvas (`programView`, transferred to the worker). The preview region is never encoded: encoders copy only their own regions, and the preview goes last so it never moves an encoded output. Off, the region and the program view go and the window canvas shows the program as before.

Mirrored cameras (`mirror`) are flipped only for the operator: the preview region is drawn mirrored, the program view copies the encoded region (the true picture on air). In quick mode, while the displayed output is encoded and its scene shows such a camera, the worker draws that output once more into a **monitor region** after the outputs (`monitorRegion`, never encoded) and copies it onto the window's canvas; it skips that draw when no present follows (a hidden or overloaded window). A camera with `mirrorOutput` is flipped on air too, and needs no monitor region.

**Sources in the preview** (requests of D, E, F, G):
- Pictures (D) and Bible layers (E): painted like on air (slideshows and tickers run in the preview too; one picture per source, so a source in both scenes shows the same page). Two things wait for the program (`PaintEnv.inProgram`): a countdown of a duration stands at its full time, and a quote slide does not fetch its text.
- Videos (F): a video of the preview scene is **cued**: its element opens and stands paused on its first frame (its in point; where it stopped when "restart" is off) and starts when the scene goes to program. A scene going out keeps playing until its transition is over.
- Screen captures (G): the track keeps running whatever scene is on program or in the preview; switching, taking and transitions never restart it.

## An output stopped while live (M's open points)

- Every encoder (each video output, the audio) is rebuilt on its own budget (`RecoveryBudget`, QA1 #4: 3 rebuilds within 10 minutes; with a key frame), also when its queue stays full without handing out anything for 3 s (a stalled encoder, QA1 #8). A **secondary** output whose budget is spent (or whose rebuild fails) stops **only that output** (`degraded` with `reason: 'failed'`); the primary output and the broadcast go on. When the primary video's or the audio's budget is spent, encoding gives up (`failed`).
- An engine that fails on air or while recording (GPU context lost, e.g. when a projector switches the GPU; the worker died; the encoders gave up) is made again by `broadcast.ts` `restartEngine` (QA1 #3): the preview's next engine starts encoding with the old engine's clock origin and sample rate (`start.originMs`), so the Rust session goes on (destinations at the next key frame, the recording with a new part where the configuration changed) and stopped outputs run again. A failure of the new engine while it resumes those outputs is taken up by the same restart (QA2 #2), not dropped. Only 3 restarts within 10 minutes, a new engine that cannot start, or Rust refusing every batch (`push`) end the broadcast. The same holds while a stream joins or leaves a running recording (phases `starting` and `stopping`): the recording gets the new engine, or ends with its files closed once the stream has ended. What a stopped output had already encoded is handed over before it is reported as stopped, so nothing of its track follows.
- When the lag fallback or a failure stops an output, `PreviewPanel` calls `outputHalted`: the destinations routed to it that are on are **turned off the destination panel's way** (`liveApi.setSettings` with `enabled: false`; Rust's `sync_session` stops each one through J's `stop_destination`, so none keeps getting sound only) and remembered in `store.halted`. The line under the preview (`HaltedOutputs`) names the output, why it stopped and the destinations turned off, with **"Resume"**: the worker encodes the output again with a new encoder from a key frame (`resumeOutput`, fresh rebuild count and lag grace), then the destinations are turned on again and rejoin at that key frame. Turning one of them on in the destination panel resumes the output as well. At the end of the broadcast the remembered destinations are turned on again for the next one. This is an additive use of J's path in `broadcast.ts`; `destinations.ts` and the Rust commands are unchanged.
- Debug builds only: `LiveEngine.qaFailOutput(format)` makes an output's encoder fail as a broken one would (`qaFailOutput` message, ignored in release builds), for the QA hook.

## Destinations: connecting and reconnecting (QA1, Rust `live/session.rs`)

- A destination's queue takes packets only while its connection is up. While it connects or reconnects (backoff 1 s → 30 s, giving up after 10 min without being live) nothing is queued and no key frame is asked for; once it has published it gets the latest metadata and sequence headers from the session and starts at the next key frame. Before, its queue overflowed every 3 s and forced a key frame on every encoder for the whole retry time, which cost the healthy destinations picture quality.
- "Stream key in use" (`NetStream.Publish.BadName` without a description, or a server text saying "already publishing", "in use" or "busy", `rtmp::in_use`) is retried like a lost connection: after a key or settings restart the ingest may still hold the earlier stream for a while. A description that refuses ("not allowed", "auth…", "denied", "unauthorized", "invalid", "expired", "forbidden") always counts as a refusal, also under BadName: Red5 and Ant Media answer a wrong key with "NetStream.Publish.BadName: You are not allowed to publish the stream.". Only real refusals (wrong or expired key, unauthorized) stop the destination after three in a row, with the error kept for the UI. Rust words the two apart (`LiveError::Rejected`: `[live] key in use: …` or `[live] server refused: …`), so the window says "the key is still in use, trying again" for the first and "refused, check the stream key" only for the second (QA2 #3).
- A destination turned off while it connects never publishes: the stop is checked before `publish` and again when the connection is up, so it neither goes live nor asks for a key frame.
- A destination on air whose saved settings it cannot run with (a new server its key was not entered for, no key, no server, a format that is not on air) stops instead of going on with the old settings (`Session::halt_destination`, from `start_in_session` in `commands/live.rs` and from `start_destination`): its status is "stopped" with the error, which the destination panel shows with its retry button; entering the key again restarts it (`live_key_set`). A key entered before its destination had a server belongs to the first server saved for it with the same platform, and stays with that one.
- Changes of the destinations (panel, "New …", an output that stopped or resumed) are saved one after the other, each on top of the one before (`settingsQueue.ts`; Rust `config::replace` holds a lock over compare and write), and a key after the changes before it. While a start is under way (`starting`, perhaps a keychain dialog) the destination fields and "Add" are locked with a note.
- A batch from the worker is refused whole only when its framing is broken. An unusable entry (unknown track, time out of range, a description that does not parse, video of an output that is not running) is skipped on its own, counted and logged at most every 10 s, so the configurations and frames around it are kept (a new avcC from the lag fallback is never lost to a bad neighbour).
- When the lag fallback gives an output a smaller size, its new avcC comes with `@setDataFrame onMetaData` announcing that size (FLV allows script data again at any point; ingests keep the latest), and reconnects resend the new metadata.

## Session end without the Live window (QA1, Rust `live/watchdog.rs`)

Only the Live Studio's page feeds a session (`live_push`) and only it stops one. When the page
reloads or its web content process is restarted, the old page never runs its stop: destinations
would stay connected with nothing to send, the recording would stay open without its closing boxes,
and the new page would find the slot taken ("already live"). Rust therefore ends the session itself:

- **Reload.** When the Live Studio's page starts loading (`on_page_load`, `PageLoadEvent::Started`),
  a running session is stopped in the background through `Session::stop`: clean unpublish on every
  destination, recording files closed. A start under way is cancelled.
- **Push watchdog.** Each installed session gets one thread that ends with it. When no `live_push`
  arrived for 10 s (`NO_PUSH_WAIT`), or none at all within 30 s of the start (`START_GRACE`, the
  encoders start after `live_start`), the session is stopped the same way. Sessions are numbered,
  so the watchdog of an ended session never stops a newer one; a look that comes more than 5 s late
  (system sleep, stalled machine) restarts the count.
- **What the user sees.** Every window gets `live://session-ended` with `{ reason: "reload" |
  "no-frames" }`. Workspace windows show a notice ("Broadcast ended: the Live Studio was reloaded /
  stopped delivering frames. A running recording was closed."). The Live Studio shows the same text
  on its message line: after a reload it takes the reason that waited in Rust (`live_take_ended`,
  once), since its page missed the event while it loaded; a page still on air or recording when the
  event comes ends its broadcast the usual way.
- **QA.** In a debug build with `SOZZINI_QA_DIR` set, `eval.js` with the first line `@live` runs in
  the Live Studio: `location.reload()` simulates the reload; a busy loop of 15 s
  (`const t = Date.now(); while (Date.now() - t < 15000) {}`) the missing frames.

## Frame time

The worker counts the frames that drew a transition apart and reports them in `stats.transition` (`frames`, `frameMs`, `frameMsMax` per stats second); the view shows the average next to the "Transition" button. A fade draws the outgoing scene once more per output into its target plus one full-region quad; a slide draws both scenes. Measured results: see "Real app" below.

## Real app (2026-12-19, debug build, Apple silicon)

Show of three scenes (A: colour + text, B: a 12 s test video + text, C: a fake screen capture, a canvas track handed out by a stubbed `getDisplayMedia` + text), "1080p30", live to two local ffmpeg RTMP receivers (16:9 and 9:16), driven through the debug QA hook (`TESTING.md` "Studio mode"). The received files were cut into frames (`ffmpeg`, every third frame):

- **Quick mode**: a click on B put it on program at once in both files (a cut). B's video was not cued, so for 6 frames (200 ms) only its text stood on black until the video's first frame came.
- **Studio mode**: A cued in the preview and edited (green, new text) while B stayed on air: both files show B unchanged for the 20 s until the take. The window shows preview (blue frame) and program (red frame) side by side.
- **Fade** (1,000 ms, B to A): about 30 frames of cross-fade in both files, B's video still running underneath. **Slide** (1,000 ms, left, A to B): A pushed out to the left, B in from the right, neither leaking into the other output; B's video stood paused at 0.0 s while cued and started at the take (its counter reads 0 in the first frames).
- **Screen capture**: fades B→C→B, a cut to C, fades and slides C↔A: the same track (same id, `live`, one `getDisplayMedia` call), its frame counter running on through every transition.
- **Panic** (Cmd+Shift+P): a hard cut to "Be right back" in both files, the preview (A) kept.
- **9:16 encoder failing** (`qaFailOutput` twice): the first failure rebuilt it ("restarted after an error"); the second stopped only 9:16 (`degraded` `failed`), turned its destination off through J's path (status "off", receiver file closed at 136.0 s) and showed the line "Output 9:16 stopped (encoder failed again). Turned off: Local 9:16." with "Resume", while 16:9 went on unbroken (170.4 s, one file). "Resume" encoded 9:16 again and turned the destination on: a second 9:16 file of 21.7 s starting with a key frame. After the end both destinations were on again; the test keys were deleted.

Frame time (worker, ms per frame at 30 fps, budget 33.3; preview, program view and both outputs drawn each frame):

| Scenes | Steady | Fade 1,000 ms (avg / max) | Slide 1,000 ms (avg / max) |
|---|---|---|---|
| colour ↔ video | 10–13 | 13.5–14.4 / 20 (52 once, the first fade: render targets made) | 11.9–12.8 / 15 |
| screen ↔ colour | 21–22 | 22.8–25.7 / 30 | 21.1–23.1 / 29 |

Dropped frames: 2 per output over one fade with the screen scene, none in the others; 17 of about 4,600 over the whole run. The screen scene's higher steady time is its track's frame upload (package G), not the transition.

## Hotkeys (package L)

Every program action can have up to two keys, like OBS's hotkey settings. Code: `src/live/hotkeys.ts` (actions, key map, conflicts, runner), `src/live/ui/HotkeysPanel.tsx` (side section "Hotkeys" with the editing sheet), Rust `src-tauri/src/live/hotkeys.rs` and the command `live_hotkeys_set` (`commands/live_hotkeys.rs`, Live window only).

- **Actions**: Transition (studio mode) and Cut, studio mode on/off, panic, next/previous scene and scenes 1–9 by position (cued in studio mode, on program otherwise), go live / end stream, start/stop/pause recording, mute channels 1–8 of the mixer (by position), run sheet next/previous/take/clear (S3's controller, `contentControllerOf`), verse box show/hide and next/previous verse (E's Bible layers). Packages add their own with `registerHotkeyAction` (S8: the presenter and its clicker keys); the panel lists them in their group.
- **Defaults**: panic Cmd+Shift+P (Ctrl+Shift+P), run sheet next/previous PageDown/PageUp. Everything else starts unbound.
- **Recording a key**: click the key (or "+") and press the combination; Escape cancels. A key belongs to one action: binding it elsewhere moves it and the panel says from where. Refused, with the reason: Tab, Escape, copy/paste/cut/select all/undo/redo, close/quit/minimise/hide and app switching, and on macOS every shortcut of the app menu. Allowed with a warning: bare keys that lists, buttons and the canvas editor also use (arrows, Space, Enter, Delete, Backspace, F2, Home, End).
- **In the window** (the default): keys work while the Live Studio has the focus and no dialog is open. In a text field only keys with Cmd or Ctrl run an action (bare and Alt keys type); Space and Enter on a focused button press the button; a key a list or the editor already handled does nothing more; key repeat never fires an action twice.
- **System-wide** (globe toggle per key): registered with the OS through `tauri-plugin-global-shortcut` and works while another app is in front. Only keys with Cmd/Win, Ctrl or Alt, at most 32; the quick-lookup shortcut is refused. When the OS refuses one (taken by another app), it still works in the window and the panel says so. The registration belongs to the Live window: closing it unregisters all of them; screenshot mode turns them off like the quick lookup.
- **Saved** app-wide in the Live window's `localStorage` (`sozzini.live.hotkeys`), not per show: scene and channel keys go by position. A stored map is cleaned on load (unknown key forms, reserved keys and duplicates dropped; unknown action ids kept for packages that register later). "Reset" restores the defaults.
- Failures of an action (e.g. "go live" without a ready destination) go to the message line like a button's.

## Docks (package P)

The window is a set of docks like OBS's: every panel is a dock of dockview (the dock library of the workspace) that can be dragged to another side of a group, split off, tabbed with others, floated over the window, maximized, closed and opened again. Code: `src/live/layout.ts` (dock ids, presets, building and cleaning layouts, saved prefs), `src/live/ui/docks.tsx` (the dock list: body, icon, name, styling context of each dock), `src/live/ui/StudioLayout.tsx` (+ `.css`: the dockview host, top bar, layout popover, dock menu), `src/live/appearance.ts` (window scheme).

- **Docks**: "Preview and program" (toolbar, the views, status line, message line, stopped outputs; always open, locked, without a tab), Scenes, Layers, Properties (sources), Filters (package O), Audio mixer, Transitions, Controls (go live / end stream, record, studio mode, each with its hotkey; `ui/ControlsPanel.tsx`), Stats, Bible (verses), Studio content, Presenter, Cameras (devices), Output formats, Destinations, Recording, Library, Templates, Hotkeys, Screen capture. A panel mounts here through the dock list: a new panel adds a `DOCK_IDS` entry, a `DOCK_BODIES` entry, a place in each preset and its neighbours (`DOCK_NEAR`).
- **Panels never unmount** while the window is open. Each body renders once through a portal into an element of its own; that element moves into the dock's panel when the dock is open and into a hidden parking place when it is closed. Several bodies run things for the broadcast (the engine in the preview, hotkeys, the mixer, cameras, the run sheet, record polling), so closing, moving or floating a dock never stops them and a moved dock keeps its state. The video players and the session dialogs (`VideoSources`, `SessionPanel`) have no dock and stay in `LiveStudio.tsx`.
- **Presets** (top bar "Layout"): Standard (as in OBS: picture on top left, scenes, layers, mixer, transitions and controls below it, tab groups on the right), Bible and teaching (verses, presenter and content large next to the picture), Production (picture across the whole width, everything below), Compact (small screens: the picture and two tab groups). "Restore the standard layout" is the reset. Each preset holds every dock exactly once (tested).
- **Layout popover**: presets with a small sketch, the reset, a checkbox per dock (open/close) with a menu per open dock, "Lock docks", the appearance ("Dark studio", the default of PLAN §2.8, or "Like the app": light, cream, dark or evening as in the workspace). It is a dialog: Escape closes it and returns the focus to "Layout".
- **Dock menu** (right-click a tab, the "…" button of a group, the "…" of a dock in the popover, or Shift+F10 / the context-menu key on a focused tab): Show, Move to → dock → as a tab / left / right / above / below, Float or Dock again, Maximize or Restore, Close. With the tab strip's own keyboard handling (arrow keys between tabs, Enter/Space opens one, Delete closes one) every dock action works without a mouse. dockview announces opened, closed, maximized and floated docks in the UI language.
- **Lock docks** (top bar lock, popover, or a hotkey; OBS's "Lock docks"): no dragging, floating or closing; sizes still change. Hotkeys (group "Other", unbound by default): the four presets, reset, lock/unlock.
- **Saved** per computer in the Live window's `localStorage` (`sozzini.live.layout`: the dockview layout, the dock ids of the version that saved it, lock, appearance), half a second after the last change and when the window closes; not in the full backup (it fits this computer's screen; `fullBackupModel.ts` `SETTINGS_EXCLUDED`). Restoring cleans the saved layout (`cleanLayout`): only known docks, each once; no popout windows (the picture never leaves the window); the program in the grid, alone, locked; never maximized. A layout that fails these checks or dockview's own falls back to Standard and is forgotten (the lock and the appearance stay); so does a damaged value (floating or popout groups that are no list, a grid nested deeper than `MAX_GRID_DEPTH`), which never takes the window down (QA2 #1). A dock a later version adds (not in the saved id list) opens tabbed to its first open neighbour; a dock the operator closed stays closed.
- **Colours**: every dock surface comes from the window's `--c-*` tokens (tab strips, tabs, the empty area, borders, sashes, drop overlays, floating groups, dockview's context menu and drag compass), with `color-scheme` from the palette; nothing is left to dockview's light theme. Groups are cards with a 4 px gap; the active group and tab carry the accent. Motion (popover, preset switch, tab close buttons) is off with reduced motion.

## Stats (package P)

The Stats dock (`src/live/ui/StatsPanel.tsx`, figures in `src/live/stats.ts`) shows what OBS's stats dock shows, from what the studio already measures:

- **CPU**: load of the whole computer (all cores, the web engine runs in processes of its own, so the app's share alone would mislead), from the command `live_cpu` (`src-tauri/src/commands/live_stats.rs`: Mach host ticks on macOS, `GetSystemTimes` on Windows, `/proc/stat` on Linux; Live window only; a number, nothing else). Polled every second only while the dock is on screen (`ui/dockState.ts` tracks which docks are visible). Under 70 % green, under 90 % amber, above red.
- **Frame time**: the compositor's average and peak per frame against the budget of the fastest active format (33.3 ms at 30 fps); up to 60 % of the budget green, up to 90 % amber. **Frame rate** against the target. **Dropped**: share of frames the encoders dropped (lag), with the count; under 0.5 % green, under 2 % amber. The CPU and frame-time tiles draw the last minute as a curve.
- **Outputs**: one card per active or encoded format: size encoded now (smaller after the lag fallback), measured video bitrate (Rust counts each output's video bytes per second: `SessionStatus.outputs`, `live::session::OutputRate`) or the target off air, dropped frames and share, encoded frames, key frames, encoder queue, state (running, reduced, stopped, not encoding).
- **Destinations**: one card per destination of the session: state, sent bitrate, network drops, reconnects, send queue, bytes sent, time on air, the error while not live.
- **Recording**: time, average bitrate (bytes over elapsed time), size, free space, fragments the disk could not take. Off air (record only) the dock polls the session status itself; live it uses the status line's poll.
- **Transition**: the frame time of the last fade or slide (`stats.transition`).

## "On air" dock and dragging (package S9)

A workspace panel (`onair`, "On air"; palette and View › All panels like every panel) that mirrors the Live Studio's `live:state` and sends studio content to it over the S1 bridge. Code: `src/panels/onair/` (panel, view model, `useLiveState`, drag handle), `src/live/content/drag.ts` (payload, sources, pointer drags), `src/live/content/drop.ts` (drop reading, drop targets, the Live Studio window's targets).

- **Mirror**: phase (off, starting, live with a pulsing red dot, ending), program (the entry on air) and preview (the next entry: `live:state` has no preview of its own), the position ("2 of 7"), the run with document headings (`group.title`), past entries dimmed, the on-air row marked red (and kept in sight), the next one in the accent colour. Labels come from the Live Studio and are shown as text only. Closed Live Studio: a short note and "Open Live Studio".
- **Controls**: Back, Take, Next, Clear send `{ type: 'control' }` (the run sheet's own semantics, S3: Take puts the cued entry on air, Next goes to the next page or entry). They never open the Live Studio.
- **Drop targets** (dock and Live Studio window alike): "Show now" (`show`), "Play next" (`next`), "Add to the end" (`queue`); they appear while a drag of studio content is over the window, the one under the pointer lights up. A drop elsewhere on the dock queues. The dock confirms with a short line ("On air: John 3:16 (KJV)"), refusals say why.
- **What can be dragged**: a reader selection (the verses it covers, in the reader's edition: `data-live-edition` on the single reader, `data-version` on parallel columns); text that is only a list of passages ("Rom 8:28; John 3:16", DE/EN/PL forms) from anywhere → one verse entry per passage; own text from a text field or an editor → a text card (2,000 characters at most); a slide of a saved deck by its grip in the slide list (unsaved: "Save the deck first"); the studied word and the comparison by the grip beside their "On air" button (word card, compare card). The grip (`LiveDragHandle`, `src/panels/onair/DragHandle.tsx`) takes any run entries; a click on it queues them. The dock's field "Add a passage or text" takes the same typed passages and own text.
- **Content protection** (§13.4): what may go on air is decided when the drag starts in a workspace window (`installLiveDragSources`, one `dragstart` listener per workspace window), where it is known whether text is the user's own: a field or an editor, and never a selection that touches an embed (`[data-verse-embed]`, `[data-anchor]`, `contenteditable="false"`). A drop without a studio payload is taken only as passages, on the dock and the Live Studio window alike: a drop cannot tell text of another app from text another window of Studio shows (the prompter's verses, a work excerpt, a search hit), so dropped text never becomes a text card. Verses travel as references (the Live Studio falls back from protected editions as for every verse entry), quotes as references (the guard counts at the take, `live_quote`); payloads are cleaned with `cleanRunItem` on both ends, bounded (50 entries, 40 quotes, 256 KB) and carry no `group` (a dragged entry never replaces a document's entries). WebKit fills a drag's own data only after `dragstart` and only when the page wrote none, so the source reads the dragged text from the page, and a drag that gets a payload carries its text (and a selection's HTML) written by Studio; drags that get none are left alone.
- **Platforms**: macOS and Linux use HTML5 drags into the dock and onto the Live Studio window (the payload type crosses windows of the same origin, as tab drags do). Drags from other apps go to the file-drop handler on macOS (`dragroute.rs`) and never reach either. Windows: WebView2's file-drop handler takes HTML5 drops, so the grips start pointer drags there (a chip follows the pointer; drop targets react to `livedrop` events) — into the dock only; the Live Studio window offers no drop target on Windows, and selections cannot be dragged (the dock's field takes typed passages instead).
- **Live Studio side**: `startWindowDrops` (mounted with the content panel) shows the three targets over the window and applies a drop through `Receiver.local`: in turn with the bridge's messages, without a sequence number, and only once the show is loaded (a drop right after opening waits for it). Drags the Live Studio starts itself (its own lists) are ignored. Drops into a field or an editor (the dock's own field) are left to them.

## Open points for later packages

- **SW** (per-format bitmaps, done): `drawLayers` gets the format of the region being drawn (the output's, the displayed one for the preview region, the output's in a transition) and picks each bitmap source's picture of that format (PLAN §13.11).
- **K** (recording): record the program, i.e. the primary output's region (never the preview region, which is not an output); record-only mode can reuse the halted-output flow if its encoder stops.
- **L** (hotkeys) and **N** (templates): done, see "Hotkeys" below and `SHOWS.md` "Templates".
- **O** (video filters, done): a source's picture is filtered once in `drawPicture` and the filtered texture is drawn by every output, the preview and transitions alike. `Compositor.runFilters` restores the program, the bound target (a fade's `renderTo` or the canvas), blending, scissor and the viewport `Compositor.target` set, so a filter pass inside a transition draws back into the right target (`SHOWS.md` "Video filters").
- **P** (layout): done, see "Docks" and "Stats" above. The views sit in the program dock and size to it (a container query keeps 16:9, or two views and the "Transition" column in studio mode).
- **Quick mode and videos**: a video scene put on program without being cued shows its other layers for about 200 ms until the video's first frame (studio mode cues it, so a take shows it at once). Cueing the next scene of the run sheet in quick mode would close that gap.
- **Stinger** transitions (a video over the cut) are not in 1.0.0's scope yet; the transition kinds are a closed list in `model.ts` and `show.rs`.
