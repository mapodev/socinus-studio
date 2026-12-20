/**
 * Original (Latin) titles of the library's works by slug, so the one box finds a work by the title
 * it is cited under ("De Ecclesia" → "Über die Kirche"); the catalogue (`list_works`) carries only
 * the title of each translation. From the work list of the Bibliotheca Fratrum Polonorum edition
 * of Sozzini's works (vols. I–II); the works of other authors are not listed yet.
 */
const TITLES: Readonly<Record<string, string>> = {
  '1-johannes-kommentar': 'Commentarius in Epistolam Johannis primam',
  'bergpredigt-kommentar': 'Concionis Christi explicatio',
  'heilige-lesungen': 'Lectiones sacrae',
  'ueber-die-autoritaet-der-heiligen-schrift': 'De auctoritate Sacrae Scripturae',
  'ueber-die-ehre-christi': 'Disputatio de honore Christi',
  'ueber-die-existenz-des-eingeborenen-sohnes-gottes': 'De unigeniti Filii Dei existentia',
  'ueber-die-kirche': 'Tractatus de Ecclesia',
  'ueber-die-natur-jesu-christi': 'De Jesu Christi natura sive essentia',
  'ueber-die-nichtanrufung-jesu-christi-im-heiligen-gebet': 'De non invocando Jesu Christo in precibus',
  'ueber-die-praedestination': 'Praelectiones theologicae',
  'ueber-die-rechtfertigung': 'Tractatus de justificatione',
  'ueber-jesus-christus-den-retter': 'De Jesu Christo Servatore',
};

/** The original title of the work `slug`, if known. */
export function originalTitle(slug: string): string | undefined {
  return Object.hasOwn(TITLES, slug) ? TITLES[slug] : undefined;
}
