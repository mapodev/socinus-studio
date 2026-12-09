# Licensing of Sozzini Studio

[Deutsch](LICENSING.de.md)

> **Status: in force since 2026-12-08** (repository published with version 0.2.0).

Sozzini Studio consists of three parts with different rights:

| Part | What | License |
|---|---|---|
| **Program code** | everything in this repository unless stated otherwise (`src/`, `src-tauri/`, `scripts/`, `docs/`) | **GNU Affero General Public License v3.0 or later** ([`LICENSE`](LICENSE)), © mapodev |
| **Content** | the translations of the works of Fausto Sozzini and other Socinian authors, the Racovian New Testament (1630) with its notes, word alignments, lexicon translations, all content databases and content packages (`*.szdb`) | **All rights reserved** ([`CONTENT-LICENSE.md`](CONTENT-LICENSE.md)). Not covered by the open-source license. |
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
- Strong's lexicon, morphology, original-language text and text-witness codes: STEPBible TAGNT/TAHOT and lexicons (STEPBible.org, based on work at Tyndale House Cambridge, CC BY 4.0), OpenScriptures; attribution in the About dialog, the witness and construction panels and their exports.
- Fonts Inter, Noto Sans Hebrew and Atkinson Hyperlegible Next: SIL Open Font License 1.1 (`public/fonts/OFL-*.txt`).
- PDF fonts (Typst export only, `src-tauri/src/pdf/fonts/OFL-*.txt`): Atkinson Hyperlegible Next as TTF and Libertinus Serif, SIL Open Font License 1.1.
- `src/core/bibleref/` and `src/theme/colors.ts`: taken from the Socinus Bible project of the same rights holder.
- Dependencies (npm, Cargo): their own licenses.
