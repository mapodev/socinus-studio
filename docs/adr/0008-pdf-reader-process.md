# ADR 0008 — The PDF text reader runs in a child process

- Status: accepted (2026-12-10)
- Decision by: QA 0.4.0 round 2 (finding R2-N2), design by the core fix agent
- Code: `src-tauri/src/modules/readers/pdf.rs` (`child`), `src-tauri/src/main.rs` (`--pdf-text`)

## Context

PDF books (module import) and manuscripts (reference auditor) are read with hayro, a pure-Rust PDF interpreter. A PDF is untrusted input. The release profile builds with `panic = "abort"`, so the `catch_unwind` around a page never catches anything there: one panic in hayro on a crafted or damaged PDF ends the whole app, and a content stream that loops keeps the import busy forever.

## Decision

- hayro runs only in a child process: the app binary started again with the hidden argument `--pdf-text <mode> <first page> <path>` (`main.rs`, before anything else starts — no window, no plugins, no content packages). Modes: `meta` (title, author, subject), `pages` (page texts and outline, for books), `audit` (page texts for the auditor).
- The child writes one JSON line per message to stdout, each behind a marker (`\x01pdf:`; other output is ignored): a head (page count, metadata, outline), then one line per page (`text, truncated` or "cannot be interpreted"), then `done`, or an error (`encrypted`, `corrupt`, `limit`, `too-large`, `empty`).
- The parent (`child::run`) bounds every line (8 MiB) and the whole output (2 GiB), and stops the child when nothing arrives for 60 s. When the child ends early (crash, abort, stall, a line out of bounds) the page it was on is lost and a new child continues after it, at most 8 times per file; without a head the file counts as damaged. stdin and stderr are closed; on Windows the child gets no console window. A child still running when the parent stops is killed.
- The child reads the file itself through `modules::read_source` (regular file, at most 1 GiB).
- In unit tests the test binary is the child: `child::spawn` runs the test `pdf_child_entry` with the arguments in an environment variable; tests inject an abort or an endless loop on a chosen page.

## Rejected

- *`panic = "unwind"` in release*: a larger binary and slower code for the whole app, and it still does not stop an endless loop or a stack overflow.
- *A thread with a timeout*: a thread cannot be stopped, an abort still ends the process.
- *A separate helper binary*: one more file to sign and ship on six targets; the app binary already carries hayro.

## Consequences

- One process start per file (and per lost page); a few milliseconds against seconds of interpretation.
- Memory of a hostile PDF is the child's; the operating system ends it before the app suffers. A hard memory limit (`setrlimit`) is not set, since macOS does not enforce `RLIMIT_AS`.
