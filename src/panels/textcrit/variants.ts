/**
 * Christologically relevant places of the NT text (FEATURES N11): curated readings and a short,
 * descriptive note in DE/EN/PL. Notes state the readings and who has them, not a verdict.
 * `dossier` is the hook for the dispute dossiers (D6), filled once they ship in a pack.
 */
import type { UiLang } from '../../app/i18n';

type L = Record<UiLang, string>;

export interface CuratedVariant {
  id: string;
  /** Canon ID range (inclusive). */
  from: number;
  to: number;
  /** Reading of the critical text (NA) and of the Textus Receptus. */
  na: string;
  tr: string;
  note: L;
  /** Kind of question: a different wording or only punctuation. */
  kind: 'wording' | 'punctuation';
  /** Dispute dossier id (later). */
  dossier?: string;
}

export const CURATED_VARIANTS: readonly CuratedVariant[] = [
  {
    id: '1tim3-16',
    from: 54003016,
    to: 54003016,
    na: 'ὃς ἐφανερώθη ἐν σαρκί',
    tr: 'θεὸς ἐφανερώθη ἐν σαρκί',
    kind: 'wording',
    note: {
      en: 'NA reads ὅς (“who was manifested in the flesh”), the TR θεός (“God was manifested in the flesh”). The oldest Greek manuscripts and the early translations have ὅς or ὅ (“which”); θεός is the reading of most later manuscripts. In uncial script ΟΣ and the abbreviation ΘΣ (θεός) differ by two strokes. Isaac Newton discussed this verse together with 1 John 5:7 in his “Two Notable Corruptions of Scripture” (1690).',
      de: 'NA liest ὅς („der offenbart ist im Fleisch“), der TR θεός („Gott ist offenbart im Fleisch“). Die ältesten griechischen Handschriften und die frühen Übersetzungen haben ὅς oder ὅ („das“); θεός ist die Lesart der meisten späteren Handschriften. In Majuskelschrift unterscheiden sich ΟΣ und die Abkürzung ΘΣ (θεός) durch zwei Striche. Isaac Newton behandelte die Stelle zusammen mit 1 Joh 5,7 in „Two Notable Corruptions of Scripture“ (1690).',
      pl: 'NA ma ὅς („który objawił się w ciele”), TR – θεός („Bóg objawił się w ciele”). Najstarsze rękopisy greckie i wczesne przekłady mają ὅς albo ὅ („które”); θεός to lekcja większości późniejszych rękopisów. W piśmie majuskułowym ΟΣ i skrót ΘΣ (θεός) różnią się dwiema kreskami. Isaac Newton omówił ten werset razem z 1 J 5,7 w „Two Notable Corruptions of Scripture” (1690).',
    },
  },
  {
    id: 'acts20-28',
    from: 44020028,
    to: 44020028,
    na: 'τὴν ἐκκλησίαν τοῦ θεοῦ … διὰ τοῦ αἵματος τοῦ ἰδίου',
    tr: 'τὴν ἐκκλησίαν τοῦ θεοῦ … διὰ τοῦ ἰδίου αἵματος',
    kind: 'wording',
    note: {
      en: 'NA and TR both read “the church of God” (τοῦ θεοῦ); other old manuscripts read “of the Lord” (τοῦ κυρίου), most later ones “of the Lord and God”. NA has διὰ τοῦ αἵματος τοῦ ἰδίου, which can be translated “with the blood of his own (Son)”; the TR has διὰ τοῦ ἰδίου αἵματος, “with his own blood”.',
      de: 'NA und TR lesen beide „die Gemeinde Gottes“ (τοῦ θεοῦ); andere alte Handschriften lesen „des Herrn“ (τοῦ κυρίου), die meisten späteren „des Herrn und Gottes“. NA hat διὰ τοῦ αἵματος τοῦ ἰδίου, übersetzbar als „durch das Blut seines Eigenen (Sohnes)“; der TR hat διὰ τοῦ ἰδίου αἵματος, „durch sein eigenes Blut“.',
      pl: 'NA i TR mają „Kościół Boży” (τοῦ θεοῦ); inne stare rękopisy – „Pański” (τοῦ κυρίου), większość późniejszych – „Pana i Boga”. NA ma διὰ τοῦ αἵματος τοῦ ἰδίου, co można oddać „krwią swego własnego (Syna)”; TR ma διὰ τοῦ ἰδίου αἵματος, „własną krwią”.',
    },
  },
  {
    id: '1john5-7',
    from: 62005007,
    to: 62005008,
    na: 'ὅτι τρεῖς εἰσιν οἱ μαρτυροῦντες, τὸ πνεῦμα καὶ τὸ ὕδωρ καὶ τὸ αἷμα',
    tr: '… ἐν τῷ οὐρανῷ, ὁ πατήρ, ὁ λόγος καὶ τὸ ἅγιον πνεῦμα, καὶ οὗτοι οἱ τρεῖς ἕν εἰσιν. καὶ τρεῖς εἰσιν οἱ μαρτυροῦντες ἐν τῇ γῇ …',
    kind: 'wording',
    note: {
      en: 'The words “in heaven, the Father, the Word, and the Holy Ghost: and these three are one. And there are three that bear witness in earth” (Comma Johanneum) stand only in the TR. They appear in Latin sources from the late 4th century on, but in the text of only a few late Greek manuscripts. Erasmus left them out of his first two editions (1516, 1519) and added them in the third (1522).',
      de: 'Die Worte „im Himmel: der Vater, das Wort und der Heilige Geist, und diese drei sind eins. Und drei sind, die da zeugen auf Erden“ (Comma Johanneum) stehen nur im TR. Sie erscheinen in lateinischen Quellen ab dem späten 4. Jahrhundert, im Text aber nur weniger später griechischer Handschriften. Erasmus ließ sie in seinen ersten beiden Ausgaben (1516, 1519) weg und nahm sie in die dritte (1522) auf.',
      pl: 'Słowa „na niebie: Ojciec, Słowo i Duch Święty, a ci trzej jedno są. A trzej są, którzy świadczą na ziemi” (Comma Johanneum) są tylko w TR. Pojawiają się w źródłach łacińskich od końca IV wieku, w tekście zaś tylko nielicznych późnych rękopisów greckich. Erazm pominął je w dwóch pierwszych wydaniach (1516, 1519) i dodał w trzecim (1522).',
    },
  },
  {
    id: 'john1-18',
    from: 43001018,
    to: 43001018,
    na: 'μονογενὴς θεὸς ὁ ὢν εἰς τὸν κόλπον τοῦ πατρός',
    tr: 'ὁ μονογενὴς υἱὸς ὁ ὢν εἰς τὸν κόλπον τοῦ πατρός',
    kind: 'wording',
    note: {
      en: 'NA reads μονογενὴς θεός (“the only-begotten God” or “God the only Son”), the TR ὁ μονογενὴς υἱός (“the only begotten Son”). The early papyri P66 and P75 and the codices Sinaiticus and Vaticanus have θεός; Alexandrinus and most later manuscripts have υἱός.',
      de: 'NA liest μονογενὴς θεός („der eingeborene Gott“ oder „Gott, der einzige Sohn“), der TR ὁ μονογενὴς υἱός („der eingeborene Sohn“). Die frühen Papyri P66 und P75 sowie die Codices Sinaiticus und Vaticanus haben θεός; Alexandrinus und die meisten späteren Handschriften haben υἱός.',
      pl: 'NA ma μονογενὴς θεός („jednorodzony Bóg” albo „Bóg, jedyny Syn”), TR – ὁ μονογενὴς υἱός („jednorodzony Syn”). Wczesne papirusy P66 i P75 oraz kodeksy Synajski i Watykański mają θεός; Aleksandryjski i większość późniejszych rękopisów – υἱός.',
    },
  },
  {
    id: 'rom9-5',
    from: 45009005,
    to: 45009005,
    na: 'ὁ Χριστὸς τὸ κατὰ σάρκα, ὁ ὢν ἐπὶ πάντων θεὸς εὐλογητὸς εἰς τοὺς αἰῶνας',
    tr: 'ὁ Χριστὸς τὸ κατὰ σάρκα, ὁ ὢν ἐπὶ πάντων θεὸς εὐλογητὸς εἰς τοὺς αἰῶνας',
    kind: 'punctuation',
    note: {
      en: 'No difference in wording: the question is punctuation, which the oldest manuscripts do not have. With a comma after σάρκα the words “who is over all, God blessed for ever” refer to Christ (KJV, NA text); with a full stop they are a separate doxology to God (“God who is over all be blessed for ever”, e.g. RSV). Both punctuations have scholarly defenders.',
      de: 'Kein Unterschied im Wortlaut: Die Frage ist die Zeichensetzung, die die ältesten Handschriften nicht haben. Mit Komma nach σάρκα beziehen sich die Worte „der da ist Gott über alles, gelobt in Ewigkeit“ auf Christus (Luther, KJV, NA-Text); mit Punkt sind sie ein eigener Lobpreis Gottes („Gott, der über allem ist, sei gelobt in Ewigkeit“, z. B. RSV). Beide Zeichensetzungen haben wissenschaftliche Fürsprecher.',
      pl: 'Brak różnicy w brzmieniu: chodzi o interpunkcję, której najstarsze rękopisy nie mają. Z przecinkiem po σάρκα słowa „który jest nad wszystkim, Bóg błogosławiony na wieki” odnoszą się do Chrystusa (KJV, tekst NA); z kropką są osobną doksologią do Boga („Bóg, który jest nad wszystkim, niech będzie błogosławiony na wieki”, np. RSV). Obie interpunkcje mają naukowych obrońców.',
    },
  },
  {
    id: 'jude5',
    from: 65001005,
    to: 65001005,
    na: 'ὅτι [ὁ] Ἰησοῦς ἅπαξ λαὸν ἐκ γῆς Αἰγύπτου σώσας (NA28; NA27: κύριος)',
    tr: 'ὅτι ὁ κύριος λαὸν ἐκ γῆς Αἰγύπτου σώσας',
    kind: 'wording',
    note: {
      en: 'NA28 (2012) reads Ἰησοῦς (“Jesus, who saved a people out of the land of Egypt”); NA27 and the TR read (ὁ) κύριος (“the Lord”); other manuscripts have ὁ θεός. The TAGNT data follows NA27 here, so κύριος appears as a word of both texts. Ἰησοῦς can also be read as Joshua (as in Heb 4:8).',
      de: 'NA28 (2012) liest Ἰησοῦς („Jesus, der das Volk aus Ägypten rettete“); NA27 und der TR lesen (ὁ) κύριος („der Herr“); andere Handschriften haben ὁ θεός. Die TAGNT-Daten folgen hier NA27, daher erscheint κύριος als Wort beider Texte. Ἰησοῦς kann auch als Josua gelesen werden (wie in Hebr 4,8).',
      pl: 'NA28 (2012) ma Ἰησοῦς („Jezus, który wybawił lud z ziemi egipskiej”); NA27 i TR – (ὁ) κύριος („Pan”); inne rękopisy – ὁ θεός. Dane TAGNT idą tu za NA27, dlatego κύριος występuje jako słowo obu tekstów. Ἰησοῦς można też czytać jako Jozue (jak w Hbr 4,8).',
    },
  },
];

/** The curated variant covering a verse, if any. */
export function variantFor(canonId: number): CuratedVariant | undefined {
  return CURATED_VARIANTS.find((v) => canonId >= v.from && canonId <= v.to);
}

/** Curated variants within a chapter. */
export function variantsInChapter(book: number, chapter: number): CuratedVariant[] {
  const base = book * 1_000_000 + chapter * 1000;
  return CURATED_VARIANTS.filter((v) => v.to >= base && v.from <= base + 999);
}
