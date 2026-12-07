# ADR 0002 — Dispute dossiers: light index bundled, full texts in `dossiers.szdb`

- Status: accepted (2026-12-07), pending owner review
- Code: `scripts/import-dossiers.mjs`, `src-tauri/src/bin/studio-pack.rs` (`--dossiers`), `src-tauri/src/commands/dossier.rs`, `src/panels/dossier/`, `src/panels/drill/`, `src/panels/rebuttal/`

## Context

Socinus Bible ships 63 dispute dossiers (`apps/mobile/src/dossiers`, eight groups, DE/EN/PL): passage, question, key original-language terms, a text note, the received reading and the Socinian answer with typed arguments, history of interpretation, compare passages, related dossiers. Studio already bundled a light index (`src-tauri/data/dossiers.json`: id, range, label, title, question) for the context rail, the menu and slides (D6 light).

The full texts are Marcin's own formulations (about 250,000 characters per language). They are not a work of the library, but they are editorial content of the project and should not lie in the app bundle as plain JSON that any user can copy out at once. Three features need them: the dossier page (B09 light), the objection trainer (N01) and the rebuttal builder (N02).

## Decision

1. **Index stays bundled.** `dossiers.json` keeps only link text (title, question, label, range). It serves the rail, the reader badge, menus, slides and the MCP tool, also when the package is missing.
2. **Full texts go into a new optional package `dossiers.szdb`** (SQLCipher, own file key like every package). `studio-pack --dossiers <socinus-bible checkout>` runs `node scripts/import-dossiers.mjs --full` and reads its stdout; no plaintext file is written. `--reuse --only dossiers` rebuilds just this package with the existing key material. Release builds must pass `--dossiers`; without it the package is absent and the UI falls back to the index.
3. **Served one dossier per call.** `dossier_get(id, uiLang)` returns one dossier in one language and is charged as one `WorkSection` read (`guard::check_read`, 40 per minute, 600 per hour), like opening a work section. No command lists or exports all dossiers.
4. **Work passages follow D3.** `dossier_passages` returns three passages per call (excerpts ≤ 300 characters, `Excerpt` throttle) plus a work anchor per passage; more only on click.
5. **The rebuttal builder** (`rebuttal_build`) caps dossier text at 30,000 characters per build (`TOTAL_CHAR_LIMIT` of export rule v2): per passage the Socinian summary, up to three arguments and the received summary. Beyond the cap a dossier appears as a link only (`budgetExhausted`). The whole build counts as one `WorkSection` read per dossier included. At most 40 passages per build (`MAX_FRAMES`). Renderings come only from free editions.
6. **Saved responses store work passages as anchors only** (`verseEmbed` with `type: 'work'`, text `null`); their text is filled in through the guard when the note is shown or exported (ADR 0001).
7. **Trainer state** lives in `user.db` (`drill_card`, migration V4: SM-2 ease, interval, due day, lapses), is part of backups and merges by `updated_at`.

## Alternatives considered

- **Bundle the full JSON** (as the mobile app does): simplest, works offline without a package, but puts all 750,000 characters in the app bundle as plain text. Rejected: contradicts the content-protection rule that no route hands out unbounded editorial text.
- **Put dossiers into `studio.szdb`:** would tie a small, often edited data set to the large pipeline build and its fresh key material. Rejected for build cost; a separate optional package can be rebuilt in seconds.
- **No throttle for dossiers** (they are not a protected work): rejected, the trainer and the page would then be a way to page through all texts quickly; one section read per dossier is generous for real use (a 40-card round fits the minute budget only because texts are cached per session).

## Consequences

- The release pipeline needs the socinus-bible checkout path (`--dossiers` or `SOZZINI_DOSSIERS`).
- `content/mod.rs` lists `Db::Dossiers` as optional; integrity hashes include it when built in a full run.
- Number conversion for pasted references (Luther 1912, Gdańska) uses the edition's `verse_map`; references in other numberings are taken as KJV.
