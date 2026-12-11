#!/usr/bin/env python3
"""Builds the key passages of the witness view (V040 feature 4) from the prepared data.

Input: `zeugen.jsonl` of the 0.4.0 data preparation (29 trinitarian proof texts; every claim with
source ids, unverified points listed apart in `uncertain`) and the dossier index
`src-tauri/data/dossiers.json`. Output: `src/panels/textcrit/keyPassages.json`, loaded only by the
witness panel. The script adds the canon range, the dossiers covering the passage and a short
title in DE/EN/PL (`TITLES`, the app's own wording); everything else is taken over unchanged,
the sources once in a shared table.

Usage: python3 -I scripts/import-witnesses.py <zeugen.jsonl>
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / 'src/panels/textcrit/keyPassages.json'
OSIS = ['Gen', 'Exod', 'Lev', 'Num', 'Deut', 'Josh', 'Judg', 'Ruth', '1Sam', '2Sam', '1Kgs', '2Kgs', '1Chr', '2Chr', 'Ezra', 'Neh',
        'Esth', 'Job', 'Ps', 'Prov', 'Eccl', 'Song', 'Isa', 'Jer', 'Lam', 'Ezek', 'Dan', 'Hos', 'Joel', 'Amos', 'Obad', 'Jonah', 'Mic',
        'Nah', 'Hab', 'Zeph', 'Hag', 'Zech', 'Mal', 'Matt', 'Mark', 'Luke', 'John', 'Acts', 'Rom', '1Cor', '2Cor', 'Gal', 'Eph',
        'Phil', 'Col', '1Thess', '2Thess', '1Tim', '2Tim', 'Titus', 'Phlm', 'Heb', 'Jas', '1Pet', '2Pet', '1John', '2John', '3John',
        'Jude', 'Rev']

# Short neutral titles (en, de, pl): what the question is, not an answer.
TITLES = {
    '1John.5.7-1John.5.8': ('Comma Johanneum (the three heavenly witnesses)', 'Comma Johanneum (die drei himmlischen Zeugen)', 'Comma Johanneum (trzej świadkowie w niebie)'),
    '1Tim.3.16': ('“Who” or “God” was manifested', '„Der“ oder „Gott“ ist offenbart', '„Który” czy „Bóg” objawił się'),
    'Acts.20.28': ('“Church of God” or “of the Lord”; “his own blood”', '„Gemeinde Gottes“ oder „des Herrn“; „sein eigenes Blut“', '„Kościół Boży” czy „Pański”; „własna krew”'),
    'John.1.18': ('“Only-begotten God” or “only-begotten Son”', '„Eingeborener Gott“ oder „eingeborener Sohn“', '„Jednorodzony Bóg” czy „jednorodzony Syn”'),
    'Rom.9.5': ('Is Christ called “God over all”? (punctuation)', 'Heißt Christus „Gott über alles“? (Zeichensetzung)', 'Czy Chrystus jest nazwany „Bogiem nad wszystkim”? (interpunkcja)'),
    'Titus.2.13': ('“Great God and Saviour”: one person or two? (Granville Sharp)', '„Großer Gott und Retter“: eine Person oder zwei? (Granville Sharp)', '„Wielki Bóg i Zbawiciel”: jedna osoba czy dwie? (Granville Sharp)'),
    'Matt.28.19': ('Triadic baptismal formula and Eusebius’ citation form', 'Dreigliedrige Taufformel und die Zitatform bei Eusebius', 'Trójczłonowa formuła chrztu i forma cytatu u Euzebiusza'),
    'Matt.24.36': ('“Nor the Son” (the day no one knows)', '„Auch nicht der Sohn“ (Tag und Stunde)', '„Ani Syn” (dnia nikt nie zna)'),
    'Mark.1.1': ('“Son of God” in the opening line', '„Sohn Gottes“ im ersten Vers', '„Syn Boży” w pierwszym wierszu'),
    'Luke.2.33': ('“His father” or “Joseph”', '„Sein Vater“ oder „Josef“', '„Jego ojciec” czy „Józef”'),
    'John.1.34': ('“Son of God” or “Chosen One of God”', '„Sohn Gottes“ oder „Erwählter Gottes“', '„Syn Boży” czy „Wybrany Boży”'),
    'John.3.13': ('“The Son of Man who is in heaven”', '„Des Menschen Sohn, der im Himmel ist“', '„Syn Człowieczy, który jest w niebie”'),
    'John.9.35': ('“Son of Man” or “Son of God”', '„Menschensohn“ oder „Sohn Gottes“', '„Syn Człowieczy” czy „Syn Boży”'),
    'Acts.8.37': ('The Ethiopian’s confession', 'Das Bekenntnis des Äthiopiers', 'Wyznanie Etiopczyka'),
    '1Cor.10.9': ('Tempting “Christ”, “the Lord” or “God”', '„Christus“, „den Herrn“ oder „Gott“ versuchen', 'Kusić „Chrystusa”, „Pana” czy „Boga”'),
    'Gal.2.20': ('“Faith in the Son of God” or “in God and Christ”', '„Glaube an den Sohn Gottes“ oder „an Gott und Christus“', '„Wiara w Syna Bożego” czy „w Boga i Chrystusa”'),
    'Eph.3.9': ('“Who created all things through Jesus Christ”', '„Der alles geschaffen hat durch Jesus Christus“', '„Który wszystko stworzył przez Jezusa Chrystusa”'),
    'Col.2.2': ('“The mystery of God, Christ”', '„Das Geheimnis Gottes, Christus“', '„Tajemnica Boga, Chrystus”'),
    '1Pet.3.15': ('“Sanctify Christ as Lord” or “the Lord God”', '„Christus als Herrn heiligen“ oder „Gott den Herrn“', '„Chrystusa jako Pana uświęcajcie” czy „Pana Boga”'),
    '1John.3.16': ('“The love (of God)”', '„Die Liebe (Gottes)“', '„Miłość (Boża)”'),
    'Rev.1.8': ('“Alpha and Omega … says the Lord God”', '„Das A und das O … spricht Gott der Herr“', '„Alfa i Omega … mówi Pan Bóg”'),
    'Rev.1.11': ('“I am Alpha and Omega, the first and the last” (TR)', '„Ich bin das A und das O, der Erste und der Letzte“ (TR)', '„Jam jest Alfa i Omega, pierwszy i ostatni” (TR)'),
    '2Pet.1.1': ('“Our God and Saviour Jesus Christ” (Granville Sharp)', '„Unser Gott und Retter Jesus Christus“ (Granville Sharp)', '„Nasz Bóg i Zbawiciel Jezus Chrystus” (Granville Sharp)'),
    'Jude.1.5': ('“Jesus” or “the Lord” saved a people out of Egypt', '„Jesus“ oder „der Herr“ rettete das Volk aus Ägypten', '„Jezus” czy „Pan” wybawił lud z Egiptu'),
    'Heb.1.8': ('“Your throne, O God”: “your” or “his” kingdom', '„Dein Thron, o Gott“: „dein“ oder „sein“ Reich', '„Tron twój, o Boże”: „twoje” czy „jego” królestwo'),
    'Col.1.14': ('“Redemption through his blood” (TR)', '„Erlösung durch sein Blut“ (TR)', '„Odkupienie przez krew jego” (TR)'),
    'Rev.5.14': ('“Worshipped him that liveth for ever and ever” (TR)', '„Beteten den an, der da lebt von Ewigkeit zu Ewigkeit“ (TR)', '„Oddali pokłon żyjącemu na wieki wieków” (TR)'),
    '1John.5.20': ('“This is the true God”: to whom does οὗτος refer?', '„Dieser ist der wahrhaftige Gott“: Worauf bezieht sich οὗτος?', '„Ten jest prawdziwym Bogiem”: do kogo odnosi się οὗτος?'),
    'Luke.23.42': ('“Jesus, remember me” or “Lord, remember me”', '„Jesus, gedenke meiner“ oder „Herr, gedenke meiner“', '„Jezu, wspomnij na mnie” czy „Panie, wspomnij na mnie”'),
}
KINDS = {'variant', 'grammar', 'punctuation', 'patristic-citation-form'}


def canon(osis: str) -> int:
    b, c, v = osis.split('.')
    return (OSIS.index(b) + 1) * 1_000_000 + int(c) * 1000 + int(v)


def main() -> None:
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    dossiers = json.loads((ROOT / 'src-tauri/data/dossiers.json').read_text(encoding='utf-8'))['dossiers']
    sources: dict[str, dict] = {}
    passages = []
    for line in Path(sys.argv[1]).read_text(encoding='utf-8').splitlines():
        if not line.strip():
            continue
        d = json.loads(line)
        osis = d['osis']
        a, _, z = osis.partition('-')
        lo, hi = canon(a), canon(z or a)
        if d['kind'] not in KINDS:
            sys.exit(f'{osis}: unknown kind {d["kind"]}')
        en, de, pl = TITLES[osis]
        for s in d['sources']:
            known = sources.setdefault(s['id'], {k: s[k] for k in ('id', 'title', 'url', 'accessed', 'kind')})
            if known['url'] != s['url']:
                sys.exit(f'source {s["id"]} with two URLs')
        used = {i for r in d['readings'] for i in r['source_ids']} | {i for p in d['print_history'] for i in p['source_ids']} | {
            i for c in d['early_critics'] for i in c['source_ids']}
        missing = used - {s['id'] for s in d['sources']}
        if missing:
            sys.exit(f'{osis}: claims cite unknown sources {missing}')
        passages.append({
            'osis': osis, 'from': lo, 'to': hi, 'kind': d['kind'], 'title': {'en': en, 'de': de, 'pl': pl}, 'topic': d['topic'],
            'readings': [{k: r[k] for k in ('id', 'greek', 'gloss_en', 'in_text_of', 'witnesses_early', 'source_ids') if k in r}
                         | ({'witnesses_cited': r['witnesses_cited']} if r.get('witnesses_cited') else {})
                         | ({'note': r['note']} if r.get('note') else {}) for r in d['readings']],
            'print_history': d['print_history'], 'early_critics': d['early_critics'], 'notes': d.get('notes') or '',
            'uncertain': d.get('uncertain') or [], 'sources': [s['id'] for s in d['sources']],
            'dossiers': [{'id': x['id'], 'title': x['title']} for x in dossiers if x['canonFrom'] <= hi and lo <= x['canonTo']],
        })
    if set(TITLES) != {p['osis'] for p in passages}:
        sys.exit('titles and passages differ')
    passages.sort(key=lambda p: p['from'])
    out = {'_about': 'Generated by scripts/import-witnesses.py from the 0.4.0 data preparation (v040-daten/out/zeugen/zeugen.jsonl). '
                     'Facts with source ids; points in `uncertain` are unverified and shown as such.',
           'passages': passages, 'sources': sorted(sources.values(), key=lambda s: s['id'])}
    OUT.write_text(json.dumps(out, ensure_ascii=False, separators=(',', ':')) + '\n', encoding='utf-8')
    print(f'{len(passages)} passages, {len(sources)} sources, {sum(len(p["uncertain"]) for p in passages)} unverified points → {OUT.relative_to(ROOT)} ({OUT.stat().st_size // 1024} KB)')


if __name__ == '__main__':
    main()
