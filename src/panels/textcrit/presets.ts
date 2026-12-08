/**
 * The construction finder presets (FEATURES N03): title, rule in plain language and caveats with
 * the scholarly counter-positions, stated neutrally. The rules mirror
 * `src-tauri/src/commands/textcrit/constructions.rs`; change both together.
 */
import type { UiLang } from '../../app/i18n';
import type { ConstructionPreset } from '../../ipc/textcrit';

type L = Record<UiLang, string>;

export interface PresetInfo {
  id: ConstructionPreset;
  title: L;
  rule: L;
  caveats: L;
  /** Verses the preset is known to find (shown as examples). */
  examples: [number, number][];
  /** Has the strict/broad switch (Granville Sharp). */
  broadOption?: boolean;
}

export const PRESETS: readonly PresetInfo[] = [
  {
    id: 'sharp',
    title: { en: 'Granville Sharp: article – noun – καί – noun', de: 'Granville Sharp: Artikel – Nomen – καί – Nomen', pl: 'Granville Sharp: rodzajnik – rzeczownik – καί – rzeczownik' },
    rule: {
      en: 'An article, a noun, καί and a second noun without its own article. Both nouns are singular, in the same case and not proper names. Strict: both are personal nouns – titles marked in the data (θεός, κύριος, Χριστός …) or a fixed list of person nouns (σωτήρ, πατήρ, ἀπόστολος …). Adjectives after the article and a pronoun such as ἡμῶν may stand in between.',
      de: 'Ein Artikel, ein Nomen, καί und ein zweites Nomen ohne eigenen Artikel. Beide Nomen stehen im Singular, im selben Kasus und sind keine Eigennamen. Streng: beide sind Personennomen – in den Daten als Titel markiert (θεός, κύριος, Χριστός …) oder aus einer festen Liste (σωτήρ, πατήρ, ἀπόστολος …). Adjektive nach dem Artikel und ein Pronomen wie ἡμῶν dürfen dazwischen stehen.',
      pl: 'Rodzajnik, rzeczownik, καί i drugi rzeczownik bez własnego rodzajnika. Oba rzeczowniki są w liczbie pojedynczej, w tym samym przypadku i nie są imionami własnymi. Tryb ścisły: oba oznaczają osoby – tytuły oznaczone w danych (θεός, κύριος, Χριστός …) albo stała lista (σωτήρ, πατήρ, ἀπόστολος …). Przymiotniki po rodzajniku i zaimek typu ἡμῶν mogą stać pomiędzy.',
    },
    caveats: {
      en: 'Granville Sharp (1798) held that such nouns refer to one person and applied this to Tit 2:13 and 2 Pet 1:1. Critics from Calvin Winstanley (1805) on replied that θεός and κύριος behave like proper names, to which the rule does not apply, and that the same letter distinguishes God and Jesus (2 Pet 1:2). Defenders (e.g. D. B. Wallace) limit the rule to personal, singular, non-proper nouns and count θεός among them. Socinian and Unitarian authors read Tit 2:13 as “the great God and our Saviour Jesus Christ”, two persons. The finder matches the form, not the meaning: check each hit and exclude false ones.',
      de: 'Granville Sharp (1798) hielt solche Nomen für Bezeichnungen derselben Person und wandte das auf Tit 2,13 und 2 Petr 1,1 an. Kritiker seit Calvin Winstanley (1805) entgegneten, θεός und κύριος verhielten sich wie Eigennamen, für die die Regel nicht gilt, und derselbe Brief unterscheide Gott und Jesus (2 Petr 1,2). Verteidiger (z. B. D. B. Wallace) beschränken die Regel auf persönliche Nomen im Singular, die keine Eigennamen sind, und zählen θεός dazu. Sozinianische und unitarische Autoren lesen Tit 2,13 als „der große Gott und unser Heiland Jesus Christus“, zwei Personen. Die Suche prüft die Form, nicht die Bedeutung: jeden Treffer prüfen und falsche ausschließen.',
      pl: 'Granville Sharp (1798) uważał, że takie rzeczowniki oznaczają jedną osobę, i odniósł to do Tt 2,13 i 2 P 1,1. Krytycy od Calvina Winstanleya (1805) odpowiadali, że θεός i κύριος zachowują się jak imiona własne, do których reguła się nie stosuje, a ten sam list odróżnia Boga i Jezusa (2 P 1,2). Obrońcy (np. D. B. Wallace) ograniczają regułę do osobowych rzeczowników w liczbie pojedynczej, niebędących imionami własnymi, i zaliczają do nich θεός. Autorzy socyniańscy i unitariańscy czytają Tt 2,13 jako „wielki Bóg i nasz Zbawiciel Jezus Chrystus” – dwie osoby. Wyszukiwarka sprawdza formę, nie znaczenie: sprawdź każde trafienie i wyklucz błędne.',
    },
    examples: [
      [56002013, 56002013],
      [61001001, 61001001],
      [49005005, 49005005],
    ],
    broadOption: true,
  },
  {
    id: 'colwell',
    title: { en: 'Colwell: anarthrous predicate before the verb', de: 'Colwell: artikelloses Prädikatsnomen vor dem Verb', pl: 'Colwell: orzecznik bez rodzajnika przed czasownikiem' },
    rule: {
      en: 'A noun in the nominative without an article directly before a form of εἰμί or γίνομαι (“to be”, “to become”; δέ, γάρ or οὖν may stand between), with an explicit subject in the same clause: an article with a nominative word, or a nominative pronoun. Clauses end at . · ;, and a comma ends the search for the subject.',
      de: 'Ein Nomen im Nominativ ohne Artikel direkt vor einer Form von εἰμί oder γίνομαι („sein“, „werden“; δέ, γάρ oder οὖν dürfen dazwischen stehen), mit einem ausdrücklichen Subjekt im selben Satzteil: ein Artikel mit einem Wort im Nominativ oder ein Pronomen im Nominativ. Satzteile enden an . · ;, ein Komma beendet die Suche nach dem Subjekt.',
      pl: 'Rzeczownik w mianowniku bez rodzajnika tuż przed formą εἰμί lub γίνομαι („być”, „stać się”; pomiędzy mogą stać δέ, γάρ lub οὖν), z wyraźnym podmiotem w tym samym członie zdania: rodzajnik ze słowem w mianowniku albo zaimek w mianowniku. Człony kończą się na . · ;, a przecinek kończy szukanie podmiotu.',
    },
    caveats: {
      en: 'E. C. Colwell (1933) observed that definite predicate nouns before the verb usually lack the article; the rule does not say that such a noun is definite. P. B. Harner (1973) argued that θεός in John 1:1c describes nature (“what God was, the Word was”); others read it as definite (“God”) or indefinite (“a god”). Socinian authors kept “God” in John 1:1 but read it as a title given to Christ, not as identity with the one God. Many hits are ordinary predicates (“I am a man”).',
      de: 'E. C. Colwell (1933) beobachtete, dass bestimmte Prädikatsnomen vor dem Verb meist ohne Artikel stehen; die Regel sagt nicht, dass ein solches Nomen bestimmt ist. P. B. Harner (1973) deutete θεός in Joh 1,1c als Wesensaussage („was Gott war, war das Wort“); andere lesen es bestimmt („Gott“) oder unbestimmt („ein Gott“). Sozinianische Autoren behielten „Gott“ in Joh 1,1, verstanden es aber als Titel, der Christus gegeben ist, nicht als Gleichheit mit dem einen Gott. Viele Treffer sind gewöhnliche Prädikate („ich bin ein Mensch“).',
      pl: 'E. C. Colwell (1933) zauważył, że określone orzeczniki przed czasownikiem zwykle nie mają rodzajnika; reguła nie mówi, że taki rzeczownik jest określony. P. B. Harner (1973) uznał θεός w J 1,1c za orzeczenie o naturze („czym był Bóg, tym było Słowo”); inni czytają go jako określony („Bóg”) albo nieokreślony („bóg”). Autorzy socyniańscy zachowali „Bóg” w J 1,1, ale rozumieli to jako tytuł dany Chrystusowi, nie jako tożsamość z jedynym Bogiem. Wiele trafień to zwykłe orzeczniki („jestem człowiekiem”).',
    },
    examples: [
      [43001001, 43001001],
      [43001049, 43001049],
    ],
  },
  {
    id: 'theos',
    title: { en: 'θεός with and without the article', de: 'θεός mit und ohne Artikel', pl: 'θεός z rodzajnikiem i bez' },
    rule: {
      en: 'Every θεός. “With article” when an article of the same case, number and gender stands directly before it, or with only adjectives or a particle (δέ, γάρ, οὖν …) between. Referent: “gods” for the plural; “the Father” when πατήρ follows within three words in the same case; “applied to Christ in some readings” and “another being” come from a short curated list; all others are not tagged.',
      de: 'Jedes θεός. „Mit Artikel“, wenn ein Artikel in Kasus, Numerus und Genus direkt davor steht oder nur Adjektive oder eine Partikel (δέ, γάρ, οὖν …) dazwischen. Bezug: „Götter“ beim Plural; „der Vater“, wenn πατήρ innerhalb von drei Wörtern im selben Kasus folgt; „in manchen Lesarten auf Christus bezogen“ und „ein anderes Wesen“ stammen aus einer kurzen kuratierten Liste; alle übrigen sind nicht markiert.',
      pl: 'Każde θεός. „Z rodzajnikiem”, gdy rodzajnik w tym samym przypadku, liczbie i rodzaju stoi tuż przed nim albo dzielą je tylko przymiotniki lub partykuła (δέ, γάρ, οὖν …). Odniesienie: „bogowie” dla liczby mnogiej; „Ojciec”, gdy w ciągu trzech słów następuje πατήρ w tym samym przypadku; „w niektórych odczytaniach o Chrystusie” i „inna istota” pochodzą z krótkiej listy; pozostałe nie są oznaczone.',
    },
    caveats: {
      en: 'The data has no referent tagging; “not tagged” does not mean the referent is unclear. Origen distinguished ὁ θεός (the God) from θεός without article, and Socinian and Unitarian authors used the distinction; others see the article as a matter of style and syntax (after prepositions, in genitive phrases, as predicate). Counts depend on the text basis.',
      de: 'Die Daten markieren keinen Bezug; „nicht markiert“ heißt nicht, dass der Bezug unklar ist. Origenes unterschied ὁ θεός (der Gott) von θεός ohne Artikel, sozinianische und unitarische Autoren griffen das auf; andere sehen im Artikel eine Frage von Stil und Syntax (nach Präpositionen, in Genitivverbindungen, als Prädikat). Die Zahlen hängen von der Textgrundlage ab.',
      pl: 'Dane nie oznaczają odniesienia; „nieoznaczone” nie znaczy, że odniesienie jest niejasne. Orygenes odróżniał ὁ θεός (ten Bóg) od θεός bez rodzajnika, a autorzy socyniańscy i unitariańscy podjęli to rozróżnienie; inni widzą w rodzajniku kwestię stylu i składni (po przyimkach, w połączeniach z dopełniaczem, jako orzecznik). Liczby zależą od podstawy tekstu.',
    },
    examples: [
      [43001001, 43001001],
      [43001018, 43001018],
    ],
  },
  {
    id: 'ho-on',
    title: { en: 'ὁ ὤν – “the one who is”', de: 'ὁ ὤν – „der da ist“', pl: 'ὁ ὤν – „Ten, który jest”' },
    rule: {
      en: 'An article followed by a participle of εἰμί that agrees with it (ὁ ὤν, τοῦ ὄντος, τοῖς οὖσιν …); “ὁ ὤν” groups the masculine singular nominative or vocative. Also ὁ ἦν (“who was”, Rev 1:4, 1:8, 4:8), a finite verb with the article.',
      de: 'Ein Artikel mit einem übereinstimmenden Partizip von εἰμί (ὁ ὤν, τοῦ ὄντος, τοῖς οὖσιν …); „ὁ ὤν“ fasst den Nominativ oder Vokativ maskulin Singular zusammen. Dazu ὁ ἦν („der da war“, Offb 1,4; 1,8; 4,8), ein finites Verb mit Artikel.',
      pl: 'Rodzajnik z zgodnym imiesłowem εἰμί (ὁ ὤν, τοῦ ὄντος, τοῖς οὖσιν …); „ὁ ὤν” obejmuje mianownik lub wołacz rodzaju męskiego liczby pojedynczej. Także ὁ ἦν („który był”, Ap 1,4; 1,8; 4,8) – forma osobowa z rodzajnikiem.',
    },
    caveats: {
      en: 'ὁ ὤν is the Septuagint wording of Ex 3:14 (ἐγώ εἰμι ὁ ὤν). Whether John 1:18, Rom 9:5 or Revelation allude to it is debated; most hits are ordinary participles (“those who are in Rome”). The Septuagint itself is not searched here.',
      de: 'ὁ ὤν ist der Wortlaut der Septuaginta in Ex 3,14 (ἐγώ εἰμι ὁ ὤν). Ob Joh 1,18, Röm 9,5 oder die Offenbarung darauf anspielen, ist umstritten; die meisten Treffer sind gewöhnliche Partizipien („die in Rom sind“). Die Septuaginta selbst wird hier nicht durchsucht.',
      pl: 'ὁ ὤν to brzmienie Septuaginty w Wj 3,14 (ἐγώ εἰμι ὁ ὤν). Czy J 1,18, Rz 9,5 lub Apokalipsa do tego nawiązują, jest sporne; większość trafień to zwykłe imiesłowy („którzy są w Rzymie”). Sama Septuaginta nie jest tu przeszukiwana.',
    },
    examples: [
      [66001004, 66001004],
      [43001018, 43001018],
    ],
  },
  {
    id: 'ego-eimi',
    title: { en: 'ἐγώ εἰμι – “I am”', de: 'ἐγώ εἰμι – „ich bin“', pl: 'ἐγώ εἰμι – „Ja jestem”' },
    rule: {
      en: 'ἐγώ directly next to the first person singular of εἰμί, in either order. “Absolute” when the clause ends there or a comma follows; “with predicate” when a nominative follows (ἐγώ εἰμι ὁ ἄρτος); otherwise “with a phrase” (μετὰ σοῦ).',
      de: 'ἐγώ direkt neben der 1. Person Singular von εἰμί, in beliebiger Reihenfolge. „Absolut“, wenn der Satzteil dort endet oder ein Komma folgt; „mit Prädikat“, wenn ein Nominativ folgt (ἐγώ εἰμι ὁ ἄρτος); sonst „mit Wendung“ (μετὰ σοῦ).',
      pl: 'ἐγώ tuż obok 1. osoby liczby pojedynczej εἰμί, w dowolnej kolejności. „Absolutne”, gdy człon zdania tam się kończy lub następuje przecinek; „z orzecznikiem”, gdy następuje mianownik (ἐγώ εἰμι ὁ ἄρτος); w innym razie „z wyrażeniem” (μετὰ σοῦ).',
    },
    caveats: {
      en: 'Some read the absolute uses in John (8:24, 8:28, 8:58, 13:19) as echoing the divine “I am (he)” of Isaiah (LXX Isa 43:10) or Ex 3:14; others read them as “I am he” – the Messiah or the one being sought (compare John 9:9, where the healed man says ἐγώ εἰμι). Punctuation follows the edition and decides the “absolute” class.',
      de: 'Manche lesen die absoluten Stellen bei Johannes (8,24; 8,28; 8,58; 13,19) als Anklang an das göttliche „Ich bin (es)“ bei Jesaja (LXX Jes 43,10) oder Ex 3,14; andere als „Ich bin es“ – der Messias oder der Gesuchte (vgl. Joh 9,9, wo der Geheilte ἐγώ εἰμι sagt). Die Zeichensetzung folgt der Ausgabe und entscheidet über „absolut“.',
      pl: 'Niektórzy czytają absolutne użycia u Jana (8,24; 8,28; 8,58; 13,19) jako echo boskiego „Ja jestem” z Izajasza (LXX Iz 43,10) lub Wj 3,14; inni jako „to ja” – Mesjasz albo ten, kogo szukają (por. J 9,9, gdzie uzdrowiony mówi ἐγώ εἰμι). Interpunkcja idzie za wydaniem i decyduje o klasie „absolutne”.',
    },
    examples: [
      [43008058, 43008058],
      [43006035, 43006035],
    ],
  },
  {
    id: 'proskyneo',
    title: { en: 'προσκυνέω and its objects', de: 'προσκυνέω und seine Objekte', pl: 'προσκυνέω i jego dopełnienia' },
    rule: {
      en: 'Every form of προσκυνέω (“bow down, worship”) with its object: the first noun, pronoun, adjective or participle in the dative or accusative after the verb in the same clause (prepositional phrases are skipped, καί ends the search), else a dative up to three words before the verb, or ἐνώπιον with a genitive. “No object” when none is found.',
      de: 'Jede Form von προσκυνέω („sich niederwerfen, anbeten“) mit ihrem Objekt: das erste Nomen, Pronomen, Adjektiv oder Partizip im Dativ oder Akkusativ nach dem Verb im selben Satzteil (Präpositionalgruppen werden übersprungen, καί beendet die Suche), sonst ein Dativ bis zu drei Wörter vor dem Verb, oder ἐνώπιον mit Genitiv. „Ohne Objekt“, wenn keines gefunden wird.',
      pl: 'Każda forma προσκυνέω („pokłonić się, oddać cześć”) z dopełnieniem: pierwszy rzeczownik, zaimek, przymiotnik lub imiesłów w celowniku lub bierniku po czasowniku w tym samym członie (wyrażenia przyimkowe są pomijane, καί kończy szukanie), w przeciwnym razie celownik do trzech słów przed czasownikiem albo ἐνώπιον z dopełniaczem. „Bez dopełnienia”, gdy nic nie znaleziono.',
    },
    caveats: {
      en: 'προσκυνέω means bowing down before someone – before God, before Jesus, before people (Matt 18:26; Rev 3:9) and before idols; whether a passage means the worship due to God alone is decided by the context, not by the word. Some see a difference in meaning between the dative and the accusative, others only style. Pronoun objects (αὐτῷ) are not resolved: check the context.',
      de: 'προσκυνέω heißt, sich vor jemandem niederzuwerfen – vor Gott, vor Jesus, vor Menschen (Mt 18,26; Offb 3,9) und vor Götzen; ob eine Stelle die Anbetung meint, die Gott allein zukommt, entscheidet der Zusammenhang, nicht das Wort. Manche sehen zwischen Dativ und Akkusativ einen Bedeutungsunterschied, andere nur Stil. Pronomen als Objekt (αὐτῷ) werden nicht aufgelöst: Zusammenhang prüfen.',
      pl: 'προσκυνέω oznacza pokłon przed kimś – przed Bogiem, przed Jezusem, przed ludźmi (Mt 18,26; Ap 3,9) i przed bożkami; czy chodzi o cześć należną tylko Bogu, rozstrzyga kontekst, nie samo słowo. Niektórzy widzą różnicę znaczenia między celownikiem a biernikiem, inni tylko styl. Zaimki jako dopełnienie (αὐτῷ) nie są rozwiązywane: sprawdź kontekst.',
    },
    examples: [
      [40002011, 40002011],
      [66019010, 66019010],
    ],
  },
];

export function presetInfo(id: ConstructionPreset): PresetInfo {
  return PRESETS.find((p) => p.id === id) ?? PRESETS[0]!;
}
