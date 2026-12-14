# ADR 0001 — Export rule v2: many quotes per document

- Status: accepted (2026-12-07)
- Amended 2026-12-14: RNT1630 is no longer protected, see [ADR 0010](0010-rnt1630-free.md). The RNT-specific rows and text below describe the original decision; the guard now covers works, footnotes and glossaries only.
- Decision by: owner („Viele, auf jeden Fall viele Zitate“)
- Code: `src-tauri/src/guard/policy.rs`, `src-tauri/src/guard/throttle.rs`; TS mirror `fitToGuard`/`planQuotes` in `src/panels/slides/generators.ts`

## Context

Rule v1 (ported from `exportPolicy.ts` of the Socinus Bible app) allowed protected text from exactly **one** frame per export action: one chapter of the Racovian NT 1630 or one section of a work. That fits copying or sharing a single passage, but not the documents Socinus Studio builds — Bible studies, sermon handouts, note exports, slide PDFs and Markdown files. A Bible study on John 1 with twelve Socinian voices printed one of them and kept eleven as "reference only".

Content protection stays non-negotiable: no function may hand out whole works, and no amount may be unbounded.

## Decision

Per export action (one `guard::check_export` call; a document export is one action):

| Limit | Value | Constant |
|---|---|---|
| Distinct frames (RNT chapters + work sections) | **40** | `MAX_FRAMES` |
| Per RNT chapter (obsolete, see ADR 0010) | 12 verses, 1,500 characters | `RNT_VERSE_LIMIT`, `RNT_CHAR_LIMIT` |
| Per work section | 1,200 characters (several non-contiguous quotes allowed) | `PROTECTED_QUOTE_LIMIT` |
| Protected characters in total | **30,000** | `TOTAL_CHAR_LIMIT` |
| Share of one work (or one RNT book) | **25 %** of its protected characters | `WHOLE_SHARE_PERCENT` |

- Sources are taken in request order; what exceeds a limit is dropped, a work quote crossing a limit is cut at a word boundary (`truncated`). A cut that would leave fewer than 24 characters drops the quote instead (`MIN_CUT_CHARS`).
- The same frame met again in another source counts once toward the 40 frames; its characters add up within the frame's limit. A verse repeated within one action is counted once.
- The share cap needs the length of the whole: `Lookup::whole_len(Whole::Work | Whole::Book)`, in the app a `SUM(length(...))` over the work's blocks or the book's verses (≈ 1 ms per work on the real package). Unknown length grants nothing (fail closed).
- Every grant carries **one citation per frame** (`ExportGrant::citations`, `FrameCitation::Work { workId, sectionId, blockIds, citation }` / `FrameCitation::Rnt { version, chapter, canonIds, citation }`), so exports print a source line next to each quote. `citation` (all sources joined) stays for single-passage consumers.

### Rate limit

Units stay 600 protected characters. Windows: **300 units per hour, 1,000 units per day** (`EXPORT_WINDOWS`).

- A typical document with 40 quotes of ~400 characters (16,000 characters, 27 units) exports eleven times an hour; a maximal 30,000-character document (50 units) six times.
- Per day at most 600,000 characters. Rule v1 (40 units per hour) allowed 960 units in 24 full hours, so the daily ceiling against bulk export is unchanged while real documents get 7.5× more per hour.
- Real package (217 works): median 65,000 characters, 90th percentile 918,000, largest 2.0 million. Every work above 600,000 characters cannot leave in one day even when an attacker spreads requests over all sections; together with the 25 % share cap a small work needs at least four separate actions, each with at most 1,200 characters per section.

### State file

The HMAC-protected `guard.state` payload moves from `v: 1` to `v: 2`. Version-1 stamps use the same unit and are restored unchanged. The v1 strictest state (every counter one stamp at its cap, export at the old 40) is translated to an export stamp at the new hour cap at the same time, so the old one-hour penalty keeps its length instead of becoming a day. A tampered or unreadable file still saturates every counter; for exports this now lasts the longest window (a day).

**Mirror (security review 2026-12-07).** A missing state file counts as fresh (a first start, or a file from another content build cannot be told apart from a deleted one), so deleting `guard.state` used to reset every counter. The counters are now also written to a second copy in the user cache directory (`<cache dir>/<app identifier>/counters.bin`, `throttle::mirror_path`), with the same envelope and MAC. Loading reads both and keeps every stamp as often as the copy that has it most often; a tampered copy gives the strictest state. Deleting one file therefore changes nothing. **Accepted risk:** deleting both files (or the whole app data and cache folders) still resets the counters. Further copies (keychain, `user.db`) were not added: `user.db` is restored from backups and synced, and the keychain would prompt the user; the remaining gap only buys a fresh budget for a user who already knows both locations, and the per-action limits stay in force regardless.

## Consequences

- Study, sermon and note exports (Markdown via `user_export_quotes`, PDF via `pdf::data` `Gate`) print all quotes verbatim with their own citations as long as the document stays within the limits; tests: `bible_study_exports_many_socinian_quotes_verbatim`, `study_handout_prints_many_socinian_quotes_verbatim` (12 quotes from 12 works).
- Slide decks may hold quotes from several sections (`planQuotes`, `MAX_DECK_QUOTES` = 6); `applyGrant` gives a granted quote without source line the guard's section citation.
- Very short RNT books are capped by the share rule: Jude (3,839 characters) gives at most 959 characters per action, Philemon and 2/3 John similarly. Rule v1 allowed a whole short book in one action.
- The TS mirror cannot know work lengths, so the 25 % cap is left to the guard; the export then reports `truncated`.
- The UI text "reference only" no longer speaks of "one section per document" but of the export limit.

## Rejected alternatives

- **Raise the per-action character limit only** (one frame, more characters): does not give quotes from different works, which is what documents need.
- **No total cap, only frames**: 40 sections × 1,200 = 48,000 characters plus 40 chapters per action, without an upper bound across frames of one work.
- **Day window 1,500 units** (first proposal): 900,000 characters per day, more than rule v1 ever allowed per day, and above the 90th-percentile work size.
