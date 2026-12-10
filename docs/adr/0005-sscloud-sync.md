# ADR 0005 — Sync through one `.sscloud` file, merged as a state-based CRDT

- Status: accepted (2026-12-09), revised the same day after three independent reviews (SPEC §15, deviations 17–30)
- Decision by: owner (single sync file through the user's cloud provider, no cloud APIs, optional encryption, 2026-12-09); format details by the lead in the S0 spec
- Spec: `docs/sync/SPEC.md` (format 1), `docs/sync/catalogue.json`, vectors `docs/sync/vectors/`, reference checker `scripts/sync-vectors/` (`check.mjs`, `ref.mjs`, `sim.mjs`)
- Counterpart: Socinus Bible ADR 0102 (German), which vendors the spec with a recorded SHA-256

## Context

Studio 0.4.0 and Socinus Bible 1.1.0 should share user data (bookmarks, highlights, notes, documents, plans, memory verses, prayer lists, settings, …) between desktops, phones and tablets. The owner fixed the constraints:
- transport is the user's own cloud folder (Dropbox, OneDrive, iCloud Drive, Google Drive, Nextcloud); no cloud APIs, no OAuth, no app registrations, no server;
- one sync file in an own format for all platforms; desktops also merge the provider's "conflicted copy" siblings;
- sync everything possible, but no protected text in the file, ever;
- encryption optional, off by default.

Cloud providers are unreliable file movers: they lose concurrent uploads, create conflicted copies, serve stale local copies, roll back, hand out half-downloaded or 0-byte files, and (Android SAF `w`) leave trailing bytes. Device clocks can be wrong by days or years. Phones run no background work.

## Decision

- **One file `*.sscloud`, full state per write.** Magic and major byte, a canonical JSON header, raw-DEFLATE chunks of canonical JSONL (one or more parts per entity) each with its own SHA-256, an end mark; bytes after the end mark are ignored. A file is valid only when every hash, tag and the end mark check out; an invalid file is never merged and never overwritten (except through an explicit Repair).
- **State-based CRDT.** Every record is `{id, del, dh?, f, ak?, b?}` with field states `{v, h, o?, pb?, m?}` stamped by a hybrid logical clock bounded at 2100. The merge is a field-wise join (counter class first, then last writer by stamp, max/min counters, a delete register whose stamp also covers older field values, grow-only acknowledgement sets on tombstones). A field's kind never changes. Values a delete covered come back after a revive from the pre-merge mirror at a deterministic stamp (`h = dh`, original stamp `o`). It is commutative, associative and idempotent, so lost, duplicated, stale and reordered reads cannot make devices diverge; a writer whose upload was lost re-adds its state on the next cycle.
- **Missing never means deleted.** Deletes are tombstones; a record a file lacks is a lost write and is written back. Tombstones are dropped only at a per-entity hard cap, once every active device has acknowledged the tombstone itself (`ak`, carried in the file), and a device that returns after such a drop asks the user.
- **Causal local stamps taken at capture time, per changed field, with a 24 h clamp,** so neither an offline device nor a skewed clock can win against later edits or pull other clocks forward.
- **Text conflicts keep both texts:** for user-written text fields the newer value wins and the older one becomes a conflict copy with a deterministic id; a delete against a text the deleter never saw (the tombstone records the texts it had seen with their bases, `bt`) also keeps the text as a copy.
- **Content protection by construction:** anchors carry addresses and a whole-unit text check only; a protection check refuses records with text in anchors, protected embeds, slides or quote blocks, when a local change is folded and on receipt. Free editions come only from `catalogue.json`, and every protection rule is frozen per format major, so all devices refuse the same records; refused records do not count for the write decision, so refusing and keeping devices reach quiescence.
- **Encryption (optional):** PBKDF2-HMAC-SHA256 (600,000 iterations, NFC passphrase) → AES-256-GCM per chunk with the entity in the AAD, plus an HMAC over the canonical header. Platform crypto only (Rust crates, CommonCrypto/CryptoKit, `javax.crypto`). Each device fixes the expected encryption (`salt`, `iter`, `keyCheck` or plaintext) when linking; a file or sibling with other encryption is never merged (`E_DOWNGRADE`), and encryption changes only through "Start over".
- **One spec, shared vectors.** The spec lives in this repository; both apps run the same vectors. A Node reference checker proves the vectors consistent, including multi-device scenarios over a simulated provider.

## Alternatives rejected

- **A folder with one journal file per device** (revision 1 of the plan): no write conflicts, but more files to place, coordinate and garbage-collect on every provider, and phones would have to enumerate folders, which iOS file providers and Android SAF make slow and fragile. Rejected by the owner on 2026-12-09 in favour of one file.
- **Direct cloud APIs (Dropbox, Google Drive, Microsoft Graph, CloudKit) or an own server:** OAuth app registrations, review, secrets, rate limits, a server to run, and the user's data passing through our code paths. Excluded by the owner (M2).
- **An operation log instead of states:** needs causal delivery and compaction, and a lost upload loses operations; full states make every write self-sufficient.
- **Character-level CRDT for text (Yjs/Automerge):** large dependencies on both sides, document formats differ (ProseMirror JSON vs. plain text), and the history would grow the file. Concurrent edits of one text are rare; conflict copies are honest and cheap.
- **Hooking the apps' write paths instead of triggers:** the app has about 30 writer modules and Studio several import, undo and migration paths; triggers catch all of them.
- **Argon2id in JavaScript for the passphrase:** slow on Hermes and not in the platform crypto of iOS and Android; PBKDF2 at OWASP strength runs natively in about a second, once per linking.
- **`expo-file-system` only on the phone:** it keeps no iOS bookmark, does not coordinate, and its iOS picker returns a temporary copy; a small native module is needed.
- **Age-based tombstone compaction (30 days):** dropping values from old tombstones made the merge order-dependent; tombstones now never carry values at all.
- **Acknowledgement by file revision (`dr`/`ackRev`, first draft):** revisions are not unique after a lost write, so a tombstone could be dropped before a device had it, and the deleted entry came back. Replaced by per-tombstone acknowledgement sets.
- **Stamping local changes when they are folded (first revision):** a device whose reads failed for days stamped old edits with the day it came online and beat newer edits of others.
- **A graveyard chunk of 8-byte id hashes (review proposal):** a hash without its stamp cannot be ordered against a later revive, which breaks associativity; with stamps it is just a tombstone.
- **Repair from the local row with a fresh stamp (first draft):** a stale device could re-stamp an older value above a newer one; repairs are now deterministic and keep the original stamp.

## Consequences

- Each sync with local changes rewrites the whole file (about 50 KB for a typical user, 2.5 MB for a heavy one). The format allows reusing unchanged chunks byte for byte (AAD without `rev`, parts of ≤ 4 MiB), but **Studio 0.4.0 does neither**: every write encodes every chunk, and every read inflates, checks and merges every chunk (merging is idempotent, so this is only a cost). A reader-side cache of merged chunk hashes was promised in the first version of this ADR and is not implemented: skipping a chunk would leave its records out of the decoded file state, which the write decision (§9.1 step 9), the absence rule and the drop adoption (§5.7) compare against, so a cache needs a state that knows which records each skipped chunk holds. Measured cost without it: `tests_db::heavy_user_db_cycle_timings` (2.5 MB file) reads and decodes outside the database lock.
- Each device keeps a mirror of all records, including entities it has no UI for, in its `user.db` (Studio V14, app step 12).
- Projection must be stable (a value applied from sync must not come back as a local change); every lossy mapping needs a round-trip test.
- A delete concurrent with an edit of a revivable field resolves to the edit; the holders of the covered values repair them deterministically. Reordering (`position`) never revives.
- With three or more devices editing one text concurrently, a conflict copy can be spurious; it is never missing.
- Passphrase loss means the encrypted file cannot be read; the devices keep their data and can start a new sync file.
- **Passphrase storage on the desktop (decided in S4, 2026-12-09; Linux revised 2026-12-10):** outside `user.db` and outside every backup, so a restored or copied database never carries it. macOS: login keychain; Windows: Credential Manager; Linux: Secret Service over D-Bus (GNOME Keyring, KWallet; `keyring` with the pure-Rust `secret-service`/`zbus` backend). Only when the store is unavailable (no Secret Service running, a refused or locked store) a file `sync-secret.json` in the app data folder, created with mode 0600 from the start and excluded from Time Machine. The derived keys are cached in memory per passphrase and salt, never written. The Linux backend was cross-checked (`cargo check --target x86_64-unknown-linux-gnu -p keyring`), not yet run on a Linux desktop.
- **Plaintext sets have no integrity against writers.** Without a passphrase there is no MAC: anyone who can write the folder can add, change or tombstone records, and every device merges them. The Settings warn about this for unencrypted sets (no shared folders). As a local guard, not part of the format: a merge in which other devices' tombstones would delete more than 100 live records at once holds those deletes (the rows stay, the mirror and the file are unchanged) until the user keeps the entries (they are captured again and revive everywhere) or applies the deletes. The absence rule is unaffected: a missing record never deletes anything.
- **Siblings are judged by their whole bytes (2026-12-10, SPEC §9.2 lifecycle, deviation 32).** Studio keeps per session what it knows of each conflicted copy: new, waiting (could not be read, still arriving, online only), refused (will not merge as it is), merged, retiring. Transient failures are retried with backoff in the same session, also when the copy changes under its name; only copies that cannot merge as they are, or whose invalid bytes stayed the same for 10 minutes, stop the retries, and they stay visible in Settings › Sync and are looked at again when they or the set's context change. Renames check the bytes first and again under a fresh sibling name before the retired name, never delete a sibling unread and are retried without rewriting the file; sibling reads have their own I/O slot, so a copy that still downloads never holds up the main file. The memory is not stored: a restart reads every sibling again, which merging tolerates. Before, a copy that was read once while incomplete was recognised by its first megabyte and stayed unmerged until the next start (R3-1).
- Implementations: Rust core S1 (`src-tauri/src/sync/`), TypeScript core A1 (app `packages/sync-core/`), both green on all vectors; interop harness X1 runs Rust and Node on one file.

## Open

- `app.*` preference keys and value schemas, and the app's plan id charset, to be confirmed by the app package A3.
- Provider behaviour per platform (A-SPIKE on real devices) fixes the guides and the write mode per provider.
