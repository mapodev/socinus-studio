# Licensing of Sozzini Studio

[Deutsch](LICENSING.de.md)

> **Status: draft pending release.** The repository stays private until the rights holder approves publication.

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
- Strong's lexicon, morphology, original-language text and text-witness codes: STEPBible TAGNT/TAHOT and lexicons (STEPBible.org, based on work at Tyndale House Cambridge, CC BY 4.0), OpenScriptures; attribution in the About dialog, the witness and construction panels and their exports.
- Fonts Inter and Noto Sans Hebrew: SIL Open Font License 1.1 (`public/fonts/OFL-*.txt`).
- `src/core/bibleref/` and `src/theme/colors.ts`: taken from the Socinus Bible project of the same rights holder.
- Dependencies (npm, Cargo): their own licenses.
