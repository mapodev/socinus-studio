# Socinus Studio (DE: Sozzini Studio) — Gesamtplan

**Stand:** Fassung 2, 2026-12-07 · **Version:** 0.4.0 (Vorabfassungen 0.x, Ziel 1.0.0; Versionsschema §1a) · **Repo:** `~/Projekte/sozzini-studio` (privat: `mapodev/socinus-studio`)
**Vorläufer:** `socinus-bible/docs/plan/desktop.md` (Desktop-Fassung der Bibel-App, Namensoption „Studio“). Dieser Plan ersetzt ihn: Sozzini Studio ist **kein Ableger**, sondern ein eigenständiges Produkt.

> Ziel: eine vollwertige **Logos-Alternative** für das Studium von Bibel und sozinianischer Literatur — auf macOS, Windows und Linux, schlicht und modern im Erscheinungsbild der Socinus Bible, mit allem, was die App kann, und deutlich mehr: Arbeitsbereich mit Panels, Stellenführer, Wortstudium, Konkordanz, PDF-Satz, automatische Präsentationen, Predigt-Editor. Die Inhalte (vor allem Marcins Übersetzungen) liegen verschlüsselt im Paket und sind nur über das Programm lesbar.

---

## 1. Grundentscheidungen

| Frage | Entscheidung | Begründung |
|---|---|---|
| Eigenständigkeit | Eigenes Repo, eigene Versionsnummer (SemVer, Vorabfassungen **0.x**, erste öffentliche 0.2.0, §1a), eigene Bundle-ID `de.mapodev.socinusstudio`, eigener Schlüssel, eigener Release-Takt | Wunsch Marcin 2026-12-07; keine Kopplung an Socinus-Bible-Versionen |
| Plattform | Desktop: macOS (Universal), Windows (x64/ARM64), Linux (x64/arm64) | Logos-Alternative = Arbeitsplatz am großen Bildschirm |
| Technik | **Tauri 2** (Rust-Kern) + **React 19 + Vite + TypeScript** (Oberfläche) | Schlüssel und Datenbankzugriff in kompiliertem Rust; kleine Hülle (~15 MB); Linux dabei |
| Oberfläche | Neu für den Desktop gebaut, nicht der Expo-Web-Build der App | Mobil-Layouts passen nicht zu Panels/Docking; reine Logik (Token-Format, Stellenparser, Kanon-IDs) wird übernommen |
| Inhalte | Aus der Socinus-Pipeline (`pipeline/out` eines Socinus-Checkouts) **eingelesen und neu verschlüsselt** mit Studio-eigenem Material | Inhalte bleiben eine Quelle der Wahrheit; Schlüssel unabhängig von der Mobil-App |
| Datenbank | SQLite/SQLCipher 4 über `rusqlite` (gebündelt, vendored OpenSSL), FTS5 | gleiches Dateiformat wie die App (ADR 0010 der App) |
| Versionsverwaltung | `develop` Arbeitszweig, Release-PR `develop` → `main` mit Freigabe durch Marcin, Tags `vX.Y.Z` ab `v0.2.0`; **keine GitHub-CI**; Ablauf `docs/RELEASE.md` | bestehende Vorgaben |

### 1a. Versionen und Meilensteine (geklärt 2026-12-07, FEATURES §7)

- **Versionsnummer** = SemVer der veröffentlichten Fassung: `0.MINOR.0` je Vorabfassung, `0.MINOR.PATCH` für reine Fehlerbehebungen. Erste öffentliche Vorabfassung: **0.2.0** (Entscheidung Marcin 2026-12-08; 0.1.0 blieb ein interner, nie veröffentlichter Stand, weil der Umfang schon weit über den ersten Meilenstein hinausgeht).
- **Umfang und Reihenfolge** bis 1.0.0 legen die **Meilensteine 0.2–0.9 in [`FEATURES.md`](FEATURES.md) §4** mit ihren Abnahmekriterien fest, zusammen mit den Leitentscheidungen D1–D6 (FEATURES §0.1). Ein Meilenstein ist ein Umfang, keine Versionsnummer: Eine Vorabfassung darf Teile mehrerer Meilensteine enthalten (0.2.0 enthält schon große Teile von 0.2–0.8); ihre Release-Notizen nennen die erfüllten Abnahmekriterien.
- **1.0.0** erscheint, wenn alle Abnahmekriterien bis 0.9 auf dem Release-Build grün sind (Funktionsstopp ab 0.9, FEATURES §4 „1.0“).
- Die Prioritätsspalte in §5 bedeutet: **1.0.0** = gehört in einen der Meilensteine 0.2–0.9, **1.1** / **1.2+** = nach 1.0 (FEATURES §4 „Post-1.0“). Wo FEATURES einen Punkt anders einordnet oder vorgezogen hat (z. B. Bedeutungssuche 0.3, mehrere Fenster, Modulimport, Socinus-Bible-Sicherung 0.6, Streitstellen-Dossiers D6), gilt FEATURES.

---

## 2. Design (Erscheinungsbild wie Socinus Bible)

- **Farben:** exakt die Paletten der App (Designsystem 2, ADR 0021 der App): Papierweiß `#FFFFFF`, Kühlgrau `#F2F3F7`, Eisengall `#161B28` (Text), Graphit `#586173`, **Ultramarin `#2A46C0`** (Bedienung), **Karmin** (Apparat: Stellen, Anmerkungszeichen, Randlinie), Markierfarben gelb/grün/türkis/blau/violett, Zinnober (Worte Jesu), Purpur (RNT-Unterschiede), Olivtinte (Elberfelder-Klammern). Drei Darstellungen: **hell, dunkel, schwarz**. Keine Creme-/Beige-/Terrakottatöne.
- **Schriften:** Inter (Text/Small/Display) und Noto Sans Hebrew, gebündelt (OFL). Griechisch in Inter.
- **Formsprache:** schlicht, viel Weißraum, Haarlinien statt Kästen, Karminlinie als Randspalte des Lesers. Desktop-typisch: schmale Werkzeugleiste, Seitenleiste mit Symbolen, andockbare Panels mit Reitern.
- **Teilen-Karten** wie in der App (§9): Textspalte + senkrechter Randstreifen mit Wortmarke, Zitat in Inter Display, Quelle hinter Rubrikenlinie, vier Stile Papier/Tinte/Ultramarin/Karmin.
- **App-Symbol:** Randstreifen-Motiv der Socinus Bible, abgewandelt (Studio-Variante: zwei Spalten), keine Ornamente.

---

## 3. Architektur

```
sozzini-studio/
  src/                    React-Oberfläche (TypeScript)
    app/                  Hülle: Arbeitsbereich, Befehlspalette, Menüs, Kürzel, Einstellungen
    panels/               je Werkzeug ein Panel (reader, lexicon, wordstudy, search, library, guide, notes, …)
    core/                 reine Logik: Stellenparser, Kanon-IDs, Token-Dekodierung, Ausgaberegel, i18n
    ipc/                  typisierte Aufrufe der Rust-Befehle (einzige Stelle mit `invoke`)
    theme/                Paletten, Schriften, Teilen-Karten-Geometrie
  src-tauri/
    src/content/          Öffnen der verschlüsselten Pakete, feste Abfragen je Befehl
    src/keys/             Schlüsselableitung (Verfahren 1 der App, eigenes Material)
    src/user/             user.db (Notizen, Markierungen, Mappen, Layouts)
    src/pdf/              PDF-Satz (Typst eingebettet)
    src/guard/            Ausgaberegel, Mengenbremse, Integritätsprüfung
    src/bin/studio-pack.rs  Paketbauer: liest Pipeline-DBs, baut Indizes, verschlüsselt, schreibt Material
  content/                (gitignored) erzeugte, verschlüsselte Pakete `*.szdb`
  docs/                   PLAN.md, ADRs, Abnahmen
```

**Grundsatz:** Die Oberfläche bekommt nie SQL, nie einen Schlüssel und nie eine ganze Datenbank. Jede Abfrage ist ein benannter Rust-Befehl mit festen Parametern (`get_chapter`, `search_bible`, `word_study`, …). Geschützte Werke verlassen Rust nur abschnittsweise zur Anzeige; jeder Export (Kopieren, Teilen, PDF, Folien) läuft durch die Ausgaberegel in Rust.

---

## 4. Inhalte und Verschlüsselung

### 4.1 Inhaltspaket

| Datei | Quelle | Inhalt |
|---|---|---|
| `bible.szdb` | `bible.db` | LUT1912, KJV, BSB, ELB1905, Biblia Gdańska; Grundtext (`src_word`), Strong-Lexikon DE/EN/PL, Morphologie, Zuordnungen, Querverweise (TSK), Rote Buchstaben, Überschriften, Anmerkungen; FTS5 je Ausgabe |
| `library.szdb` | `library.db` | 217 Werke in 8 Sprachen (DE 56, EN 56, PL 28, ES/FR/IT/NL je 19, JA 1), RNT 1630 mit Anmerkungen, Glossare, Fußnoten, Bibelstellen-Index (`ref`) |
| `lxx.szdb` | `lxx_grc.db` + `lxx_en.db` | Septuaginta griechisch + Brenton |
| `semantic.szdb` | `semantic.db` | Bedeutungssuche (Model2Vec, int8) |
| `bibles.szdb` | **optional**, `studio-pack --website <checkout>` aus den bereinigten Kapitel-JSON des Bibel-Lesers der Websites | 21 weitere gemeinfreie Ausgaben in 12 Sprachen (Katalog, Quellen und Gemeinfreiheit je Ausgabe: `src-tauri/src/content/editions.rs`), Buchnamen je Sprache, Überschriften/Anmerkungen der Vorlagen, Versabbildung auf den Kanon, FTS5 je Ausgabe |
| `studio.szdb` | **neu**, vom Paketbauer erzeugt | FTS5 über alle Werkabsätze und Fußnoten, Wortstudien-Aggregate je Strong (Vorkommen je Buch, Übersetzungen je Ausgabe), Stellen→Werk-Index, Konkordanz-Hilfstabellen |

Alle Dateien sind **SQLCipher 4** mit Rohschlüssel. Auch freie Bibeltexte werden verschlüsselt, weil Zuordnungen, deutsche Glossen und Indizes eigene Arbeit sind.

### 4.2 Schlüssel

- Verfahren 1 der App (ADR 0010): drei Anteile `a,b,c` (je 32 Byte) + Permutation `p`, `y[i] = a[p[i]] ⊕ b[p[i]] ⊕ c[p[i]]`.
- **Studio-Erweiterung:** je Datei eigener Schlüssel `K_f = SHA-256(0x01 ‖ y ‖ build_id ‖ 0x00 ‖ dateiname)`. Eine geleakte Teildatei verrät keinen anderen Schlüssel.
- Material entsteht bei **jedem Paketbau neu** (`studio-pack`), steht nur in `src-tauri/src/keys/material.generated.rs` (gitignored), wird ins Binary kompiliert, zusätzlich mit einer Build-Maske verschleiert. Im JS-Bundle steht nichts davon.
- `build_id` liegt als Konstante im Binary; nach dem Öffnen vergleicht Rust sie mit `meta.build_id` der Datei (falsches Paket → klare Fehlermeldung).

### 4.3 Schutzschichten

1. **Kein SQL aus der Oberfläche** — nur benannte Befehle (§3).
2. **Ausgaberegel in Rust** (Regel v2, `docs/adr/0001-export-rule-v2.md`): je Aktion Verse bzw. Zitate aus bis zu **40** Kapiteln/Abschnitten; je Werkabschnitt ≤ 1.200 Zeichen, insgesamt ≤ 30.000 geschützte Zeichen und ≤ 25 % eines Werks; jede Stelle mit eigener Quellenangabe. **Mengenbremse** 300 Einheiten (à 600 Zeichen) je Stunde, 1.000 je Tag. Freie Bibeltexte (Luther 1912, Rakower NT 1630 seit 14.12.2026 laut `docs/adr/0010-rnt1630-free.md`, KJV, BSB, ELB, PLBG) ohne Grenze.
3. **Kein freies Markieren** geschützter Werktexte über das System; Kopieren geht über die eigene Auswahl. `copy`-Ereignis, Kontextmenü und Systemdruck (⌘P) abgefangen.
4. **Release-Build:** Entwicklerwerkzeuge der WebView aus, strenge CSP (kein `eval`, keine fremden Skripte), Netz nur zu einer Freigabeliste (Updates, Livestream, Hörbuch-Shop). **Stand 0.3.0:** einziger Eintrag ist die Updatesuche über die GitHub-Releases von `mapodev/socinus-studio` (Freigabe Marcin 2026-12-08): Rust lädt `…/releases/latest/download/latest.json` und Pakete nur unter `…/releases/download/`, jedes Paket mit Signaturprüfung; die WebView selbst hat keinen Netzzugang (CSP unverändert, keine `updater:*`-Berechtigung). Einzelheiten: `docs/UPDATER.md`. **Ab 0.4.0** zweiter Eintrag: der Modul-Katalog (ADR 0007) – nur auf Klick („Liste aktualisieren“, „Laden“), Rust lädt nur per HTTPS von genau `www.crosswire.org` und `ebible.org`, Weiterleitungen je Schritt gegen die Liste geprüft, Größen- und Zeitgrenzen; WebView weiter ohne Netz.
5. **Integrität:** Hash der Inhaltsdateien im Binary; Start bricht bei veränderten Paketen ab. Code-Signatur (Developer ID / Authenticode / GPG).
6. **Prüfskript** `scripts/check-package.mjs`: durchsucht gebautes `.app`/`.dmg`/`.exe`/`.AppImage` nach Klartext-Stichproben aus Werken und nach Schlüsselmaterial; Release bricht bei Treffer ab.
7. **Nutzerdaten** (`user.db`): bleiben dem Nutzer; Sicherungen optional mit Passwort (AES-256-GCM, Argon2id).

**Ehrliche Grenze:** Ein Programm, das Text anzeigt, kann nicht absolut geschützt werden (Bildschirmfoto, Debugger am Prozess, Speicherauszug). Ziel ist, dass das Auslesen ganzer Werke deutlich mühsamer ist als Abtippen, und dass keine Programmfunktion Werktext in Mengen herausgibt.

---

## 5. Funktionsumfang

Legende: **P** = Gleichstand mit Socinus Bible · **S** = neu in Studio · Priorität **1.0.0** / **1.1** / **1.2+** (Bedeutung und Vorrang von FEATURES §4: §1a)

### 5.1 Arbeitsbereich (Logos-Prinzip)
| Funktion | Art | Prio |
|---|---|---|
| Andockbare Panels mit Reitern, frei teilbar (horizontal/vertikal), schwebende Panels | S | 1.0.0 |
| **Verknüpfungsgruppen** A/B/C: verknüpfte Panels folgen derselben Stelle (Bibel ↔ Lexikon ↔ Werke ↔ Stellenführer) | S | 1.0.0 |
| **Layouts** speichern/laden („Exegese“, „Predigtvorbereitung“, „Werke lesen“, „Wortstudium“) mit mitgelieferten Vorlagen | S | 1.0.0 |
| **Befehlspalette** ⌘/Strg+K: Stelle („Joh 3,16“, „Röm 8“), Strong („G26“), Werk, Befehl, Notiz — alles in einem Feld | S | 1.0.0 |
| Verlauf vor/zurück je Panel, Startseite mit „Weiterlesen“ | P/S | 1.0.0 |
| Tastenkürzel überall, Kürzelübersicht (⌘/) | S | 1.0.0 |
| Mehrere Fenster, Layout je Fenster | S | 1.1 |
| Oberflächensprache DE, EN, PL | P | 1.0.0 |

### 5.2 Bibel lesen
| Funktion | Art | Prio |
|---|---|---|
| Alle Ausgaben: LUT1912, KJV, BSB, ELB1905, Biblia Gdańska, **Rakower NT 1630**, LXX griechisch/Brenton | P | 1.0.0 |
| Überschriften, Absatz-/Poesie-Layout, Rote Buchstaben, Versnummern, Anmerkungen der Ausgaben | P | 1.0.0 |
| **Strong beim Überfahren** (Tooltip: Lemma, Umschrift, Glosse, Morphologie), Klick → Lexikon | S | 1.0.0 |
| Parallelansicht bis 6 Ausgaben, synchron gescrollt | P/S | 1.0.0 |
| **Vergleich Vers für Vers** über alle Ausgaben; Wortunterschiede RNT ↔ Luther hervorgehoben | P | 1.0.0 |
| **Interlinear** (Grundtext, Umschrift, Strong, Morphologie, Glosse) und umgekehrtes Interlinear | P/S | 1.0.0 |
| Querverweise (TSK) als Randspalte und Panel | P | 1.0.0 |
| Kapitelwahl per Raster, Bücherliste, Stelleneingabe | P | 1.0.0 |
| Vorlesen (Systemstimme) | P | 1.1 |
| Fremde Module importieren (MyBible, Zefania) | P | 1.1 |

### 5.3 Wortstudium (Kern einer Logos-Alternative)
| Funktion | Art | Prio |
|---|---|---|
| Lexikoneintrag: Lemma, Umschrift, Aussprache, Definition DE/EN/PL, Quelle | P | 1.0.0 |
| **Wortstudien-Bericht** je Strong: Vorkommen gesamt, **Verteilung nach Büchern** (Balkendiagramm), **Übersetzungen** je Ausgabe (wie gibt Luther/KJV/BSB das Wort wieder, mit Häufigkeit), Morphologie-Verteilung, **Konkordanz (KWIC)** mit Sprung zur Stelle | S | 1.0.0 |
| Morphologie-Code im Klartext erklärt | P | 1.0.0 |
| **„Bei Sozzini“**: Werkstellen zu Versen, in denen das Wort vorkommt | S | 1.0.0 |
| Bericht als PDF | S | 1.0.0 |
| Verwandte Wörter (gemeinsame Wurzel/Glosse), Wortketten | S | 1.1 |
| Septuaginta-Entsprechungen (hebr. ↔ griech.) | S | 1.2 |

### 5.4 Stellenführer (Passage Guide)
Für jede Stelle oder jeden Abschnitt auf einer Seite:
| Abschnitt | Art | Prio |
|---|---|---|
| Text in allen Ausgaben, RNT-Anmerkungen | P | 1.0.0 |
| **Was sagen die Sozinianer?** — alle Werkstellen, die den Vers zitieren (aus dem Stellen-Index, 8 Sprachen, nach Werk gruppiert, mit Auszug) | S | 1.0.0 |
| Rakower Katechismus: Fragen zur Stelle | S | 1.0.0 |
| Streitstellen-Dossiers zur Stelle | P | 1.1 |
| Querverweise mit Textvorschau | P | 1.0.0 |
| **Schlüsselwörter**: seltene/theologisch tragende Grundtextwörter des Abschnitts mit Kurzstudie | S | 1.0.0 |
| Eigene Notizen und Markierungen zur Stelle | S | 1.0.0 |
| Themenpfade, Personen, Orte zur Stelle | P | 1.1 |

### 5.5 Suche
| Funktion | Art | Prio |
|---|---|---|
| Volltext je Ausgabe (FTS5), Phrasen, UND/ODER/NICHT, Platzhalter, NEAR | P/S | 1.0.0 |
| **Werke-Volltext** über alle 217 Werke und Fußnoten, Filter Sprache/Autor/Werk | S | 1.0.0 |
| **Strong-Suche** (G26, H430) und **Lemma + Morphologie** („alle Aoriste von λέγω“) | P/S | 1.0.0 |
| Bereichsfilter (AT/NT/Buch/Bereich), Trefferstatistik je Buch als Diagramm | S | 1.0.0 |
| **Bedeutungssuche** (semantisch, offline) | P | 1.1 |
| **Alles-Suche** (Bibel + Werke + Lexikon + Notizen) | S | 1.0.0 |
| Gespeicherte Suchen, Suchverlauf | S | 1.1 |

### 5.6 Bibliothek (Werke)
| Funktion | Art | Prio |
|---|---|---|
| Alle Werke, 8 Sprachen, Inhaltsverzeichnis als Baum, Fußnoten als Randspalte/Popup, Glossar | P | 1.0.0 |
| Bibelstellen im Werk klickbar → Vers-Popup bzw. verknüpftes Bibel-Panel springt | P/S | 1.0.0 |
| **Zweisprachig parallel** (ein Werk DE ‖ EN ‖ PL abschnittsgenau) | S | 1.0.0 |
| **Zitatindex je Werk**: welche Bibelstellen das Werk behandelt (Liste + Verteilung über die Bücher) | S | 1.0.0 |
| Lesezeichen, Markierungen, Notizen in Werken, Lesefortschritt | P | 1.0.0 |
| Bibliothekskatalog mit Filter (Autor, Sprache, Jahr, Thema) | P/S | 1.0.0 |
| Hörbücher (M4B) mit Kapiteln, Hörstatistik | P | 1.2 |

### 5.7 Notizen, Markierungen, Mappen
| Funktion | Art | Prio |
|---|---|---|
| Markierfarben (5) und Unterstreichen an Versen und Werkabsätzen | P | 1.0.0 |
| **Notizdokumente** (Rich-Text: Überschriften, Listen, Fett/Kursiv, Stellen als Links, eingebettete Verse) | S | 1.0.0 |
| Notizen an Vers/Abschnitt, Schlagwörter, Notizsuche | P | 1.0.0 |
| **Verslisten** (früher „Sammlungen“, Entscheidung D4; EN „Verse lists“, PL „Listy wersetów“) und Studienmappen | P | 1.0.0 |
| Sicherung/Wiederherstellung, optional mit Passwort | P/S | 1.0.0 |
| Übernahme einer Socinus-Bible-Sicherung (Notizen, Markierungen) | S | 1.1 |
| Notizen exportieren (Markdown, DOCX, PDF) — eigene Texte frei, Werkzitate nach Ausgaberegel | S | 1.0.0 (MD/PDF), 1.1 (DOCX) |

### 5.8 PDF-Erzeugung (deutlich über der App)
Satz mit **Typst**, eingebettet in Rust (Silbentrennung DE/EN/PL, echte Typografie, eingebettete Inter-Schriften). Vorschau im Programm, Speichern/Drucken.
| Vorlage | Inhalt | Prio |
|---|---|---|
| **Studienmappe** | Stellen in gewählten Ausgaben, Notizen, Querverweise, Werkzitate (Ausgaberegel) | 1.0.0 |
| **Wortstudie** | Bericht aus §5.3 mit Diagramm und Konkordanz | 1.0.0 |
| **Bibelarbeit / Handout** | Text, Gliederung aus Notiz, Fragen, Platz für Notizen | 1.0.0 |
| **Vergleichstabelle** | Stelle in 2–6 Ausgaben spaltenweise | 1.0.0 |
| **Interlinearblatt** | Grundtext mit Glossen und Morphologie | 1.0.0 |
| **Predigtentwurf** | aus dem Predigt-Editor (§5.10) | 1.0.0 |
| Leseplan, Auswendiglern-Karten (Lückentext) | | 1.1 |
Einstellbar: A4/A5/Letter, Ränder, Schriftgrad, ein-/zweispaltig, Kopf-/Fußzeile, Inhaltsverzeichnis, Quellenangaben. Alles über die Ausgaberegel (keine Werke in voller Länge).

### 5.9 Präsentationen (automatisch)
| Funktion | Art | Prio |
|---|---|---|
| **Automatische Folien** aus Stelle, Abschnitt, Sammlung, Notiz oder Predigt: Titelfolie, je Vers eine Folie (lange Verse geteilt), Gliederungsfolien aus Überschriften, Werkzitat-Folien, Wortstudien-Folie (Urwort groß) | S | 1.0.0 |
| Design wie die Teilen-Karten (4 Stile), 16:9 und 4:3, Ausgabe wählbar | S | 1.0.0 |
| **Vortragsmodus**: Vollbild auf zweitem Bildschirm, **Referentenansicht** (aktuelle + nächste Folie, Notizen, Uhr/Timer), Steuerung per Tastatur/Presenter | P/S | 1.0.0 |
| **Live-Modus**: Stelle tippen → sofort auf dem Beamer (Gottesdienst) | S | 1.0.0 |
| Export als PDF und PNG-Folge | S | 1.0.0 |
| Export als PPTX | S | 1.1 |

### 5.10 Predigt- und Lehr-Editor
| Funktion | Art | Prio |
|---|---|---|
| Gliederung (Punkte/Unterpunkte), Stellen einfügen (Text wird nach Wahl eingebettet), Werkzitate einfügen | S | 1.0.0 |
| Ein Klick: **Folien + Handout-PDF** aus derselben Predigt | S | 1.0.0 |
| Vorlagen (Textpredigt, Themenpredigt, Bibelstunde, Katechese) | S | 1.1 |

### 5.11 Teilen
| Funktion | Art | Prio |
|---|---|---|
| **Versbilder/Teilen-Karten** exakt im App-Design (Papier/Tinte/Ultramarin/Karmin, Randstreifen, Wortmarke) | P | 1.0.0 |
| Formate Quadrat (1080²), Story (1080×1920), **Querformat 16:9**, **Banner** (1640×856) | P/S | 1.0.0 |
| Zitatkarten aus Werken (mit Grenze), Wortkarte (Urwort), mehrere Verse aus einem Kapitel | P | 1.0.0 |
| Speichern als PNG, in die Zwischenablage | S | 1.0.0 |
| Zitieren mit Quellenangabe in Zitierstilen (Standard, wissenschaftlich DE, SBL, Chicago) | S | 1.0.0 |

### 5.12 Gleichstand mit der App (weitere Bereiche)
| Bereich | Prio |
|---|---|
| Vers des Tages, Andachten, Lesepläne mit Fortschritt | 1.1 |
| Auswendiglernen (Karteikarten, Wiederholung) | 1.1 |
| Themenpfade, Streitstellen-Dossiers, Personen & Geschichte (Zeitleiste, Karte, Bildnisse) | 1.1 |
| Livestream, Aufzeichnungen, Videos | 1.2 |
| Hörbücher, Vorlesen | 1.1 / 1.2 |

### 5.13 Weitere Studio-Ideen (1.2+)
Querverweis-Bogendiagramm über die ganze Bibel · Textstruktur-Editor (Satzgliederung, Einrückung) · Zeitleiste der Reformation in Polen mit Werken · Lernkurse aus Themenpfaden · Lesestatistik · Zitat-Netz: welche Werke zitieren einander · Druck ganzer Kapitel im eigenen Layout · Synchronisierung zwischen Rechnern über eine Sicherungsdatei.

---

## 6. Phasen und Abnahme

| Phase | Inhalt | Abnahme | Meilenstein (FEATURES §4) |
|---|---|---|---|
| **P0 Fundament** | Repo, Tauri-Gerüst, Rust-Kern (Schlüssel, SQLCipher, Befehle), Paketbauer, Design-Tokens, Arbeitsbereich mit Panels, Befehlspalette | `studio-pack` erzeugt verschlüsselte Pakete; Programm startet, öffnet alle Pakete, zeigt Joh 3,16; `sqlite3` öffnet kein Paket | 0.1.0 |
| **P1 Lesen** | Leser (alle Ausgaben, Parallel, Vergleich, Interlinear), Lexikon, Querverweise, Bibliothek | Leser blättert flüssig; Strong-Tooltip; Werk mit Fußnoten und Stellen-Links | 0.2 |
| **P2 Studieren** | Suche (Bibel, Werke, Strong, Morph), Wortstudium, Stellenführer | Wortstudie G26 vollständig; Stellenführer Joh 1,1 zeigt Werkstellen | 0.3 |
| **P3 Erstellen** | Notizen, Markierungen, Verslisten, Predigt-Editor, PDF-Satz, Präsentationen, Teilen-Karten | PDF der fünf Vorlagen; Folien auf zweitem Bildschirm; Karte im App-Design | 0.4, 0.5 |
| **P4 Schutz & Paket** | Ausgaberegel/Mengenbremse, CSP, DevTools aus, Integrität, Prüfskript, signiertes `.dmg` | Prüfskript ohne Treffer; notarisiertes `.dmg` startet auf frischem Konto | 0.7, 0.9 |
| **P5 Gleichstand und Ausbau** | Gleichstand-Rest (§5.12), Bedeutungssuche, Module, DOCX/PPTX, Windows/Linux-Pakete | — | 0.6 (Gleichstand, gekürzt nach D1); Windows-/Linux-Pakete 0.9; Rest nach 1.0 |

Prüfregel (Marcins Vorgabe „Prüfrunden straff“): je Phase Codetests + eine Prüfung; Risikobereiche (Verschlüsselung, Ausgaberegel, Paketbau) bekommen eine unabhängige Sicherheitsprüfung.

---

## 7. Offene Entscheidungen (Marcin)

1. **Preis/Vertrieb:** Direktverkauf (Payhip mit Lizenzschlüssel) und/oder Mac App Store/Microsoft Store? Davon hängt ab, ob eine Lizenzprüfung eingebaut wird (vorbereitet in `src-tauri/src/guard/`).
2. **Windows-Bau:** Windows-VM (Parallels/UTM) anschaffen oder Querbau vom Mac?
3. **Bildschirmaufnahme sperren** für das Werke-Panel (macOS/Windows können das, Nebenwirkung: auch erlaubte Screenshots schwarz)? Voreinstellung: nein (wie mobil).
4. **Wortmarke auf Teilen-Karten:** „Sozzini Studio“ (Voreinstellung) oder „Socinus Bible“ (eine Marke für beide)?

---

## 8. Open Source und mitgelieferte Inhalte (Entscheidung Marcin 2026-12-07)

- **Code** wird Open Source (AGPL-3.0-or-later, © mapodev, Beitragsvereinbarung `CLA.md`, Namen vorbehalten `TRADEMARKS.md`) — Veröffentlichung erst nach ausdrücklichem „Go“. Bis dahin bleibt `mapodev/socinus-studio` privat.
- **Inhalte** (Übersetzungen, RNT, Zuordnungen, Indizes) werden **mit dem Programm ausgeliefert**, damit sie sich verbreiten, aber **nur verschlüsselt** (`*.szdb`). Sie stehen unter `CONTENT-LICENSE.md` (alle Rechte vorbehalten) und sind nicht Teil der Open-Source-Lizenz.
- **Schlüsselmaterial und Klartext-DBs nie im Repo** (`.gitignore`, Prüfung vor jedem Commit über `scripts/check-repo.mjs`). Wer den öffentlichen Code selbst baut, bekommt ein Programm ohne Inhalte; Inhalte gibt es nur in den signierten Fassungen von mapodev.
- Das Verfahren selbst ist öffentlich (Kerckhoffs): Die Sicherheit hängt am Material im signierten Binary und an den Schutzschichten §4.3, nicht am Geheimhalten des Codes.

## 9. Befunde der Planprüfung (Kritiker, 2026-12-07) und Folgen

| Befund | Folge |
|---|---|
| LLVM faltet konstante XOR-Ketten zu einem zusammenhängenden Geheimwert | **umgesetzt:** Material wird nur über `black_box` gelesen; Prüfskript sucht `y`/`K_f` im Binary (P4) |
| Anzeige-Befehle ungebremst (Skript über `invoke` oder Bedienungshilfen zieht alle Abschnitte) | **Lesebremse in Rust** je Minute oberhalb menschlichen Lesetempos für geschützte Werke; Abschnitte nur über sitzungsgebundene Kennungen; nur sichtbare Absätze im DOM; Tauri-Capabilities: IPC nur für das Hauptfenster/den lokalen Ursprung; Start prüft Debug-Umgebungsvariablen (`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`, `--remote-debugging`) |
| Werkzitate in Notizen/Predigten als Klartext in `user.db` umgehen die Mengenbremse | Werkzitate nur als **Verweis** (Werk, Block, Zeichenbereich) speichern und beim Anzeigen/Exportieren über die Ausgaberegel auflösen |
| Mengenbremse lässt sich zurücksetzen | Zähler per HMAC gesichert, Ablage zusätzlich im Schlüsselbund/Anmeldeverwaltung, monotone Uhr |
| Ausgaberegel erst in P4 | **`guard`-Schnittstelle als einziger Exportweg ab P1**, vor PDF/Folien/Karten |
| Ein Kapitel/Abschnitt je Aktion: Bibelarbeiten, Predigten, Notizen und Folien druckten nur ein Zitat, der Rest blieb Verweis (Entscheidung Marcin 2026-12-07: „viele Zitate“) | **Ausgaberegel v2** (ADR 0001): bis zu 40 Kapitel/Abschnitte je Aktion mit den bisherigen Grenzen je Rahmen, ≤ 30.000 Zeichen und ≤ 25 % eines Werks je Aktion, Quellenangabe je Zitat; Mengenbremse 300/Stunde und 1.000/Tag — ganze Werke bleiben ausgeschlossen |
| Stellen-Index (`ref`) nur DE und EN; keine Abschnittsentsprechung zwischen Sprachen | „Werke zur Stelle“ 1.0.0 für DE/EN; übrige Sprachen und **zweisprachig parallel** ab 1.1 nach neuer Pipeline-Tabelle `block_align` (Aufgabe in socinus-bible) |
| Katechismusfragen nicht ausgezeichnet | Pipeline-Aufgabe: Fragen/Antworten im TeX auszeichnen (`block.role`, `qa_no`); bis dahin Katechismus über den Stellen-Index wie andere Werke |
| Übersetzungen je Ausgabe liegen schon vor (`strong.stats_json`, `library.strong_rendering`) | Wortstudium nutzt sie direkt; Zuordnungsstufe (sicher/Kandidat) anzeigen und filterbar |
| Morphologie nur als Code-String | `studio-pack` zerlegt Codes (Wortart, Tempus, Genus verbi, Modus, Kasus, Numerus, Genus, Person, Stamm) in `studio.szdb` |
| Kein Inhalts-Update ohne Programm-Update (Material im Binary) | Programm und Inhalte werden gemeinsam über den signierten Tauri-Updater ausgeliefert; Inhaltsdateien als getrennte, verschlüsselte Downloads je Release (kleinere Updates) |
| SQLCipher + vendored OpenSSL braucht unter Windows Perl + MSVC | Windows-Bau in VM (Plan §7 Nr. 2); Alternative SQLite3 Multiple Ciphers (kein OpenSSL) als Rückfall, falls der Windows-Spike scheitert |
| Typst: API bricht zwischen Versionen, Injektion | Version fest; eigene `World` ohne Netz/Dateien; Inhalte nur als Daten (`sys.inputs`/JSON), nie als Markup |
| 1.0.0 überladen | Reihenfolge strikt nach Kern (Leser, Wortstudium, Stellenführer, Suche, Bibliothek, Notizen), danach PDF/Folien/Karten; Rest wandert ehrlich in 1.1 |

## 10. Deferred to 0.4.0 (security review of 0.3.0, 2026-12-09)

- **Dependency major bumps:** `zip` 2 → current major and `quick-xml` 0.38 → current. The open advisories against the versions in use are not reachable from the app's code paths (archives and XML are only read from files the user imports, through bounded readers), so 0.3.0 ships without the bumps; take them early in 0.4.0 with the module import tests as the gate.
- **Updater signing password:** `tauri signer sign` (2.x) takes the key password only from `-p` or the environment, not from a file or stdin; `scripts/release/common.sh` keeps it in the signer's environment only. Switch to a file or stdin once the CLI supports it.

## 11. Planned for 0.4.2: live streaming from Studio (decided 2026-12-11)

Studio streams directly to YouTube, TikTok and similar platforms, with no extra software:
- Sources: designed slides and/or the camera, in landscape and portrait (9:16 for TikTok and Shorts).
- Bible verses shown on screen in seconds, as a lower third or full screen, from the reader, the search or a prepared list.
- Slides and verse sequences prepared ahead of the stream and run live.
- Everything else a good stream needs: scenes and layouts, overlays, a preview before going live, audio levels, recording, stream keys stored safely.

Protected texts of the works follow the same export rules on screen as in every other output.

**Detailed plan, feasibility spike, architecture and work packages W0–W12: [`docs/livestream/PLAN.md`](livestream/PLAN.md)** (2026-12-14). Recommended pipeline: compositor and WebCodecs encoders (H.264 + AAC) in the Live Studio webview, FLV/RTMP(S) multistreaming and recording in Rust, no ffmpeg.

**Handover of the 0.4.2 preparation (2026-12-16):** open audit findings, owner decisions and real-build checks in [`docs/HANDOVER-0.4.2.md`](HANDOVER-0.4.2.md).
