# Licensing of Sozzini Studio

[Deutsch](LICENSING.de.md)

> **Status: in force since 2026-12-08** (repository published with version 0.2.0).

Sozzini Studio consists of three parts with different rights:

| Part | What | License |
|---|---|---|
| **Program code** | everything in this repository unless stated otherwise (`src/`, `src-tauri/`, `scripts/`, `docs/`) | **GNU Affero General Public License v3.0 or later** ([`LICENSE`](LICENSE)), © mapodev |
| **Content** | the translations of the works of Fausto Sozzini and other Socinian authors, the Racovian New Testament (1630) with its notes, word alignments, lexicon translations, all content databases and content packages (`*.szdb`) | **All rights reserved** ([`CONTENT-LICENSE.md`](CONTENT-LICENSE.md)). Not covered by the open-source license. |
| **Open data** | the unencrypted package `open.sqlite`: STEPBible words, morphology codes and brief lexicons, Strong's dictionaries, TSK cross references, Abbott-Smith, LSJ, BDB, pre-Nicene citations (Ante-Nicene Fathers), OpenBible.info places, Natural Earth outlines, Socinian places, Robertson's and Crockett's harmonies, Nave's Topical Bible, the Swete/Toy table of OT quotations | **The licences of the datasets** (CC BY 4.0, CC BY-SA 4.0, CC0, public domain), listed in its table `license`, in the About dialog and below. Explicitly excepted from the content licence. |
| **Names and marks** | “Sozzini Studio”, “Socinus Bible”, logos and app icons | reserved ([`TRADEMARKS.md`](TRADEMARKS.md)) |

## Why the AGPL

- The code is **open source** (OSI-approved): anyone may read, audit, modify and share it.
- Whoever distributes a modified version **or runs it as a network service** must publish their changes under the same license. Nobody can turn it into a closed competing product.
- The rights holder keeps the **copyright** and may additionally license the code under other terms (dual licensing, e.g. for app-store builds). Contributors therefore agree to the [Contributor License Agreement](CLA.md).

## Public-domain and third-party parts

- Bible texts Luther 1912, KJV, BSB, Elberfelder 1905, Biblia Gdańska, Septuagint (Brenton) and the 21 further editions of `bibles.szdb` (Textbibel, ASV, WEB, YLT, Darby, Geneva, Douay-Rheims, Tyndale, Vulgata Clementina, Segond, Ostervald, Darby français, Reina-Valera 1909, Riveduta, Diodati, Statenvertaling, Bibeln 1917, Bible kralická, Synodal, Kulish, Károli): public domain; source and public-domain basis per edition inside the content packages (`version.license_text`, `version.attribution`) and in `src-tauri/src/content/editions.rs`.
- Original-language editions of `bibles.szdb` (built by `scripts/source-texts/build.py`; pinned sources, SHA-256 and verbatim licence quotes in `scripts/source-texts/manifest.json`), all public domain:
  - Textus Receptus: Stephanus 1550, Elzevir 1624, Scrivener 1894 — Maurice A. Robinson's transcriptions (github.com/byztxt, “Public Domain. Copy freely.”), accents and punctuation added from the public-domain texts below;
  - Robinson-Pierpont 2018 Byzantine Textform (github.com/byztxt/byzantine-majority-text, public domain / CC0 1.0);
  - Tischendorf 8th edition (morphgnt/tischendorf-data: “The text and its analysis are in the Public Domain. Copy freely.”);
  - Westcott-Hort 1881 (byztxt, Robinson's transcription, public domain);
  - Nestle 1904 (base text digitised by Diego Renato dos Santos, public domain; via biblicalhumanities/Nestle1904);
  - Westminster Leningrad Codex 4.20 (public domain), taken from the Open Scriptures Hebrew Bible — “Original work of the Open Scriptures Hebrew Bible available at https://github.com/openscriptures/morphhb” (OSHB data CC BY 4.0; only the WLC text is used).
- Open data package `open.sqlite` (since 0.4.0, ADR 0006; unencrypted, no export limits, licence rows in its table `license`; full lexica built by `scripts/open-data/build.py` from sources pinned with SHA-256 in `scripts/open-data/manifest.json`):
  - original-language words, morphology codes and text-witness codes: STEPBible TAGNT/TAHOT — “Translators Amalgamated Greek NT (TAGNT) and Translators Amalgamated Hebrew OT (TAHOT) by STEPBible.org, based on work at Tyndale House Cambridge”, CC BY 4.0 (github.com/STEPBible/STEPBible-Data); changes: only the words of the Nestle-Aland and Textus Receptus texts, witness codes summarised into classes;
  - brief lexicons TBESG/TBESH (English gloss and definition): STEPBible.org, CC BY 4.0; lemma, transliteration, pronunciation: Strong's dictionaries, Open Scriptures, public domain;
  - cross references: Treasury of Scripture Knowledge, edited by CrossReferences.org, CC BY 4.0 (credited in the cross-reference panel and the About dialog);
  - G. Abbott-Smith, A Manual Greek Lexicon of the New Testament (1922), TEI edition by translatable-exegetical-tools: public domain;
  - Liddell–Scott–Jones Greek-English Lexicon, digital text by the Perseus Digital Library (http://www.perseus.tufts.edu/, github.com/PerseusDL/lexica), **CC BY-SA 4.0**; formatted and linked to extended Strong's numbers by STEPBible.org based on work at Tyndale House Cambridge (TFLSJ), CC BY 4.0; changes: HTML reduced, reference tooltips shown inline;
  - Brown–Driver–Briggs Hebrew and English Lexicon, BibleAquifer edition (github.com/BibleAquifer/BDBHebrewLexicon, BDBAramaicLexicon): CC0 1.0;
  - pre-Nicene citations of christological key verses: The Ante-Nicene Fathers, ed. A. Roberts, J. Donaldson, A. C. Coxe (1885–96; translation public domain), TEI encoding by the University of Leipzig / Digital Divide Data (github.com/gregorycrane/nicenefathers), **CC BY-SA 4.0**; changes: only the passages the editors' footnotes tie to the selected verses, quotes shortened to one clause or sentence, spurious and later writings left out, dates added with a source per work;
  - abridged BDB with Strong index: Open Scriptures Hebrew Bible Project, HebrewLexicon (github.com/openscriptures/HebrewLexicon), CC BY 4.0 — shown only for Strong numbers the full BDB does not mark;
  - Bible places: OpenBible.info Bible Geocoding Data (github.com/openbibleinfo/Bible-Geocoding-Data), **CC BY 4.0**; changes: one point per place (the source's best identification), coordinates that come from OpenStreetMap left out (ODbL), no images;
  - base map: Natural Earth 1:50m land and coastline, 1:10m lakes and rivers (naturalearthdata.com), public domain; changes: clipped to 11° W–63° E, 20–60° N, rounded to 0.01°;
  - Socinian places: own notes in German, English and Polish (CC BY 4.0), coordinates from Wikidata (CC0);
  - A. T. Robertson, A Harmony of the Gospels for Students of the Life of Christ (1922), via Project Gutenberg #36264: public domain;
  - W. D. Crockett, A Harmony of the Books of Samuel, Kings, and Chronicles (1897), transcribed by hand from the page images: public domain;
  - Orville J. Nave, Nave's Topical Bible (1896/1903), CrossWire SWORD module: public domain;
  - OT quotations in the NT: H. B. Swete, An Introduction to the Old Testament in Greek (1900), pp. 382–386, transcribed by hand, and C. H. Toy, Quotations in the New Testament (1884), via the Internet Archive text: public domain.
- Module catalogue list (`src-tauri/src/modules/catalog/snapshot.json`, since 0.4.0, ADR 0007): titles, descriptions and copyright notes of freely licensed modules taken from the public indexes of CrossWire (`mods.d`) and eBible.org (`translations.csv`); each entry carries its module's licence. Downloaded modules are the user's own imports under their own licences, shown in Module Manager and the About dialog.
- Portraits in Persons & history (`public/history/`): engravings from the Rijksmuseum Amsterdam, released under the Public Domain Mark 1.0; technique, date and object number are shown under each portrait.
- Meaning search (`semantic.szdb`): word pieces and static vectors of the Model2Vec model `minishlab/potion-multilingual-128M` by the Minish Lab (Stephan Tulkens, Thomas van Dongen), distilled from BAAI/bge-m3, **MIT License** (notice and licence text below) (huggingface.co/minishlab/potion-multilingual-128M); changes: word pieces used fewer than five times in the texts left out (single characters kept), vectors reduced to 128 dimensions (PCA) and quantised to 8 bits.
- German and Polish glosses and definitions, word alignments, statistics and indices are our own work and stay in the encrypted packages (`bible.szdb`, `studio.szdb`), separate from the open data.
- Fonts Inter, Noto Sans Hebrew and Atkinson Hyperlegible Next: SIL Open Font License 1.1 (`public/fonts/OFL-*.txt`).
- PDF fonts (Typst export only, `src-tauri/src/pdf/fonts/OFL-*.txt`): Atkinson Hyperlegible Next as TTF and Libertinus Serif, SIL Open Font License 1.1.
- `src/core/bibleref/` and `src/theme/colors.ts`: taken from the Socinus Bible project of the same rights holder.
- Noise suppression in the Live Studio audio mixer: RNNoise (Xiph.Org/Mozilla/Jean-Marc Valin, BSD 3-Clause) as the WebAssembly build of `@jitsi/rnnoise-wasm` (Apache 2.0), shipped in the app; notices in [`src/live/audio/RNNOISE-LICENSE.txt`](src/live/audio/RNNOISE-LICENSE.txt).
- Dependencies (npm, Cargo): their own licenses. The licence and notice texts of all bundled libraries, fonts and vendored C sources (SQLCipher, OpenSSL) are collected in [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md) (generated by `scripts/licenses/notices.mjs`, shipped inside the app, Settings › About › Licences of the software used). The MPL-2.0 components (`symphonia*`, `cssparser*`, `selectors`, `dtoa-short`, `option-ext`) are used unmodified; the same file links the source of each exact version.

### MIT licence of the meaning-search model

Copyright (c) 2024 Thomas van Dongen (licence file of the Model2Vec project, github.com/MinishLab/model2vec; the model card names no other holder)

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
