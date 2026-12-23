# ADR 0014 — Ids of works and paragraphs stay the same across content packages

- Status: accepted (2026-12-23, found by the audit before 1.0.0)
- Related: ADR 0011 (read-along data avoids block ids because the pipeline renumbers them)
- Code: `src-tauri/src/bin/studio_pack/stable_ids.rs`, `src-tauri/src/bin/studio-pack.rs` (`--previous`, `--new-ids`), `scripts/release/ci-prepare.mjs`

## Context

The pipeline of the Socinus Bible numbers works, sections and paragraphs (blocks) from 1 over the whole library, with the works in alphabetical order. One new work shifts every id behind it. The phone app re-anchors its entries after a content update.

Studio stores the raw ids: highlights, notes, bookmarks, collections and history (`user.db`, `work_slug` + `lang` + `block_id`), quotes in notes, own topic paths, book-builder projects, slides, open tabs and "Continue". Nothing in Studio re-anchored them. The library of 1.0.0 brings four new editions in the middle of the alphabet. Compared with the package of 0.5.0, 21,192 of 78,512 paragraphs would have got another id: a highlight would have sat on another paragraph without any error, and an edited note would have carried the wrong place to the synced devices.

## Decision

1. **The packer keeps the ids.** `studio-pack --previous <content directory of the last release>` reads the previous `library.szdb` and gives every work, section and paragraph that was in it its previous id. New ones get ids that no package has used; `meta.studio_next_*_id` remembers the next free one, so the id of a removed paragraph never comes back.
2. **Matching.** Works by slug and language. Sections by the text they share, then by slug, then through `slug_alias`: the pipeline numbers equal titles in document order (`letter-2`, `letter-3`), so a new letter in the middle shifts the slugs behind it; sections corrected throughout are told apart by their words. Paragraphs in reading order by what the reader sees (type, text, level, marks); not by `source` and `footnoteId`, which name the file and the position. Changed paragraphs between unchanged neighbours are paired so that the total similarity is greatest, each with at least half of its words as before; the packer names those below 80 % for a human to look at. A paragraph that moved to another section of the same work is found by its content if it is at least 40 characters long and exists once on both sides.
3. **Everything that refers to the ids follows:** footnotes, references, glossaries, aliases, the documents of the meaning search (`semantic.db`) and the indexes in `studio.szdb`, which are built from the renumbered library.
4. **The packer checks its own result** and stops if an old id names a paragraph of another work. A full run needs `--previous` or an explicit `--new-ids`; `manifest.json` records the source as `idsFrom`, and `ci-prepare.mjs` refuses a package without it or with ids from a package that is not in the private content repository (users never had it).
5. **The app's word indexes (`fts_library_*`) stay out of the package.** They are contentless FTS5 tables keyed by pipeline ids and cannot be renumbered. Studio searches its own `work_fts`; only a test read them. This saves about 56 MB.

## Consequences

- Highlights, notes, tabs, old backups and synced entries need no migration and keep their place.
- **Every release package needs the package before it and its key material.** The content is in the private content repository. The key material is a GitHub secret, which cannot be read back, so `ci-prepare.mjs` also keeps it in `~/.config/socinus-studio/material/<build id>.rs`: back that folder up.
- Reading order is `section.ordinal`, `block.ordinal`. An id says nothing about the order any more: a paragraph inserted later has a higher id than its successor. The search index is filled in reading order, and the word study sorts by ordinal. Lists of the user's own entries "by place" (`user.db`) still sort work entries by `block_id`; only an entry on a later inserted paragraph would stand out of order there.
- A paragraph that is split keeps its id on the first part that is similar enough; a removed paragraph leaves its entries with "passage not found", as before. The same goes for short or repeated paragraphs ("Amen.") of a section that is split or merged: never another paragraph, rather none.

## Alternatives

- **Ship an id map and convert the user's data once.** Also needed for restored backups, tabs, decks and data arriving through sync from an older version; every one of these is a chance to convert twice or not at all.
- **Re-anchor by text like the phone app.** Needs a text snapshot at every stored place, which 0.5.0 did not write.
- **Leave out the new editions.** Only postpones the problem to the next release.
