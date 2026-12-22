# sscloud format 1 — sync through one file

- Status: normative, format 1.3 (1.0 of 2026-12-09, revised after three reviews the same day; minor 1 of 2026-12-11: `lastRead`, two pref keys, §7.6; minor 2 of 2026-12-17: own cross references and chains both ways, §7.7; reading progress both ways with per-device readings, §7.8; pref key `app.quickCopy`; amendment of 2026-12-20: reading plans both ways, §7.10; minor 3 of 2026-12-21: the audiobook entities both ways with the timeline rule, §7.11, and the reading plans of §7.10)
- Applies to: Socinus Studio 0.4.0 and later, Socinus Bible 1.1.0 and later
- Decision record: [ADR 0005](../adr/0005-sscloud-sync.md)
- Machine-readable parts: [`catalogue.json`](catalogue.json) (entities, fields, merge kinds, types, prefs)
- Test vectors: [`vectors/`](vectors/), checked by `node scripts/sync-vectors/check.mjs` against the reference implementation `scripts/sync-vectors/ref.mjs` (codec, merge, checks) and `scripts/sync-vectors/sim.mjs` (sync cycle, provider simulation)

The key words MUST, MUST NOT, SHOULD, SHOULD NOT and MAY are used as in RFC 2119. Every MUST rule is meant to be checkable: either a vector exercises it, or the rule names the observable result. Where this text and a vector disagree, that is a bug in one of them; fix it, do not implement around it.

## 1. Overview

Each device keeps a **mirror**: the canonical state of every synced record it knows, including records of entities it has no UI for. The **sync file** (`*.sscloud`) holds one such state. A device reads the file, merges it into its mirror, applies the result to its own tables, and writes the merged state back when the file lacks something. The user's cloud provider moves the file; there is no server, API or account.

The state is a **state-based CRDT**: every record is an element of a join semilattice, and the merge is the join. Merge is commutative, associative and idempotent (vectors `merge-*`), so the order and number of reads do not matter. Because every write carries the writer's whole state, a write that the provider loses or overwrites is repeated by its writer on the next cycle (§9.4). Deletes are records too (tombstones), so a record missing from the file never means "deleted" (§5.6).

Terms:
- **device**: one installation of Studio or the app, identified by a `deviceId` (16 lowercase hex, random at linking).
- **sync set**: all files and devices that share a `syncId` (32 lowercase hex, random at creation) or one of its `aliases`.
- **record**: the state of one entity instance, identified by entity name and `id`.
- **field state**: `{v, h}` plus optional `o`, `pb` and `m` (§5.1).
- **stamp**: an HLC string (§4).
- **writable state**: the mirror minus records held by a returning-device prompt (§5.8).
- **Unicode terms**: a *code unit* is a UTF-16 code unit; a *character* is a Unicode scalar value; *NFC* is Unicode Normalization Form C of the Unicode version the platform ships (all strings this spec normalises are user passphrases and file names, where newer characters are rare; implementations MUST NOT normalise any other string); *whitespace* is the set matched by ECMAScript `\s` (§11.2).

## 2. Scope

Synced: everything in the entity catalogue (§7.3) and the preference whitelist (§7.4). Never synced (§7.5): content, key material, guard counters, own books and imported modules (M6), machine-local settings.

## 3. Canonical JSON

Rust and TypeScript MUST produce byte-identical text for the same value, because hashes, ids and the header MAC are computed over it.

### 3.1 Encoding

The canonical encoding `canon(v)` of a JSON value is:
- `null`, `true`, `false` as written.
- **Numbers:** only integers `n` with `|n| ≤ 2^53 − 1`, written in decimal without sign for zero, without leading zeros, fraction or exponent. Any other number has no canonical form. Fractional quantities are stored as scaled integers (`easeMilli`, `ratePct`, `rateMilli`).
- **Strings:** the encoding of ECMAScript `JSON.stringify`: `"` and `\` escaped as `\"` and `\\`; U+0008, U+0009, U+000A, U+000C, U+000D as `\b \t \n \f \r`; other code points below U+0020 as `\u00XX` with lowercase hex; everything else (including U+007F, U+2028, non-BMP characters) as literal UTF-8. `/` is not escaped. A string containing a lone surrogate has no canonical form. Strings are never Unicode-normalised.
- **Arrays:** `[` elements joined by `,` `]`, order kept.
- **Objects:** `{` members `canon(key):canon(value)` joined by `,` `}`, sorted by key in **UTF-16 code unit order** (the order of ECMAScript `Array.prototype.sort` on strings, *not* the code point order of Rust's `str::cmp`; for example `"z"` < `"😀"` < `"ﬁ"`, because the surrogate U+D83D sorts below U+FB01). Duplicate keys have no canonical form. Every other ordering by "string order" in this spec (ids, stamps, tie-breaks of §5.3) is the same UTF-16 code unit order; for the ASCII strings that stamps and ids are, it equals byte order.
- No whitespace anywhere.
- Nesting depth: a value nested deeper than 64 arrays/objects has no canonical form; 64 is allowed. A parser MUST enforce this limit while parsing (not after), so that a deeply nested line cannot exhaust its stack.

Vector: `canon-basic` (values, canonical text, SHA-256 of the UTF-8 text).

### 3.2 Parsing rule

Every record line (§6.3) and the header (§6.2) MUST be byte-identical to `canon(parse(text))`. A reader MUST check this by re-encoding; this one rule rejects whitespace, `1.0`, `1e3`, `-0`, escaped characters that need no escape, uppercase hex escapes, unsorted and duplicate keys (a JSON parser keeps one of them; the re-encoded text then differs).

All failures of this section have the single code `E_CANON` (vector `canon-reject`): no JSON, a number without canonical form, a lone surrogate, too deep, non-canonical text. One code, because parsers report these cases differently (serde_json rejects a lone surrogate escape while `JSON.parse` accepts it; one parser fails on depth where another fails on the number), so finer codes could not be made identical across implementations. Inside a file every such error surfaces as `E_RECORD` or `E_HEADER` (§6.6).

## 4. Hybrid logical clock

### 4.1 Format

A stamp is the string `<ms>.<c>.<dev>`: `ms` = 13 decimal digits (milliseconds since 1970-01-01T00:00:00Z, zero-padded), `c` = 4 lowercase hex digits (counter), `dev` = the writer's deviceId (16 lowercase hex). Regex: `^\d{13}\.[0-9a-f]{4}\.[0-9a-f]{16}$`, and `ms ≤ HLC_MAX = 4,102,444,800,000` (2100-01-01T00:00:00Z). Anything else is `E_HLC`; inside a file it surfaces as `E_RECORD`. `author(h)` is the `dev` part.

The bound leaves every real clock far below it and keeps a successor for every valid stamp except the last one, `4102444800000.ffff.<dev>` (§4.3, overflow).

### 4.2 Order

Stamps are ordered by plain string comparison (byte order), which equals the order of `(ms, c, dev)`. Equal stamps from different values only arise from cloned devices; §5.3 breaks those ties.

### 4.3 Clock

A device keeps `(l, c)`, initially `(0, 0)`, persisted with the mirror.
- **now(wall):** if `wall > l` then `l = wall, c = 0`; else if `c < 0xffff` then `c += 1`; else `l += 1, c = 0`. Returns `fmt(l, c, deviceId)`.
- **recv(h, wall):** let `r = min(h.ms, wall + 86 400 000)` (the 24 h clamp). If `r > l` then `l = r` and `c = (r == h.ms ? h.c : 0)`; else if `r == l == h.ms` and `h.c > c` then `c = h.c`. A device MUST call `recv` with the newest stamp of every merged file (§9.1 step 7).
- **succ(h, dev):** `fmt(h.ms, h.c + 1, dev)` if `h.c < 0xffff`, else `fmt(h.ms + 1, 0, dev)`.
- **Overflow:** any operation whose result would exceed `HLC_MAX` fails with `E_HLC` (vector `hlc`, last cases). The last valid stamp `4102444800000.ffff.<dev>` passes §4.1 but has no successor, and any writer can put it into the file (a clock set to 2100 or a forged file), so a local change to a record that carries it cannot be stamped (§4.4). The device MUST NOT write that change: it stays local and is shown as not synced ("This entry carries a date after 2100 and cannot be changed"), like a change refused at fold time (§9.3). It MUST NOT fail the cycle for it: every other change is folded, merged and written as usual, and when the record is the device's own `device` record, the write of §9.1 step 10 goes ahead without updating it (scenario `scenario-hlc-overflow`). Otherwise one such record would stop every cycle of the device for good.

The clamp stops a device with a clock in the future from pulling every other clock forward. Stamps beyond the clamp (and up to `HLC_MAX`) are stored and merged unchanged.

### 4.4 Causal local stamp

A local change to a record MUST be stamped with `h = now(wall)`; if `h ≤ maxH(record)` (the newest stamp anywhere in the mirror record: `del.h`, `dh`, every field `h`), then `h = succ(maxH(record), deviceId)`; finally `recv(h, wall)`. The stamp is taken when the change is captured, and kept per changed field (§9.3): one user action stamps the fields it changed, and fields changed at different times keep different stamps.

So an edit made after seeing a value always beats that value, even when the value carries a skewed future stamp (vector `hlc` "stamp" cases, scenario `scenario-clock-skew`, plan hole H1).

### 4.5 Clock warning

A device SHOULD show a clock warning for another device whose newest stamp in the merged state exceeds its own wall clock by more than 24 h. The warning is derived locally; it is not stored in the file (§15, deviation 3).

## 5. Records and merge

### 5.1 Record state

The **expanded form** of a record is

```
{ "id": ID, "del": {"v": bool, "h": stamp}, "dh"?: stamp, "f": { name: fieldState, ... }, "ak"?: [deviceId, ...], "bt"?: { name: stamp, ... } }
fieldState = { "v": value, "h": stamp, "o"?: stamp, "pb"?: stamp, "m"?: "max" | "min" }
```

- `del` is the delete register: `v = true` for a tombstone. Every upsert of a revivable field sets `del = {v: false, h}` at its own stamp (§9.3).
- `dh` ("delete high-water") is the newest stamp of any `del.v = true` ever merged into this record. On a tombstone it equals `del.h` and is not stored; on a live (revived) record it is stored when known.
- `f` maps field names (regex `^[a-z][A-Za-z0-9]{0,39}$`) to field states.
- `o` ("origin") marks a **repaired** value (§5.4): `h` is then the `dh` of the revive and `o` the stamp the value originally had. Rule: `o < h`. `origin(fs) = fs.o ?? fs.h` is the stamp a value was really written at.
- `pb` ("previous base") is set only on `lwwText` fields: the origin of the value the writer replaced (§5.5). Rule: `pb < origin(fs)`.
- `m` marks a counter field (`max` or `min`, §5.2). Counter values are safe integers or `null`; a counter never has `pb` or `o`.
- `ak` ("acknowledged") is set on tombstones only: the sorted, duplicate-free deviceIds (1 … 256) that hold this tombstone (§5.7).
- `bt` ("base texts") is set on tombstones only, by deleters of entities with `lwwText` fields: for each such field the deleter's record had, `{o: origin of that value, pb?: its pb}` (§5.5); `{}` when it had none. Rules: `o < del.h`, `pb < o`.

Ids: regex `^[A-Za-z0-9][A-Za-z0-9:._-]{0,199}$` (§8).

**Normal form.** With `cover = del.h` for a tombstone and `cover = dh` for a live record, a field state is **covered** when it has no `m` and either `h < cover`, or `h = cover` and it has no `o`. A record is in normal form when no field is covered. A tombstone therefore carries no plain field value stamped at or before its delete: only counters, and values written **after** the delete that did not revive it (`noRevive` fields such as `position`, §5.2; vector `record-wire`). A revived record carries repaired values only at exactly `h = dh`. Every merge result is normalised; a file MUST contain records in normal form only (`E_RECORD` otherwise).

### 5.2 Field kinds

The catalogue (§7.3) gives each known field one kind:

| Kind | Merge | Written by a local change |
|---|---|---|
| `lww` | higher field state wins (§5.3) | `{v, h}` |
| `lwwText` | as `lww`, plus conflict copies (§5.5) | `{v, h, pb?}` |
| `max` | value = maximum of the non-null values, `h` = newer stamp | `{v, h, m: "max"}` |
| `min` | value = minimum of the non-null values, `h` = newer stamp | `{v, h, m: "min"}` |

**A field's kind never changes.** No minor or major version may give an existing field name of an entity another kind (or add or remove `m`); a new kind needs a new field name. The merge stays a join even if a faulty writer breaks this (§5.3 orders by kind class first; vector `merge-mixed-kinds`), but values written under the wrong kind lose.

**noRevive fields.** The catalogue marks fields whose change alone does not mean "the user wants this entry": list positions (`position`) and the `updatedAt` mirrors of entities that also have content fields. A local change of only such fields keeps the delete register (§9.3), so reordering a list on a device that has not seen a deletion does not bring the entry back (scenario `scenario-no-revive`).

Sets (a tag on a note, an item in a collection, a ticked plan day, a prayer-log day) are **link records**: one record per member with a deterministic id (§8.3); adding is an upsert, removing is a tombstone, adding again revives (vector `merge-links`).

Unknown fields merge as `lww` unless they carry `m`; the merge needs no catalogue (§12.2, vector `merge-unknown`).

### 5.3 Merge

`merge(a, b)` of two states of the same record (either may be absent) is:

1. **Delete register:** the larger of `a.del`, `b.del` by `h`; on equal `h`, `v = true` wins.
2. **dh:** the maximum of `a.dh`, `b.dh`, and `x.del.h` for each side `x` with `x.del.v = true`.
3. **Fields:** for each name in either side:
   - present on one side only: that state;
   - both have the same `m`: `{v: max/min of the non-null values (null if none), h: max(h), m}`;
   - otherwise the larger field state in the lexicographic order of: the class of `m` (absent < `max` < `min`), `h`, whether `o` is present (absent < present), `o`, `canon(v)`, `pb` (absent = empty string). All string comparisons are UTF-16 code unit order (§3.1).
4. **ak, bt:** only for a tombstone result: over the sides whose `del` equals the winning register (same `v` and `h`), `ak` = the sorted union, `bt` = per field the larger entry by `o`, then `pb` (absent = empty string) (present if any such side has it). A newer delete register starts anew (vector `merge-ak`).
5. **Normalise:** remove every covered field (§5.1). Store `dh` only if the result is live.

`merge` of whole states is the per-record merge over the union of `(entity, id)` keys.

This merge is commutative, associative and idempotent: steps 1–4 are per-component joins (maxima, unions, and a total order per field), and step 5 commutes with them because a field survives in `merge(a, b)` exactly when its winning state is not covered by the winning cover, whichever order the inputs come in (a repaired value at `h = cover` survives, and any later delete raises the cover above it). Vectors `merge-*` check every permutation of their inputs, duplicates and both groupings; the checker additionally tests the laws on 50,000 seeded random triples (with `o`, `pb`, both counter kinds, mixed kinds, `ak`, `bt`, `dh`).

Consequences:
- A delete newer than an edit wins; the tombstone keeps no values (`merge-delete-wins`, `merge-delete-covers`). Deleted text leaves the file with the next write.
- An edit newer than a delete revives the record, but only with the fields stamped after the delete (`merge-revive`). §5.4 restores the rest.
- Counters are never covered, so a delete does not lose a listening total (`merge-max-min`).
- Repaired values beat plain values with the same `h` and each other by their origin; any newer edit beats them (`merge-repaired`, `merge-repaired-covered`).

### 5.4 Revive repair

After merging (§9.1 step 8), a device MUST repair every record that is live after the merge and has a `dh`, from the record's **pre-merge mirror state** `pre` (never from the local row, which may hold an older projection):

for every field state `fs` of `pre` that is live (`pre.del.v = false`), has no `m`, is covered by the merged `dh`, and has `origin(fs) < dh`, merge `{v: fs.v, h: dh, o: origin(fs), pb?: fs.pb}` into the record (no new local stamp).

Every holder of a covered value produces the same repaired state for it (stamp `dh`, origin `o`), so repairs from several devices merge deterministically: the value with the newest origin wins, exactly as it would have without the delete (scenario `scenario-stale-repair`: three devices, a stale delete and a lost write; the newest label wins on every device, not the older one a stale device still held). A repair merges with repairs already present in the record; it never skips a field because the record already has a repaired value for it.

A device that does not hold the covered value does nothing. A live record lacking a key field is **incomplete** (§7.2): it is kept and merged but not projected until it is complete.

Why: a delete concurrent with an edit is resolved in favour of the edit (the user's later action), and the devices holding the edited record are the ones that can supply the covered fields. Scenarios `scenario-revive-repair`, `scenario-resurrected-delete`, `scenario-stale-repair`.

### 5.5 Text conflicts (`lwwText`)

`lwwText` fields hold user-written text (note bodies, documents, prayer texts, slide decks, book blocks). The higher stamp wins as in `lww`, but the losing text MUST NOT disappear silently.

**Base rule for writers.** When a device changes an `lwwText` field whose current mirror state is `cur`, the new state gets `pb = (author(origin(cur)) == deviceId) ? cur.pb : origin(cur)` (absent if that is absent). So a device keeps the foreign base it started from across its own consecutive edits.

**Base rule for deleters.** A local delete of a record of an entity with `lwwText` fields stores `bt` on the tombstone (§9.3): for each `lwwText` field of the record before the delete, `{o: origin(value), pb: value.pb}`. So the tombstone says exactly which text the deleter had seen and what that text was built on, independent of any later edit of other fields.

**Copy rule, both live.** When a device merges an incoming record into a local record and the result is live, for each `lwwText` field where both sides have a state with different values (`canon(v)` differs):
- `winner` = the merged state, `loser` = the other side's state.
- No copy if `author(origin(winner)) == author(origin(loser))` (a device knows its own writes) or `winner.pb == origin(loser)` (the winner was written on top of the loser).
- Otherwise the device MUST create the **conflict copy** of the loser (below).

**Copy rule, delete against unseen text.** When the merged result is a tombstone with `bt` and exactly one side is live, then for each `lwwText` field with a non-empty live value `a` and `s = bt[field]`, the deleter is taken to have **seen** `a`, and no copy is made, when any of these holds, checked in this order:
1. `author(origin(a)) = author(del.h)` (a device knows its own writes);
2. else if `s` is absent: not seen (the deleter had no text);
3. `origin(a) = s.o` or `origin(a) = s.pb` (the deleter had that text, or built on it);
4. `origin(a) > s.o`: not seen (written after the text the deleter had);
5. `origin(a) < s.o`: seen when `author(origin(a)) = author(s.o)` (its author replaced it by the text the deleter saw), not seen otherwise.

For a text that was not seen the device MUST create a conflict copy (scenarios `scenario-edit-vs-delete`, `scenario-edit-move-delete`: the deleter moved the note first, so a scalar "newest stamp seen" would wrongly cover the unseen text). A stale device holding an older draft of the same author does not bring a deleted text back (scenario `scenario-stale-text-delete`). Known limit, as with three live writers: an older text of a third author is copied even when the deleter's text already contained it (scenario `scenario-third-author-delete`). A tombstone without `bt` creates no copy.

**The copy:** id `conflictId(entity, id, field, origin(loser))` (§8.4); `del = {v: false, h: origin(loser)}`; every plain field of the live source copied with `h = origin(loser)` (counters keep their `m`); the conflicting field set to `{v: loser.v, h: origin(loser)}`; and, where the entity has a `conflictOf` field, `conflictOf = {v: {id, field, h: origin(loser)}, h: origin(loser)}`. No copy if a record with that id already exists in the mirror, live or tombstone, so a copy the user deleted is not created again (`textconflict-copy-deleted`).

Any device holding the loser may create the copy; all of them produce the same id and the same stamps, so the copies merge into one. The copy is detected on whichever device merges both values first, regardless of who authored them (vector `textconflict-basic` checks both directions).

Exactness: with two writers there is exactly one copy per real conflict and none for sequential edits (`textconflict-sequential`, `textconflict-same-author`, `textconflict-chain`). With three or more writers a copy can be spurious (the winner built on a third value that already contained the loser's text; `textconflict-three-way`); a copy is never missing between live versions. Against a delete, the same three-author limit applies (§15, deviations 20 and 30). Spurious copies are a visible annoyance, not data loss.

UI: the copy title suffix ("Conflict · device · date") is rendered from `conflictOf` and the device record, in the reader's UI language; it is not stored in the data. Studio lists conflict copies in a "Conflicts" view. A conflict copy of `bookBlock`, `slideDeck` or `prayerItem` MUST NOT be shown as a real item of its book, deck or list (it would print, present or be prayed as a duplicate); it is shown only in the conflicts view until the user keeps (clears `conflictOf`) or deletes it.

### 5.6 State hash and the absence rule

**State hash.** For each entity with at least one record, `entityHash(e)` = lowercase hex SHA-256 of the UTF-8 concatenation, over its records sorted by id (UTF-16 code unit order), of `canon(expanded record) + "\n"`. `stateHash(S)` = lowercase hex SHA-256 of the UTF-8 concatenation, over the entities sorted by name, of `entity + "\t" + entityHash(e) + "\n"`. An implementation can therefore cache the hash per entity and recompute only changed entities. The **decision hash** is the state hash of a state without `ak` and without refused ids (§9.1 step 9; `ak` is included while acknowledgements are due, §5.7). Two devices have converged when their writable states have the same decision hash; acknowledgements ride along with the next needed write.

**Absence rule.** A record of the mirror that is missing from a valid file MUST be kept and treated as a lost write: the device writes it back (the file's state hash differs, §9.1 step 9). A device MUST NOT delete, hide or otherwise change a record because a file lacks it. The only exceptions are `history` eviction (§5.9), tombstones dropped by the hard cap (§5.7) and the held records of a returning device (§5.8), and none of them deletes anything without either a deterministic rule or the user's choice.

**Why missing ≠ deleted is safe.**
1. Every delete is itself a record (a tombstone), and tombstones travel by the same merge as everything else. A device that has seen the delete merges the tombstone and removes the live record; it never needs absence to learn about a delete.
2. Tombstones are not dropped by age (§5.7). So a file that lacks a record either never contained it (a writer who had not seen it yet: stale read, provider rollback, overwrite by an older copy) or the record was dropped at the hard cap after every active device acknowledged it, which §5.8 handles for the others by asking the user.
3. In the first case, keeping the record is exactly the join: `merge(mirror, file)` with the record absent from `file` equals the mirror's record. Treating absence as delete would require knowing that the file's writer had seen the record, and no writer can prove that: a chain of writers working from stale copies can raise `rev` arbitrarily without ever seeing it (plan hole H4).
4. The rule uses neither clocks nor `rev`, so neither a skewed clock nor a regressed file can cause a deletion.

Vectors: `absence-lost-write`, `absence-tombstone-arrives`, `absence-regressed-file`, `absence-dirty`, `absence-in-sync`, `absence-history-window`, `absence-returning-device`, `absence-returning-keep`, `absence-cap-blocked`, scenarios `scenario-lost-update`, `scenario-rollback`, `scenario-resurrected-delete`.

### 5.7 Delete revisions and the hard cap

**Acknowledgements.** A deleting device creates the tombstone with `ak = [own deviceId]`. In every cycle after merging (§9.1 step 8) each device adds its own deviceId to `ak` of every tombstone it holds and removes the ids of devices whose `device` record is a tombstone (removed devices never sync again, §13). `ak` is a grow-only set of the current delete register (§5.3 step 4), so an acknowledgement means "this device holds this very tombstone", whatever happened to the files in between. Revision numbers cannot serve this purpose: after a lost write two different files carry the same `rev` (first review, M2; scenario `scenario-cap-lost-ack`).

**Acknowledgements ride along.** A difference only in `ak` does not make a device write (§9.1 step 9), so a delete does not trigger one write per device (scenario `scenario-ack-quiet`). Acknowledgements are **due**, and then count for the write decision, while any entity holds more than half of the hard cap (count or bytes below).

**No age-based compaction.** Tombstones carry no field values written before their delete (§5.1), so a tombstone is already small (about 150 bytes raw plus about 20 bytes per acknowledgement). A writer MUST NOT drop tombstones except under the hard cap.

**Hard cap.** When writing, per entity except `device`, if the writable state holds more than **50,000 tombstones** of that entity or their wire lines exceed **8 MiB** raw (scenario `scenario-cap-bytes`), the writer computes the active devices: live `device` records whose `lastSyncAt` is within the last 180 days of the writer's wall clock, plus itself. It removes every tombstone of that entity that
- has `ak` ⊇ active devices in its mirror **and** in the file it just read (so every device that reads that file already knew the complete set), and
- has `del.h` older than 365 days (by its `ms`).

If it removed anything, it writes `dropEpoch = dropEpoch of the file read + 1` and `dropAcks` = the sorted active devices into the header. A device with a stale or missing acknowledgement blocks drops; a lost acknowledgement only delays them (scenario `absence-cap-blocked`). A device that will never sync again blocks drops until the user removes it from the device list (scenario `scenario-cap-removed-device`). `device` tombstones are never dropped.

**Following a drop.** A device that reads a file with `dropAcks` removes from its mirror every tombstone that the file lacks, whose `ak` contains all of `dropAcks`, and whose `del.h` is older than the age limit relative to the file's `writtenAt`. Every other record missing from the file stays (absence rule).

**Too large.** A writer whose state still exceeds a limit (§6.4) after the hard cap shows "sync file too large" with the size per entity and the offer **Clean up deleted entries**: it drops tombstones older than 30 days acknowledged by all active devices, then by the writer alone after a confirmation that names the devices that will be asked on return (§5.8). New records are never held back to fit a limit.

### 5.8 Returning device

Each device stores `seenDropEpoch` (the largest `dropEpoch` it has merged) and `lastSeenH` (the newest stamp of any main file it has merged, clamped to at most its wall clock + 24 h like the clock, §4.3, so one skewed stamp cannot mark later records as seen). A device that reads a file with `dropEpoch > seenDropEpoch` may hold records whose tombstones were dropped. It MUST NOT decide alone. It MUST:
1. hold every live record of its mirror that the file lacks and whose newest stamp is `≤ lastSeenH`, except records of ephemeral entities, `device` and `pref`; newer records are its own unsynced work and are not held. Held records are left out of its writable state and are not projected again;
2. merge the file as usual;
3. ask the user: "N entries on this device may have been deleted on other devices", with **Keep (send to all devices)** and **Remove here**;
4. on Keep: release the held records (they are written back); on Remove: delete them as local deletes (tombstones).

Neither choice loses something the user has not seen. A spurious prompt only asks. Scenarios `absence-returning-device`, `absence-returning-keep`.

### 5.9 Ephemeral history

`history` is ephemeral: every device keeps only the **500** live records with the newest `visitedAt` field stamp (ties: smaller id first) and removes the others from its mirror and its local table **without tombstones**, before merging and again after merging (§9.1). Ranking by the field stamp (not the value) keeps the selection identical on every device. Evicted records are exempt from the absence rule. Scenario `absence-history-window` (window 3). The window size is frozen for the major (§12.1): two devices with different windows would evict and re-add the same records forever.

## 6. File format

### 6.1 Layout

```
offset 0   7 bytes   "SSCLOUD" (ASCII)
offset 7   1 byte    format major (1)
offset 8   u32 LE    headerLen (1 … 1,048,576)
offset 12  headerLen bytes: header, canonical JSON (§6.2), UTF-8
           chunk bodies, concatenated in header order, no gaps
           8 bytes   end mark "SSEND\0\0\0"
           anything  ignored
```

Bytes after the end mark MUST be ignored: Android SAF mode `w` may leave the tail of an older, longer file (vector `file-trailing-garbage`, scenario `scenario-trailing-garbage`). Writers SHOULD truncate (`wt`) where possible.

File name: extension `.sscloud` (case-insensitive); default name `Socinus Sync.sscloud`. iOS exported type `de.mapodev.sscloud` (conforms to `public.data`); Android MIME `application/octet-stream`, recognised by the magic.

### 6.2 Header

The header is one canonical JSON object (§3.2) with these keys:

| Key | Value |
|---|---|
| `aliases` | array of syncIds (32 lowercase hex), strictly ascending, not containing `syncId`, at most 64 (§9.5) |
| `chunks` | array of chunk entries, ordered by `entity` (strictly ascending) and then `part`, at most 1024 |
| `dropAcks` | optional; only when `dropEpoch ≥ 1`: 1 … 256 deviceIds, strictly ascending (§5.7) |
| `dropEpoch` | integer ≥ 0: number of hard-cap drops so far (§5.7) |
| `enc` | `null`, or `{iter, kdf: "pbkdf2-sha256", keyCheck, salt}` (§10) |
| `format` | `"socinus-sync"` |
| `formatVersion` | `{major: 1, minor: n}`, `0 ≤ n ≤ 65535`; `major` MUST equal the magic byte |
| `mac` | only when `enc` is not null: 64 lowercase hex (§10.2) |
| `restartOf` | optional: the syncId of the set this file replaced by "Start over" (§9.5) |
| `rev` | integer ≥ 1 (§9.1) |
| `syncId` | 32 lowercase hex |
| `writtenAt` | writer's wall clock in ms (diagnostics and the age check of §5.7) |
| `writtenBy` | writer's deviceId |

A reader MUST ignore header keys it does not know (a later minor may add optional ones; with encryption they are still covered by the MAC), and a writer writes only the keys it knows. Unknown keys therefore never change a decision and are not carried forward.

Chunk entry: `{entity, len, nonce?, offset, part, rawLen, sha256}`:
- `entity`: entity name, regex `^[a-z][A-Za-z0-9]{0,39}$`;
- `part`: the parts of one entity are adjacent entries numbered `0, 1, 2, …` without gaps (vector `file-parts-gap`); an entity has as many parts as its writer chose (§6.3);
- `offset`: byte offset relative to the first chunk byte; the first is 0 and each next one is the previous `offset + len` (vector `file-header-offsets`);
- `len`: stored length in bytes, ≥ 1;
- `rawLen`: length of the inflated JSONL, ≥ 1;
- `sha256`: lowercase hex SHA-256 of the stored bytes;
- `nonce`: 24 lowercase hex, present exactly when `enc` is not null.

A writer MUST NOT write a chunk for an entity without records.

### 6.3 Chunks and wire records

A chunk is the raw DEFLATE (RFC 1951, no zlib or gzip wrapper) of a JSONL text: one **wire record** per line, each line ending in `\n` (also the last). The records of one entity are spread over its parts in order: ids strictly ascending in UTF-16 code unit order within a part and across the parts of the entity (`E_CHUNK_ORDER` otherwise, vectors `file-unsorted-records`, `file-parts-order`). A writer SHOULD start a new part when the next line would take the part above **4 MiB** raw, so that large entities (Studio documents are 30–150 KB each) are not bound by the 20 MiB part limit and unchanged parts can be reused (vectors `file-parts`, `file-parts-enc`). With encryption, the deflated bytes are then sealed (§10.2). The DEFLATE stream is not canonical: different libraries produce different bytes for the same text, and that is allowed. Readers compare states, never compressed bytes.

**Wire form** of a record in expanded form (§5.1), with `H` = the newest stamp in the record (`del.h`, `dh`, every field `h`):

```
{ "id": ID, "h": H, "del": {"v": bool, "h"?: stamp}, "dh"?: stamp, "bt"?: {name: {"o": stamp, "pb"?: stamp}}, "ak"?: [deviceId, ...],
  "f"?: {name: {"v": value, "h"?: stamp, "o"?: stamp, "pb"?: stamp, "m"?: kind}} }
```

- `del.h` and a field's `h` MUST be omitted when equal to `H` and MUST be present otherwise.
- `f` MUST be omitted when the record has no fields, and MUST NOT be empty.
- `dh` only on live records, and `dh < del.h`.
- `ak` on every tombstone (1 … 256 deviceIds, strictly ascending) and on no live record; `bt` optional on tombstones (field names as in `f`, `o < del.h`, `pb < o`, may be `{}`), never on live records.
- `o < h` of its field; `pb < origin` of its field; `m` is `max` or `min`, never together with `pb` or `o`; a counter value is a safe integer or `null`.
- The record MUST be in normal form (§5.1).
- No other keys anywhere.
- Each line at most 2 MiB (2,097,152 bytes, vector `file-oversized-line`).

Each line MUST satisfy §3.2. Any violation makes the whole file invalid (`E_RECORD`, vectors `record-wire`, `file-noncanonical-record`). A record whose content is refused by the protection check (§11.3) is a different matter: the file stays valid and only that record is refused.

### 6.4 Limits

| Limit | Value | Error when exceeded |
|---|---|---|
| header length | 1 MiB | `E_HEADER` |
| chunks (parts) per file | 1024 | `E_HEADER` |
| aliases | 64 | `E_HEADER` |
| raw part (`rawLen`) | 20 MiB | `E_TOO_LARGE` |
| Σ `rawLen` over all parts | 256 MiB | `E_TOO_LARGE` |
| records in the file | 1,000,000 | `E_TOO_LARGE` |
| file up to the end mark | 50 MiB | `E_TOO_LARGE` |
| record line | 2 MiB | `E_RECORD` |
| Σ `rawLen` of parts of entities the reader does not know | 8 MiB | read-only mode (below) |

The sums bound the memory a reader needs before it has checked anything (a deflate bomb is rejected from the header alone, and an inflater stops at `rawLen + 1` bytes). A writer whose state exceeds a limit MUST NOT write and MUST show "sync file too large" with a size breakdown per entity and the clean-up offer of §5.7 (vector `file-too-large`).

**Read-only mode.** A reader that finds more data of entities it does not know than the quota (written by a newer minor) merges and projects the entities it knows, ignores the unknown ones and does not write, until an update or a smaller file ends the condition; it shows "Update the app to sync your changes" (scenario `scenario-unknown-readonly`). It does not stop: the user still receives everything it can show.

### 6.5 Validation

A reader MUST check in this order and stop at the first failure, so that every implementation reports the same code for the same bytes:

1. length 0 → `E_EMPTY`;
2. length < 12: if the bytes are a prefix of `"SSCLOUD"` → `E_TRUNCATED`, else `E_MAGIC`;
3. bytes 0–6 are not `"SSCLOUD"`, or byte 7 is 0 → `E_MAGIC`;
4. byte 7 > 1 → `E_MAJOR` (nothing after byte 7 is interpreted, vector `file-newer-major`);
5. `headerLen` is 0 or > 1 MiB → `E_HEADER`;
6. `12 + headerLen` > length → `E_TRUNCATED`;
7. the header is not UTF-8 or not canonical JSON (§3.2) → `E_HEADER` (vector `file-noncanonical-header`);
8. the header breaks §6.2 → `E_HEADER`; a part with `rawLen` > 20 MiB or `len` > 50 MiB, or Σ `rawLen` > 256 MiB → `E_TOO_LARGE`;
9. `end = 12 + headerLen + Σ len`; `end + 8` > 50 MiB → `E_TOO_LARGE`;
10. length < `end + 8` → `E_TRUNCATED` (vectors `file-truncated`, `file-truncated-header`);
11. bytes `end … end+7` are not the end mark → `E_ENDMARK`;
12. if `enc` is not null: no passphrase → `E_NEED_KEY`; `keyCheck` differs → `E_WRONG_KEY`; `mac` differs → `E_MAC` (§10.2);
13. for each chunk in header order: SHA-256 differs → `E_CHUNK_HASH`; GCM open fails → `E_CHUNK_TAG`; DEFLATE fails or the output length is not `rawLen` → `E_CHUNK_DEFLATE` (an inflater MUST stop at `rawLen + 1` bytes); not UTF-8, not ending in `\n`, a line breaks §6.3 → `E_RECORD`; ids not strictly ascending within the entity (across its parts) → `E_CHUNK_ORDER`; more than 1,000,000 records so far → `E_TOO_LARGE`.

Only a file that passes all steps is **valid**. A reader MUST NOT merge anything from an invalid file, not even the chunks that passed. The sync cycle checks the encryption expectation (`E_DOWNGRADE`, §10.4) after step 11, before step 12, so that no key is derived from a forged `iter` or `salt`; the sync set (`E_OTHER_SET`) and the unknown-entity quota follow on valid files (§9.1 step 2).

### 6.6 Error codes

| Code | Class | Meaning and required behaviour |
|---|---|---|
| `E_EMPTY` | waiting | 0-byte placeholder; request the download, retry, never write |
| `E_TRUNCATED` | waiting | cut short (download or upload in progress) |
| `E_ENDMARK`, `E_CHUNK_HASH`, `E_CHUNK_TAG`, `E_CHUNK_DEFLATE`, `E_RECORD`, `E_CHUNK_ORDER`, `E_HEADER`, `E_MAC` | waiting | damaged or half-written; retry with backoff, never write |
| `E_MAGIC` | foreign | not a sync file; never overwrite it |
| `E_MAJOR` | newer | written by a newer format; stop writing, ask for an update (§12.1) |
| `E_NEED_KEY`, `E_WRONG_KEY` | key | ask for the passphrase; never write |
| `E_TOO_LARGE` | tooLarge | show the size breakdown and the clean-up offer (§5.7); never write |
| `E_DOWNGRADE` | security | the file's encryption differs from what this device linked to (§10.4); never merge, never write, warn |
| `E_REMOVED` | removed | this device's own `device` record is deleted (§13); unlink, tell the user, never fold or write |

Codes of the sync cycle (not of the file): `E_MISSING` (file not found, §9.6), `E_OTHER_SET` (valid file of another sync set, §9.5), `E_DOWNGRADE`, `E_REMOVED`. Codes of values: `E_CANON` (§3.2), `E_HLC` (§4). A device MUST NOT write after any error of any class, except through the explicit user actions of §9.6.

## 7. Entity catalogue

`catalogue.json` is the normative source; the tables below repeat it. Field order in the tables is the catalogue order; it has no meaning on the wire.

### 7.1 Field types

Lengths of strings count UTF-16 code units; sizes of JSON values count bytes of their canonical UTF-8 encoding. A trailing `?` allows `null`.

| Type | Valid values |
|---|---|
| `str<=N` | string of at most N units |
| `str1<=N` | as `str<=N`, and not empty or only whitespace |
| `json<=N`, `doc<=N`, `deck<=N`, `blockData<=N` | object of at most N bytes; `doc`, `deck`, `blockData` also pass §11.3 |
| `enum:a,b,…` | one of the listed strings |
| `int` | safe integer |
| `int>=0` | safe integer ≥ 0 |
| `int1<=3660` | integer 1 … 3660 |
| `ms` | integer 0 … 9,999,999,999,999 (ms since 1970) |
| `day` | integer 0 … 200,000 (days since 1970-01-01) |
| `date` | string `YYYY-MM-DD` |
| `bool` | `true` or `false` |
| `uid`, `hex32` | 32 lowercase hex |
| `color` | `yellow`, `green`, `teal`, `blue`, `violet` |
| `canon` | canonical verse id `BBCCCVVV`, integer 1,000,000 … 99,999,999 |
| `canonRange` | `[from, to]` of `canon`, `from ≤ to` |
| `edition` | regex `editionRe` of the catalogue: `^(?:[A-Z][A-Z0-9]{1,15}|M_[A-Z0-9]{4,12}|U_[A-Za-z0-9_]{1,38})$` (`M_` = module of the app, `U_` = module the user imported into Studio, up to 40 characters) |
| `editions<=N` | array of at most N `edition` |
| `slug` | regex `^[a-z0-9][a-z0-9-]{0,99}$` |
| `lang` | regex `^[a-z]{2,3}$` |
| `sec` | regex `^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$` |
| `planId` | regex `^[A-Za-z0-9][A-Za-z0-9:._-]{0,63}$` |
| `cardId` | regex `^[A-Za-z0-9-]{1,78}:[fr]$` (Studio `drill.rs`) |
| `ease` | integer 1300 … 5000 (ease × 1000) |
| `grade` | integer 0 … 3 |
| `strong` | integer 1 … 99,999 |
| `ratePct` | integer 25 … 400 |
| `anchor` | verse or work anchor (§11.1) |
| `target` | verse, work or lexicon anchor (§11.1) |
| `verseAnchors<=N` | array of at most N verse anchors without `r` |
| `tags` | array of at most 20 strings of 1 … 80 units |
| `readings` | array of 1 … 3660 entries, at most 262,144 bytes |
| `ownerRef` | `{type: "note"|"document", uid}` |
| `itemRef` | `{type: "bookmark"|"highlight"|"note", uid}` |
| `conflictRef` | `{id, field, h}`: an id, a field name, a stamp (§5.5) |
| `formatVersion` | `{major: 1…255, minor: 0…65535}` |
| `sm2` | object with `easeMilli` (`ease`), `interval`, `reps`, `lapses` (`int>=0`), `dueDay` (`day`), optional `lastDay` (`day?`), `lastGrade` (`grade?`); no other keys |
| `leitner` | object with `box` (1 … 5), `dueAt` (`ms`), optional `reviewCount` (`int>=0`); no other keys |
| `prefValue` | any value of at most 4096 bytes; additionally the type of the pref key (§7.4) |
| `readTimes` | array of at most 200 entries, each `[t]` or `[t, ed]` with `t` an `ms` and `ed` an `edition`; sorted ascending by `t`, then by `ed` (no `ed` first), no entry twice (since minor 2, §7.8) |

### 7.2 Projection

A device turns a live record of a catalogued entity into a local row ("projection"):
1. For each catalogue field: if absent and `key` → the record is **incomplete**: not projected, the existing local row (if any) is left unchanged, the record stays in the mirror and is retried after every merge. If absent and not `key` → the `default`, or `null` when there is none.
2. Each value MUST have its field type (§7.1); otherwise the record is **quarantined**: kept in the mirror, merged and written back unchanged, never projected. The device SHOULD log it.
3. Entity rules: `collectionItem` has exactly one of `ref` and `anchor`.
4. Fields the catalogue does not list are ignored by the projection and kept in the mirror (§12.2). Exception (since minor 2): an entity with `deviceFields` (§7.8) also projects every field whose name is its prefix followed by a deviceId and whose value has the declared type; such a field with another value is left out of the projection (it does not quarantine the record).
5. A valid value a device cannot use fully (a playback rate above its player's limit, a size outside its own scale) is limited **only where it is used**. The local row keeps the value of the record, and the device writes the field only when its user sets it. Limiting is never a local change: it is not captured and not written back, so a device with a narrower range never overwrites the value of another device (scenario `scenario-clamp-no-echo`).

A tombstone removes the local row. Vector `schema-projection`.

Fields marked `noRevive` in the catalogue (§5.2): every `position`, and `updatedAt` of `note`, `document`, `slideDeck`, `readingPlace`, `audiobookState`, `xrefChain`. Entities marked `volatile` (`history`, `readingPosition`, `lastRead`, `audiobookState`, `listeningDay`) change often without the user expecting an immediate sync (§9.7).

The **Sync** column says who projects: **B** both apps; **S** Studio only (the app keeps the records in its mirror); **A** the app only (Studio keeps them in its mirror). A device MUST keep and write back records of entities it does not project. The class of an entity may widen in a minor version (A or S to B); a device that starts projecting an entity it only kept before follows §12.2 ("Newly projected entities").

### 7.3 Entities

#### `bookmark`

Bookmarks of verses and work passages. Sync: **B**. Id: `uid`.

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `anchor` | lww | `anchor` | yes |  |
| `label` | lww | `str<=200` |  | `""` |
| `note` | lww | `str<=10000` |  | `""` |
| `category` | lww | `uid?` |  | `null` |
| `position` | lww | `int` |  | `0` |
| `createdAt` | lww | `ms` | yes |  |

#### `bookmarkCategory`

Studio bookmark categories. Sync: **S**. Id: `uid`.

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `name` | lww | `str1<=60` | yes |  |
| `color` | lww | `color` | yes |  |
| `position` | lww | `int` |  | `0` |
| `createdAt` | lww | `ms` | yes |  |

#### `highlight`

Highlights; `color` is a palette name or a `#rrggbb` value. Sync: **B**. Id: `uid`.

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `anchor` | lww | `anchor` | yes |  |
| `color` | lww | `str1<=32` | yes |  |
| `style` | lww | `enum:fill,underline` |  | `"fill"` |
| `createdAt` | lww | `ms` | yes |  |

#### `highlightLabel`

User names of highlight colours. Sync: **S**. Id: `highlightLabel:<color>`.

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `name` | lww | `str1<=40` | yes |  |

#### `note`

Notes at an anchor. Sync: **B**. Id: `uid`.

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `anchor` | lww | `anchor` | yes |  |
| `body` | lwwText | `str<=100000` |  | `""` |
| `createdAt` | lww | `ms` | yes |  |
| `updatedAt` | lww | `ms` |  | `0` |
| `conflictOf` | lww | `conflictRef?` |  | `null` |

#### `document`

Studio documents (ProseMirror JSON). Sync: **S**. Id: `uid`.

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `title` | lww | `str<=200` |  | `""` |
| `doc` | lwwText | `doc<=2097152` | yes |  |
| `kind` | lww | `enum:note,study,sermon` |  | `"note"` |
| `folder` | lww | `uid?` |  | `null` |
| `createdAt` | lww | `ms` | yes |  |
| `updatedAt` | lww | `ms` |  | `0` |
| `conflictOf` | lww | `conflictRef?` |  | `null` |

#### `folder`

Studio document folders. Sync: **S**. Id: `uid`.

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `name` | lww | `str1<=200` | yes |  |
| `position` | lww | `int` |  | `0` |
| `createdAt` | lww | `ms` | yes |  |

#### `tag`

Studio tags. Sync: **S**. Id: `uid`.

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `name` | lww | `str1<=100` | yes |  |
| `createdAt` | lww | `ms` | yes |  |

#### `tagLink`

Link: a tag on a note or document. Sync: **S**. Id: `derived:tagLink`.

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `tag` | lww | `uid` | yes |  |
| `owner` | lww | `ownerRef` | yes |  |

#### `collection`

Collections. Sync: **B**. Id: `uid`.

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `name` | lww | `str1<=200` | yes |  |
| `description` | lww | `str<=2000` |  | `""` |
| `color` | lww | `str<=32?` |  | `null` |
| `symbol` | lww | `str<=32?` |  | `null` |
| `tintVerses` | lww | `bool` |  | `false` |
| `position` | lww | `int` |  | `0` |
| `createdAt` | lww | `ms` | yes |  |

#### `collectionItem`

Link: an item (record reference or anchor) in a collection. Sync: **B**. Id: `uid|derived:collectionItem`.

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `collection` | lww | `uid` | yes |  |
| `ref` | lww | `itemRef?` |  | `null` |
| `anchor` | lww | `anchor?` |  | `null` |
| `label` | lww | `str<=200` |  | `""` |
| `position` | lww | `int` |  | `0` |
| `addedAt` | lww | `ms` | yes |  |

#### `planState`

Reading plan progress. Sync: **B**. Id: `planState:<planId>`.

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `planId` | lww | `planId` | yes |  |
| `startDay` | lww | `day` | yes |  |
| `active` | lww | `bool` |  | `true` |

#### `planDay`

Link: a completed plan day (tombstone = unticked). Sync: **B**. Id: `planDay:<planId>:<day>`.

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `planId` | lww | `planId` | yes |  |
| `day` | lww | `int1<=3660` | yes |  |
| `completedAt` | lww | `ms` | yes |  |

#### `customPlan`

User and imported reading plans. Sync: **B**. Id: `customPlan:<planId>`. Entry shape of `readings` and rules in §7.10.

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `planId` | lww | `planId` | yes |  |
| `name` | lww | `str1<=80` | yes |  |
| `abbreviation` | lww | `str<=16` |  | `""` |
| `origin` | lww | `enum:studio,custom,import` | yes |  |
| `readings` | lww | `readings` | yes |  |
| `studioSpec` | lww | `json<=8192?` |  | `null` |
| `sourceLabel` | lww | `str<=200?` |  | `null` |
| `createdAt` | lww | `ms` | yes |  |

#### `memoryVerse`

Memory verses with SM-2/Leitner state. Sync: **B**. Id: `uid`.

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `ed` | lww | `edition` | yes |  |
| `from` | lww | `canon` | yes |  |
| `to` | lww | `canon` | yes |  |
| `tags` | lww | `tags` |  | `[]` |
| `sm2` | lww | `sm2?` |  | `null` |
| `leitner` | lww | `leitner?` |  | `null` |
| `reviewedAt` | lww | `ms?` |  | `null` |
| `createdAt` | lww | `ms` | yes |  |

#### `history`

Navigation history (ephemeral, §5.9). Sync: **B**. Id: `history:<hash>`.

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `target` | lww | `target` | yes |  |
| `visitedAt` | lww | `ms` | yes |  |

#### `prayerList`

Prayer lists. Sync: **S**. Id: `uid`.

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `name` | lww | `str1<=80` | yes |  |
| `position` | lww | `int` |  | `0` |
| `createdAt` | lww | `ms` | yes |  |

#### `prayerItem`

Prayer items; `refs` replaces `prayer_ref`. Sync: **S**. Id: `uid`.

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `list` | lww | `uid` | yes |  |
| `title` | lww | `str1<=200` | yes |  |
| `body` | lwwText | `str<=20000` |  | `""` |
| `status` | lww | `enum:open,answered,archived` |  | `"open"` |
| `schedule` | lww | `str<=16` |  | `"none"` |
| `answeredAt` | lww | `ms?` |  | `null` |
| `answerNote` | lwwText | `str<=4000?` |  | `null` |
| `refs` | lww | `verseAnchors<=30` |  | `[]` |
| `position` | lww | `int` |  | `0` |
| `createdAt` | lww | `ms` | yes |  |
| `conflictOf` | lww | `conflictRef?` |  | `null` |

#### `prayerLog`

Link: an item prayed on a day. Sync: **S**. Id: `prayerLog:<item>:<day>`.

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `item` | lww | `uid` | yes |  |
| `day` | lww | `day` | yes |  |

#### `savedSearch`

Saved searches. Sync: **S**. Id: `uid`.

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `name` | lww | `str1<=120` | yes |  |
| `kind` | lww | `str1<=16` | yes |  |
| `query` | lww | `str<=2000` | yes |  |
| `filters` | lww | `json<=4096` |  | `{}` |
| `createdAt` | lww | `ms` | yes |  |

#### `drillCard`

Studio vocabulary drill cards. Sync: **S**. Id: `drillCard:<cardId>`.

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `cardId` | lww | `cardId` | yes |  |
| `easeMilli` | lww | `ease` | yes |  |
| `interval` | lww | `int>=0` | yes |  |
| `reps` | lww | `int>=0` | yes |  |
| `lapses` | lww | `int>=0` | yes |  |
| `dueDay` | lww | `day` | yes |  |
| `lastDay` | lww | `day` | yes |  |
| `lastGrade` | lww | `grade` | yes |  |

#### `bookProject`

Studio book builder projects. Sync: **S**. Id: `uid`.

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `title` | lww | `str1<=200` | yes |  |
| `subtitle` | lww | `str<=300` |  | `""` |
| `author` | lww | `str<=200` |  | `""` |
| `lang` | lww | `enum:de,en,pl` |  | `"de"` |
| `pageSize` | lww | `enum:a4,a5,6x9,5x8` |  | `"a5"` |
| `font` | lww | `enum:sans,atkinson,serif` |  | `"atkinson"` |
| `toc` | lww | `bool` |  | `true` |
| `cover` | lww | `bool` |  | `true` |
| `createdAt` | lww | `ms` | yes |  |

#### `bookBlock`

Studio book builder blocks. Sync: **S**. Id: `uid`.

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `project` | lww | `uid` | yes |  |
| `position` | lww | `int` |  | `0` |
| `kind` | lww | `enum:heading,text,bible,quote,pageBreak` | yes |  |
| `data` | lwwText | `blockData<=65536` | yes |  |
| `createdAt` | lww | `ms` | yes |  |
| `conflictOf` | lww | `conflictRef?` |  | `null` |

#### `slideDeck`

Studio slide decks. Sync: **S**. Id: `uid`.

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `deck` | lwwText | `deck<=524288` | yes |  |
| `updatedAt` | lww | `ms` |  | `0` |
| `conflictOf` | lww | `conflictRef?` |  | `null` |

#### `readingPosition`

Last reading position per book or work. Sync: **A**. Id: `readingPosition:<hash>`.

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `anchor` | lww | `anchor` | yes |  |
| `offset` | lww | `int>=0` |  | `0` |
| `updatedAt` | lww | `ms` | yes |  |

#### `lastRead`

Where a device reads now: one record per device, written only by that device (§7.6). Sync: **B**. Id: `lastRead:<deviceId>`. Since minor 1.

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `anchor` | lww | `anchor` | yes |  |
| `updatedAt` | lww | `ms` | yes |  |

#### `readChapter`

Read chapters. Sync: **B** (**A** before minor 2). Id: `readChapter:<canonId>`. Per-device readings `d<deviceId>` (§7.8).

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `canonId` | lww | `canon` | yes |  |
| `readAt` | min | `ms` | yes |  |
| `lastReadAt` | max | `ms?` |  | `null` (since minor 2) |
| `d<deviceId>` | lww | `readTimes` |  | absent (since minor 2) |

#### `readSection`

Read work sections. Sync: **B** (**A** before minor 2). Id: `readSection:<hash>`. Per-device readings `d<deviceId>` (§7.8).

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `work` | lww | `slug` | yes |  |
| `lang` | lww | `lang` | yes |  |
| `sec` | lww | `sec` | yes |  |
| `readAt` | min | `ms` | yes |  |
| `lastReadAt` | max | `ms?` |  | `null` (since minor 2) |
| `d<deviceId>` | lww | `readTimes` |  | absent (since minor 2) |

#### `strongFavorite`

Favourite Strong numbers. Sync: **A**. Id: `strongFavorite:<t>:<n>`.

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `t` | lww | `enum:H,G` | yes |  |
| `n` | lww | `strong` | yes |  |
| `createdAt` | lww | `ms` | yes |  |

#### `moduleFavorite`

Favourite module entries. Sync: **A**. Id: `moduleFavorite:<hash>`.

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `moduleKind` | lww | `enum:dictionary,commentary` | yes |  |
| `moduleKey` | lww | `str1<=1207` | yes |  |
| `entryKey` | lww | `str1<=200` | yes |  |
| `label` | lww | `str<=200` |  | `""` |
| `createdAt` | lww | `ms` | yes |  |

#### `readingPlace`

App reading places. Sync: **A**. Id: `uid`.

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `anchor` | lww | `anchor` | yes |  |
| `label` | lww | `str<=200` |  | `""` |
| `color` | lww | `str1<=32` | yes |  |
| `comment` | lww | `str<=2000` |  | `""` |
| `createdAt` | lww | `ms` | yes |  |
| `updatedAt` | lww | `ms` |  | `0` |

#### `userXref`

Own cross references: a link between two passages (§7.7). Sync: **B** (since minor 2; **A** before). Id: `uid`. `kind` and `label` since minor 2.

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `from` | lww | `canonRange` | yes |  |
| `to` | lww | `canonRange` | yes |  |
| `note` | lww | `str<=2000` |  | `""` |
| `createdAt` | lww | `ms` | yes |  |
| `kind` | lww | `str<=32` |  | `""` |
| `label` | lww | `str<=200` |  | `""` |

#### `xrefChain`

Chains of cross references: an ordered list of passages under a title (§7.7). Sync: **B**. Id: `uid`. Since minor 2.

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `title` | lww | `str1<=200` | yes |  |
| `intro` | lww | `str<=4000` |  | `""` |
| `createdAt` | lww | `ms` | yes |  |
| `updatedAt` | lww | `ms` |  | `0` |

#### `xrefChainItem`

One passage of a chain (§7.7). Sync: **B**. Id: `uid`. Since minor 2.

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `chain` | lww | `uid` | yes |  |
| `range` | lww | `canonRange` | yes |  |
| `note` | lww | `str<=2000` |  | `""` |
| `position` | lww | `int` |  | `0` |

#### `audiobookState`

Audiobook progress. Sync: **B** (since minor 3; **A** before). Id: `audiobookState:<hash>`. `positionMs` is on the timeline of the delivery the `bookKey` names (§7.11). `ratePct` keeps the whole range 25 … 400; a player with a narrower range (the Socinus Bible app plays 75 … 200, Studio 50 … 300) plays the nearest rate it has and keeps the value (§7.2 rule 5).

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `bookKey` | lww | `str1<=300` | yes |  |
| `catalogId` | lww | `str<=300?` |  | `null` |
| `title` | lww | `str1<=300` | yes |  |
| `author` | lww | `str<=300?` |  | `null` |
| `lang` | lww | `str<=8?` |  | `null` |
| `workSlug` | lww | `str<=100?` |  | `null` |
| `totalMs` | lww | `int>=0` |  | `0` |
| `positionMs` | lww | `int>=0` |  | `0` |
| `ratePct` | lww | `ratePct` |  | `100` |
| `finishedAt` | lww | `ms?` |  | `null` |
| `updatedAt` | lww | `ms` |  | `0` |

#### `audiobookBookmark`

Audiobook bookmarks. Sync: **B** (since minor 3; **A** before). Id: `uid`. `positionMs` is on the timeline of the delivery the `bookKey` names (§7.11).

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `bookKey` | lww | `str1<=300` | yes |  |
| `positionMs` | lww | `int>=0` | yes |  |
| `note` | lww | `str<=2000?` |  | `null` |
| `createdAt` | lww | `ms` | yes |  |

#### `listeningDay`

Listening statistics per day, book and chapter. Sync: **B** (since minor 3; **A** before). Id: `listeningDay:<hash>`. `day` is the local calendar day of the listening device; `chapter` counts on the catalogue cut when the device knows it (§7.11).

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `day` | lww | `date` | yes |  |
| `bookKey` | lww | `str1<=300` | yes |  |
| `chapter` | lww | `int>=0` | yes |  |
| `listenedMs` | max | `int>=0` |  | `0` |
| `contentMs` | max | `int>=0` |  | `0` |

#### `listeningBook`

Finished audiobooks. Sync: **B** (since minor 3; **A** before). Id: `listeningBook:<hash>`.

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `bookKey` | lww | `str1<=300` | yes |  |
| `title` | lww | `str1<=300` | yes |  |
| `author` | lww | `str<=300?` |  | `null` |
| `totalMs` | lww | `int>=0` |  | `0` |
| `finishedAt` | min | `ms?` |  | `null` |

#### `device`

Device registry (§13). Sync: **B**. Id: `device:<deviceId>`.

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `name` | lww | `str1<=80` | yes |  |
| `platform` | lww | `enum:macos,windows,linux,ios,android` | yes |  |
| `app` | lww | `enum:studio,bible` | yes |  |
| `appVersion` | lww | `str1<=32` | yes |  |
| `formatVersion` | lww | `formatVersion` | yes |  |
| `instance` | lww | `hex32` | yes |  |
| `ackRev` | lww | `int>=0` |  | `0` |
| `lastSyncAt` | lww | `ms` |  | `0` |

#### `pref`

Whitelisted preferences (§7.4). Sync: **B**. Id: `pref:<key>`.

| Field | Kind | Type | Key | Default |
|---|---|---|---|---|
| `value` | lww | `prefValue` | yes |  |


### 7.4 Preferences

Preferences are records of entity `pref` with id `pref:<key>` and one field `value`. Only keys of this whitelist are applied; a device MUST keep, merge and write back unknown keys and MUST NOT apply them. A value that breaks its type is quarantined (not applied). Keys in `shared.*` are applied by both apps, `studio.*` only by Studio, `app.*` only by the app (vector `prefs`). The mapping column names the local setting.

| Key | Type | Studio setting | App setting |
|---|---|---|---|
| `shared.bibleByLang.de` | `edition` | sozzini.settings bibleByLang.de | settings preferredVersion.de |
| `shared.bibleByLang.en` | `edition` | sozzini.settings bibleByLang.en | settings preferredVersion.en |
| `shared.bibleByLang.pl` | `edition` | sozzini.settings bibleByLang.pl | settings preferredVersion.pl |
| `shared.redLetters` | `bool` | sozzini.settings redLetters | redLetter |
| `shared.markStyle` | `enum:fill,underline` | sozzini.markStyle | marking mode style |
| `shared.markColor` | `color` | sozzini.markColor | last mark colour |
| `shared.fontStep` | `int` | sozzini.settings fontSize: step = round((fontSize − 18) / 2); applied as 18 + 2 × step px | fontScale: step = round((fontScale − 1) × 10); applied as 1 + step / 10 |
| `studio.reader.verseNumbers` | `bool` | sozzini.settings verseNumbers | – |
| `studio.reader.paragraphs` | `bool` | sozzini.settings paragraphs | – |
| `studio.reader.versePerLine` | `bool` | sozzini.settings versePerLine | – |
| `studio.reader.showHighlights` | `bool` | sozzini.settings showHighlights | – |
| `studio.reader.headings` | `bool` | sozzini.settings headings | – |
| `studio.reader.notes` | `bool` | sozzini.settings notes | – |
| `studio.reader.hebrewAccents` | `bool` | sozzini.settings hebrewAccents | – |
| `studio.reader.hebrewVowels` | `bool` | sozzini.settings hebrewVowels | – |
| `studio.editionOrder` | `editions<=50` | sozzini.settings editionOrder | – |
| `studio.appearance` | `json<=1024` | sozzini.settings ReadingAppearance (readerFont, leadingMilli, measure, paraSpacingMilli, letterSpacingMilliEm, focusFullscreen) | – |
| `studio.copyverses` | `json<=4096` | sozzini.copyverses options, editions, templates (not passage) | – |
| `studio.cite` | `json<=1024` | sozzini.cite style, citeLang, footnoteFormat, errataAddress | – |
| `studio.speech` | `json<=256` | sozzini.speech rateMilli, continueChapters, headings (never voices) | – |
| `app.copyFormat` | `json<=1024` | – | copyFormat |
| `app.readAloud` | `json<=256` | – | readAloudSettings without voice |
| `app.strongDisplay` | `json<=256` | – | strongDisplaySetting |
| `app.mechanicalStrongs` | `bool` | – | mechanicalStrongsSetting |
| `app.dictionaryPrefs` | `json<=2048` | – | dictionaryPrefs |
| `app.contentLanguage` | `enum:de,en,pl` | – | contentLanguage (language of the works) |
| `app.quickCopy` | `json<=256` | – | quickCopy (plain, onRelease) |

`shared.fontStep` (since minor 1) is the reading text size as a step from each app's own default (0 = default; one step is 2 px in Studio and 10 % in the app), because the absolute sizes of a phone and a desktop differ. A device clamps an applied step to its own range and keeps its local value while that value still rounds to the synced step, so a size between two steps is not moved. `app.contentLanguage` (since minor 1) is the language of the works in the app; Studio has no such setting (its works follow the interface language). `app.quickCopy` (since minor 2) holds the app's settings for copying a text selection, an object with exactly the two `bool` members `plain` (copy the text without verse references) and `onRelease` (copy as soon as the selection is released); Studio has no such setting and keeps the key in its mirror (§12.2). Interface language, theme, zoom and window sizes are device-specific and not in the list.

Voices of read-aloud (`studio.speech`, `app.readAloud`) are device-specific and MUST NOT be included. A local setting whose value contains a non-integer number (a float in a `json` pref) MUST NOT be emitted: the device skips that key and logs it; scaled integers are the only way to sync fractions (§3.1).

### 7.5 Never synced

A device MUST NOT write any of these to the sync file: content of any edition or work, glossaries, footnotes; content packages and key material; the export and speech guard state (`exportGuard`, `speechGuard`, `guard/` counters); the undo journal and snapshots; own books and imported modules (M6; records that point into them are synced and stay pending on devices without the book); full-backup settings and passwords; the sync settings themselves (file location, bookmark, passphrase); window and panel layout, sessions; read-aloud voices.

### 7.6 Reading place of other devices (`lastRead`)

Since minor 1. "Continue reading at John 3:16 (from iPhone)" without ever moving the reader on its own.

**Writing.** A device writes only its own record `lastRead:<own deviceId>`, as a local change (§9.3), when the user's place changes: the chapter or verse shown in its main reader, or the section of a work opened. It MUST NOT write it for a place restored at start-up, so starting a device does not take the place away from the device that was really read on. `anchor` is a verse anchor (`from = to` = the verse at the top of the reading view, or verse 1 of the chapter; `ed` = the edition read) or a work anchor (the block at the top); writers SHOULD leave out `r` and `tc`. `updatedAt` is the writer's wall clock (for display only). The entity is `volatile` (§9.7): reading alone does not upload the file. Records of other devices are never projected into a device's own reading position.

**Offer.** `offer(S, own)` over a merged state `S` and the device's own deviceId:
1. `mine` = the live, complete and valid (§7.2) record `lastRead:<own>`, if any.
2. Candidates: every live, complete and valid `lastRead` record whose id is `lastRead:` followed by a deviceId `d` (16 lowercase hex), `d ≠ own`, whose `device:<d>` record is live (a removed device is never offered, §13).
3. `best` = the candidate with the newest record stamp `H` (§6.3; ties: the smaller id).
4. Result: `best` if there is one, `mine` is absent or `H(best) > H(mine)`, and `best.anchor` differs from `mine.anchor` when both are compared without `ed`, `r` and `tc`; otherwise none.

Ordering by the stamp, not by `updatedAt`, keeps the decision causal: a device that read after merging another device's place stamps its own place later (§4.4), whatever the wall clocks say. A device SHOULD show the result quietly (start page, reader) with the place, the device name (from `device:<d>`) and the time, MUST NOT navigate without the user's action, and MAY let the user dismiss it (kept locally, never in the file). Following the offer is a change of place and writes `mine`, which ends the offer. A verse place in an edition the device does not have opens in its default edition; a work place that cannot be placed (the work is missing) is not offered. Vector `lastread-offer`.

### 7.7 Own cross references and chains (`userXref`, `xrefChain`, `xrefChainItem`)

Since minor 2. Passages are `canonRange`s of KJV-numbered canon ids (§7.1); verse `000` stands for the start of a whole chapter and `999` for its end. Only references and the user's own text travel, never text of an edition.

**Links.** A `userXref` record links `from` to `to`. A link and its reverse (`from` and `to` swapped) are the same link: a device SHOULD NOT create a second record for a pair it already has in either direction, and shows a link at both ends. `kind` is the type of the link; the values of minor 2 are `""` (no type), `parallel`, `contrast`, `fulfilment`, `quotation` and `theme`. A device shows a value it does not know as no type and keeps it (§7.2 rule 5): it writes `kind` only when its user sets one, so a newer type is never lost on an older device. `label` is a short caption of the link. A device that cannot hold a link as it is (Studio: each side inside one book; at most 10,000 links) keeps the record in its mirror without projecting it.

**Chains.** An `xrefChain` record is the chain (title, introduction); its passages are `xrefChainItem` records pointing to it by `chain`, ordered by `position` (ties: smaller id first). Positions need not be contiguous: a device that reorders writes the new `position` of every item it moved, and shows the items in that order. Deleting a chain deletes its items too: the deleter writes a tombstone for every item it holds. An item whose chain is missing or deleted is kept in the mirror and not shown. Studio holds at most 500 chains of at most 300 passages; records beyond that stay in its mirror unprojected.

**Older devices.** A device of minor 1 or older keeps `kind`, `label` and the chain entities in its mirror and writes them back (§12.2); a Studio of minor 1 keeps `userXref` without projecting it (class A then). Nothing is lost in either direction.

### 7.8 Reading progress (`readChapter`, `readSection`)

Since minor 2 both apps project these entities (class **B**; **A** before). One record per KJV chapter (`readChapter:<canonId>`, `canonId` = `BBCCC000`) or per work section (`readSection:<hash>`, §8.3). A live record means "read"; a tombstone means "not read" (the user unmarked it or reset the progress on some device).

**Fields.**
- `readAt` (`min`): the first time any device read it. Unchanged since minor 0.
- `lastReadAt` (`max`, since minor 2): the newest time any device read it.
- **Per-device readings** (since minor 2): a field named `d` followed by the writer's deviceId (16 lowercase hex, e.g. `d0123456789abcdef`), kind `lww`, type `readTimes`: the readings this device itself recorded, as an array of at most 200 entries `[t]` or `[t, ed]` (`t` = `ms`, `ed` = the `edition` read in; `readSection` entries have no edition), sorted by `t` ascending (then by `ed`, an entry without `ed` first), without duplicates; above 200 the oldest are left out. Only the device named in the field writes it (one writer, so `lww` is exact); it writes the whole array whenever its own readings of that chapter change, and `[]` when it has none left but the record lives on. A device MUST keep the per-device fields of other devices (generic merge, §12.2) and MUST NOT write them.

The catalogue declares this family as `deviceFields` of the entity (`prefix`, `kind`, `type`); field names match `^d[0-9a-f]{16}$`. Projection (§7.2) takes every valid per-device field along with the catalogue fields; an invalid one is ignored, it does not quarantine the record.

**Reading the record.** The chapter is read when the record is live and complete. The number of readings is the sum of the entries of all per-device fields; a record whose per-device fields list no reading at all (written only by devices without them, such as an app of minor 1) counts as one reading at `readAt`. `readAt` and `lastReadAt` are counters and outlive an unmark (§5.1): they are the first and last reading ever, not of the current readings, so a device MUST NOT count `readAt` beside listed readings. A reading of a minor-1 device on a chapter other devices list readings for is therefore not counted (the chapter is still read). A device that shows only "read / not read" (the app) MAY ignore the per-device fields; it SHOULD still write its own when it records a reading, so other devices can count it.

**Writing.** Marking read: upsert with `readAt` and `lastReadAt` = the reading's time and the own per-device field. Unmarking or resetting: a tombstone (§9.3); it removes the readings of every device, which is the meaning of "unread" in both apps. A device that removes only some of its readings (Studio: unticking a reading plan day) rewrites its own field; if no reading of any device is left, it writes the tombstone.

Known limits: a delete concurrent with a reading on another device is resolved for the reading (§5.3), and the revive repair (§5.4) may bring back per-device fields the delete had covered, so a count can be too high until that device's next change. Per-device fields of a device that was removed (§13) stay until the chapter is unmarked.

**Older devices.** An app of minor 1 projects the records as before (it sees Studio's readings as read chapters) and keeps `lastReadAt` and the per-device fields. A Studio of minor 1 keeps the records without projecting them. Nothing is lost in either direction.

### 7.9 Open items between the apps (non-normative)

Records of these entities are kept, merged and written back by Studio unchanged (§7.2), so nothing is lost; they are not projected there yet. Each needs a decision before either app changes:

- **`history`**: one record per target (§8.3 derived id from `anchorKey(target)`), Studio stores one row per visit. Studio can project it as the newest visit per target; not done yet because navigation history is ephemeral (§5.9) and of low value across devices.
- **`slideDeck`** (class S): Studio's decks are files in its data folder, outside the change capture of `user.db`; projecting them needs the decks moved into `user.db` first. The app is not affected.
- **Clean up deleted entries** (§5.7 "Too large"): a writer may drop tombstones older than 30 days, but a follower adopts a drop only for tombstones older than the hard-cap age (365 days, §5.7 "Following a drop") and would write the younger ones back. Before Studio offers the clean-up, the follower rule needs the drop's age limit (proposal: a header field `dropAgeMs`, readers of older minors keep using 365 days, which only delays the clean-up). Needs agreement and the app's follower change.

### 7.10 Reading plans of both apps (`customPlan`)

Amendment of 2026-12-20, part of format 1.3 together with §7.11 (the one minor of Socinus Studio 1.0.0; the catalogue of `customPlan` is unchanged, so a device of minor 2 that knows this section reads and writes the same records). Each app syncs its own reading plans as `customPlan` records; their progress travels as `planState` and `planDay` records under the same `planId`, as for the bundled plans.

**`readings`.** One entry per plan day, in order: entry *n* is day *n*. An entry is an object `{"morning": [range, …], "evening": [range, …]}`, a `range` an object `{"canonFrom": c, "canonTo": c}` of KJV canon ids `BBCCCVVV` (books 1 … 66, `canonFrom` ≤ `canonTo`); verse `000` stands for the start of a chapter and `999` for its end, so a whole chapter runs from `BBCCC000` to `BBCCC999`. `evening` MAY be absent or `null` (no evening reading); a writer SHOULD write `[]`. Members of an entry or a range a device does not know are ignored. A writer SHOULD keep each range within one book and at most 20 ranges in each half (the app's limit for its own plans); a reader accepts more within the size of the type `readings` (§7.1). An entry without ranges is a day without readings: it keeps its number, so the progress of every later day stays on its day. Example of a two-day plan: `[{"morning": [{"canonFrom": 19001000, "canonTo": 19002999}], "evening": [{"canonFrom": 20001000, "canonTo": 20001999}]}, {"morning": [{"canonFrom": 19003000, "canonTo": 19003999}], "evening": []}]`.

**Origins.**
- `custom` and `import` (written by the app; `planId` `custom:<16 hex>` or `import:<16 hex>`, the prefix naming the origin): `readings` is the plan, `studioSpec` is `null`. Studio projects these plans read-only: it shows them with their progress (morning and evening as one list, a range across books split at the book's end) and does not change them; it writes their records only when it writes back the state of the whole set (restoring an older version, keeping held deletes). Studio keeps them only while it is linked: unlinking removes them from Studio (their progress stays), a new link brings them back.
- `studio` (written by Studio; `planId` `u-<16 hex>`): `studioSpec` is Studio's plan spec (generator version `v`, scope, pace, reading days `weekdays` as a bit mask from Monday, `startDay`; Studio `src-tauri/src/user/custom_plans.rs`) and `readings` are the days it generates, every range in `morning` (a day of a plan over many passages can have more than 20) and `evening` `[]`. Studio writes both whenever the plan changes and reads only `studioSpec`; a device without Studio's generator shows `readings`. Studio's builder refuses a plan whose readings would not fit the type `readings`; the plans it makes have about one reading a day for at most 3,650 days and fit.

**Days and dates.** Day *n* of a plan is its *n*-th reading day from `planState.startDay`. A Studio plan whose `studioSpec.weekdays` leaves out weekdays has reading days only on the others; a device that ignores `studioSpec` counts every calendar day. The day numbers, and with them the progress, are the same on both; only the date shown for a day can differ.

**Not projected.** A device that cannot hold a plan as it is keeps the record in its mirror without projecting it. Studio: `readings` the app would refuse, a `studioSpec` of a generator version it does not know, a `studio` plan whose `planId` does not start with `u-`, a `custom`/`import` plan whose `planId` does not start with `custom:`/`import:`, a `planId` with `.` (Studio's reading log cannot reference it), an `origin` it does not know, more than 50 own or 100 app plans, and, as shown in Studio (ranges split at book ends), a day with more than 200 readings or more than 200 chapters (the most a day can be marked read with) or a plan with more than 20,000 readings. Deleting a plan deletes its progress: the deleter writes tombstones for the plan's `planState` and `planDay` records too.

**Older devices.** A Studio before this amendment keeps `customPlan` records unprojected; its first cycle after the update takes the entity up once (§12.2 "Newly projected entities"): its own plans are sent, the app's appear. An app that projects only `custom` and `import` keeps Studio's plans in its mirror and writes them back unchanged (§7.2).

### 7.11 Audiobooks of both apps (`audiobookState`, `audiobookBookmark`, `listeningDay`, `listeningBook`)

Since minor 3 both apps project the four audiobook entities (class **B**; **A** before). No field, type or kind changes: this section states the rules the app already follows and how a device with another cut of a book takes part.

**Book keys and cuts.** A `bookKey` names one cut of a book (a delivery with its total length and chapter list): `catalog:<edition>` the cut of the bundled catalogue (the complete M4B, whose total is the catalogue's duration within ± 2 s plus the rounding of that duration), `catalog:<edition>@<s>` another cut of the same edition with a total of *s* seconds (the parts of a book without announcement and credits, an MP3 set with encoder padding), `sha256:<hex>` a book outside the catalogue (`<edition>` is `<work id>:<language>`). **`positionMs` is on the timeline of the delivery the `bookKey` names**, in `audiobookState` and in `audiobookBookmark` alike.

**Converting between cuts.** A device that holds another cut of the same edition MAY follow and write a record of a cut whose chapter table it knows; it converts a position as (chapter, offset in the chapter): the chapters of both cuts are aligned by their durations in order (two chapters are the same when their durations differ by at most max(3 s, 1 %); a longest common subsequence, exact matches within 250 ms counting double), the offset is kept up to the end of the partner chapter, a position in a chapter without partner moves to the start of the next aligned chapter (else to the end of the last one). Equal tables convert as they are (clamped to the end). Without any aligned chapter, or without the chapter table of either cut, a device MUST NOT convert: it neither follows nor writes that record. A device knows the table of a cut it holds or held, of the catalogue cut when the catalogue lists its chapters (`chapterMs`), and of `catalog:<edition>@<s>` when exactly one cut of the catalogue cut without at most two chapters at either end has *s* seconds within 2.5 s. Vectors: kind `timeline` (§14).

**Writing.** A device writes the record of the cut it holds. A device that keeps one book per edition whatever it holds (Studio) writes the record `catalog:<edition>` (its record of reference) when it knows the catalogue cut, else the record of the cut it holds, and also every other record of the edition it can convert to; each only when its own place is newer than the record's `updatedAt`. Every write of a position sets `updatedAt` to the time of the place (not the time of the write), so converting and writing again never makes an older place newer. A device that receives a record for a book it does not hold keeps it (the app shows the book as missing; Studio keeps the record until the book is imported).

**Resuming.** A device resumes a book from the newest `updatedAt` among its own place and the records it can convert; another device's newer place MAY be offered (for example "continue at chapter 12, 3:10 (from iPhone)"). The speed of the record that wins is played as the nearest speed the device has, and kept in the record unless the user changes the speed (§7.2 rule 5). A received `updatedAt` more than one minute past the device's wall clock counts locally as the wall clock at receipt plus one minute (a device whose clock runs ahead never holds a later place of another device back); the record keeps its value in the sync file and is never written back changed. A place restored from a backup is a local change and is capped the same way before it is written (as initial stamps, §8.2).

**Bookmarks.** A device places an `audiobookBookmark` on the cut it holds by the same conversion and keeps the record pending (§7.2) while it holds no cut of the book or cannot convert. Removing a book from one device's library is no deletion of its bookmarks: that device writes no tombstones for them (Studio puts them back when the book is imported again). Deleting a bookmark writes its tombstone as usual.

**Statistics.** `listeningDay` and `listeningBook` are what both apps count: listened time = min(wall clock, content time / speed), split at local midnight and at chapter starts; a listening day has at least one second listened; the statistics of `catalog:<edition>` and `catalog:<edition>@<s>` belong to one edition. The merge keeps the larger value per day, book and chapter (`max`) and the first end of a book (`min`), so two devices listening to the same chapter on the same day count the larger of their times, not the sum. Totals count a row with at most 25 h listened and four times that of content time and never overflow; the stored values stay as received.

**Older devices.** A device of minor 2 or older keeps these records in its mirror and writes them back (§12.2). A Studio's first cycle after the update takes the entities up once (§12.2 "Newly projected entities"); its own places are seeded with their own time and never beat a newer record of another device.

## 8. Ids

### 8.1 Random uids

New local records of `uid` entities get 32 random lowercase hex digits. Studio's existing `item_uid` is adopted when it is 32 lowercase hex; otherwise the seed formula (§8.2) applies. Id syntax (vector `ids`): regex `^[A-Za-z0-9][A-Za-z0-9:._-]{0,199}$`.

### 8.2 Seed uids and first sync

At creation and at join, rows that exist before linking get **seed uids**: `h32("sscloud-seed-v1|" + entity + "|" + canon(key))`, where `h32(s)` = the first 32 hex digits of SHA-256 of the UTF-8 of `s`, and `key` = `[dedupe key…, n]` with `n` the 0-based ordinal among local rows that share the dedupe key. The formula does not contain the syncId: two devices joining at the same moment with the same imported item produce the same uid (scenario `scenario-simultaneous-join`, plan hole H6a), and so do two devices that create two sync sets at once and merge them later (scenario `scenario-seed-two-sets`).

Dedupe keys (anchors as `anchorKey`, §8.3, unless noted): bookmark `[anchor]`; highlight `[anchor with r, style]`; note `[anchor, createdAt]`; collection `[lowercased name]`; collectionItem `[collection, ref or anchor]`; memoryVerse `[ed, from, to]`; prayerList `[name]`; prayerItem `[list, title, createdAt]`; document `[title, createdAt]` (Studio documents with a 32-hex `item_uid` keep it); tag, folder, bookmarkCategory `[name]`; savedSearch `[kind, query]`; userXref `[a, b]` with `a`, `b` = `from` and `to` in ascending order (first by start, then by end), so a link and its reverse match (§7.7). Derived-id entities (§8.3) need no seed. Other uid entities get random uids and are matched at a join only by id.

Join (a device with data):
1. Read the file into the mirror without projecting; store `encExpected` (§10.4).
2. Match each local row to a file record by its dedupe key (the merge rules of the app's FORMAT.md "merge" and Studio's `backup::restore` merge). Matched: adopt the file id; the local values become a record stamped with the row's `updated_at`/`created_at` in ms (clamped to at most the device's wall clock), counter 0, the joining deviceId, and are merged with the file record by §5.3, **including the copy rule of §5.5**, so a differing local text becomes a conflict copy instead of vanishing.
3. Unmatched local rows get seed uids. Unmatched file records are projected. Nothing is deleted; the preview shows the counts first.

Initial stamps at creation: the row's `updated_at` or `created_at` in ms, clamped to at most the wall clock (a row dated in the future would otherwise win every later edit until that time), counter 0.

### 8.3 Derived ids

Records with a natural key have deterministic ids, so devices never create two records for one thing. `anchorKey(a)` = the anchor without `r` and `tc`.

| Entity | Id |
|---|---|
| `tagLink` | `h32(canon(["tagLink", tag, owner.type, owner.uid]))` |
| `collectionItem` (ref items) | `h32(canon(["collectionItem", collection, ref.type, ref.uid]))`; anchor items have uids |
| `history` | `"history:" + h32(canon(["history", anchorKey(target)]))` |
| `readingPosition` | `"readingPosition:" + h32(canon(["readingPosition", anchorKey(anchor)]))` |
| `lastRead` | `lastRead:<deviceId>` (the writing device, §7.6) |
| `readSection` | `"readSection:" + h32(canon(["readSection", work, lang, sec]))` |
| `moduleFavorite` | `"moduleFavorite:" + h32(canon(["moduleFavorite", moduleKind, moduleKey, entryKey]))` |
| `audiobookState` | `"audiobookState:" + h32(canon(["audiobook", bookKey]))` |
| `listeningDay` | `"listeningDay:" + h32(canon(["listeningDay", day, bookKey, chapter]))` |
| `listeningBook` | `"listeningBook:" + h32(canon(["listeningBook", bookKey]))` |
| `planState`, `customPlan` | `planState:<planId>`, `customPlan:<planId>` |
| `planDay` | `planDay:<planId>:<day>` |
| `prayerLog` | `prayerLog:<item>:<day>` |
| `drillCard` | `drillCard:<cardId>` |
| `readChapter` | `readChapter:<canonId>` |
| `strongFavorite` | `strongFavorite:<t>:<n>` |
| `highlightLabel` | `highlightLabel:<color>` |
| `device` | `device:<deviceId>` |
| `pref` | `pref:<key>` |

### 8.4 Conflict-copy ids

`conflictId(entity, id, field, hLoser) = h32("sscloud-conflict-v1|" + entity + "|" + id + "|" + field + "|" + hLoser)` (§5.5).

## 9. Sync cycle

### 9.1 Steps

One cycle, identical on every platform:

1. **Stat (optional).** If the file's modification metadata is unchanged since the last successful read and nothing is dirty, stop.
2. **Read and check** the file (coordinated where the platform offers it, with a timeout). Missing → `E_MISSING` (§9.6), stop, unless the user is creating the file. Validate steps 1–11 of §6.5; encryption differs from `encExpected` → `E_DOWNGRADE` (§10.4); validate steps 12–13; not the device's sync set and not accepted by the user → `E_OTHER_SET` (§9.5); unknown-entity quota exceeded → read-only mode for this cycle (§6.4). On any error: set the status by class (§6.6) and stop; nothing is folded, merged or written. Captured changes (§9.3) wait, with their capture stamps, however many cycles fail.
3. **Identity checks** (before any fold): **own device removed** (`E_REMOVED`, §13), **clone** and **restore** (§9.5). A clone or restored installation takes a new deviceId before anything is folded.
4. **Fold** local changes into the mirror (§9.3), then the **history window** (§5.9).
5. **Sync set** union: `syncId = min(own, file's)`, aliases = all other syncIds seen (§9.5). **Returning device** check (§5.8).
6. **Siblings** (Studio only, §9.2): collect valid siblings of the same sync set whose encryption equals `encExpected`, compared on the header before any key is derived (as in step 2); a sibling with other encryption is skipped with a warning, the others are left alone.
7. **Merge** the file and the siblings into the mirror record by record: refuse records that fail §11.3 (remember the refused ids of the main file), merge (§5.3), create conflict copies (§5.5); then `recv` the newest stamp of each merged file (§4.3) and update `lastSeenH` from the main file (clamped, §5.8). A reader MAY skip a chunk whose `sha256` equals the hash of the chunk it last merged for the same `(entity, part)`.
8. **History window** again, **follow drops** (§5.7), **acknowledge** tombstones (§5.7), **revive repair** (§5.4), **project** changed records (§7.2), each in one database transaction with the mirror update. Update `maxRevSeen = max(maxRevSeen, file.rev)` and `ackRev = file.rev`.
9. **Decide.** In read-only mode stop here. Otherwise write only if the decision hashes (§5.6) differ, `decisionHash(writable state) ≠ decisionHash(file state)`, both without the ids refused in step 7 and without `ak` unless acknowledgements are due (§5.7), or a sibling was merged. Otherwise the file already holds everything: status "synced", stop. Subtracting the refused ids on both sides lets devices that refuse a record and devices that keep it (an older minor, another version, §11.3) reach quiescence instead of overwriting each other forever (scenarios `scenario-protect-refused`, `scenario-protect-refused-edit`, `scenario-free-edition-added`).
10. **Write:**
    1. update the own `device` record (`ackRev`, `lastSyncAt`, and the static fields) as a local change (captured and folded now);
    2. `rev = max(file.rev, maxRevSeen) + 1`;
    3. hard cap (§5.7), giving `dropEpoch` and `dropAcks`;
    4. set the journal flag "own write in progress" (§9.4);
    5. encode the writable state (§6) with the `salt` and `iter` of `encExpected`, reusing the stored bytes of unchanged chunks where possible (§10.2 for encrypted files);
    6. write in place (atomically where the platform allows);
    7. read back the header and check `rev` and `writtenBy`; set `maxRevSeen = rev`; clear the journal flag.
11. **Confirm.** Only after a confirmed read-back: increment the restore generation (§9.5), retire the merged siblings and apply the retention rule (§9.2). A failed write or read-back changes nothing else: the mirror still holds every folded change, so the next cycle sees the difference and writes again (scenario `scenario-journal`).

The own `device` record changes only in writes that are needed anyway, so devices reach quiescence (a cycle with nothing new writes nothing). Scenario vectors end with a quiescence phase and check that every device's state hash equals the file's (or, for devices that refuse a record, the file's minus that record).

### 9.2 Siblings

Providers resolve concurrent writes by keeping a "conflicted copy" beside the file. Desktops (Studio) MUST list the folder and treat as siblings the files whose name, after Unicode NFC normalisation:
- ends in `.sscloud` (case-insensitive) and is not the main file;
- has a stem (name without the extension) that starts with the main stem, followed by a rest that is exactly one of: ` (` any 1–160 characters `)` (Dropbox and Nextcloud "conflicted copy", Google Drive "(1)"); a space and 1–4 digits (iCloud); `-` and a 1–64 character tag `[A-Za-z0-9][A-Za-z0-9._-]*` (OneDrive device name); `_conflict-` and 8–31 characters of digits and `-` starting with a digit (older Nextcloud and ownCloud clients); `.sync-conflict-` and 1–64 characters `[0-9A-Za-z-]` (Syncthing);
- and whose rest does not contain `.merged-` or `.damaged-` (ASCII case-insensitive).

The second condition excludes retired siblings, damaged backups (§9.6) and every provider copy of them, whatever pattern the provider appends; without it a OneDrive-style name such as `<stem>-DESKTOP-ABC.merged-5` would match the tag pattern. Also not siblings: hidden placeholder files, temporary files, other extensions, other stems (vectors `siblings`, `siblings-nfc`, `siblings-retired`).

A sibling counts only when it is encrypted exactly as `encExpected` (§10.4), valid (§6.5) and of the same sync set (§9.5). The encryption MUST be compared on the header (§6.5 steps 1–11) before any key is derived, as for the main file: a sibling with other encryption (plaintext, another passphrase, salt or iteration count) is never decrypted, never merged and produces a warning (`E_DOWNGRADE`). Otherwise anyone who can write the folder could make every desktop derive keys with an iteration count of their choosing, and a sibling of another passphrase would be dropped without the warning (scenarios `scenario-downgrade`, `scenario-sibling-other-key`). Invalid siblings are left alone. Phones cannot list the folder; their changes still converge because each write carries the whole state (§9.4). Scenario `scenario-conflicted-copy`.

**Retiring.** After the main file has been written and confirmed (§9.1 step 11), each merged sibling MUST be retired: renamed to `<main stem>.merged-<sha256>.sscloud`, where `<main stem>` is the NFC stem of the main file (never the sibling's own name) and `<sha256>` is the 64 lowercase hex SHA-256 of the sibling's bytes as merged. If a file of that name already exists, it holds the same bytes and the sibling is renamed over it; a sibling is never deleted instead. Providers give a newer conflicted copy the name of an earlier one (iCloud reuses `Name 2` once it is free; OneDrive names copies by device), also between the read and the rename, so the desktop MUST retire a sibling in two renames through a **held name** `<main stem> (retiring <h>).sscloud`, where `<h>` is 16 random lowercase hex digits drawn for each retirement:
1. check that the sibling still holds the bytes it merged; a sibling that changed is not retired but read again;
2. rename it to a new held name and check the bytes there again; bytes that took the sibling's place in the moment of the rename stay under the held name, a sibling, and are merged and retired by a later cycle;
3. rename the held name to the retired name.

A sibling already under a held name (a retirement whose last rename failed, on this desktop or another) is retired by steps 1 and 3 alone: no provider gives a new copy a held name, and a new held name would make the copy new to every desktop again. A check or rename that fails (the provider holds the file) is retried by a later cycle from the step that failed; a desktop MAY repeat a failed step 3 a few times at once. A desktop that knows a sibling's bytes went into a confirmed write does not merge them again while their rename waits (they are in the main file), so a waiting rename is no reason to write the main file again. When the retired name would be longer than the folder takes (255 bytes on common file systems: a main stem of more than 175 bytes), the sibling is not renamed: it stays a sibling whose content is in the main file, and the user may delete it. So:
- no retired name matches a sibling pattern (the rest starts with `.merged-`), and neither does a provider copy of a retired file; a held name does (` (…)`), so a copy left under one is merged and retired like any sibling;
- siblings retired in the same cycle get distinct names (distinct bytes; equal bytes need only one file);
- retiring is idempotent: the same bytes, retired again by another desktop or after a resurrected sibling, give the same name and leave one file;
- a retired file always holds the bytes its name says, and nothing is deleted unread.

Phones cannot list the folder (above) and never retire siblings.

A retired file is not deleted at once, so the user can still open it; its content is in the main file.

**Lifecycle in Studio (non-normative).** Studio keeps per session what it knows of each sibling (`src-tauri/src/sync/siblings.rs`); nothing of it is stored, so after a restart every sibling is read again, which is harmless because merging is idempotent (a sibling merged but not yet retired, also one under a held name, is merged again once and retired after the next confirmed write). A sibling is keyed by its name and judged by its whole bytes (SHA-256), never by its first bytes: a copy that the provider is still downloading has the same first megabyte as the complete one.

| State | Meaning | Leaves it when |
|---|---|---|
| new | listed, not read yet | read: up to 8 siblings and about one file of the size limit (§6.4) per cycle, new and changed ones first; when due siblings are left over, the next cycle follows after 5 s |
| waiting | could not be read (locked, timed out, placeholder) or invalid bytes (still arriving) | read again with backoff 15 s → 5 min, and at once when its size or modification time changes |
| refused | will not merge as it is: other encryption, another sync set, a newer major, too large (§6.4), or invalid bytes that stayed the same for 10 minutes over at least 3 reads (damaged) | read again when its size or time changes, when the set's ids, the expected encryption or the passphrase change, and every 30 minutes |
| merged | merged into a write that is not confirmed yet | confirmed write → retiring; otherwise read again with backoff |
| retiring | merged and confirmed, rename due | renamed and gone; a refused check or rename is retried from the step that failed with backoff (15 s → 5 min; a retired name too long for the folder every 30 minutes), without a new merge or write, under the held name once the first rename went through; the same bytes read again (the provider touched the copy) are not merged; other bytes under the name → new |

A cycle that stops before step 6 (the main file is invalid or half uploaded) judges no sibling: what it read is read again with backoff, and bytes it read under the name of a merged sibling are judged afresh, never renamed as merged.

Studio tries a refused last rename three times at once before it waits for a later cycle. A listing asks for the size and time of at most 64 siblings, taking the names in turns, so a folder full of copies does not stall a cycle (a name listed without them is still read when it is new). A listing that fails (a read still hangs in the siblings' slot, the folder does not answer) makes the siblings wait longer each time (15 s → 5 min) instead of starting a cycle at every trigger; the idle check compares a listing with what the last cycle saw, and the memo's times run on a monotonic clock. A sibling that disappears (another desktop retired it) is forgotten; a provider's copy of a retired file is no sibling (rule above) and counts for the retention. Placeholders that a read does not download (iCloud Drive's hidden `.<name>.icloud` files on macOS 13 and older) count as waiting: Studio asks iCloud for the download (at most every 10 minutes) and reads the sibling once it is there; dataless files (File Provider, OneDrive Files On-Demand) are downloaded by the read itself. Sibling reads and renames have their own I/O slot with timeouts (20 s read, 60 s rename), so a sibling that is still downloading never holds up the main file. Settings › Sync shows how many siblings wait and how many will not merge (the latter as a warning), each with its reason, and lists the merged ones whose rename waits; every change of state is logged.

**Retention.** The retired files of a main file are the `.sscloud` files whose stem is the main stem followed by `.merged-` (provider copies of retired files included). In every cycle that retired a sibling, after the renames, Studio MUST delete the retired files whose header `writtenAt` (§6.2, read without a key, §6.5 steps 1–11) is more than 30 days before its wall clock or cannot be read, and then, of the rest, all but the 16 newest by `writtenAt` (ties: the older is the one whose name has the smaller UTF-8 bytes). At most 16 retired files therefore remain after such a cycle. Scenarios `scenario-siblings-retired` (three siblings retired in one cycle, the next cycle writes nothing, a re-merged copy does not add a file) and `scenario-retired-retention`.

### 9.3 Fold

**Capture.** Local changes are captured where they happen (SQLite triggers or the write hook, while a flag excludes changes made by the sync itself). The capture takes the causal stamp at once, `h = stamp(mirror record, wall)` (§4.4), and stores it **per changed column** in `sync_dirty`; a later change of the same column replaces its stamp with a newer one, other columns keep theirs. So an edit made offline on Monday keeps a Monday stamp even if every read fails until Friday, and a newer edit of another device made on Wednesday wins (scenario `scenario-offline-capture`; stamping at fold time would let the Friday stamp win and invert deletes); a second offline edit of another field on Friday does not lift the Monday field (scenario `scenario-offline-capture-fields`).

`sync_dirty` (Studio `user.db` V14, app step 12), one row per changed column:

| Column | Type | Meaning |
|---|---|---|
| `entity` | TEXT NOT NULL | catalogue entity name |
| `id` | TEXT NOT NULL | record id (§8) |
| `field` | TEXT NOT NULL | catalogue field name, or `$del` for a delete of the row |
| `h` | TEXT NOT NULL | stamp taken at capture (§4.1) |

Primary key `(entity, id, field)`; an insert for an existing key replaces `h`. Triggers compare `OLD` and `NEW` per column and write one row per column whose value changed; a delete writes `$del`. Where one synced field is computed from several local columns (a lossy mapping, §7.2), the field takes the newest stamp of its source columns. The fold deletes the rows of a key in the same transaction as the mirror update. After a clone or restore (§9.5) every `h` is rewritten to the new deviceId with `ms` and counter unchanged. If the mirror record has moved past the captured stamp by the time of the fold (it cannot in the cycle order of §9.1), the fold takes a fresh causal stamp.

**Fold** (cycle step 4), per dirty key, in one transaction with the mirror update, after which the key is no longer dirty. Each device keeps a **projection snapshot**: per record, the local values it last projected or folded successfully.
- **Row deleted:** if the mirror record is live, merge a tombstone `{del: {v: true, h}, ak: [own deviceId], bt?}` with the stamp captured for `$del`; `bt` per §5.5.
- **Row present:** the changed fields are those whose local value differs from the snapshot (`canon` comparison), or every field when there is no snapshot. Each becomes a new field state with its own captured stamp (a field changed without a column row of its own, through a lossy mapping, takes the newest stamp captured for the key). If at least one changed field is revivable (not `noRevive`, §5.2), or the record is absent or a tombstone, the delta also sets `del = {v: false, h}` with `h` = the newest stamp of the changed revivable fields (of all changed fields for an absent or deleted record); otherwise it keeps the record's delete register. `lwwText` fields get `pb` (§5.5); `max`/`min` fields get `m`.
- Fields not changed since the snapshot are never written, even if the record is incomplete, quarantined or the local value differs from the mirror for other reasons. So a device whose projection was skipped (§7.2) cannot overwrite newer values it never showed.
- **Protection at fold time:** before the result enters the mirror, it MUST pass §11.3. If it fails, the change is not folded (it never enters the mirror or the file), the key stays dirty, the snapshot is not updated, and the UI marks the item "not synced" (scenario `scenario-protect-local`).
- Fields that only differ through a lossy local mapping (rounded ranges, edition-less display) MUST compare equal: compare against the snapshot of what was projected, not against the raw mirror value. So applying a remote change never echoes back as a local change ("projection-stable").
- When one local row maps to several records (unique constraints), a local edit writes all of them, and a local delete tombstones all of them.
- A highlight that must change only in part is split: tombstone for the record, one new record per remaining part.

Unsynced local edits of revivable fields carry their capture stamps; a concurrent remote delete with an older stamp therefore loses, and the edit revives the record (data-loss-averse; §5.4).

### 9.4 Provider behaviour and convergence

Providers may: lose a write (overwrite with an upload from another device), create a conflicted copy, serve a stale local copy for a while, roll back to an older revision, deliver a half-downloaded or 0-byte file, or leave trailing bytes. The design answers each:

| Provider behaviour | Answer | Vectors |
|---|---|---|
| lost update | the writer still has everything in its mirror; its next cycle sees the hash difference and writes again | `scenario-lost-update` |
| conflicted copy | desktops merge the sibling and retire it (rename, bounded retention) after a confirmed write; phones repeat their write | `scenario-conflicted-copy`, `scenario-siblings-retired` |
| stale read | merge is idempotent; nothing missing is deleted; the device writes its union | `scenario-stale-read` |
| rollback | treated like a stale read; `rev` keeps rising from `maxRevSeen` | `scenario-rollback`, `absence-regressed-file` |
| forged or downgraded file | `encExpected` check, never merged or overwritten | `scenario-downgrade` |
| partial or placeholder file | invalid → no fold, no write; captured changes keep their stamps | `scenario-partial-read`, `file-truncated`, `file-empty` |
| trailing bytes | ignored after the end mark | `scenario-trailing-garbage`, `file-trailing-garbage` |

**Convergence.** Every device's mirror only grows in the lattice order (merge is a join; folds add newer stamps), except for the deterministic history window and the user-confirmed hard-cap paths. A device writes whenever the file lacks part of its mirror. Once every device has read a file version written after its own last change, and the provider stops losing writes, every mirror equals the join of all changes, and no device writes again. A device SHOULD back off (15 s → 5 min) after a read-back that shows another writer.

**Journal flag.** A device sets a persistent flag before writing and clears it after the read-back. If the app is killed in between, the next cycle sees the flag, treats the write as unconfirmed (the mirror still holds every change) and reads before writing again; it never assumes its last write arrived.

### 9.5 Sync sets and linking

- **Create:** a new random `syncId`, `aliases = []`, `rev = 1`, all local rows as records (§8.2). Writing over an existing valid file is never "create".
- **Accept:** a device accepts a file when the file's `syncId` equals its stored syncId, or the file's `aliases` contain it, or its stored aliases contain the file's `syncId`.
- **Other set** (`E_OTHER_SET`): ask "This is a different sync file — merge with it?". On yes, merge normally; the result has `syncId = min(both syncIds)` (string order) and `aliases` = the union of all other syncIds of both sides, sorted (scenario `scenario-two-sets`, plan hole H6b).
- **Unlink:** stop syncing; keep the data and the mirror.
- **Start over / new passphrase / turning encryption on or off:** only through "Start over": a new file **under a new file name** (the old file stays until the user removes it, so a device that still syncs the old name never meets the new file in its place), with a new `syncId`, a new salt (when encrypted) and `restartOf` = the old syncId in the header; the other devices choose the new file (a join). A device that meets a file whose `restartOf` equals its own syncId SHOULD explain that the set was restarted and offer to join it; it MUST NOT merge it silently (the encryption differs, §10.4).
- **Clone check** (§9.1 step 3, before any fold): each device keeps a random `instance` (32 hex) bound to the machine and outside every backup (iOS Keychain this-device-only, Android app storage without backup, Studio a file outside full backups that also stores a machine id; a different machine id means a new instance). The installation is a clone (restored backup on another machine, migration) if its own `device` record **in the mirror** carries another `instance`, or the file's `device:<own id>` record has another `instance` with a stamp newer than the device's last own write (scenario `scenario-clone`).
- **Restore generation:** (known limit: an iOS restore onto the **same** device may bring back `ThisDeviceOnly` Keychain items, so the outside counter is restored too and the restore goes unnoticed; this is harmless, because the restored stamps were captured before the backup and every newer change of this device is already in the file.) A counter is stored twice: in the mirror (so it is part of every backup of `user.db`) and outside every backup (Keychain this-device-only, Android no-backup storage, Studio's instance file). Both increment after every confirmed write. When they differ at step 3, the database was restored from a backup (scenario `scenario-restore`).
- **Clone or restore:** the installation MUST take a new random deviceId before folding anything, move the stamps of its captured changes to the new id (same `ms` and counter: the change keeps its time), write its new `device` record, and continue the cycle (a join with merge). The old id is never used again, because its clock state may have been restored to a point before stamps it already issued.
- **Full-replace restores** while sync is on are detected by the restore generation and handled as above. A restored backup cannot push deletions to all devices: missing records are never deletes (§5.6).

### 9.6 Unreadable, missing or foreign file

- **Waiting** (class `waiting`, vectors `file-empty`, `scenario-partial-read`): request the download (iCloud: start downloading the item; others: a coordinated read), retry with backoff 15 s → 5 min, never write. After 24 h of invalid reads, offer **Repair**: a desktop first keeps the bad file as `<stem>.damaged-<YYYY-MM-DD>.sscloud` beside it; then the device writes its writable state with `rev = maxRevSeen + 1`.
- **Foreign** (`E_MAGIC`, vector `file-foreign`): never overwrite; ask the user to choose the sync file again.
- **Newer** (`E_MAJOR`): §12.1.
- **Key** (`E_NEED_KEY`, `E_WRONG_KEY`): ask for the passphrase.
- **Too large**: §6.4.
- **Missing** (`E_MISSING`): iOS bookmarks and Android document URIs usually follow renames; desktops search the parent folder for a valid file with the same `syncId`. Otherwise status "Sync file not found" with "Choose the file again" (a join, §8.2).

### 9.7 Scheduling (non-normative)

Phones: no background execution; sync on start, on foreground, 15 s after local changes, every 5 minutes in the foreground, and once when going to the background. Studio: file watcher, a 2-minute timer, debounced after changes, and on quit (at most 3 s).

Studio (`src-tauri/src/sync/runtime/sched.rs`): one cycle at a time; triggers that arrive while one runs or before it starts make one cycle. After a failed cycle, errors that the next read may clear (class `waiting`, timeouts, a missing file, a lost compare-and-swap, an unconfirmed write) are retried after 15 s, doubling to at most 5 minutes; errors only the user can clear (key, foreign, newer, other set, security, too large) every 15 minutes. Local changes and focus do not shorten a running backoff; "Sync now" does. The user can pause sync: nothing is read or written, captured changes keep their stamps (§9.3) and are folded on resume. On quit, a cycle still running after 2.5 s stops before its database transaction, its write or its sibling renames; nothing it did not do is lost, because captured changes and the mirror persist (§9.4 journal flag).

Changes of `volatile` entities (§7.3) alone do not trigger the 15 s sync: they are written with the next other write, when going to the background, or at the latest every 5 minutes. So reading and listening do not upload the file every few seconds.

Phones cannot see siblings (§9.2). When a phone finds conflicted copies of its sync file by name in a document picker or the provider reports them, it SHOULD show a hint "Open Socinus Studio to merge conflicted copies".

## 10. Encryption

Encryption is optional (M5). It protects the content from the cloud provider and anyone with the file; it does not hide the number, sizes and entity names of chunks. Without it, anyone who can write the folder can change records undetected (a plaintext file carries no MAC), so Studio creates new sets encrypted unless the user switches encryption off explicitly (audit 2026-12 F7).

### 10.1 Key derivation

- `K = PBKDF2-HMAC-SHA256(password = UTF-8 of the NFC-normalised passphrase, salt = the 16 bytes of enc.salt, iterations = enc.iter, length = 32)`.
- `encKey = HMAC-SHA256(K, "sscloud-enc-v1")`, `macKey = HMAC-SHA256(K, "sscloud-mac-v1")`.
- `keyCheck` = the first 16 hex digits of `HMAC-SHA256(K, "sscloud-key-check")`.
- `enc.salt`: 32 lowercase hex, random at file creation. `enc.iter`: writers MUST use 600,000 when creating; readers MUST accept 100,000 … 10,000,000 and reject other values (`E_HEADER`).
- Writers MUST keep `salt` and `iter` of `encExpected` (§10.4); a file whose `iter` differs from the stored value is a downgrade, not a new setting. A new passphrase means a new file (§9.5).
- Passphrases MUST have at least 10 characters (after NFC) and MUST NOT consist of one repeated character; the UI says that a lost passphrase cannot be recovered.

The passphrase is NFC-normalised so that the same passphrase typed on macOS, Windows, iOS and Android derives the same key (vector `kdf`, last two cases; values computed independently with Python `hashlib`).

### 10.2 Chunk sealing and header MAC

- Each chunk: `AES-256-GCM(key = encKey, nonce = 12 bytes, aad = UTF-8 of "sscloud-v1|" + syncId + "|" + entity + "|" + part (decimal), plaintext = the deflated bytes)`, stored as `ciphertext || 16-byte tag`. The nonce is stored in the chunk entry; `sha256` is over the stored bytes.
- A nonce MUST be 12 bytes from a cryptographically secure random generator for every newly sealed chunk (never a counter, a timestamp or a hash of the content; with random nonces the GCM bound allows far more chunks than any set ever writes). A writer MAY reuse a stored chunk byte for byte (same plaintext, same entity, same syncId); it MUST NOT seal different plaintext under a nonce used before.
- `mac` = lowercase hex `HMAC-SHA256(macKey, canon(header without the key "mac"))`. It binds the chunk table (hashes, nonces, offsets) and `rev`, `syncId`, `dropEpoch`, `dropAcks`, `restartOf`, `aliases` to the passphrase. So a single chunk cannot be replaced by an older one, moved under another entity or part, or the header edited (vectors `file-header-mac`, `file-chunk-swap`, `file-bad-tag`). A rollback of the whole file to an older valid version cannot be detected by cryptography; the merge handles it (§9.4).

The vector `file-enc.sscloud` uses a fixed salt and fixed nonces so that implementations can check their decryption byte for byte; real writers use random values.

### 10.3 Key errors

`keyCheck` tells a wrong passphrase (`E_WRONG_KEY`) apart from a damaged file (`E_MAC`, `E_CHUNK_TAG`). No passphrase → `E_NEED_KEY`. In both cases the device asks for the passphrase and writes nothing (vectors `file-wrong-key`, `file-need-key`, scenario `scenario-encrypted`). The passphrase is stored only in the platform's secure storage (Keychain, Android Keystore-backed storage, Studio OS keychain or owner-only file as decided by S4).

### 10.4 Downgrade protection

At create and at join a device stores `encExpected` = `null` for a plaintext set, or `{salt, iter, keyCheck}` of the encrypted file. From then on (checked on the header, before any key is derived, so a forged `iter` cannot make the device spend minutes in PBKDF2):
- a main file whose `enc` is missing or differs in any of the three → `E_DOWNGRADE`: no merge, no write, a warning "The sync file was replaced by one with different encryption";
- a sibling whose `enc` differs is never merged and never renamed (warning);
- syncIds are added to `aliases` only from files that passed this check (and, when encrypted, the MAC);
- turning encryption on or off, or changing the passphrase, happens only through "Start over" (§9.5), which links every device anew.

Without this rule anyone who can write into the folder could drop a plaintext file (or sibling) with the set's syncId in its aliases and a tombstone for every record, and the devices would merge it (critic finding H2; scenario `scenario-downgrade`).

## 11. Content protection

Protected text (everything from `library.szdb`/`studio.szdb`: works, footnotes, glossaries) MUST NOT appear in the sync file, in any form, encrypted or not. RNT1630 is no longer protected (ADR 0010); it is shipped content, not user data, so the sync file still carries only references to it, never its text.

### 11.1 Anchors

Anchors carry addresses only, never text (vector `anchors`):
- **Verse:** `{k: "v", ed, from, to, r?, tc?}`: `ed` an `edition` or `null` (unknown edition); `from ≤ to` canonical verse ids; `r = [start, end]` UTF-16 code unit offsets in that edition's text of the first and the last verse (`start < end` when `from == to`; `end ≥ 1` otherwise; both ≤ 100,000).
- **Work:** `{k: "w", work, lang, sec, ord, r?, tc?}`: `work` a `slug`, `lang`, `sec` as in §7.1, `ord` the block ordinal 0 … 1,000,000, `r` UTF-16 offsets in that block (`start < end ≤ 1,000,000`).
- **Lexicon:** `{k: "x", t: "H" | "G", n}` with `n` 1 … 99,999; only where the field type is `target`.
- No other keys. Offsets count UTF-16 code units, the app's unit; Studio converts (`charToUtf16`, `utf16ToChar` cases; an offset inside a surrogate pair is invalid).

**Protected anchors:** every work anchor; a verse anchor whose `ed` is `null` or not free. Free editions are defined only by `catalogue.json`: the list `freeEditions` (the editions of the app, the public-domain editions of `bibles.szdb` in Studio's `content/editions.rs`, and the original-language texts) and every code matching `moduleCodeRe` (`M_…` modules of the app such as `M_LXXG`, `M_LXXE`; `U_…` modules the user imported into Studio). Every other code is protected. A minor version MAY add codes to `freeEditions` (never remove one, §12.1): older devices then refuse documents that embed the text of a newly free edition, and the refusal rule of the write decision (§9.1 step 9) keeps both sides quiet (scenario `scenario-free-edition-added`; vectors `anchors`, `protect-doc`).

### 11.2 Text check `tc`

`tc` lets the receiver check that its text is the text the sender anchored against, without carrying the text:
- `tc = first 16 hex of SHA-256(UTF-8 of "scb-sync-v1:" + normalize(units joined by "\n"))`.
- `units` = the whole verses `from … to` of that edition, or the whole block; never a part of a unit. A hash of a part of a text is forbidden.
- `normalize(s)`: replace every maximal run of characters matched by ECMAScript `\s` with one space (no trimming); then replace `‘ ’ ‚ ‛ ´ `` ` `` by `'` and `“ ” „ ‟` by `"` (the app's `normalizeText`).
- `tc` is allowed only on protected anchors with a known edition (`ed` not null) and on work anchors; anywhere else it is invalid.

Receiver: equal `tc` → place the anchor exactly; different or no local text → keep it pending (Studio) or unresolved (app). Re-anchoring on the sender emits fresh ranges and the devices converge.

### 11.3 Protection check

Every device MUST run this check on every record **when folding a local change** (§9.3: a failing change never enters the mirror; the item shows "not synced") and on every incoming record **before merging it**. An incoming record that fails is **refused**: it is dropped before the merge, never merged, projected or written back, and the device logs it and shows the number of refused entries. (Unlike quarantine, §7.2, which keeps a record.)

A refused record of the main file is subtracted from the file state before the write decision (§9.1 step 9). Otherwise a device that refuses a record and a device that keeps it (an older minor without that entity, or a device of another version) would each find the file different from their state and overwrite each other forever (critic finding K2, scenario `scenario-protect-refused`). The refusing device still writes when it has something new; its write then drops the record from the file, and the keeping device writes it back on its next own change. Both are correct: the record is never in a refusing device's mirror, and the protection rules are frozen per major (§12.1), so every device of a major refuses the same records.

The checks, for every field of every record, known or unknown entity:
1. No field named `snippet` or `fingerprint`; no object key `snippet` or `fingerprint` at any depth in any value.
2. Fields of type `anchor`, `anchor?`, `target`: a valid anchor (§11.1) of the allowed kinds.
3. `verseAnchors`: every element a valid verse anchor without `r`.
4. `doc`: `type` is a string of 1 to 32 units.
   - `"doc"` (notes): recursively, for every node:
     - a `dossierEmbed` has no `content`, `text` or `marks`, and `attrs` only `dossierId` and `lang` (strings of at most 64 units);
     - a node with `attrs.anchor` has a valid anchor; if it is protected, the node has no `content` or `text`, and `attrs` has no `text`, `html`, `content` or `quote`. Free verse embeds (any free edition, including `U_…` modules) may carry their text (as Studio's `doc.rs`).
   - every other type (Studio's Bible studies `"study"` and sermon outlines `"sermon"`, and types a later minor adds): at any depth (up to the canonical depth limit), every object with a non-null `anchor` has a valid anchor of the kinds verse and work; if it is protected, that object has no `html`, `content` or `quote`, and its `text` is absent or `""`. Embedded anchors travel in wire form (§8.3), as in notes.

   A device that does not show a document type (an app without Bible studies, a type of a later minor) keeps the record in its mirror and writes it back unchanged, byte for byte (§12.2); it never drops it, rewrites its `doc` or offers to edit it (read-only display is allowed).
5. `deck`: `slides` is an array; a slide with `kind: "quote"` or `protected: true` has no `text`; a column with `protected: true` has no `text` (as Studio's `sanitize_deck`).
6. `blockData`: if it has `anchor`, its keys are only `anchor` and `note`, and `anchor` is a work anchor; if it has `passages`, its keys are only `passages`, `versions`, `layout`, `verseNumbers`.

Vectors (attack cases): `protect-anchor-text`, `protect-doc`, `protect-doc-structured`, `protect-deck`, `protect-block`, `protect-unknown`; a device that does not show a document type: `scenario-doc-unknown-type`.

### 11.4 Implementation rules

- Snippets, fingerprints and previews are built locally from the device's own text after projection; they never enter the mirror.
- Oversized values are quarantined (§7.2) and oversized lines invalidate the file (§6.3); neither path lets a device project a field it cannot check.
- The app's existing test that no protected text leaves the device applies to the sync emitter as well; Studio's sanitizers run on emit and on apply.

## 12. Versioning

### 12.1 Major

The magic byte and `formatVersion.major` are the format major (1). A reader that meets a higher major (`E_MAJOR`) MUST stop writing and show "Update the app". It MAY keep showing the device list from its mirror. Changing the major is reserved for changes old readers cannot merge safely.

**Frozen per major** (catalogue key `frozen`): `moduleCodeRe`, `editionRe`, the protection rules of §11.3, the history window (§5.9), the kind of every field (§5.2) and the `noRevive` marks; `freeEditions` may only grow. A minor version MUST NOT change the others: devices that evict or order records differently would write against each other forever. Refusals are safe to differ in one direction only, because refused ids leave the write decision on both sides (§9.1 step 9).

### 12.2 Minor and unknown data

A minor version adds entities, fields, kinds of anchors in new entities, or pref keys. Readers MUST:
- merge unknown entities and fields generically (§5.3; counters declare themselves with `m`), keep them in the mirror and write them back;
- run the protection check (§11.3) on them as well;
- never project them.

Writers set `formatVersion.minor` to the highest minor they implement. Vectors `merge-unknown`, `scenario-unknown-minor` (plan hole H9).

**Newly projected entities.** A minor may widen the class of an entity (§7.2) or add an entity a device already kept as unknown. A device that, after an update, projects an entity it only kept before MUST, in its first cycle with the new version:
1. match its own rows of that entity to the live records of its mirror by the dedupe key (§8.2), as at a join: a matched row takes the record's id and its values are merged as stamped at the row's time (the copy rule included); unmatched rows get seed uids;
2. project every live, complete and valid record of that entity in its mirror (records unchanged by the merge included);
3. remember which entities it projects, so the step runs once.

Rows created before the update are thus sent once, and records other devices wrote before the update appear without waiting for a change.

### 12.3 Changelog of the format

See §16.

## 13. Device registry

Each device writes only its own `device:<deviceId>` record (fields in §7.3): name, platform, app, appVersion, formatVersion, instance, `ackRev` (the `rev` of the last file it read successfully; diagnostics only, never used for decisions since acknowledgements moved into the tombstones, §5.7), `lastSyncAt` (its wall clock at its last write; decides which devices are active, §5.7). Devices MAY show the list with the time of the last write and the clock warning (§4.5). Removing a device from the list writes a tombstone for its record; a device that finds its own record deleted MUST unlink and tell the user (`E_REMOVED`); it checks this in §9.1 step 3, before folding anything. Removing a device also retires its id from all acknowledgement sets (§5.7) and ends offers of its reading place (§7.6).

## 14. Test vectors

`docs/sync/vectors/*.json`, one vector per file, each with `vector` (= file name), `kind`, `spec` (the section it proves), `description`. `.sscloud` files beside them are the byte inputs of `file-*` vectors. Expected states, verdicts and the semantic `live`/`gone`/`count` expectations of scenarios were written by hand; ids, KDF results and text checks were computed with Python's `hashlib`, independently of the reference code. State hashes were filled in by the checker (`--fix` fills only empty values) after the hand-written states had been checked.

| Kind | Input → expected |
|---|---|
| `canon` | value → canonical text + SHA-256; raw text → accepted or error code |
| `hlc` | parse, order, succ, now, recv, stamp operations with clock state before and after |
| `record` | wire line → expanded record (and back, byte for byte) or error |
| `merge` | input states → merged state + state hash, for every order, with duplicates and both groupings |
| `absence` | mirror + file → merged state, whether a write is needed |
| `textconflict` | local + incoming → merged state, conflict copy ids (both merge directions) |
| `file` | `.sscloud` bytes (+ passphrase) → header, state, state hash, or error code + class |
| `siblings` | main name + candidate → sibling yes/no; optionally candidate → retired yes/no, candidate → held name yes/no, bytes → retired name |
| `anchors` | anchor → valid/reason, protected; text → normalized, `tc`; offset conversions |
| `protect` | record → accept or refuse |
| `schema` | record → projected fields, incomplete, quarantine or deleted |
| `prefs` | key + value → accept, reject or unknown |
| `offer` | state + own deviceId → the offered `lastRead` id or `null` (§7.6) |
| `kdf` | passphrase, salt, iter → K, encKey, macKey, keyCheck |
| `ids` | seed, derived and conflict ids; id syntax |
| `scenario` | devices, provider actions and sync steps → converged state hash, rows per device, header fields |
| `timeline` | chapter durations of two cuts + position → position on the other cut or `null`; catalogue chapters + seconds → the trimmed cut or `null` (§7.11) |

Implementations (Studio S1, app A1) MUST pass every vector in their normal test command. The checker also proves the vectors themselves: `node scripts/sync-vectors/check.mjs` (Node built-ins only).

## 15. Deviations from plan

The plan (`V040-SYNC-PLAN.md`, rev. 2, §2) was followed except where writing this spec exposed a hole or a contradiction:

1. **No 30-day tombstone compaction (plan §2.5, §2.6).** Instead a tombstone never carries field values: a delete covers all earlier values through `dh` (§5.1, §5.3). Reason: dropping field values by age makes the merge non-associative (a compacted tombstone merged with an older copy re-gains values depending on order), so devices could diverge. It is also better for privacy: deleted text leaves the file at the next write instead of after 30 days. Needs the revive repair (§5.4).
2. **AAD without `rev` (plan §2.1: `syncId|rev|entity`).** With `rev` in the AAD, unchanged chunks could not be reused byte for byte (plan §2.3 step 6). The header MAC (§10.2) now binds `rev` and the chunk table, so splicing or rolling back single chunks is still detected. The keys for sealing and MAC are derived from K by HMAC with labels.
3. **`clockWarn` is derived locally (plan §2.2).** Storing it in the writer's device record contradicted "each device writes only its own record" (§13).
4. **Cycle order (plan §2.3).** Local changes are folded before the merge; folding after the merge would compare against values just received and re-stamp remote edits as local ones. The revive repair is a new step.
5. **Conflict copies (plan §2.11).** Any device holding the losing value creates the copy, with a deterministic id and stamps, not only its author; the plan's test "pb older than the local value" misses a lost update followed by a third device's edit. The `pb` rule keeps the foreign base across own consecutive edits. Copy titles are not stored in the data (no fixed language); `conflictOf` links the copy.
6. **Unknown entities are merged generically (plan §2.2: "copied through as-is").** Copying a chunk as-is cannot merge two devices' versions of it. Counters carry `m` so that no catalogue is needed.
7. **`prayer_ref` (missing in the plan inventory)** is synced as the field `refs` of `prayerItem` (verse anchors).
8. **Studio `item_uid`** is adopted only when it is 32 lowercase hex (Studio's `item_uid` allows `[a-z0-9-]{8,64}`); other uids get seed uids.
9. **Unsynced local edits are stamped at fold time,** so they revive a concurrent remote delete (data-loss-averse), consistent with "an edit newer than a delete revives".
10. **Strict canonical text (§3.2) for lines and header;** protection failures are refused per record, schema failures quarantined per record (plan §2.12 said "hard error" without saying for what).
11. **The device record changes only in needed writes** (plan §2.3 step 3/6), so a cycle can write nothing and devices reach quiescence.
12. **Sibling names are an explicit list of patterns (§9.2),** so `.damaged-*` backups (plan §2.4) and user copies such as `… backup.sscloud` are not merged.
13. **The history window ranks by the field stamp of `visitedAt`,** not by its value, so every device evicts the same records.
14. **Hard cap by tombstone count only** (plan §2.5 also named "the tombstone chunk exceeds 5 MB"; there is no tombstone chunk, tombstones live in their entity's chunk).
15. **`bookmark.note` is `lww`, not `lwwText`.** The plan's `lwwText` list does not include it, and a conflict copy would be a second bookmark at the same anchor, which the app's unique constraint folds back.
16. **Major check first (§6.5 step 4).** A newer major is reported before the header is parsed, so a future header layout cannot be misreported as damage.

Changes after the independent review of the first draft (same day; finding ids of that review):

17. **K1 — free editions from the catalogue.** The plan named five free editions; Studio's `bibles.szdb` editions, the app's `M_LXXG`/`M_LXXE` and Studio's `U_…` imports were missing, so free embeds were refused. `catalogue.json` (`freeEditions`, `moduleCodeRe`, `editionRe`) is now the only normative list.
18. **K2 — refusal at fold time, decision minus refused.** A refused record made refusing and keeping devices overwrite each other forever. Protection rules and the history window are frozen per major (§12.1).
19. **H1 — repair from the pre-merge mirror with `o`.** Repairing from the local row with a fresh stamp let a stale device's older value win. Repairs now carry `h = dh` and the original stamp `o` and are deterministic; folds write only fields changed since the projection snapshot. (The review proposed `h = merged.del.h`; `del.h` moves with every later upsert, so a later stale repair could still win. `dh` is fixed per delete.)
20. **M3 — seen texts on tombstones (`bt`).** A delete against an unseen text edit keeps the text as a conflict copy, and `noRevive` fields no longer revive. (The first revision stored one scalar `b` = newest stamp seen; a later edit of another field, such as moving the note, raised `b` above the unseen text and lost it. Second review, R2.) Cost: an older text that a stale device still holds becomes a spurious copy.
21. **M2 — acknowledgement sets instead of rev-acks.** The review suggested a graveyard chunk of 8-byte hashes of dropped ids. Rejected: a hash without its stamp cannot be ordered against a later revive (`merge` would have to treat the graveyard as a delete of unknown age, which breaks associativity), and a graveyard with stamps is a tombstone. Instead `ak` records which devices hold each tombstone; the cap drops only fully acknowledged, file-confirmed tombstones per entity (50,000), with `dropEpoch`/`dropAcks` replacing `dropFloor` and `dr`.
22. **H2 — `encExpected`, `E_DOWNGRADE`.** Plaintext or re-keyed files and siblings are never merged into an encrypted set.
23. **M1, M4, M6, M7, N1–N10:** kind order and "kinds never change" (§5.2, §5.3); seed uids without syncId, join with the copy rule and clamped stamps (§8.2); sum, record and unknown-entity limits and a depth-limited parser (§3.1, §6.4); `HLC_MAX` (§4.1); one parse code `E_CANON`; per-entity state hash; siblings renamed; Unicode terms; float prefs skipped; conflict copies of ordered items not shown in place; passphrase minimum; `restartOf`; journal flag; random nonces; clone and own-device checks before the fold (§9.1 step 3); restore generation; volatile entities.

Changes after the second review (finding ids R1–R7, N1–N5 of that review):

24. **R1 — stamps at capture time.** Folding only after a successful read (first revision) stamped offline edits days late, so they beat newer edits and inverted deletes. The write hook now stamps at capture (§9.3); clones move captured stamps to their new id.
25. **R3, R5 — acknowledgement cost.** Cap also by raw tombstone bytes (8 MiB), removed devices leave `ak`, `device` tombstones are kept, and `ak` alone does not trigger writes until acknowledgements are due. The review also suggested compact device indices; not done, because indices into a device list are not stable under merge, and pruning plus the byte cap bound the size already.
26. **R4 — refused ids on both sides** of the write decision; **N5** — `freeEditions` may grow in a minor (safe after R4).
27. **R6 — parts and read-only.** An entity may span several part chunks (`part`, AAD with the part); 1024 chunks, 256 MiB raw in total. The unknown-entity quota leads to read-only mode instead of a stop.
28. **R7** — tombstones may carry `noRevive` values written after the delete (§5.1, vector `record-wire`).
29. **N1–N4, M5/N10 leftovers** — encryption check before key derivation; restore counter stored twice; `lastSeenH` clamped; Start over under a new file name; clone check, own-device-removed (`E_REMOVED`), restore generation and the journal flag now have simulator code and vectors (`scenario-clone`, `scenario-restore`, `scenario-journal`, `scenario-cap-removed-device`).

Changes after the third review:

30. **R8, R9.** Capture stamps are kept per field (`sync_dirty` schema in §9.3), so a later offline edit of one field no longer lifts an older one. `bt` entries carry `{o, pb}` and the copy rule against a delete follows the rule for two live versions, so a stale device no longer resurrects a superseded draft; the three-author over-copy remains (§5.5).

Changes after the Studio implementation (S1):

31. **Retired sibling names (§9.2).** The first rule renamed a merged sibling to `<sibling stem>.merged-<rev>.sscloud`; for OneDrive names (`-DEVICE`) the result matched the tag pattern again, so the sibling was merged and the file rewritten every cycle. Using the main stem with `rev` instead would give several siblings retired in one cycle the same name. Retired names now use the main stem and the SHA-256 of the sibling's bytes (distinct per content, idempotent), sibling names whose rest contains `.merged-` or `.damaged-` are excluded for every provider pattern, and retention is bounded (30 days by `writtenAt`, at most 16 files).
32. **Sibling lifecycle (§9.2).** A sibling's encryption is now compared on its header before any key is derived, like the main file's; before, a sibling with another passphrase or salt was decoded first (a key derivation with its iteration count) and then dropped as invalid, without the warning the rule demands (vector `scenario-sibling-other-key`). A merged sibling is renamed only while it still holds the merged bytes, and may replace an existing retired file instead of being deleted, so a newer copy under a reused name is never deleted unread (Studio renames through a fresh sibling name and checks the bytes there). A failed rename no longer makes the next cycle merge the sibling and write the main file again. The non-normative lifecycle of siblings in Studio is new; the file format is unchanged.

33. **Two-step retirement normative (§9.2).** Re-review R3-1 of the Studio implementation: the two renames through a held name were non-normative, and the rule still allowed deleting a sibling whose retired name existed. When the second rename failed, Studio still knew the copy by its old name, took the held name for a new sibling, merged it and wrote the main file again, every 15 seconds while the provider held the file, each time under a new held name that other desktops merged too. The checked renames through a held name are now normative, a copy under a held name needs the second rename only and is retried from the step that failed, known merged bytes are not merged again while their rename waits, a sibling is never deleted instead of renamed, and a retired name longer than the folder takes is not attempted. Vector `siblings-retired` (held names), scenario `scenario-siblings-retired` (a copy left under a held name). Phones do not list the folder and are not affected; the file format is unchanged.

Changes after the review of the Socinus Bible 1.1.0 implementation:

34. **Stamp overflow does not stop the cycle (§4.3).** The rule said a record could carry the last stamp before `HLC_MAX` only if a writer broke §4.1. That was wrong: `4102444800000.ffff.<dev>` is valid and has no successor. An implementation that failed the cycle on that `E_HLC` stopped syncing for good once such a record arrived, and stopped writing when it was its own `device` record. Now only the change to that record is not written; the cycle goes on (scenario `scenario-hlc-overflow`). The scenario writes nothing after a failed stamp, because what a failed stamp does to the clock is not specified. The file format is unchanged.

Open points (outside this spec's authority):
- The `app.*` pref keys and their value schemas are to be confirmed by A3; the app's plan id charset (`planId`) likewise.
- Passphrase NFC normalisation needs `unicode-normalization` in Rust (S1).
- The free-edition list must be extended in `catalogue.json` (and thus in a new major, §12.1) when Studio or the app adds a public-domain edition; until then such an edition is protected, which is the safe direction.
- `.sscloud` vectors are reader vectors: writers are checked by decoding their output, not by comparing bytes, because DEFLATE output differs between libraries.

## 16. Changelog

- **1.3** (2026-12-21, minor 3; the one minor of Socinus Studio 1.0.0): the audiobook entities `audiobookState`, `audiobookBookmark`, `listeningDay` and `listeningBook` become class **B** (Studio projects them); no field, type or kind changes. §7.11 states that `positionMs` is on the timeline of the delivery the `bookKey` names, how a device with another cut converts through (chapter, offset), which records it writes and that it resumes from the newest `updatedAt`. The reading plans of the amendment of 2026-12-20 (§7.10) belong to this minor. Vectors `timeline-conversions` (new kind `timeline`: complete M4B ↔ parts ↔ MP3 set, `catalog:<id>` ↔ `catalog:<id>@<s>`) and `scenario-clamp-no-echo-studio` (Studio at 2.5×, a phone that plays at most 2×). Writers that implement them write `formatVersion.minor = 3`. Readers of minor 2 and older keep the records in their mirror and write them back (§12.2); nothing changes on the wire, so devices of all minors sync with each other.
- **1.2** (2026-12-20, amendment): §7.10 writes down the entry shape of `readings` (an object per day with `morning` and `evening` ranges `{canonFrom, canonTo}`, as the app writes it) and the rules for reading plans of both apps: Studio projects `customPlan` (it kept the records unprojected before, §7.9), shows the app's plans read-only and writes `readings` beside `studioSpec` for its own plans. The catalogue, the file format and `formatVersion.minor` are unchanged; devices of every minor keep syncing with each other.
- **1.2** (2026-12-17, minor 2): own cross references both ways: `userXref` becomes class **B** (Studio projects it) and gains `kind` and `label`; new entities `xrefChain` and `xrefChainItem` (chains of cross references); rules in §7.7, dedupe key in §8.2, the one-time step for newly projected entities in §12.2. Reading progress both ways: `readChapter` and `readSection` become class **B**, gain `lastReadAt` (`max`) and per-device readings `d<deviceId>` (type `readTimes`, catalogue key `deviceFields`, projection rule 4 of §7.2, rules in §7.8). Pref key `app.quickCopy` (§7.4, the app's copy settings for a text selection). New cases in `schema-projection` and `prefs`. Writers that implement them write `formatVersion.minor = 2`. Readers of minor 0 and 1 keep the new fields, entities and pref key in their mirror and write them back (§12.2), so devices of all three minors sync with each other: an app of minor 1 shows the links without type and label and keeps both.

- **1.1** (2026-12-11, amendment): §4.3 a change that cannot be stamped because its record carries the last valid stamp is not written, and the cycle goes on (also for the own `device` record); the earlier claim that no valid record can carry such a stamp was wrong (deviation 34). Scenario `scenario-hlc-overflow`; the reference simulator follows. Implementations and scenario runners must follow; the file format is unchanged.
- **1.1** (2026-12-11, minor 1): new entity `lastRead` (one record per device, `volatile`) and the offer rule of §7.6 ("Continue reading … from <device>"); pref keys `shared.fontStep` and `app.contentLanguage` (§7.4). Rule 5 of §7.2: a value a device cannot use fully is limited only where it is used, never written back (`audiobookState.ratePct` 25 … 400 against players up to 200). Vectors `lastread-offer` (new kind `offer`), `scenario-clamp-no-echo`, new cases in `schema-projection`, `prefs`, `ids`. Writers that implement them write `formatVersion.minor = 1`. Readers of minor 0 keep `lastRead` records and the new pref keys in their mirror and write them back (§12.2); nothing else changes, so devices of both minors sync with each other.
- **1.0** (2026-12-10, amendment before the first release): §9.2 a merged sibling is retired in two checked renames through a held name (normative), a copy under a held name needs the second rename only, a sibling is never deleted instead of renamed, a retired name too long for the folder is not attempted (deviation 33). Vectors `siblings-retired` (held names, `retiring`) and `scenario-siblings-retired` (a copy left under a held name). Desktops and scenario runners must follow; phones are not affected; the file format is unchanged.
- **1.0** (2026-12-10, amendment before the first release): §9.2 a sibling's encryption is compared on its header before any key is derived; a merged sibling is renamed only while it holds the merged bytes and may replace an existing retired file; a failed rename is retried without a new write; non-normative lifecycle of siblings in Studio (deviation 32). Vector `scenario-sibling-other-key`; the reference simulator checks a sibling's header first. Readers that implement siblings (desktops) and scenario runners must follow; the file format is unchanged.
- **1.0** (2026-12-10, amendment before the first release): §11.3 rule 4 accepts document types other than `doc` (Bible studies, sermon outlines) with the anchor rule for structured documents; devices keep types they do not show unchanged. Before, Studio's Bible studies and sermon outlines never left the device (refused at fold time). Vectors `protect-doc-structured`, `scenario-doc-unknown-type`.
- **1.0** (2026-12-09): first version, revised the same day after three independent reviews (deviations 17–30) and the first Studio implementation (deviation 31); no file of the first draft was ever written by a release build.
