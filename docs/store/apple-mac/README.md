# Mac App Store listing

Material for the Mac App Store submission of Socinus Studio 1.0.0 (bundle ID
`de.mapodev.socinusstudio`). Nothing here is uploaded automatically; App Store Connect is filled in by
hand from these files, after the owner steps in [`STORES.md`](../../STORES.md#mac-app-store).

| File | What it is |
|---|---|
| [`listing.en.md`](listing.en.md), [`listing.de.md`](listing.de.md), [`listing.pl.md`](listing.pl.md) | One block per App Store Connect field: name, subtitle, promotional text, description, keywords, what's new, support, marketing and privacy URLs, copyright, screenshot order |
| [`app-privacy.md`](app-privacy.md) | The App Privacy answer ("Data Not Collected") with the reasoning from the code |
| [`age-rating.md`](age-rating.md) | Every item of the age rating questionnaire, with the expected 4+ |
| [`export-compliance.md`](export-compliance.md) | The encryption questions of each build, and the France decision |
| [`review-notes.md`](review-notes.md) | App Review Information: no sign-in, and the notes on the sandbox, the Live Studio, stream keys and the network |
| [`screenshots/`](screenshots/) | Mac screenshots, 2880 × 1800, one folder per language (`en`, `de`, `pl`), nine each, uploaded in file order |
| [`check-listing.mjs`](check-listing.mjs) | Checks texts and screenshots against the App Store Connect limits and prints the counts |
| [`shots.json`](shots.json), [`make-shots.mjs`](make-shots.mjs) | The screenshot script and the command that runs it |

## Where each part goes

| App Store Connect | From |
|---|---|
| App Information: name, subtitle (per language), category (**Education**, secondary **Reference**), content rights (no third-party content without rights), age rating | listing files, [`age-rating.md`](age-rating.md) |
| App Information: privacy policy URL, copyright | listing files |
| App Privacy | [`app-privacy.md`](app-privacy.md) |
| Pricing and Availability | free; France per [`export-compliance.md`](export-compliance.md#france-the-owners-choice) |
| macOS version 1.0.0, per language: screenshots, promotional text, description, keywords, support and marketing URL | listing files, `screenshots/<lang>/` |
| Build, then the encryption questions | [`export-compliance.md`](export-compliance.md) |
| App Review Information | [`review-notes.md`](review-notes.md) |

## Open before submitting

- **Privacy policy link: check the page and the metadata.** Guideline 5.1.1(i): apps "must
  include a link to their privacy policy in the App Store Connect metadata field and within the
  app". The link inside the app is in place: Settings › About (also reached through "About
  Socinus Studio" in the app menu) has the entry "Privacy", which opens
  `https://studio.socinianism.com/privacy/` in the browser (`about_open_privacy`,
  `src-tauri/src/commands/about.rs`). Left: check that the page answers
  (`check-listing.mjs --online`) and that App Store Connect has the same URL.
- **Privacy policy text.** It names the update check, which the store editions do not have
  ([`app-privacy.md`](app-privacy.md#owners-note-on-the-privacy-policy)).
- **France** and the encryption declaration ([`export-compliance.md`](export-compliance.md)).

## Checks

```sh
node docs/store/apple-mac/check-listing.mjs            # limits of every field, screenshot sizes, no alpha
node docs/store/apple-mac/check-listing.mjs --online   # also: every URL answers 200
```

Limits (App Store Connect Help): name 30, subtitle 30, promotional text 170, description 4,000,
keywords 100 bytes (UTF-8: ä, ł and ś count 2), what's new 4,000, review notes 4,000; 1 to 10
screenshots per language at 1280 × 800, 1440 × 900, 2560 × 1600 or 2880 × 1800, without alpha.
"What's New" is not asked for the first version. Update the count table at the top of each listing
file after editing a text.

## Screenshots

```sh
node docs/store/apple-mac/make-shots.mjs                           # all 27 (EN, DE, PL)
node docs/store/apple-mac/make-shots.mjs --only en-02-split-view
```

Like the Microsoft Store images ([`../microsoft/README.md`](../microsoft/README.md#screenshots)), from a
debug build of the real app with a throw-away profile and demo data, never the owner's data, through
`docs/store/microsoft/make-shots.mjs` with the script here. The differences:

- `"platform": "macos"` and a window of 1440 × 900 points, captured at 2880 × 1800 on a Retina
  screen. `make-shots.mjs` refuses any other size.
- The snapshot holds only the web content. The window buttons of the workspace window come from the
  app's screenshot mode (`src/app/shots/shots.css`); `make-shots.mjs` adds the standard title bar of
  the Live Studio window (its content is cut by the 64 pixels the title bar takes).
- `02-split-view` shows the split view: Philippians 2 in the reader's edition, an interlinear pane
  and the Racovian New Testament of 1630 in one reader.
- Shot `01` of a language creates its demo documents and `09` deletes them; run `01` along with `06`
  or `08` of the same language.

Look at every image before uploading it.

## Keeping it current

- Describe only what the submitted build contains. The listings describe the 1.0.0 build (shortened
  from the Microsoft texts: the description is limited to 4,000 characters). Nothing about the
  audiobook shop, prices or buying belongs in them (App Review 3.1.1): the app itself shows only a
  plain hint in this edition.
- The numbers (221 works, 63 dossiers, eight languages) follow the README and the website.
- Every later version needs "What's New", a build with a higher build number and, while the Info.plist
  has no `ITSAppUsesNonExemptEncryption`, the encryption answers again.
