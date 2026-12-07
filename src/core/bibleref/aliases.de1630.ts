/**
 * Buchabkürzungen der Randanmerkungen des Rakower Neuen Testaments von 1630.
 *
 * Die Anmerkungen zitieren nach lateinischem Brauch: „Mat.", „Luc.", „Act.", „Esa.",
 * „Psal.", die Königsbücher als „3/4 Reg." (Vulgata) und „1/2 Reg." (reformiert), „1 Esdr."/„2 Esdr."
 * für Esra und Nehemia, „Paral." für die Chronik. Erhoben aus den Anmerkungen selbst
 * (Häufigkeitsliste in `docs/spikes/4b-rakower-nt.md`); die Edition behält die gedruckten
 * Abkürzungen bei (`editionsregeln.md`, Abschnitt Randnoten).
 *
 * Aktiv nur mit `parseReferences(text, { lang: 'de', historic: true })`. Die Einträge
 * ergänzen `ALIASES_DE`; wo dieselbe Schreibweise dort ein anderes Buch meint, gilt diese
 * Tabelle:
 * - „Es." ist 1630 Esaias (Jesaja), nicht Esther.
 * - „Jud." ist mit Kapitel und Vers das Buch der Richter (Liber Iudicum): „Jud. 13,24"
 *   (Simson) steht zu Hebr 11,32. Den Judasbrief zitieren die Anmerkungen mit Vers-Sigle
 *   („Jud. V. 14"); diese Form löst die RNT-Stufe auf, nicht der Parser.
 *
 * Apokryphen („Syr.", „Sap.", „Tob.", „2 Macc.") stehen bewusst nicht hier: die Kanon-ID
 * kennt nur die 66 Bücher (Plan 3.2).
 */
import type { AliasEntry } from './alias-types';

export const ALIASES_DE1630: readonly AliasEntry[] = [
  // --- Pentateuch -----------------------------------------------------------
  { stem: 'Levit', plain: 3 },

  // --- Geschichtsbücher -----------------------------------------------------
  { stem: 'Jud', plain: 7 },
  // Königsbücher. Die Ausgabe zitiert Samuel als „1/2 Sam." (22 Stellen) und die Könige meist
  // nach der Vulgata als „3/4 Reg." (23 Stellen); die zwei „1 Reg."-Stellen meinen dem Inhalt nach
  // 1. Könige (reformierte Zitierweise „1/2 Regum" = Könige): Offb 11,6 „1 Reg. 17,1" = Elia
  // schließt den Himmel, Apg 7,48 „1 Reg. 8,27" = der Himmel fasst dich nicht (Befund pipeline-06,
  // Nachtrag ADR 0011). Nach der Vulgata wären es 1 Sam 17,1 (Philister) und 1 Sam 8,27 (gibt es nicht).
  { stem: 'Reg', ordinals: { 1: 11, 2: 12, 3: 11, 4: 12 } },
  // Paralipomenon = Chronik.
  { stem: 'Paralip', ordinals: { 1: 13, 2: 14 } },
  { stem: 'Paral', ordinals: { 1: 13, 2: 14 } },
  { stem: 'Par', ordinals: { 1: 13, 2: 14 } },
  // Vulgata: 1. Esdrae = Esra, 2. Esdrae = Nehemia.
  { stem: 'Esdr', ordinals: { 1: 15, 2: 16 } },
  { stem: 'Esth', plain: 17 },

  // --- Lehrbücher -----------------------------------------------------------
  { stem: 'Psal', plain: 19 },
  { stem: 'Prov', plain: 20 },
  { stem: 'Eccl', plain: 21 },
  { stem: 'Eccles', plain: 21 },
  { stem: 'Cant', plain: 22 },

  // --- Propheten ------------------------------------------------------------
  { stem: 'Esaias', plain: 23 },
  { stem: 'Esai', plain: 23 },
  { stem: 'Esa', plain: 23 },
  { stem: 'Es', plain: 23 },
  { stem: 'Jerem', plain: 24 },
  { stem: 'Thren', plain: 25 },
  { stem: 'Ose', plain: 28 },
  { stem: 'Hose', plain: 28 },
  { stem: 'Os', plain: 28 },
  { stem: 'Abd', plain: 31 },
  { stem: 'Mich', plain: 33 },
  { stem: 'Habac', plain: 35 },
  { stem: 'Habak', plain: 35 },
  { stem: 'Soph', plain: 36 },
  { stem: 'Aggä', plain: 37 },
  { stem: 'Aggae', plain: 37 },
  { stem: 'Agg', plain: 37 },
  { stem: 'Zach', plain: 38 },
  { stem: 'Malach', plain: 39 },

  // --- Evangelien und Apostelgeschichte ------------------------------------
  { stem: 'Mar', plain: 41 },
  { stem: 'Marc', plain: 41 },
  { stem: 'Luc', plain: 42 },

  // --- Briefe und Offenbarung -----------------------------------------------
  { stem: 'Ephes', plain: 49 },
  { stem: 'Phi', plain: 50 },
  { stem: 'Philip', plain: 50 },
  { stem: 'Jacob', plain: 59 },
  { stem: 'Jac', plain: 59 },
  // Antiqua der Randnoten setzt I für J (editionsregeln.md, Stufe 1).
  { stem: 'Iacob', plain: 59 },
  { stem: 'Apoc', plain: 66 },
  { stem: 'Apo', plain: 66 },
];

/**
 * Kurzformen aus `ALIASES_DE`, die in den Anmerkungen von 1630 **kein** Buch bezeichnen.
 * „Ob." ist die Sigle „oben" (Zeichenerklärung 1630, Punkt V): „Ob. 14,5" verweist auf
 * Kapitel 14 desselben Buchs, nicht auf Obadja. Obadja heißt 1630 „Abd.".
 */
export const SUPPRESSED_ALIASES_DE1630: readonly string[] = ['Ob'];

/**
 * Kurzformen, die modern als häufige Wörter gelten (`RISKY_ALIASES_DE`), in den Anmerkungen
 * von 1630 aber nur als Buchname vor Kapitel und Vers stehen: „Es. 29,13" (Jesaja, 9-mal),
 * „Mal. 3,1" (Maleachi, 7-mal), „Hab. 2,4" (Habakuk, 2-mal). Mit der Option entfällt der
 * Abzug; kleingeschriebene Wörter („es", „mal") liest der Parser ohnehin nicht als Buch.
 */
export const UNRISKY_ALIASES_DE1630: readonly string[] = ['Es', 'Mal', 'Hab'];
