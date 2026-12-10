# ADR 0006 — Open data package: free datasets unencrypted, own work encrypted and separate

- Status: accepted (2026-12-10), hardened after the security review the same day
- Decision by: owner (licence decisions for 0.4.0, 2026-12-09/10), design by the open-data agent
- Code: `src-tauri/src/content/open.rs` (split, lexica import, runtime attach), `src-tauri/src/content/mod.rs` (`ContentStore::open`), `src-tauri/src/commands/lexica.rs` (full lexica), `src-tauri/src/bin/studio-pack.rs` (`--open-data`), `scripts/open-data/` (pinned converter), `src/panels/wordstudy/FullLexica.tsx`, `src/app/OpenDataLicenses.tsx`

## Context

Up to 0.3.x every content file was SQLCipher-encrypted, including CC BY data (STEPBible TAGNT/TAHOT words, TBESG/TBESH, the TSK cross references), and `CONTENT-LICENSE.md` forbade circumventing the encryption. CC BY 4.0 §2(a)(5)(B) and CC BY-SA forbid effective technological measures that restrict the licensed rights. Feature 5 (full lexica) adds LSJ, which is CC BY-SA 4.0.

## Decision

- **One plain SQLite file `content/open.sqlite`.** Not a "plain mode" of `.szdb`: a normal SQLite database anyone can open with any tool. It is listed in `content/manifest.json` with its SHA-256 like every package and carries `meta.studio_build_id`; the app refuses a package of another build (`ContentError::WrongBuild`).
- **Contents.** Moved whole from `bible.szdb`: `src_word` (with its indices) and `xref`. Split by columns: `strong` (open: `lemma, translit, pronunciation, gloss_en, def_en`) and `morph_code` (open: `label_en`); their own columns stay in `bible.szdb` as `strong_own` / `morph_code_own`. New: `lex_entry`, `lex_strong`, `lex_fts` (contentless FTS5) with Abbott-Smith, LSJ, BDB (BibleAquifer) and the abridged OSHB BDB (only entries for Strong numbers BDB does not mark). Table `license` (dataset, title, tables, source, license, license_url, attribution, changes) holds a row per dataset present.
- **Own work stays encrypted and separate.** DE/PL glosses and definitions (`strong_own`, `strong_pl`, `src_gloss_*`), alignments, statistics, `strong_head_source`, `bsb_shift` and every index in `studio.szdb` remain in the encrypted packages. Translated STEP glosses are an adaptation of CC BY data; CC BY does not require the same licence for them, and they no longer sit in the same file as the original.
- **Readers keep their SQL.** Every connection of the Bible pool attaches the package as schema `open` (`ATTACH … KEY ''`) and gets `TEMP VIEW strong` / `TEMP VIEW morph_code` joining `open.<t>` with `main.<t>_own`. Unqualified table names resolve temp → main → attached, so `src_word`, `xref`, `strong` and `morph_code` read exactly as before. `wordstudy::text::has_table` also sees temporary views. A fixture test (`content/open_tests.rs`) reads the same Bible whole and split and compares interlinear, chapter words, Strong and lexicon entries (DE/EN/PL), word study and cross references.
- **The plain file is untrusted.** Anyone can edit it, so before it is used: its SHA-256 must equal `meta.open_sha256` of the authenticated `bible.szdb` (written by the package builder; a verified size + mtime + hash is cached in the user cache folder so a cold start hashes the 150 MB once); every Bible connection sets `PRAGMA trusted_schema = OFF` and `cell_size_check = ON` before the ATTACH; after it, the package's objects must match the allow-list `scripts/open-data/schema.json` (known tables with known columns, known indexes, the FTS5 table `lex_fts`; no views, triggers or other virtual tables). A package that fails any check is detached and counts as missing. Licence texts shown in the app come from the program (`builtin_datasets`), not from the editable `license` table. The release check `scripts/check-package.mjs` applies the same allow-list to the bundled file.
- **Compatibility.** A `bible.szdb` that still has `src_word` (0.3.x packages) works without the package; one without it requires `open.sqlite` (`ContentError::Missing`).
- **No export guard on the package; the guard is unchanged.** Commands over open data stay bounded (one Strong number, one entry, ≤ 50 search hits), as every command must; nothing in `guard/` changes, so protected works and RNT 1630 are exactly as limited as before.
- **Builder.** `studio-pack` always splits `bible.szdb` after the lexicon overlay (so the open `label_en` includes overlay fixes) and vacuums it; `--open-data <dir>` adds the lexica from the output of `scripts/open-data/build.py`, whose raw sources are pinned by URL and SHA-256 (`scripts/open-data/manifest.json`); raw downloads are never committed.
- **Display.** Entries are converted from the datasets' HTML to the app's rich text (`modules::rich`) per request — references become canon links, BDB Strong markers Strong links, LSJ reference tooltips inline text — and never reach the web view as HTML. Each dataset's licence and attribution appear next to its entries, the TSK credit in the cross-reference panel, all datasets in About.

## Rejected

- *Plain mode inside `.szdb`*: same file extension for protected and free data invites mistakes (check-repo, guard, CONTENT-LICENSE wording) and gains nothing.
- *Keeping an encrypted copy next to the open one*: the licence question would stay open (ETM on the licensed material) and the bundle would carry the data twice.
- *Rewriting every reader to `open.` prefixes*: dozens of queries in reader, word study, PDF, MCP and text criticism; the views keep the diff small and the SQL identical.
- *Thayer*: provenance of the digital text unclear (owner's decision: not shipped).

## Open

- The upstream commits in `scripts/open-data/manifest.json` are abbreviated ids (as recorded in the data preparation); the SHA-256 pins the content.
- LSJ in the USA (URAA) rests on the Perseus licence; STEP asks not to post the TFLSJ file elsewhere — it ships only inside the package.
