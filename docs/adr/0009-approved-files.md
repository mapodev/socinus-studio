# ADR 0009 — One approval list for files the UI hands to Rust

- Status: accepted (2026-12-11)
- Decision by: import QA 0.4.0 (night 10./11.12.), after a tester report on 0.3.1 (Intel Mac)
- Code: `src-tauri/src/commands/approved.rs`, `src-tauri/src/windows.rs` (drops), `src-tauri/src/commands/{personal,modules,audit,pack,bookbuilder}.rs`, `src-tauri/src/deeplink.rs`, `src/panels/mybooks/requests.ts`, `src/app/dropClaims.ts`

## Context

Since 0.3.0 the commands that read a file the UI names (`books_create`, `books_update`, `modules_stage`, `audit_scan`, `audit_export`, `pack_preview`) read a path only if Rust approved it in the same run: chosen in a dialog Rust showed, dropped onto a workspace window (Rust sees the drop), opened with the app by the OS, or written by the app for the user. A script in the web view therefore cannot make Rust read an arbitrary file.

The approvals lived in four lists (personal books 64 paths, modules 256, auditor 32, study packs 16). Each list filtered by its own file kinds when a path was approved and compared the requested string byte for byte with the stored path.

A tester on 0.3.1 could not import a single document: both "My books › Add file …" and dropping `.docx`/`.txt` files from Finder (folders such as `ARTIEKLN UND BÜCHER/…/Trinität`, names such as `Studium Trójcy Świętej – notatki do wystąpienia.docx`) ended in `books_create failed: [module:pick] choose the document again`.

What we found (debug build with tracing, simulated Finder drops through the web view's own drag methods, restart with the same data):

1. **One-shot requests were saved with the session.** The shelf took its requests from the panel parameters: `drop` (the absolute paths of the dropped files), `add` (open the dialog) and `paste` (book from the clipboard). The workspace saves those parameters (`sozzini.layout.current`, session files, and with 0.4.0 the sync). On every start, and whenever the panel was mounted again, the shelf replayed them. Old drops went to `books_create` with paths from an earlier run, which are not approved, so the shelf showed `[module:pick]` for files the user had not touched. Reproduced with a debug build: after a drop of `…/Trinität/NT Die Formen des Gestzes.docx` and a restart on the same data, the shelf showed, without any user action, the tester's message "NT Die Formen des Gestzes.docx: Bitte die Datei erneut auswählen oder auf das Fenster ziehen." and the log `file not approved in this run (0 approved, absolute: true)`. In the same run a remount imported the same drop twice. A saved `add` opened the file dialog by itself, and a saved `paste` turned the clipboard into a book again. The saved session also carried the full paths of the user's files.
2. **A string match is fragile.** macOS stores names as it receives them. Names typed in Finder are decomposed (`Trinita` + U+0308). The same file can be named composed or decomposed, through `/private`, through a linked or iCloud folder, or in another case. The approval held only if exactly the same bytes came back. In our build the Rust → web view → Rust round trip kept the bytes: the traced drop of `…BÜCHER/…/Trinität/…` was approved and found again. Even so, any re-encoding on the way (another WebKit, another OS version, a path rebuilt by the UI) would silently lose the approval, and the user can do nothing about it.
3. **A dead end.** When a path was not approved, the only way out was the message "choose the file again". The shelf had no button for that.

## Decision

- **One list** (`commands::approved`, at most 1,024 paths per run, the oldest fall out) for every command that reads a file the UI names. It is filled only on the Rust side, from:
  - a dialog Rust shows (`books_pick`, `books_pick_many`, `modules_pick_files`, `modules_pick_folder`, `audit_pick`, the study-pack dialog);
  - a drop onto a workspace window (`windows::on_window_event`). Tauri emits the drop to the web view and calls this listener in the same main-thread step, and IPC requests are also taken on the main thread, so a command about the drop always finds it approved;
  - a file the OS opened with the app (`deeplink`);
  - a file the app wrote for the user (the book builder's Markdown copy).
- **Each command takes only its own kinds of file.** The filter runs at lookup, on the approved path: personal books use `is_book_file`, the auditor `is_manuscript`, study packs `.sstudy`, and modules accept any kind (the content decides).
- **A requested path matches by what it names, not by its bytes.** The order is:
  1. the same string;
  2. the same normalised key: NFC, `/` as separator, no `.` components, no doubled or trailing separators, no Windows verbatim prefix, and on macOS and Windows the case folded;
  3. the same canonical path (links resolved);
  4. the same file (device and inode).

  Approving never touches the file system: a drop is handled on the main thread, and a network or iCloud folder may be slow. Steps 3 and 4 use the file system only when steps 1 and 2 found nothing, and only within narrow limits:
  - the requested path is local, never a network share (`\\server\share`, `//server/…`), so a script cannot make Rust contact a server (on Windows that would also send the user's credentials);
  - only approved files with the same file name (compared by key) are considered, so a script cannot use the lookup to ask whether some other file exists.

  A path that names nothing matches nothing. The command then reads the **approved** path, never the string it was given. A miss is logged without the path.
- **Never a dead end.** When a path is not (or no longer) approved, the UI opens the Rust dialog again at that file (`approved::start_at`). The `hint` sets the folder and preselects the file:
  - macOS: the open panel is pointed at the file itself, which selects it (open panels ignore a preset name);
  - Windows: the file name box;
  - Linux: the folder only.

  The dialog preselects only a file of a kind it opens (a book for the shelf, a manuscript for the auditor, a `.sstudy` pack, a module file); any other hint only sets the folder. A relative hint, or one on a network share, changes nothing. A hint is never read and never approved by itself. One click on "Open" adds the file. This holds for the shelf, the new-book form, updating a book from another file, the module import queue, the reference auditor and study packs. The shelf's "Add file …" takes several documents at once; the module queue asks once per run, not once per file.
- **Requests to the shelf live in memory.** `requestShelf` keeps them in a per-window queue that the shelf takes from once. They are never stored in panel parameters, and parameters left by 0.3.x (`drop`, `add`, `paste`, `nav`) are removed when the shelf mounts. A manuscript dropped while the reference auditor is visible is claimed by the auditor (`dropClaims`) and not also turned into a book.

## The security property, restated

A script in the web view cannot make Rust read a file the user did not choose, drop or open with the app (or that the app did not write itself):

- the list grows only from Rust-side events; a lookup never adds to it;
- every kind of match (key, link, inode) returns an approved path, so the file read is always one the user approved;
- a hint only decides where the dialog opens, and the user still has to choose.

What remains: a script can open a dialog at a file of the right kind in a folder it names, so a user who clicks "Open" without looking adds that file. This is the same risk as any dialog the app shows, limited to files the command takes anyway.

A failed lookup returns the same error whether or not the requested path exists. Sync keeps its own list (`commands::sync`): it holds folders chosen as write targets and canonicalises them on approval, which is right for targets the app writes into.

## Rejected

- *Tickets instead of paths* (as the save dialog's `SaveTickets`): Tauri's drop events carry paths, and the UI needs paths anyway (names, routing by type, a hint for the dialog). Matching by what a path names gives the same protection.
- *Canonicalising on approval*: this touches the file system on the main thread during a drop, and a canonical path does not settle the Unicode form of the string the UI sends back.
- *Unicode normalisation alone*: this misses `/private`, links, iCloud folders and case.
- *Keeping the requests in panel parameters and clearing them after use*: a crash or a session saved in between still replays them, and the session would still carry the paths.

## Consequences

- A personal book, module or manuscript can be added from a dialog, a drop or the menu even if the path comes back in another spelling. After a restart, a file the UI still remembers can be added again with one click.
- One bound for all readers: a drop of hundreds of files no longer pushes the shelf's own choices out of a small list.
- A file approved for one reader can be read by another reader that accepts its kind (the module import accepts any kind). For example, a document dropped for the shelf may also be scanned by the auditor. Either way it is a file the user chose, dropped or opened with the app, or one the app wrote.
- The fix is in the 0.4.0 binary and in the shelf; nothing is migrated. When the shelf first mounts in 0.4.0, it removes the `drop`/`add`/`paste`/`nav` parameters a 0.3.x session saved. Users on 0.3.x get the fix through the updater only if the release lists their platform. For Intel Macs this means `darwin-x86_64` in `latest.json`; without it they see only the notice that opens the download page.

## Addendum: in-app drags (2026-12-11)

Tauri's drop handler answered every drag over a web view, so on macOS WebKit never saw one: no HTML5 drag event reached the page, tabs could not be dragged between groups or windows, and lists could not be reordered. `src-tauri/src/dragroute.rs` now routes per drag. A drag with a source in the app's own process (`NSDraggingInfo.draggingSource` is non-nil only then: tabs, list rows, the context rail) goes to WebKit. Every other drag (Finder, other apps) goes to wry and Tauri as before, so file drops still raise `WindowEvent::DragDrop` and are approved here. In-app drags carry no files from outside and approve nothing. AppKit sets the source, and another process cannot set it, so a file drop cannot take the in-app route. The release flow "drop" (`scripts/release/ui-flows.mjs`) checks that file drops still work. On Windows the handler replaces WebView2's drop target, so tabs use dockview's pointer-event dragging there (`src/app/windows/tabDrag.ts`). Linux (WebKitGTK) already let non-file drags through.
