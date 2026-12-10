# Lizenzen von Sozzini Studio

[English](LICENSING.md)

> **Stand: gültig seit 8.12.2026** (Repository mit Version 0.2.0 veröffentlicht).

Sozzini Studio besteht aus drei Teilen mit verschiedenen Rechten:

| Teil | Was | Lizenz |
|---|---|---|
| **Programmcode** | alles in diesem Repository, sofern nicht anders vermerkt (`src/`, `src-tauri/`, `scripts/`, `docs/`) | **GNU Affero General Public License v3.0 oder später** (`LICENSE`), © mapodev |
| **Inhalte** | Übersetzungen der Werke von Fausto Sozzini und anderer sozinianischer Autoren, das Rakower NT 1630 samt Anmerkungen, Wortzuordnungen, Lexikon-Übersetzungen, alle Inhaltsdatenbanken und Inhaltspakete (`*.szdb`) | **Alle Rechte vorbehalten** (`CONTENT-LICENSE.de.md`). Nicht Teil der Open-Source-Lizenz. |
| **Offene Daten** | das unverschlüsselte Paket `open.sqlite`: STEPBible-Wörter, Morphologie-Codes und Kurzlexika, Strongs Wörterbücher, TSK-Querverweise, Abbott-Smith, LSJ, BDB | **Die Lizenzen der Datensätze** (CC BY 4.0, CC BY-SA 4.0, CC0, gemeinfrei), aufgeführt in seiner Tabelle `license`, in der Programminfo und unten. Ausdrücklich von der Inhaltslizenz ausgenommen. |
| **Name und Zeichen** | „Sozzini Studio“, „Socinus Bible“, Logos und App-Symbole | vorbehalten (`TRADEMARKS.de.md`) |

## Warum AGPL

- Der Code ist **Open Source** (OSI-anerkannt): Jeder darf ihn lesen, prüfen, verändern und weitergeben.
- Wer ihn verändert weitergibt **oder als Dienst im Netz betreibt**, muss seine Änderungen unter derselben Lizenz offenlegen. Niemand kann daraus ein geschlossenes Konkurrenzprodukt machen.
- Der Rechteinhaber behält das **Urheberrecht** am Code und kann ihn zusätzlich unter anderen Bedingungen lizenzieren (Doppellizenz, z. B. für Store-Fassungen). Dafür unterschreiben Beitragende die Beitragsvereinbarung (`CLA.de.md`).

## Gemeinfreie und fremde Bestandteile

- Bibeltexte Luther 1912, KJV, BSB, Elberfelder 1905, Biblia Gdańska, Septuaginta (Brenton) und die 21 weiteren Ausgaben aus `bibles.szdb` (Textbibel, ASV, WEB, YLT, Darby, Genfer Bibel, Douay-Rheims, Tyndale, Vulgata Clementina, Segond, Ostervald, Darby französisch, Reina-Valera 1909, Riveduta, Diodati, Statenvertaling, Bibeln 1917, Bible kralická, Synodale, Kulisch, Károli): gemeinfrei; Quelle und Grundlage der Gemeinfreiheit je Ausgabe in den Inhaltspaketen (`version.license_text`, `version.attribution`) und in `src-tauri/src/content/editions.rs`.
- Grundtext-Ausgaben in `bibles.szdb` (gebaut von `scripts/source-texts/build.py`; feste Quellen, SHA-256 und wörtliche Lizenzangaben in `scripts/source-texts/manifest.json`), alle gemeinfrei:
  - Textus Receptus: Stephanus 1550, Elzevir 1624, Scrivener 1894 — Abschriften von Maurice A. Robinson (github.com/byztxt, „Public Domain. Copy freely.“), Akzente und Satzzeichen aus den unten genannten gemeinfreien Texten ergänzt;
  - Robinson-Pierpont 2018, byzantinischer Text (github.com/byztxt/byzantine-majority-text, gemeinfrei / CC0 1.0);
  - Tischendorf, 8. Auflage (morphgnt/tischendorf-data: „The text and its analysis are in the Public Domain. Copy freely.“);
  - Westcott-Hort 1881 (byztxt, Abschrift von Robinson, gemeinfrei);
  - Nestle 1904 (Grundtext digitalisiert von Diego Renato dos Santos, gemeinfrei; über biblicalhumanities/Nestle1904);
  - Westminster Leningrad Codex 4.20 (gemeinfrei), entnommen der Open Scriptures Hebrew Bible — „Original work of the Open Scriptures Hebrew Bible available at https://github.com/openscriptures/morphhb“ (OSHB-Daten CC BY 4.0; verwendet wird nur der WLC-Text).
- Offenes Datenpaket `open.sqlite` (seit 0.4.0, ADR 0006; unverschlüsselt, ohne Mengenbremse, Lizenzzeilen in seiner Tabelle `license`; die vollständigen Lexika baut `scripts/open-data/build.py` aus Quellen, die in `scripts/open-data/manifest.json` mit SHA-256 festgehalten sind):
  - Grundtextwörter, Morphologie-Codes und Textzeugen-Kennungen: STEPBible TAGNT/TAHOT – „Translators Amalgamated Greek NT (TAGNT) and Translators Amalgamated Hebrew OT (TAHOT) by STEPBible.org, based on work at Tyndale House Cambridge“, CC BY 4.0 (github.com/STEPBible/STEPBible-Data); Änderungen: nur die Wörter des Nestle-Aland- und des Textus-Receptus-Textes, Textzeugen-Kennungen zu Klassen zusammengefasst;
  - Kurzlexika TBESG/TBESH (englische Glosse und Definition): STEPBible.org, CC BY 4.0; Lemma, Umschrift, Aussprache: Strongs Wörterbücher, Open Scriptures, gemeinfrei;
  - Querverweise: Treasury of Scripture Knowledge, bearbeitet von CrossReferences.org, CC BY 4.0 (Nennung im Querverweis-Panel und in der Programminfo);
  - G. Abbott-Smith, A Manual Greek Lexicon of the New Testament (1922), TEI-Fassung von translatable-exegetical-tools: gemeinfrei;
  - Liddell–Scott–Jones Greek-English Lexicon, digitaler Text der Perseus Digital Library (http://www.perseus.tufts.edu/, github.com/PerseusDL/lexica), **CC BY-SA 4.0**; formatiert und mit erweiterten Strong-Nummern verknüpft von STEPBible.org auf Grundlage der Arbeit von Tyndale House Cambridge (TFLSJ), CC BY 4.0; Änderungen: HTML reduziert, Belegstellen-Tooltips im Text gezeigt;
  - Brown–Driver–Briggs Hebrew and English Lexicon, Ausgabe BibleAquifer (github.com/BibleAquifer/BDBHebrewLexicon, BDBAramaicLexicon): CC0 1.0;
  - gekürzte BDB mit Strong-Index: Open Scriptures Hebrew Bible Project, HebrewLexicon (github.com/openscriptures/HebrewLexicon), CC BY 4.0 – nur für Strong-Nummern, die die vollständige BDB nicht markiert.
- Deutsche und polnische Glossen und Definitionen, Wortzuordnungen, Statistiken und Indizes sind eigene Arbeit und bleiben in den verschlüsselten Paketen (`bible.szdb`, `studio.szdb`), getrennt von den offenen Daten.
- Schriften Inter, Noto Sans Hebrew und Atkinson Hyperlegible Next: SIL Open Font License 1.1 (`public/fonts/OFL-*.txt`).
- PDF-Schriften (nur Typst-Export, `src-tauri/src/pdf/fonts/OFL-*.txt`): Atkinson Hyperlegible Next als TTF und Libertinus Serif, SIL Open Font License 1.1.
- `src/core/bibleref/` und `src/theme/colors.ts`: aus dem Projekt Socinus Bible desselben Rechteinhabers übernommen.
- Abhängigkeiten (npm, Cargo): jeweils eigene Lizenzen; Liste erzeugt `scripts/licenses.mjs` vor jeder Veröffentlichung.
