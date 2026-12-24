# Live Studio: recording (1.0.0, package K)

The Live Studio records the program into MP4 files, with or without a stream (like OBS). Plan: `PLAN.md` §12.2 and W11.

| Part | Where |
|---|---|
| fMP4 writer (boxes, SPS size) | `src-tauri/src/live/fmp4.rs` |
| Recorder (fragments, parts, pause, writer threads, disk space, names, folder) | `src-tauri/src/live/record.rs` |
| Tap in the session, record-only sessions, joining and ending a stream | `src-tauri/src/live/session.rs` (`start_encoding`, `attach_recording`, `join_stream`, `end_stream`) |
| Commands (Live Studio window only) | `src-tauri/src/commands/live_record.rs`, allow-list in `commands/mod.rs`; `live_start`/`live_stop` in `commands/live.rs` |
| Typed calls | `src/ipc/liveRecord.ts` (`liveRecordApi`) |
| Start, stop, pause, status poll, texts | `src/live/record.ts`; with a stream: `src/live/broadcast.ts` |
| UI ("Recording") | `src/live/ui/RecordPanel.tsx` |

## One encode, two uses

The recorder takes the encoded H.264 and AAC chunks the session receives in `live_push` (`Session::push_batch`), after the batch was accepted. The window encodes nothing extra. Each file gets the video of one output and the shared audio. So the file holds exactly what goes on air: in studio mode (package I, `STUDIO.md`) the program with its transitions, never the preview; the sound is the program mix of the audio mixer (package H).

- **Decoder configurations.** The worker sends the avcC and the AAC config only when they change. The session keeps the latest of each track, so a recording that starts while live gets them at once and asks for a key frame.
- **Start.** A file starts at the first key frame of its output. Audio before that is dropped, so picture and sound start together.
- **Timestamps.** The video timescale is 90 kHz. WebCodecs sends no B-frames, so the decode time is the presentation time. Each sample lasts until the next one; the last sample of a file gets the previous duration. Audio uses the sample rate as its timescale, 1024 samples per AAC frame. The window's AAC timestamps jitter by up to ±20 ms around that grid (seen in WebKit), so audio frames are laid end to end: each frame starts where the one before ended. Only when a timestamp drifts more than 100 ms from that point does the timeline follow it: later means a real gap in the sound (the frame before lasts until then), earlier means a repeated frame, which is dropped.

## Files

- **Container: fragmented MP4, own writer.** `ftyp` and `moov` (with `mvex`) come first, then one `moof`/`mdat` pair per fragment.
  - A fragment ends at every key frame (every 2 s), or after 4 s or 24 MB of video.
  - A crash or `kill -9` leaves a file that plays up to its last fragment.
  - A clean stop also writes the duration into `mehd` and an index (`mfra`) at the end, so players can seek at once.
  - **Disk full or write error.** The file is cut back to its last complete fragment first (a fragment the disk took only in part goes), then the index follows. Only a failed write cuts the file back (and a failed index again): a normal close does not truncate, since some network and FUSE mounts refuse it, which made every close there an error without an index. If the index does not fit either, the file ends after its last fragment. The duration in `mehd` and the final sync happen in any case, so the file plays and appears among the finished files. The recording stops with "write error".
  - QuickTime, VLC, `ffprobe` and `ffmpeg` read the files.

  **Why our own writer:** the fMP4 boxes for one H.264 track and one AAC track take about 650 lines with their tests (`fmp4.rs`). Crates like `mp4` or `muxide` would add a dependency and its licence for the same work, and still need the avcC/ASC handling we have anyway.
- **Writer threads.** Each file has its own writer thread with a queue of at most 64 fragments (two minutes) and at most 128 MB of them. At 51 Mbit/s, 64 fragments would be about 800 MB held in memory while an external disk hangs; the byte cap stops that.
  - A slow disk never holds up the encoder or the stream. A fragment that does not fit into the queue (too many, or too many bytes) is dropped and counted; the panel shows the count ("{n} parts could not be written in time."), so a gap in the file is never silent. A new part's file is opened only together with its first key fragment, once that fragment fits, so a file never begins without a key frame.
  - The **last fragment** of a stop is the exception: it waits for room in the queue (messages and bytes), bounded by the same 5 s the stop waits for the writers (`CLOSE_WAIT`), shared by all files. Every file gets its last fragment before any writer is waited for, so a slow first disk does not cost the second file its end. Only after that is it dropped and counted (logged; the stopped recording has no panel any more). A writer that ended (it panicked) is not waited for.
  - Written data is forced to the disk every 10 s and when the file closes.
- **Folder.** The default is `<videos>/Socinus Studio` (`~/Movies/Socinus Studio` on macOS). "Choose folder …" opens the system dialog in Rust; the choice is kept in `<app data>/live-record.json`. The window sees the folder only as a label (`~/Movies/…`).
- **Names.** `<YYYY-MM-DD> <HH-MM-SS> <show name>.mp4`, in the window's local time (`Live` for an unnamed show).
  - The show name is cleaned: letters, digits and a few safe signs, no leading dot, at most 60 characters.
  - With two formats, each name ends in its aspect (`… 16x9.mp4`, `… 9x16.mp4`).
  - An existing file is never overwritten: the new one gets ` - 2`, ` - 3` ….
- **Parts.** When the encoder changes its configuration (the lag fallback of package M makes 9:16 smaller), the file closes and the recording goes on in `… (2).mp4` from the next key frame. When the fallback stops an output (or its encoder fails again), its file has no more video; audio goes on into it. The output shows as stopped with a resume button: live in the transition panel (package I, `HaltedOutputs`), off air in the record panel. Resuming continues the same file from a key frame (the last picture holds over the gap). Going live while an output is stopped leaves its destinations off, as when it stops live; ending the stream turns them on again for the next one.
- **Finished files** reach the window as ids with name, size and duration. "Show in Finder / Explorer" reveals one by its id (`live_record_reveal`); only files of this app run qualify.

## Which formats

- The show's **active formats** are encoded: the ones on air, or off air the ones on in the formats panel.
- The recording takes the **primary format** (the first encoded one) by default. With "Every output format, one file each" it takes every encoded format, at most two. A single active format gives one file.
- The choice is saved with the show: `show.recording = { formats: 'primary' | 'both' }`.
  - It is optional and absent in older shows.
  - `checkShow` and `show.rs` keep only this field; a folder or path in a show file is dropped.

## Stream and recording independently

- **Record only.** Off air, "Start recording" makes Rust start a session **without destinations** (`Session::start_encoding`); then the encoders start.
  - The phase is `recording`. As on air, formats, microphone and scene collection stay locked.
  - Destinations do not start in this session: saving settings changes nothing, and `start_destination` refuses.
  - The stream path keeps its own check: `Session::start` still needs a destination.
- **Going live while recording.** `live_start` finds the recording's session and starts the destinations in it (`join_stream`). The stream must carry exactly the encoded formats. The encoders keep running.
- **Recording while live.** The recording joins the running session at the next key frame.
- **Ending the stream while recording.** `live_stop` ends the destinations only (`end_stream`). The encoders and the recording go on, and the phase goes back to `recording`.
- **Stopping the recording.** The files close. Off air, the encoders stop first (their last packets still go into the file), then the session ends. On air, the stream goes on.
- **Failures.**
  - The engine fails: stream and recording both end, and the files are closed.
  - The window closes: the close confirmation asks first (it names the recording while recording off air). Then the encoders stop and every batch still on its way reaches Rust before the session stops and closes the files, so the stream and the file end with the last seconds encoded (`flushForExit`; each destination still sends what is queued, at most 1.5 s). A page that does not answer the close request within 8 s is hung: Rust stops the session (files closed) and closes the window itself (`live/exit.rs`).
  - The app quits: after the windows' quit round, a running session holds the exit until the window has flushed the same way (`live:quit-requested` → `live_quit_ready`), at most 7 s; then the app exits and stops the session as before. A restart cannot be held.
  - A program update: "Install and Restart" asks while a session runs, before the download and again before the install and the restart if one began meanwhile. "Finish It First" goes back to the offer and goes on from there. "Restart Anyway" closes the Live Studio before the installer runs as a confirmed close does (`live:close-requested` with `true`, `live/exit.rs` `before_restart`); a window that has not closed within 14 s is closed by Rust.

## Pause

Pause drops everything that arrives until "Resume". Resuming asks for a key frame; the file goes on from it, with the timestamps shifted back by the length of the pause. The **timeline has no gap**: the file is shorter than the wall-clock time by the paused time. The elapsed time in the panel counts media time only.

## Disk space

| Free space | What happens |
|---|---|
| < 2 GiB at the start | The start is refused: "Not enough disk space to record (… free)". |
| < 5 GiB while recording | The panel warns ("Low disk space: below 1 GB the recording stops by itself"). |
| < 1 GiB while recording | The writer stops at its next check (every 2 s); the files are closed with duration and index. The window ends the recording and says the file is complete. |

The panel shows the elapsed time, the size of the files, the free space and the time left until the stop mark at the measured data rate (the encoder rates in the first 5 s). macOS and Linux use `statvfs`, Windows `GetDiskFreeSpaceExW`.

Only the writer threads ask the volume: when they start, then every 2 s, also while paused or waiting for a key frame. The status (`live_record_status`, polled every second) reads their last value and makes no system call. Reason: on a busy disk `statvfs` can block, and the status is read under the session lock that every `live_push` needs. When `live_push` falls behind for more than about 3 s, the window's push queue drops batches up to the next key frame (`backlog.ts`), and those are missing in the file too (seen once in the real app under heavy load: 37 s in a 10-minute run). The recording commands are `async` as well, so none of them runs on the main thread.

## QA hooks (debug builds only)

With `SOZZINI_QA_DIR` set (`src-tauri/src/qahook.rs`):

- `live-record-folder.txt`: an absolute folder path. "Choose folder …" takes it instead of opening the system dialog, then removes the file.
- `live-record-free.txt`: a number of bytes. While the file exists, it stands in for the free space at the start check, the writer's checks and the status, for the low-disk refusal and the stop at the mark.

## Store editions (later)

The Mac App Store sandbox needs `com.apple.security.files.movies.read-write` for the default folder. A folder the user picks needs `com.apple.security.files.user-selected.read-write` plus a security-scoped bookmark kept in `live-record.json`. `src-tauri/Entitlements.plist` has neither yet. On Windows the Microsoft Store build can write to the user's Videos folder without extra capabilities.

## Tests

- `cargo test --lib -- live::fmp4 live::record live::session commands::live_record`:
  - box layout and offsets, SPS sizes, `mfra`;
  - fragments from the first key frame, new parts, two files, pause without a gap;
  - the stop mark closes the file, existing files are never overwritten, names and folder setting;
  - with an in-memory disk instead of a file: the byte cap drops and counts fragments while the disk hangs and frees up when it is back; a disk that runs full mid-fragment leaves a file cut to whole fragments with `mehd` written and synced, with or without room for the index; the last fragment waits for a disk that comes back (for room in the queue and in the byte cap) and is dropped only at the deadline when it does not; two slow disks both get their last fragment within the shared deadline; a writer that is gone does not hold up the stop; a new part opens only with a key fragment that fits the byte cap; a disk that refuses to truncate still closes a healthy file with its index;
  - record-only sessions and joining or ending a stream.
- `cargo test --lib live::ffmpeg_tests -- --ignored --nocapture` (needs `ffmpeg`/`ffprobe`): real x264/AAC through a record-only session. `ffprobe` must report h264 1280×720 30 fps, AAC 48 kHz stereo, every frame, A/V start offset < 40 ms and the duration. `ffmpeg` must decode it without an error. A copy taken while recording must play up to its last fragment.
- `npx vitest run src/live/record.test.ts src/live/LiveStudio.record.test.tsx`: format choice, figures, error texts; record-only, going live while recording, recording while live, the stop at the disk mark, the refused start.
