# ADR 0002 — Dispute dossiers: light index bundled, full texts in `dossiers.szdb`

- Status: accepted (2026-12-07), pending owner review
- Code: `scripts/import-dossiers.mjs`, `src-tauri/src/bin/studio-pack.rs` (`--dossiers`), `src-tauri/src/commands/dossier.rs`, `src-tauri/src/commands/dossier/check.rs`, `src/panels/dossier/`, `src/panels/drill/`, `src/panels/rebuttal/`

## Context

Socinus Bible ships 63 dispute dossiers (`apps/mobile/src/dossiers`, eight groups, DE/EN/PL): passage, question, key original-language terms, a text note, the received reading and the Socinian answer with typed arguments, history of interpretation, compare passages, related dossiers. Studio already bundled a light index (`src-tauri/data/dossiers.json`: id, range, label, title, question) for the context rail, the menu and slides (D6 light).

The full texts are Marcin's own formulations (about 250,000 characters per language). They are not a work of the library, but they are editorial content of the project and should not lie in the app bundle as plain JSON that any user can copy out at once. Three features need them: the dossier page (B09 light), the objection trainer (N01) and the rebuttal builder (N02).

## Decision

1. **Index stays bundled.** `dossiers.json` keeps only link text (title, question, label, range). It serves the rail, the reader badge, menus, slides and the MCP tool, also when the package is missing.
2. **Full texts go into a new optional package `dossiers.szdb`** (SQLCipher, own file key like every package). `studio-pack --dossiers <socinus-bible checkout>` runs `node scripts/import-dossiers.mjs --full` and reads its stdout; no plaintext file is written. `--reuse --only dossiers` rebuilds just this package with the existing key material. Release builds must pass `--dossiers`; without it the package is absent and the UI falls back to the index.
3. **Served one dossier per call, own read pot.** `dossier_get(id, uiLang)` returns one dossier in one language. It is charged to the dossier read pot (`guard::check_dossier`, `ReadKind::Dossier`): **distinct** dossiers (id + language) count, at most **20 per hour and 60 per day**; opening one again within the hour is free (the page, the trainer, the rebuttal builder and the note view may all show it). Paging through all 189 language variants therefore takes days, while a trainer session (10 new cards plus due ones) or a study evening stays well inside. No command lists or exports all dossiers. (Security review 2026-12-07, L1; before: one `WorkSection` read, 600 per hour.)
4. **Work passages follow D3.** `dossier_passages` returns three passages per call (excerpts ≤ 300 characters, `Excerpt` throttle) plus a work anchor per passage; more only on click.
5. **The rebuttal builder** (`rebuttal_build`) caps dossier text at 30,000 characters per build (`TOTAL_CHAR_LIMIT` of export rule v2): per passage the Socinian summary, up to three arguments, the received summary **and the key-term notes**. Beyond the cap a dossier appears as a link only (`budgetExhausted`). Every dossier included is charged to the dossier read pot (point 3); when it pauses, further dossiers are links only (`paused`). At most 40 passages per build (`MAX_FRAMES`). Renderings come only from free editions.
6. **Saved responses store references only.** Work passages are `verseEmbed` nodes with `type: 'work'` and text `null`; their text is filled in through the guard when the note is shown or exported (ADR 0001). Dossier text is a `dossierEmbed` node with **only** `dossierId` and `lang`: `user::doc::sanitize` drops every other attribute and any content, so neither `user.db`, backups nor study packs (`.sstudy`, `structured::sanitize`) hold dossier text. The text is resolved by `dossier_embeds(refs, purpose)` (at most 40 per call):
   - `display` (note view): each dossier through the dossier read pot; the view cannot be selected or copied.
   - `export` (Markdown, PDF): at most 30,000 characters per export action (further dossiers stay a reference line), all of it charged to the **dossier export pot** (`guard::check_dossier_export`, units of 600 characters, **60 per hour, 200 per day** = 120,000 characters, about half of one language). A pause fails the export with the usual `[export-pause:n]` message.
   Index data (title, label, question) is link text and stays in the document as plain text. (Security review 2026-12-07, M3: before, the rebuttal document held the dossier text as paragraphs, so Markdown, PDF and `.sstudy` exports had no limit.)
7. **Checking a document** (`dossier_check`, 2026-12-16): a note, study or sermon sends the passages it cites (at most 2,000 ranges; 200 distinct passages are checked). The answer holds index data (title, label), the identity of each dossier's key terms (testament, Strong number, free lexicon data; the notes are dropped when read) and TAGNT edition differences, never dossier text, so no read pot is charged. Badges on passage chips use the bundled index (title only).
8. **Reading a dossier page aloud** (2026-12-20, PH3): the page speaks the dossier it has already loaded through `dossier_get` (point 3) and the passage of a free Bible edition, section by section through the offline system voice (`src/panels/dossier/speech.ts`). It makes no request, so it is no new dossier read and is not charged to the dossier export pot: the audio goes to the speakers of this computer, like the text to its screen, and nothing is written or recorded. The work passages (point 4) are never read aloud. (Unlike the reader, which charges protected editions read aloud to the export rule: there the text being read is a protected work.)
9. **Trainer state** lives in `user.db` (`drill_card`, migration V4: SM-2 ease, interval, due day, lapses), is part of backups and merges by `updated_at`.

## Alternatives considered

- **Bundle the full JSON** (as the mobile app does): simplest, works offline without a package, but puts all 750,000 characters in the app bundle as plain text. Rejected: contradicts the content-protection rule that no route hands out unbounded editorial text.
- **Put dossiers into `studio.szdb`:** would tie a small, often edited data set to the large pipeline build and its fresh key material. Rejected for build cost; a separate optional package can be rebuilt in seconds.
- **No throttle for dossiers** (they are not a protected work): rejected, the trainer and the page would then be a way to page through all texts quickly.
- **Count every dossier call** (one `WorkSection` read each, the first version): 600 per hour let the whole set be read in minutes, and a tighter per-call limit would have broken the trainer and back-and-forth navigation. Counting distinct dossiers allows both.
- **Keep dossier text in the document and charge an export pot when the rebuttal is saved**: simpler, but the saved text would still leave through every later Markdown/PDF/`.sstudy` export without a limit. The reference node follows the model work quotes already use.

## Consequences

- Rebuttal notes saved before this change keep their dossier text as ordinary paragraphs; they are not migrated (the text cannot be told apart from the user's own writing).

- The release pipeline needs the socinus-bible checkout path (`--dossiers` or `SOZZINI_DOSSIERS`).
- `content/mod.rs` lists `Db::Dossiers` as optional; integrity hashes include it when built in a full run.
- Number conversion for pasted references (Luther 1912, Gdańska) uses the edition's `verse_map`; references in other numberings are taken as KJV.
