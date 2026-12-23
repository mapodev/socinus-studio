# Lizenzen von Sozzini Studio

[English](LICENSING.md)

> **Stand: gültig seit 8.12.2026** (Repository mit Version 0.2.0 veröffentlicht).

Sozzini Studio besteht aus drei Teilen mit verschiedenen Rechten:

| Teil | Was | Lizenz |
|---|---|---|
| **Programmcode** | alles in diesem Repository, sofern nicht anders vermerkt (`src/`, `src-tauri/`, `scripts/`, `docs/`) | **GNU Affero General Public License v3.0 oder später** (`LICENSE`), © mapodev |
| **Inhalte** | Übersetzungen der Werke von Fausto Sozzini und anderer sozinianischer Autoren, das Rakower NT 1630 samt Anmerkungen, Wortzuordnungen, Lexikon-Übersetzungen, alle Inhaltsdatenbanken und Inhaltspakete (`*.szdb`) | **Alle Rechte vorbehalten** (`CONTENT-LICENSE.de.md`). Nicht Teil der Open-Source-Lizenz. |
| **Offene Daten** | das unverschlüsselte Paket `open.sqlite`: STEPBible-Wörter, Morphologie-Codes und Kurzlexika, Strongs Wörterbücher, TSK-Querverweise, Abbott-Smith, LSJ, BDB, vornicänische Zitate (Ante-Nicene Fathers), OpenBible.info-Orte, Natural-Earth-Umrisse, sozinianische Orte, die Harmonien von Robertson und Crockett, Nave's Topical Bible, die Tabelle der AT-Zitate nach Swete/Toy | **Die Lizenzen der Datensätze** (CC BY 4.0, CC BY-SA 4.0, CC0, gemeinfrei), aufgeführt in seiner Tabelle `license`, in der Programminfo und unten. Ausdrücklich von der Inhaltslizenz ausgenommen. |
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
  - vornicänische Zitate christologischer Schlüsselverse: The Ante-Nicene Fathers, hg. von A. Roberts, J. Donaldson, A. C. Coxe (1885–96; Übersetzung gemeinfrei), TEI-Kodierung der Universität Leipzig / Digital Divide Data (github.com/gregorycrane/nicenefathers), **CC BY-SA 4.0**; Änderungen: nur die Stellen, die die Fußnoten der Herausgeber den ausgewählten Versen zuordnen, Zitate auf einen Satz(teil) gekürzt, unechte und spätere Schriften ausgelassen, Datierungen mit Quelle je Werk ergänzt;
  - Liddell–Scott–Jones Greek-English Lexicon, digitaler Text der Perseus Digital Library (http://www.perseus.tufts.edu/, github.com/PerseusDL/lexica), **CC BY-SA 4.0**; formatiert und mit erweiterten Strong-Nummern verknüpft von STEPBible.org auf Grundlage der Arbeit von Tyndale House Cambridge (TFLSJ), CC BY 4.0; Änderungen: HTML reduziert, Belegstellen-Tooltips im Text gezeigt;
  - Brown–Driver–Briggs Hebrew and English Lexicon, Ausgabe BibleAquifer (github.com/BibleAquifer/BDBHebrewLexicon, BDBAramaicLexicon): CC0 1.0;
  - gekürzte BDB mit Strong-Index: Open Scriptures Hebrew Bible Project, HebrewLexicon (github.com/openscriptures/HebrewLexicon), CC BY 4.0 – nur für Strong-Nummern, die die vollständige BDB nicht markiert;
  - biblische Orte: OpenBible.info Bible Geocoding Data (github.com/openbibleinfo/Bible-Geocoding-Data), **CC BY 4.0**; Änderungen: ein Punkt je Ort (die beste Zuordnung der Quelle), Koordinaten aus OpenStreetMap weggelassen (ODbL), keine Bilder;
  - Grundkarte: Natural Earth 1:50m Land und Küsten, 1:10m Seen und Flüsse (naturalearthdata.com), gemeinfrei; Änderungen: auf 11° W–63° O, 20–60° N zugeschnitten, auf 0,01° gerundet;
  - sozinianische Orte: eigene Notizen auf Deutsch, Englisch und Polnisch (CC BY 4.0), Koordinaten aus Wikidata (CC0);
  - A. T. Robertson, A Harmony of the Gospels for Students of the Life of Christ (1922), über Project Gutenberg #36264: gemeinfrei;
  - W. D. Crockett, A Harmony of the Books of Samuel, Kings, and Chronicles (1897), von Hand aus den Seitenbildern abgeschrieben: gemeinfrei;
  - Orville J. Nave, Nave's Topical Bible (1896/1903), SWORD-Modul von CrossWire: gemeinfrei;
  - AT-Zitate im NT: H. B. Swete, An Introduction to the Old Testament in Greek (1900), S. 382–386, von Hand abgeschrieben, und C. H. Toy, Quotations in the New Testament (1884), über den Text des Internet Archive: gemeinfrei.
- Liste des Modul-Katalogs (`src-tauri/src/modules/catalog/snapshot.json`, seit 0.4.0, ADR 0007): Titel, Beschreibungen und Rechtehinweise frei lizenzierter Module aus den öffentlichen Verzeichnissen von CrossWire (`mods.d`) und eBible.org (`translations.csv`); jeder Eintrag nennt die Lizenz seines Moduls. Geladene Module sind eigene Importe der Nutzer unter ihren eigenen Lizenzen, angezeigt im Modul-Manager und unter „Über“.
- Bildnisse in Personen & Geschichte (`public/history/`): Stiche aus dem Rijksmuseum Amsterdam, freigegeben unter der Public Domain Mark 1.0; Technik, Datum und Objektnummer stehen unter jedem Bildnis.
- Bedeutungssuche (`semantic.szdb`): Wortteile und statische Vektoren des Model2Vec-Modells `minishlab/potion-multilingual-128M` des Minish Lab (Stephan Tulkens, Thomas van Dongen), destilliert aus BAAI/bge-m3, **MIT-Lizenz** (Vermerk und Lizenztext unten) (huggingface.co/minishlab/potion-multilingual-128M); Änderungen: Wortteile, die in den Texten seltener als fünfmal vorkommen, weggelassen (einzelne Zeichen bleiben), Vektoren auf 128 Dimensionen reduziert (PCA) und auf 8 Bit quantisiert.
- Deutsche und polnische Glossen und Definitionen, Wortzuordnungen, Statistiken und Indizes sind eigene Arbeit und bleiben in den verschlüsselten Paketen (`bible.szdb`, `studio.szdb`), getrennt von den offenen Daten.
- Schriften Inter, Noto Sans Hebrew und Atkinson Hyperlegible Next: SIL Open Font License 1.1 (`public/fonts/OFL-*.txt`).
- PDF-Schriften (nur Typst-Export, `src-tauri/src/pdf/fonts/OFL-*.txt`): Atkinson Hyperlegible Next als TTF und Libertinus Serif, SIL Open Font License 1.1.
- `src/core/bibleref/` und `src/theme/colors.ts`: aus dem Projekt Socinus Bible desselben Rechteinhabers übernommen.
- Rauschunterdrückung im Audio-Mixer des Live-Studios: RNNoise (Xiph.Org/Mozilla/Jean-Marc Valin, BSD 3-Clause) als WebAssembly-Build von `@jitsi/rnnoise-wasm` (Apache 2.0), in der App enthalten; Hinweise in [`src/live/audio/RNNOISE-LICENSE.txt`](src/live/audio/RNNOISE-LICENSE.txt).
- Abhängigkeiten (npm, Cargo): jeweils eigene Lizenzen. Lizenz- und Hinweistexte aller mitgelieferten Bibliotheken, Schriften und eingebundenen C-Quellen (SQLCipher, OpenSSL) stehen in [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md) (erzeugt von `scripts/licenses/notices.mjs`, in der App enthalten, Einstellungen › Über › Lizenzen der verwendeten Software). Die MPL-2.0-Komponenten (`symphonia*`, `cssparser*`, `selectors`, `dtoa-short`, `option-ext`) werden unverändert verwendet; dieselbe Datei verweist auf den Quellcode der jeweiligen Version.

### MIT-Lizenz des Modells der Bedeutungssuche

Copyright (c) 2024 Thomas van Dongen (Lizenzdatei des Model2Vec-Projekts, github.com/MinishLab/model2vec; die Modellkarte nennt keinen anderen Inhaber; Lizenztext im englischen Original)

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
