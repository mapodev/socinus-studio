# Lizenzen von Sozzini Studio

[English](LICENSING.md)

> **Stand: Entwurf zur Freigabe.** Das Repository bleibt privat, bis der Rechteinhaber die Veröffentlichung freigibt.

Sozzini Studio besteht aus drei Teilen mit verschiedenen Rechten:

| Teil | Was | Lizenz |
|---|---|---|
| **Programmcode** | alles in diesem Repository, sofern nicht anders vermerkt (`src/`, `src-tauri/`, `scripts/`, `docs/`) | **GNU Affero General Public License v3.0 oder später** (`LICENSE`), © mapodev |
| **Inhalte** | Übersetzungen der Werke von Fausto Sozzini und anderer sozinianischer Autoren, das Rakower NT 1630 samt Anmerkungen, Wortzuordnungen, Lexikon-Übersetzungen, alle Inhaltsdatenbanken und Inhaltspakete (`*.szdb`) | **Alle Rechte vorbehalten** (`CONTENT-LICENSE.de.md`). Nicht Teil der Open-Source-Lizenz. |
| **Name und Zeichen** | „Sozzini Studio“, „Socinus Bible“, Logos und App-Symbole | vorbehalten (`TRADEMARKS.de.md`) |

## Warum AGPL

- Der Code ist **Open Source** (OSI-anerkannt): Jeder darf ihn lesen, prüfen, verändern und weitergeben.
- Wer ihn verändert weitergibt **oder als Dienst im Netz betreibt**, muss seine Änderungen unter derselben Lizenz offenlegen. Niemand kann daraus ein geschlossenes Konkurrenzprodukt machen.
- Der Rechteinhaber behält das **Urheberrecht** am Code und kann ihn zusätzlich unter anderen Bedingungen lizenzieren (Doppellizenz, z. B. für Store-Fassungen). Dafür unterschreiben Beitragende die Beitragsvereinbarung (`CLA.de.md`).

## Gemeinfreie und fremde Bestandteile

- Bibeltexte Luther 1912, KJV, BSB, Elberfelder 1905, Biblia Gdańska, Septuaginta (Brenton) und die 21 weiteren Ausgaben aus `bibles.szdb` (Textbibel, ASV, WEB, YLT, Darby, Genfer Bibel, Douay-Rheims, Tyndale, Vulgata Clementina, Segond, Ostervald, Darby französisch, Reina-Valera 1909, Riveduta, Diodati, Statenvertaling, Bibeln 1917, Bible kralická, Synodale, Kulisch, Károli): gemeinfrei; Quelle und Grundlage der Gemeinfreiheit je Ausgabe in den Inhaltspaketen (`version.license_text`, `version.attribution`) und in `src-tauri/src/content/editions.rs`.
- Strong-Lexikon, Morphologie, Grundtext und Textzeugen-Kennungen: STEPBible TAGNT/TAHOT und Lexika (STEPBible.org, auf Grundlage der Arbeit von Tyndale House Cambridge, CC BY 4.0), OpenScriptures; Namensnennung in der Programminfo, in den Panels Textzeugen und Konstruktionen und in deren Exporten.
- Schriften Inter und Noto Sans Hebrew: SIL Open Font License 1.1 (`public/fonts/OFL-*.txt`).
- `src/core/bibleref/` und `src/theme/colors.ts`: aus dem Projekt Socinus Bible desselben Rechteinhabers übernommen.
- Abhängigkeiten (npm, Cargo): jeweils eigene Lizenzen; Liste erzeugt `scripts/licenses.mjs` vor jeder Veröffentlichung.
