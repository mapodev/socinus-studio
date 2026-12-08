# Study packs (`.sstudy`) and `socinusstudio://` links

FEATURES N53 (study pack) and N45 (URL scheme). Code: `src-tauri/src/user/pack.rs` (format, merge),
`src-tauri/src/commands/pack.rs` (dialogs, decks on disk), `src-tauri/src/deeplink.rs` (OS → window),
`src/core/deeplink.ts` (link parser/formatter), `src/app/deeplinks.ts`, `src/app/studypack/`.

## 1. Study pack file

One UTF-8 JSON file, extension `.sstudy`, MIME `application/x-socinus-study`, pretty-printed so it
diffs well in Git or a shared folder. Largest file read: 64 MiB; at most 20,000 items.

```json
{
  "format": "socinus-studio-pack",
  "version": 1,
  "createdAt": 1765100000000,
  "title": "Romans house group",
  "generator": "Socinus Studio 0.1.0",
  "documents":   [{ "uid": "…", "kind": "note|study|sermon", "title": "…", "folder": "…", "tags": [], "doc": {…}, "createdAt": 0, "updatedAt": 0 }],
  "notes":       [{ "uid": "…", "anchor": {…}, "body": "…", "tags": [], "createdAt": 0, "updatedAt": 0 }],
  "highlights":  [{ "uid": "…", "anchor": {…}, "color": "yellow|green|teal|blue|violet", "style": "fill|underline", "createdAt": 0, "updatedAt": 0 }],
  "collections": [{ "uid": "…", "name": "…", "description": "…", "items": [{ "anchor": {…}, "label": "…" }], "createdAt": 0, "updatedAt": 0 }],
  "decks":       [{ "uid": "<deck id>", "deck": { "id": "…", "title": "…", "theme": "…", "style": "…", "format": "16:9", "slides": [ … ] } }]
}
```

- **Versioning.** `version` is the format version. A reader rejects packs with a higher version and
  ignores unknown fields, so additions within version 1 stay compatible; a breaking change raises it.
- **`uid`.** 8–64 characters `a–z 0–9 -`, random (128 bit hex) when Studio creates it. It is stable:
  `user.db` keeps it in `item_uid` (schema step 4), so the same item exported twice carries the same
  uid. An item may hold several uids (its own and the ones of packs it was matched with). Deck uids
  are the deck ids.
- **Anchors** are the `user.db` anchors (`{type:"bible", version?, canonFrom, canonTo, wordFrom?, wordTo?}`
  or `{type:"work", workSlug, lang, blockId, charStart, charEnd}`): references, never text.
- **Slide settings** travel with each deck (`theme`, `style`, `format`, per-slide options).

### No protected text travels

Documents go through `structured::sanitize` on export **and** on import: embeds of works or the
Racovian NT keep their anchor and lose `content`, `text`, `html`, `quote`. Decks go through
`sanitize_deck` on export and import (work-quote slides and protected verse/compare columns lose
their text). The recipient's Studio resolves the references through the guard
(`user_resolve_quotes`, slide reload), so the export rule and read brake apply there.
Free Bible editions (LUT1912, KJV …) may stay embedded as text. Tests:
`user::pack::tests::export_and_import_never_carry_protected_text`,
`commands::pack::tests::exported_pack_contains_no_protected_text`.

## 2. Import: preview and merge

`pack_preview` parses the file and compares every item with the local data:

| Status | Meaning | Default | Choices |
|---|---|---|---|
| `new` | uid unknown, no identical item | add | add / skip |
| `same` | uid known, content equal | nothing | — |
| `duplicate` | uid unknown, but an identical local item exists (same passage + text/colour, same title + body, same list) | link the uid to it | link / keep both |
| `conflict` | uid known, content differs on one side | keep mine | keep mine / take theirs / keep both |

"Take theirs" replaces title, body and tags of documents, body and tags of notes (the passage of a
note never changes), colour/style of highlights, name, description and items of verse lists, the
whole deck. "Keep both" adds the pack's version as a new item (decks get a new id). Folders are
matched by name and created when missing. The import runs in one transaction; decks are written
after it commits. The pack stays in Rust between preview and import (`PENDING`); the comparison is
repeated at import time.

## 3. Opening packs

File › Import Study Pack…, a double-click on a `.sstudy` file (file association in
`tauri.conf.json` › `bundle.fileAssociations`), or dropping it on a window (`ModuleDrop`).

## 4. `socinusstudio://` links

| Link | Opens |
|---|---|
| `socinusstudio://ref/John.3.16` · `…/ref/John.3.16-John.3.18?v=KJV` · `…/ref/Rom.8` | passage in the reader (OSIS; optional edition) |
| `socinusstudio://ref/Joh 3,16` · `…/ref/Rz 8,28` | passage typed in DE/EN/PL (UI language tried first) |
| `socinusstudio://word/G26` · `…/word/H430` | lexicon entry |
| `socinusstudio://work/<slug>?lang=de#b123` · `#s45` | work at block 123 / section 45 (block and section ids of the content package) |
| `socinusstudio://dossier/<id>` | dispute dossier (rail + passage); "not available" when the dossier is unknown |
| `socinusstudio://note/<uid>` | own note, Bible study or sermon (uid from `item_uid`) |
| `socinusstudio://search?q=Logos&in=works` | search panel (`in` = `bible` or `works`) |

Links carry references only. "Copy link" sits in the reader's verse toolbar, the lexicon header,
the work reader (header = current section, block popover = that block) and the document editors.
A link pasted into the one box (⌘K) offers "Open link".

**Delivery.** The scheme is registered with `tauri-plugin-deep-link` (`plugins.deep-link` in
`tauri.conf.json`; installers register it, Linux and Windows debug builds also call
`register_all`). macOS sends links (and opened files) to the running app as Apple Events;
Windows/Linux start a second process that the single-instance plugin forwards
(`windows::on_second_launch` → `LaunchRoute::Open`). Either way the items wait in
`deeplink::Inbox` and the focused workspace window takes them (`deeplink_take`, event
`deeplink:open`); a cold start by link reopens the session and the first window takes them once it
has loaded. Links only work from an installed bundle on macOS (`tauri dev` has no `Info.plist`).

## 5. Open

- **Shared-folder mode** (N53: one pack per author in a Syncthing/Nextcloud/Dropbox folder, conflicts
  side by side) is not built yet; the uid/merge logic above is its basis.
- Optional pack signatures (N53 risk column) are not built.
- History and bookmarks are not part of packs (they are personal; backups cover them).
