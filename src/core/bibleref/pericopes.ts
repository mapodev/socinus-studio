/**
 * Well-known passages by name for the one box ("Bergpredigt", "Sermon on the Mount",
 * "Kazanie na górze"). `ref` is read with the English book names; the table is small on purpose.
 */
export interface Pericope {
  ref: string;
  names: { de: readonly string[]; en: readonly string[]; pl: readonly string[] };
}

export const PERICOPES: readonly Pericope[] = [
  { ref: 'Mt 5-7', names: { de: ['Bergpredigt'], en: ['Sermon on the Mount'], pl: ['Kazanie na górze'] } },
  { ref: 'Mt 5:3-12', names: { de: ['Seligpreisungen'], en: ['Beatitudes'], pl: ['Błogosławieństwa', 'Osiem błogosławieństw'] } },
  { ref: 'Mt 6:9-13', names: { de: ['Vaterunser'], en: ["Lord's Prayer", 'Our Father'], pl: ['Modlitwa Pańska', 'Ojcze nasz'] } },
  { ref: 'Lk 15:11-32', names: { de: ['Verlorener Sohn', 'Gleichnis vom verlorenen Sohn'], en: ['Prodigal son', 'Parable of the prodigal son'], pl: ['Syn marnotrawny', 'Przypowieść o synu marnotrawnym'] } },
  { ref: 'Lk 10:25-37', names: { de: ['Barmherziger Samariter', 'Der barmherzige Samariter'], en: ['Good Samaritan', 'Parable of the good Samaritan'], pl: ['Miłosierny Samarytanin', 'Dobry Samarytanin'] } },
  { ref: 'Ex 20:1-17', names: { de: ['Zehn Gebote', 'Dekalog'], en: ['Ten Commandments', 'Decalogue'], pl: ['Dziesięć przykazań', 'Dekalog'] } },
  { ref: 'Dtn 6:4-9', names: { de: ['Schma Israel', 'Höre Israel'], en: ['Shema'], pl: ['Szema', 'Słuchaj Izraelu'] } },
  { ref: 'Gen 1-2', names: { de: ['Schöpfung', 'Schöpfungsbericht'], en: ['Creation', 'Creation account'], pl: ['Stworzenie', 'Opis stworzenia'] } },
  { ref: 'Gen 3', names: { de: ['Sündenfall'], en: ['The fall', 'Fall of man'], pl: ['Upadek', 'Grzech pierworodny'] } },
  { ref: 'Gen 6-9', names: { de: ['Sintflut', 'Arche Noah'], en: ['Flood', "Noah's ark"], pl: ['Potop', 'Arka Noego'] } },
  { ref: 'Gen 11:1-9', names: { de: ['Turmbau zu Babel'], en: ['Tower of Babel'], pl: ['Wieża Babel'] } },
  { ref: 'Gen 12:1-9', names: { de: ['Berufung Abrahams'], en: ['Call of Abraham'], pl: ['Powołanie Abrahama'] } },
  { ref: 'Gen 22:1-19', names: { de: ['Opferung Isaaks', 'Bindung Isaaks'], en: ['Binding of Isaac', 'Sacrifice of Isaac'], pl: ['Ofiarowanie Izaaka'] } },
  { ref: 'Ex 3', names: { de: ['Brennender Dornbusch'], en: ['Burning bush'], pl: ['Płonący krzew'] } },
  { ref: 'Ex 14', names: { de: ['Durchzug durchs Schilfmeer', 'Schilfmeer'], en: ['Crossing the Red Sea', 'Red Sea'], pl: ['Przejście przez Morze Czerwone'] } },
  { ref: 'Ps 23', names: { de: ['Hirtenpsalm'], en: ['Shepherd psalm'], pl: ['Psalm o pasterzu'] } },
  { ref: 'Jes 53', names: { de: ['Gottesknechtlied', 'Leidender Gottesknecht'], en: ['Suffering servant'], pl: ['Cierpiący sługa'] } },
  { ref: 'Lk 1:26-38', names: { de: ['Verkündigung an Maria', 'Verkündigung'], en: ['Annunciation'], pl: ['Zwiastowanie'] } },
  { ref: 'Lk 1:46-55', names: { de: ['Magnifikat', 'Lobgesang der Maria'], en: ['Magnificat'], pl: ['Magnificat'] } },
  { ref: 'Lk 2:1-20', names: { de: ['Weihnachtsgeschichte', 'Geburt Jesu'], en: ['Christmas story', 'Nativity'], pl: ['Narodzenie Jezusa', 'Opowieść wigilijna'] } },
  { ref: 'Mt 3:13-17', names: { de: ['Taufe Jesu'], en: ['Baptism of Jesus'], pl: ['Chrzest Jezusa'] } },
  { ref: 'Mt 4:1-11', names: { de: ['Versuchung Jesu'], en: ['Temptation of Jesus'], pl: ['Kuszenie Jezusa'] } },
  { ref: 'Mt 17:1-9', names: { de: ['Verklärung Jesu', 'Verklärung'], en: ['Transfiguration'], pl: ['Przemienienie'] } },
  { ref: 'Mt 28:16-20', names: { de: ['Missionsbefehl', 'Taufbefehl'], en: ['Great Commission'], pl: ['Misja apostolska', 'Wielkie posłannictwo'] } },
  { ref: 'Lk 24:13-35', names: { de: ['Emmausjünger', 'Emmaus'], en: ['Road to Emmaus', 'Emmaus'], pl: ['Uczniowie w Emaus', 'Emaus'] } },
  { ref: '1 Kor 11:23-26', names: { de: ['Abendmahlsworte', 'Einsetzungsworte'], en: ['Words of institution', 'Lord’s Supper'], pl: ['Ustanowienie Wieczerzy Pańskiej', 'Wieczerza Pańska'] } },
  { ref: 'Joh 1:1-18', names: { de: ['Johannesprolog', 'Prolog des Johannesevangeliums'], en: ['Prologue of John', 'John prologue'], pl: ['Prolog Ewangelii Jana'] } },
  { ref: 'Joh 3:1-21', names: { de: ['Nikodemus'], en: ['Nicodemus'], pl: ['Nikodem'] } },
  { ref: 'Joh 4:1-42', names: { de: ['Samariterin am Brunnen', 'Frau am Jakobsbrunnen'], en: ['Woman at the well'], pl: ['Samarytanka przy studni'] } },
  { ref: 'Joh 10', names: { de: ['Guter Hirte', 'Der gute Hirte'], en: ['Good shepherd'], pl: ['Dobry pasterz'] } },
  { ref: 'Joh 11', names: { de: ['Auferweckung des Lazarus', 'Lazarus'], en: ['Raising of Lazarus', 'Lazarus'], pl: ['Wskrzeszenie Łazarza', 'Łazarz'] } },
  { ref: 'Rom 8', names: { de: ['Kapitel des Geistes'], en: ['Life in the Spirit'], pl: ['Życie w Duchu'] } },
  { ref: '1 Kor 13', names: { de: ['Hohelied der Liebe', 'Liebeskapitel'], en: ['Love chapter', 'Hymn to love'], pl: ['Hymn o miłości'] } },
  { ref: '1 Kor 15', names: { de: ['Auferstehungskapitel'], en: ['Resurrection chapter'], pl: ['Rozdział o zmartwychwstaniu'] } },
  { ref: 'Gal 5:22-23', names: { de: ['Frucht des Geistes'], en: ['Fruit of the Spirit'], pl: ['Owoc Ducha'] } },
  { ref: 'Eph 6:10-18', names: { de: ['Waffenrüstung Gottes'], en: ['Armor of God', 'Armour of God'], pl: ['Zbroja Boża'] } },
  { ref: 'Phil 2:5-11', names: { de: ['Christushymnus'], en: ['Christ hymn', 'Kenosis hymn'], pl: ['Hymn o Chrystusie', 'Hymn kenotyczny'] } },
  { ref: 'Hebr 11', names: { de: ['Glaubenskapitel', 'Glaubenshelden'], en: ['Hall of faith', 'Faith chapter'], pl: ['Rozdział o wierze'] } },
];
