# Microsoft Store listing

Material for the Microsoft Store submission of Socinus Studio 1.0.0 (product `9NQPBBV17BPN`). Nothing
here is uploaded automatically; Partner Center is filled in by hand from these files.

| File | What it is |
|---|---|
| [`checklist.md`](checklist.md) | Every Partner Center step of the first submission, in order, with the text for the certification notes and the restricted capability |
| [`listing.en.md`](listing.en.md), [`listing.de.md`](listing.de.md), [`listing.pl.md`](listing.pl.md) | Store listing per language: one block per Partner Center field, screenshot captions, keywords, system requirements and the What's new text |
| [`iarc.md`](iarc.md) | Answers for the IARC age-rating questionnaire, the expected rating and the two questions the owner decides |
| [`screenshots/`](screenshots/) | Desktop screenshots, 1920 × 1080, one folder per language (`en`, `de`, `pl`), eight each, uploaded in file order |
| [`app-tile-icon-300x300.png`](app-tile-icon-300x300.png) | The optional "1:1 App tile icon" for the listing, from `src-tauri/icons/icon.png` |
| [`check-listing.mjs`](check-listing.mjs) | Checks the listing files against the Partner Center limits and prints the character counts |
| [`shots.json`](shots.json), [`make-shots.mjs`](make-shots.mjs) | The screenshot script and the command that runs it |

## Character counts

```sh
node docs/store/microsoft/check-listing.mjs
```

It counts every field (Unicode characters), checks the limits (description 10,000; short description
1,000; what's new 1,500; product features 20 × 200; keywords 7 × 40 with 21 words in all; captions
200; …) and exits with 1 if one is broken. Each listing file has the counts in its table at the top;
run the check again after editing a text and update the table.

## Screenshots

```sh
node docs/store/microsoft/make-shots.mjs                         # all 24 (EN, DE, PL)
node docs/store/microsoft/make-shots.mjs --only en-06-live-studio
```

Shot `01` of each language creates that language's demo documents and shot `08` deletes them again,
so the notes list shows one language only; run `01` along with `05` or `07` of the same language.

On macOS with the content packages (`SOZZINI_CONTENT_DIR`), like `npm run shots`
([`docs/screenshots/README.md`](../../screenshots/README.md)): a debug build of the real app runs
the script with a throw-away profile and demo data. The store script differs from the README script in
three ways:

- `"platform": "windows"` reloads the page with `?platform=windows`, so the window shows the Windows
  menu bar and window buttons drawn by the app, as on Windows. The rest of the window content is the
  same on every system. The snapshot is taken of the web content, so no macOS window frame or
  buttons appear; only the text is rendered by WebKit on macOS, which smooths fonts a little
  differently from WebView2 on Windows.
- `"window": [1440, 810]` gives the window a 16:9 size that fits a laptop screen, and
  `"resize": "1920x1080"` scales each capture (2880 × 1620 on a Retina screen) to exactly 1920 × 1080
  pixels.
- The Live Studio shot opens the Live Studio with a demo show (gradient, a Greek title, John 17:3 as
  lower third) that `make-shots.mjs` puts into the throw-away profile, with no camera and no
  microphone. The camera is never opened.

`make-shots.mjs` writes the images to `screenshots/<lang>/NN-name.png`. Look at every image before
uploading it.

## Keeping it current

- Describe only what the build being submitted contains. A feature that is planned but not in the
  build stays out of the texts until it ships; the listing files describe the 1.0.0 build.
- The numbers in the texts (221 works, 63 dossiers, eight languages) come from the README and
  studio.socinianism.com; update all three files when they change.
- For every later submission: a higher package version, the `.msix` of that release, and the
  "What's new" text (empty on the first submission only).
