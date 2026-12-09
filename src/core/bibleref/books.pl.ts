/**
 * Polish book names and abbreviations (books 1-66, index = book - 1), kept apart from `books.ts`
 * so that the shared book table and its Rust mirror stay unchanged.
 *
 * Abbreviations follow the common Polish convention (Biblia Tysiąclecia, Biblia Warszawska
 * indexes): "Rdz", "J", "1 Kor", "Hbr". Names are the usual short titles ("Księga Rodzaju",
 * "Ewangelia według św. Jana", "List do Hebrajczyków").
 */

export const ABBR_PL: readonly string[] = Object.freeze([
  'Rdz', 'Wj', 'Kpł', 'Lb', 'Pwt', 'Joz', 'Sdz', 'Rt', '1 Sm', '2 Sm', '1 Krl', '2 Krl', '1 Krn', '2 Krn',
  'Ezd', 'Ne', 'Est', 'Hi', 'Ps', 'Prz', 'Koh', 'PnP', 'Iz', 'Jr', 'Lm', 'Ez', 'Dn', 'Oz', 'Jl', 'Am', 'Ab',
  'Jon', 'Mi', 'Na', 'Ha', 'So', 'Ag', 'Za', 'Ml',
  'Mt', 'Mk', 'Łk', 'J', 'Dz', 'Rz', '1 Kor', '2 Kor', 'Ga', 'Ef', 'Flp', 'Kol', '1 Tes', '2 Tes', '1 Tm', '2 Tm',
  'Tt', 'Flm', 'Hbr', 'Jk', '1 P', '2 P', '1 J', '2 J', '3 J', 'Jud', 'Ap',
]);

export const NAME_PL: readonly string[] = Object.freeze([
  'Księga Rodzaju', 'Księga Wyjścia', 'Księga Kapłańska', 'Księga Liczb', 'Księga Powtórzonego Prawa',
  'Księga Jozuego', 'Księga Sędziów', 'Księga Rut', '1 Księga Samuela', '2 Księga Samuela',
  '1 Księga Królewska', '2 Księga Królewska', '1 Księga Kronik', '2 Księga Kronik', 'Księga Ezdrasza',
  'Księga Nehemiasza', 'Księga Estery', 'Księga Hioba', 'Księga Psalmów', 'Księga Przysłów',
  'Księga Koheleta', 'Pieśń nad Pieśniami', 'Księga Izajasza', 'Księga Jeremiasza', 'Lamentacje',
  'Księga Ezechiela', 'Księga Daniela', 'Księga Ozeasza', 'Księga Joela', 'Księga Amosa',
  'Księga Abdiasza', 'Księga Jonasza', 'Księga Micheasza', 'Księga Nahuma', 'Księga Habakuka',
  'Księga Sofoniasza', 'Księga Aggeusza', 'Księga Zachariasza', 'Księga Malachiasza',
  'Ewangelia według św. Mateusza', 'Ewangelia według św. Marka', 'Ewangelia według św. Łukasza',
  'Ewangelia według św. Jana', 'Dzieje Apostolskie', 'List do Rzymian', '1 List do Koryntian',
  '2 List do Koryntian', 'List do Galatów', 'List do Efezjan', 'List do Filipian', 'List do Kolosan',
  '1 List do Tesaloniczan', '2 List do Tesaloniczan', '1 List do Tymoteusza', '2 List do Tymoteusza',
  'List do Tytusa', 'List do Filemona', 'List do Hebrajczyków', 'List św. Jakuba', '1 List św. Piotra',
  '2 List św. Piotra', '1 List św. Jana', '2 List św. Jana', '3 List św. Jana', 'List św. Judy',
  'Apokalipsa św. Jana',
]);
