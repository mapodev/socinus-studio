/**
 * Farben des Designsystems 2 (docs/DESIGN.md §3, ADR 0021; Idee der Randspalte aus ADR 0012).
 *
 * Rubrizierung wie in den Handschriften und Drucken der Zeit: Karmin und Ultramarin auf reinem
 * Weiß, Text in blauschwarzer Eisengallustinte. Karmin gehört nur dem Apparat (Stellen,
 * Anmerkungszeichen, Randlinie, aktive Unterstriche); Bedienelemente sind ultramarin, damit Rot
 * nicht nach Fehler aussieht. Gruppierte Bildschirme (Einstellungen, Bibliothek) liegen auf kühlem
 * Grau, ihre Karten auf Weiß. Keine Creme-, Beige- oder Terrakottatöne in Hell, Dunkel und Schwarz:
 * Das prüft __tests__/identity.test.ts für jeden Token dieser drei Paletten.
 *
 * Ausnahme ist allein die Palette „Creme (Abend)" (`cream`): Marcin wünscht sie ausdrücklich
 * (2026-12-07) als vierte, weiterhin helle Darstellung für das Lesen am Abend, ein etwas dunkleres,
 * warmes Weiß mit weniger Blauanteil und weniger Blendung. Nur für sie entfällt das Creme-/Beige-Band
 * des Wächters; das Terrakotta-Band gilt auch dort, Bedienung bleibt ultramarin, der Apparat karmin.
 *
 * Kontraste (WCAG 2.2, geprüft in __tests__/palettes.test.ts): Lesetext, Strong-Nummern und
 * Anmerkungszeichen mindestens 7:1 auf jedem Grund, auf dem sie erscheinen, Bedientext mindestens
 * 4,5:1, Bedienmarken ohne Text mindestens 3:1. Die Namen in Klammern sind die Farbnamen aus
 * docs/DESIGN.md §3.
 *
 * Vier Paletten (ADR 0020): hell, „Creme" für den Abend, dunkel und „Schwarz" für das Lesen in der
 * Nacht auf OLED-Schirmen. Creme hält alle Kontrastklassen und Abstände von Hell auf warmem Grund
 * (geprüft in __tests__/palettes.test.ts wie jede Palette).
 * Schwarz ist keine Umfärbung von Dunkel, sondern hält dieselben Kontrastklassen auf reinem Schwarz
 * (`#000000`): Flächen sind dort nur leicht angehoben, der Lesetext etwas gedämpfter als in Dunkel,
 * damit helle Schrift auf Schwarz nicht überstrahlt.
 */
export type ColorScheme = 'light' | 'cream' | 'dark' | 'black';

/** Alle Paletten in der Reihenfolge der Darstellungswahl, von hell nach dunkel (ADR 0020). */
export const COLOR_SCHEMES: readonly ColorScheme[] = ['light', 'cream', 'dark', 'black'];

/**
 * Dunkel und Schwarz sind dunkle Darstellungen: helle Statusleiste, dunkle Systemelemente. Creme ist
 * hell (helle Systemelemente, dunkle Schrift).
 */
export function isDarkScheme(scheme: ColorScheme): boolean {
  return scheme === 'dark' || scheme === 'black';
}

export interface ThemeColors {
  /** Lesegrund aller Inhaltsbildschirme; Kopf- und Reiterleiste liegen darauf (Papierweiß). */
  background: string;
  /** Grund gruppierter Listen: Einstellungen, Werkliste (Kühlgrau). */
  groupedBackground: string;
  /** Eingabe- und Schalterflächen: Suchfeld, Chips, Rasterfelder, gedrückte Zeile (Feldgrau). */
  surface: string;
  /** Erhöhte Flächen: Panel, Karten auf `groupedBackground`, Schieberegler-Knopf (Bogenweiß). */
  sheet: string;
  /** Lesetext und Haupttext der Bedienung (Eisengall). */
  text: string;
  /** Zweittext, Legenden, inaktive Reiter (Graphit). */
  textSecondary: string;
  /** Haarlinien: Leisten, Listen, Karten (dekorativ, ohne Kontrastpflicht). */
  separator: string;
  /** Bedienelemente: Links, aktive Reiter, Schalter, Schieberegler, Fokusring (Ultramarin). */
  accent: string;
  /**
   * Knopf der Schalter (`ThemedSwitch`, src/ui/ThemedSwitch.tsx), in allen Paletten Weiß wie der
   * Knopf, den iOS selbst zeichnet. Gesetzt wird er nur auf Android: Ohne eigene Farbe nimmt der
   * Knopf dort den Akzent des nativen Themas (AppCompat, ein Grünblau) und steht grün auf der
   * ultramarinen Spur.
   */
  switchThumb: string;
  /** Schrift und Zeichen auf einer Fläche in `accent`. */
  onAccent: string;
  /** Fläche von Knöpfen mit Akzentschrift (Ultramarinlasur); `accent` darauf mindestens 4,5:1. */
  accentSurface: string;
  /** Gewählter Abschnitt eines Segmentschalters, gewähltes Rasterfeld, Rückmeldung (Tintenfläche). */
  selection: string;
  /** Schrift auf `selection`. */
  onSelection: string;
  /** Strong-Nummern im Bibeltext und Grammatikcodes im Panel (Schiefertinte). */
  strong: string;
  /**
   * Strong-Nummern der mechanischen Zuordnung im Lesetext von Luther 1912 und Rakower NT und ihre
   * Kennzeichnung im Panel (Grünspantinte; ADR 0022 Nr. 2, Paket P5c): eigener Ton neben
   * Schiefertinte, damit sich zugeordnete von getaggten Nummern unterscheiden. Mindestens 7 : 1
   * auf Lese- und Panelgrund wie `strong`.
   */
  strongMechanical: string;
  /** Stellenangaben: Rubrik der Trefferliste, Verweise im Lexikon und in Anmerkungen (Karmin). */
  reference: string;
  /** Anmerkungszeichen a, b, c des Rakower NT, im Text und in der Randspalte (Karmin). */
  noteMark: string;
  /** Versnummern vor dem Vers (Graphit). */
  verseNumber: string;
  /** Hinterlegung von Suchtreffern und des angetippten Wortes (Karminlasur). */
  highlight: string;
  /** Schrift auf `highlight`; auch Strong-Nummern und Anmerkungszeichen wechseln darauf hierhin. */
  onHighlight: string;
  /** Linie vor der Randspalte (Randkarmin, dekorativ). */
  marginRule: string;
  /** Griff des Panels; als Bedienmarke mindestens 3:1 zu `sheet`. */
  grabber: string;
  /** Schattenfarbe für Panel und schwebende Elemente (`shadows`). */
  shadow: string;
  /** Destruktive Aktionen und Fehlermeldungen, immer mit Text beschriftet. */
  danger: string;
  /** Bestätigungen. */
  success: string;
  /**
   * Markierfarben des Nutzers (Plan §3.4 Nr. 6, docs/DESIGN.md §3 „Markierfarben"): Flächen hinter
   * Lesetext, darauf `text` mindestens 7:1. Paarweise und zu `highlight` (Suchtreffer) mindestens
   * CIEDE2000 15 auseinander, damit eine Markierung nie wie ein Treffer oder eine andere Farbe aussieht.
   */
  markYellow: string;
  markGreen: string;
  markTeal: string;
  markBlue: string;
  markViolet: string;
  /**
   * Linien der Unterstreichungen (W20, ADR 0077): dieselben fünf Farben als Linie unter dem Lesetext. Als
   * Bedienmarke ohne Text auf Lese- und Panelgrund und auf jeder Markierfläche mindestens 3:1, paarweise
   * mindestens CIEDE2000 15 auseinander. Hell sind es tiefe Töne der Farben, dunkel und schwarz die
   * Flächentöne der hellen Palette.
   */
  markLineYellow: string;
  markLineGreen: string;
  markLineTeal: string;
  markLineBlue: string;
  markLineViolet: string;
  /**
   * Worte Jesu in der KJV (ADR 0017, Paket B2; Zinnober): Lesetext in Rot, eigener Ton neben Karmin,
   * der dem Apparat gehört. Auf dem Lesegrund mindestens 7:1, auf Hinterlegungen (Treffer,
   * Vorlesefläche) mindestens 4,5:1; CIEDE2000 zu Karmin mindestens 10.
   */
  redLetter: string;
  /**
   * Wortgenaue Unterschiede Rakower NT ↔ Luther 1912 (Plan §14.3 D3; Purpur): Schrift und
   * Unterstrich abweichender Wörter im Vergleich und in der Parallelansicht, Balken der Liste je
   * Kapitel. Eigener Ton neben Karmin, das dem Apparat gehört; Lesetext, also auf Lese- und
   * Panelgrund mindestens 7:1, auf Feldern und Hinterlegungen 4,5:1; CIEDE2000 zu Lesetext,
   * Bedienung, Karmin, Zinnober und beiden Nummerntönen mindestens 15.
   */
  difference: string;
  /**
   * Eckige Klammern der Vorlage in der Elberfelder 1905 (Plan §16.7 G10, Paket L20; Olivtinte): die
   * Klammern und der Text dazwischen, auch über Vers- und Kapitelgrenzen im Buch. Eigener Ton neben
   * Karmin, Zinnober, Purpur und den Nummerntönen; Lesetext, also auf Lese- und Panelgrund mindestens
   * 7:1, auf Feldern und Hinterlegungen 4,5:1; CIEDE2000 zu Lesetext, Bedienung, Karmin, Zinnober,
   * Purpur und beiden Nummerntönen mindestens 15 (`reader/__tests__/elbBrackets.test.ts`).
   */
  sourceBracket: string;
}

export const palettes: Readonly<Record<ColorScheme, ThemeColors>> = {
  light: {
    background: '#FFFFFF',
    groupedBackground: '#F2F3F7',
    surface: '#EFF1F5',
    sheet: '#FFFFFF',
    text: '#161B28',
    textSecondary: '#586173',
    separator: '#E3E6EC',
    accent: '#2A46C0',
    switchThumb: '#FFFFFF',
    onAccent: '#FFFFFF',
    accentSurface: '#EBEEFB',
    selection: '#161B28',
    onSelection: '#FFFFFF',
    strong: '#3E4A63',
    strongMechanical: '#18514D',
    reference: '#A3153B',
    noteMark: '#A3153B',
    verseNumber: '#586173',
    highlight: '#FCE4EB',
    onHighlight: '#161B28',
    marginRule: '#E6AFBE',
    grabber: '#8C94A3',
    shadow: '#0E1220',
    danger: '#A3153B',
    success: '#1E7350',
    markYellow: '#F3D862',
    markGreen: '#A8D49F',
    markTeal: '#A6D8D6',
    markBlue: '#9DBDE2',
    markViolet: '#C8B3E3',
    markLineYellow: '#735A00',
    markLineGreen: '#24661D',
    markLineTeal: '#0F6E6A',
    markLineBlue: '#2C5FA8',
    markLineViolet: '#7146A8',
    redLetter: '#A8120F',
    difference: '#732E8C',
    sourceBracket: '#4A5713',
  },
  // Creme (Abend; Marcin 2026-12-07): heller, warmer Grund, etwas dunkler als Weiß und mit weniger
  // Blauanteil (L* 93, b* +10), Karten und Panel eine Spur heller, Felder und gruppierter Grund eine
  // Spur dunkler; Lesetext warmes Braunschwarz statt Eisengall (13,4 : 1 statt 17 : 1, weniger hart).
  // Ultramarin, Karmin, Zinnober, Purpur, Olive und Grünspan je eine Stufe tiefer, damit sie auf dem
  // dunkleren Grund dieselben Kontrastklassen halten; Markierfarben wie Hell, etwas satter, damit sie
  // sich vom warmen Grund abheben (paarweise und zum Grund mindestens ΔE00 15).
  cream: {
    background: '#F4EAD7',
    groupedBackground: '#E8E0CD',
    surface: '#E7DECB',
    sheet: '#F9F2E4',
    text: '#2A2016',
    textSecondary: '#66594A',
    separator: '#DED1B9',
    accent: '#2440B0',
    switchThumb: '#FFFFFF',
    onAccent: '#FBF7EE',
    accentSurface: '#E3E0EA',
    selection: '#2A2016',
    onSelection: '#F9F2E4',
    strong: '#364259',
    strongMechanical: '#164B47',
    reference: '#96143A',
    noteMark: '#96143A',
    verseNumber: '#66594A',
    highlight: '#F3D3DB',
    onHighlight: '#2A2016',
    marginRule: '#DCA8B0',
    grabber: '#8C806E',
    shadow: '#2A1C0C',
    danger: '#96143A',
    success: '#1B6646',
    markYellow: '#EFCF55',
    markGreen: '#A5CE95',
    markTeal: '#9FD0C8',
    markBlue: '#9AB6D8',
    markViolet: '#C2ABD9',
    markLineYellow: '#735A00',
    markLineGreen: '#24661D',
    markLineTeal: '#0C6662',
    markLineBlue: '#2C5FA8',
    markLineViolet: '#7146A8',
    redLetter: '#9C100D',
    difference: '#6B2984',
    sourceBracket: '#445010',
  },
  dark: {
    background: '#0E1016',
    groupedBackground: '#08090D',
    surface: '#1C2029',
    sheet: '#181B23',
    text: '#E9EBF0',
    textSecondary: '#9DA5B4',
    separator: '#262A35',
    accent: '#A6B5FF',
    switchThumb: '#FFFFFF',
    onAccent: '#0E1016',
    accentSurface: '#1E2544',
    selection: '#E9EBF0',
    onSelection: '#0E1016',
    strong: '#B6C0D3',
    strongMechanical: '#8CCFC6',
    reference: '#F49AB2',
    noteMark: '#F49AB2',
    verseNumber: '#9DA5B4',
    highlight: '#3E2232',
    onHighlight: '#E9EBF0',
    marginRule: '#6B3345',
    grabber: '#6E7687',
    shadow: '#000000',
    danger: '#F49AB2',
    success: '#85D2AC',
    markYellow: '#443C14',
    markGreen: '#2B5028',
    markTeal: '#193937',
    markBlue: '#234A70',
    markViolet: '#452A70',
    markLineYellow: '#F3D862',
    markLineGreen: '#A8D49F',
    markLineTeal: '#A6D8D6',
    markLineBlue: '#9DBDE2',
    markLineViolet: '#C8B3E3',
    redLetter: '#FF8A84',
    difference: '#DDB0F0',
    sourceBracket: '#C2CC7C',
  },
  // Schwarz (ADR 0020): Grund und gruppierter Grund reines Schwarz, Karten und Panel knapp darüber,
  // Felder eine Stufe heller; Lesetext Kalklicht, leicht gedämpft; Akzent, Karminrosa und Grünspan
  // wie in Dunkel, die Lasuren tiefer.
  black: {
    background: '#000000',
    groupedBackground: '#000000',
    surface: '#16181F',
    sheet: '#0F1116',
    text: '#DDE0E7',
    textSecondary: '#959DAC',
    separator: '#20232B',
    accent: '#A6B5FF',
    switchThumb: '#FFFFFF',
    onAccent: '#000000',
    accentSurface: '#161C36',
    selection: '#DDE0E7',
    onSelection: '#000000',
    strong: '#AFB9CC',
    strongMechanical: '#86C7BE',
    reference: '#F49AB2',
    noteMark: '#F49AB2',
    verseNumber: '#959DAC',
    highlight: '#381B2C',
    onHighlight: '#DDE0E7',
    marginRule: '#5C2B3B',
    grabber: '#676E7D',
    shadow: '#000000',
    danger: '#F49AB2',
    success: '#85D2AC',
    // Markierfarben wie in Dunkel; Grün und Blau eine Spur tiefer, damit der gedämpfte Lesetext
    // darauf 7 : 1 hält (7,2 : 1). Paarweise mindestens ΔE00 15,7, zum Suchtreffer 17,3.
    markYellow: '#443C14',
    markGreen: '#2A4E27',
    markTeal: '#193937',
    markBlue: '#22486D',
    markViolet: '#452A70',
    markLineYellow: '#F3D862',
    markLineGreen: '#A8D49F',
    markLineTeal: '#A6D8D6',
    markLineBlue: '#9DBDE2',
    markLineViolet: '#C8B3E3',
    redLetter: '#FF8A84',
    difference: '#DDB0F0',
    sourceBracket: '#BEC77A',
  },
};

/**
 * Unsichtbare Schrift: Text, der Platz und Zeilenumbruch bestimmt, selbst aber nicht zu sehen ist
 * (die Unterstrich-Ebene der Trefferliste, `Excerpt` in src/search/ui/ResultList.tsx). Weiß mit
 * Deckkraft 0, unabhängig von der Palette.
 *
 * Nicht `transparent`: React Native 0.86 (Fabric) hält Farben auf Android als ARGB-Ganzzahl und
 * liest 0 als „keine Farbe" (`HostPlatformColor::UndefinedColor = 0` in
 * ReactCommon/react/renderer/graphics/platform/android/react/renderer/graphics/HostPlatformColor.h).
 * `transparent` und `rgba(0, 0, 0, 0)` ergeben genau 0; der Text bekommt dann keine Schriftfarbe
 * und erscheint in der Standardfarbe. Weiß mit Deckkraft 0 ist 0x00FFFFFF, eine gesetzte Farbe, die
 * auf beiden Plattformen nichts zeichnet. Für Flächen und Rahmen von Ansichten bleibt `transparent`
 * richtig; die Lücke betrifft nur die Schriftfarbe von Text.
 */
export const invisibleInk = 'rgba(255, 255, 255, 0)';
