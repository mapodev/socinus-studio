#!/usr/bin/env python3
"""Pre-Nicene citation index for the interpretation timeline (V040 feature 3, open.sqlite).

Finds where the Ante-Nicene Fathers (Roberts-Donaldson-Coxe, 1885-96, public domain) cite the
christological key verses: the 29 passages of the witness view plus John 1:1-18, Phil 2:5-11,
Col 1:15-20, Heb 1, Prov 8:22-31 and a few more (`TARGETS`). The ANF translators marked every
Bible reference as a footnote ("John i. 1."); the footnote number also stands glued to the word in
the text where the citation ends. This script pairs both and keeps the father's words before the
marker as a short quote.

Every entry is checked automatically against the KJV wording of the verse (shared content words,
`score`) and labelled, because the editors' footnotes also mark allusions and contain errors:
    quote     the quote shares most of the verse's words (score >= 0.6, not marked "Comp."/"See")
    partial   it shares some of them (score >= 0.3)
    allusion  the editors marked it "Comp."/"Cf."/"See", or the wording does not match
Only works written before Nicaea (325) whose authorship is accepted are kept; the decision and
the date of each work (with its source) are in `fathers-works.tsv` next to this script. Works no
rule matches are reported and dropped.

Sources are pinned by URL and SHA-256 in `fathers-manifest.json`; downloads are untrusted data,
XML is parsed without DTDs or entities.

Usage (stdlib only, run isolated):
    python3 -I scripts/open-data/fathers.py --cache <dir> --out <dir> [--download]

Output: `<out>/fathers/ante-nicene.jsonl`, one citation per line:
    {osis, canon, author, author_dates, year, work, locus, quote, footnote, match, score,
     work_note, volume, date_source}
and `<out>/fathers/manifest.json` (sources with verified checksums, counts).
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import re
import sys
import urllib.request
import xml.etree.ElementTree as ET
from collections import Counter
from pathlib import Path

HERE = Path(__file__).resolve().parent
NS = '{http://www.tei-c.org/ns/1.0}'
ANF_URL = 'https://github.com/gregorycrane/nicenefathers/blob/4eb88bc1d116edee81b83eb71bfeda46ef973b47/anf{:02d}.xml'

# Canon book numbers of the app (Protestant order, 1-66) and OSIS ids.
OSIS = ['Gen', 'Exod', 'Lev', 'Num', 'Deut', 'Josh', 'Judg', 'Ruth', '1Sam', '2Sam', '1Kgs', '2Kgs', '1Chr', '2Chr', 'Ezra', 'Neh',
        'Esth', 'Job', 'Ps', 'Prov', 'Eccl', 'Song', 'Isa', 'Jer', 'Lam', 'Ezek', 'Dan', 'Hos', 'Joel', 'Amos', 'Obad', 'Jonah', 'Mic',
        'Nah', 'Hab', 'Zeph', 'Hag', 'Zech', 'Mal', 'Matt', 'Mark', 'Luke', 'John', 'Acts', 'Rom', '1Cor', '2Cor', 'Gal', 'Eph',
        'Phil', 'Col', '1Thess', '2Thess', '1Tim', '2Tim', 'Titus', 'Phlm', 'Heb', 'Jas', '1Pet', '2Pet', '1John', '2John', '3John',
        'Jude', 'Rev']


def _range(book: str, chapter: int, a: int, z: int) -> list[str]:
    return [f'{book}.{chapter}.{v}' for v in range(a, z + 1)]


# The witness view's 29 passages and the most-cited christological passages.
TARGETS = sorted(set(
    ['1John.5.7', '1John.5.8', '1Tim.3.16', 'Acts.20.28', 'John.1.18', 'Rom.9.5', 'Titus.2.13', 'Matt.28.19', 'Matt.24.36', 'Mark.1.1',
     'Luke.2.33', 'John.1.34', 'John.3.13', 'John.9.35', 'Acts.8.37', '1Cor.10.9', 'Gal.2.20', 'Eph.3.9', 'Col.2.2', '1Pet.3.15',
     '1John.3.16', 'Rev.1.8', 'Rev.1.11', '2Pet.1.1', 'Jude.1.5', 'Heb.1.8', 'Col.1.14', 'Rev.5.14', '1John.5.20', 'Luke.23.42']
    + _range('John', 1, 1, 18) + _range('Phil', 2, 5, 11) + _range('Col', 1, 15, 20) + _range('Heb', 1, 1, 14) + _range('Prov', 8, 22, 31)
    + ['John.10.30', 'John.14.28', 'John.17.3', 'John.17.5', 'John.8.58', 'John.20.28', '1Cor.8.6', '1Tim.2.5', 'Mark.13.32', 'Isa.9.6',
       'Mark.10.18', 'Matt.19.17']))

# ANF footnote abbreviations of the books in TARGETS.
BOOKS = [
    (r'Matt?h?\.?', 'Matt'), (r'Mark', 'Mark'), (r'Luke', 'Luke'), (r'(?<![123] )(?<![123])John', 'John'), (r'Acts', 'Acts'),
    (r'Rom\.', 'Rom'), (r'1 Cor\.', '1Cor'), (r'Gal\.', 'Gal'), (r'Eph\.', 'Eph'), (r'Phil\.', 'Phil'), (r'Col\.', 'Col'),
    (r'1 Tim\.', '1Tim'), (r'Tit\.?', 'Titus'), (r'Heb\.', 'Heb'), (r'1 Pet\.', '1Pet'), (r'2 Pet\.', '2Pet'), (r'1 John', '1John'),
    (r'Jude', 'Jude'), (r'(?:Rev\.|Apoc\.)', 'Rev'), (r'Prov\.', 'Prov'), (r'Isa\.', 'Isa'),
]
REF_RE = re.compile(r'(?P<book>' + '|'.join(f'(?:{b})' for b, _ in BOOKS) + r')\s+(?P<ch>[ivxlc]+|\d+)\.\s*'
                    r'(?P<vs>\d+(?:\s*[–-]\s*\d+)?(?:\s*,\s*\d+(?:\s*[–-]\s*\d+)?)*)')
ROMAN = {'i': 1, 'v': 5, 'x': 10, 'l': 50, 'c': 100}
STOP = set('a an and the of to in on unto that this these those which who whom whose is was were be been are am it its he him his '
           'they them their we us our you ye your thou thee thy i me my not no nor but for by with as at from all any so or if '
           'shall will hath have has had did do doth also even then there than what when where how'.split())
QUOTE_MAX = 280


def die(msg: str) -> None:
    print(f'error: {msg}', file=sys.stderr)
    sys.exit(1)


def fetch(src: dict, cache: Path, download: bool) -> bytes:
    path = cache / src['file']
    if not path.exists():
        if not download:
            die(f"{src['id']}: {path} missing (run with --download)")
        path.parent.mkdir(parents=True, exist_ok=True)
        req = urllib.request.Request(src['url'], headers={'User-Agent': 'open-data-build/1.0'})
        with urllib.request.urlopen(req, timeout=300) as r:  # noqa: S310 (fixed https URLs from the manifest)
            path.write_bytes(r.read())
    data = path.read_bytes()
    got = hashlib.sha256(data).hexdigest()
    if got != src['sha256']:
        die(f"{src['id']}: sha256 {got} ≠ manifest {src['sha256']}")
    src['sha256_verified'] = got
    return data


def parse_xml(data: bytes, name: str) -> ET.Element:
    if b'<!DOCTYPE' in data[:4096] or b'<!ENTITY' in data:
        die(f'{name}: DTD/entities not allowed')
    return ET.fromstring(data.decode('utf-8-sig'))


def roman(s: str) -> int | None:
    s = s.lower()
    if s.isdigit():
        return int(s)
    if not re.fullmatch(r'[ivxlc]+', s):
        return None
    total = 0
    for i, ch in enumerate(s):
        v = ROMAN[ch]
        total += -v if i + 1 < len(s) and ROMAN[s[i + 1]] > v else v
    return total


def book_of(s: str) -> str | None:
    return next((osis for pat, osis in BOOKS if re.fullmatch(pat, s)), None)


def parse_refs(note: str) -> list[tuple[str, bool]]:
    """(OSIS verse, marked as comparison) for every reference in a footnote; the American editor's
    bracketed remarks are skipped (they are not the father's citations)."""
    plain = re.sub(r'\[[^\]]*\]', ' ', note)
    out = []
    for m in REF_RE.finditer(plain):
        book, ch = book_of(m.group('book')), roman(m.group('ch'))
        if not book or not ch:
            continue
        compare = bool(re.search(r'\b(?:Comp|Cf|See|Vid|comp|cf|see)\.?\s*(?:also\s*)?$', plain[max(0, m.start() - 14):m.start()]))
        for part in re.split(r'\s*,\s*', m.group('vs')):
            bounds = [int(x) for x in re.split(r'\s*[–-]\s*', part)]
            verses = range(bounds[0], bounds[-1] + 1) if 0 < bounds[-1] - bounds[0] < 30 else [bounds[0]]
            out += [(f'{book}.{ch}.{v}', compare) for v in verses]
    return out


def text_of(e: ET.Element) -> str:
    def it(x: ET.Element):
        if x.text:
            yield x.text
        for c in x:
            if c.tag != NS + 'note':
                yield from it(c)
            if c.tail:
                yield c.tail
    return re.sub(r'\s+', ' ', ''.join(it(e)))


def clean_head(s: str) -> str:
    s = re.sub(r'(?<=[^\s\d])\d+(?=\s|$|[.;,:])', '', s)
    return re.sub(r'\s+', ' ', s).strip(' .;')


def head_of(div: ET.Element) -> str:
    h = div.find(NS + 'head')
    return clean_head(''.join(h.itertext())) if h is not None else ''


def strip_markers(s: str) -> str:
    """Removes footnote numbers glued to words."""
    return re.sub(r'(?<=[^\s\d])\d{1,5}(?=[\s,.;:!?”’)\]—]|$)', '', s)


def quote_before(text: str, pos: int) -> str:
    """The father's words ending at a footnote marker: the quotation in typographic quotes if the
    marker follows one, else the clause since the last sentence boundary; at most QUOTE_MAX."""
    before = text[:pos]
    tail = before.rstrip(' ,.;:!?')
    if tail.endswith(('”', '’')):
        q = before.rfind('“')
        start = q if q >= 0 else 0
    else:
        bounds = list(re.finditer(r'[.?!;:]\s+(?=[“‘A-Z])', before[:-1]))
        start = bounds[-1].end() if bounds else 0
    s = strip_markers(before[start:]).strip()
    if len(s) > QUOTE_MAX:
        cut = s[-QUOTE_MAX:]
        s = '… ' + cut[cut.find(' ') + 1:]
    return s


def words(s: str) -> set[str]:
    return {w[:5] for w in re.findall(r"[a-z]+", s.lower().replace('’', "'")) if w not in STOP and len(w) > 1}


def match_of(quote: str, verse: str, compare: bool) -> tuple[str, float]:
    vw = words(verse)
    score = len(vw & words(quote)) / len(vw) if vw else 0.0
    if compare:
        return 'allusion', score
    return ('quote' if score >= 0.6 else 'partial' if score >= 0.3 else 'allusion'), score


def locus_of(heads: list[str]) -> str:
    """Short locus from the headings below the work: "Book III, ch. XI"."""
    parts = []
    for h in heads:
        m = re.match(r'(?i)^(book|chapter|chap\.?|section|sec\.|part|treatise|homily|discourse|canon|fragment)\s+([ivxlc\d]+)\b', h)
        if m:
            kind = m.group(1).lower().rstrip('.')
            kind = {'chapter': 'ch.', 'chap': 'ch.', 'section': 'sec.', 'sec': 'sec.'}.get(kind, kind.capitalize())
            parts.append(f'{kind} {m.group(2).upper() if not m.group(2).isdigit() else m.group(2)}')
        elif re.match(r'^[IVXL]+\.?—', h):
            parts.append(h.split('—')[0].rstrip('.'))
    return ', '.join(parts)


def load_rules() -> list[dict]:
    with open(HERE / 'fathers-works.tsv', encoding='utf-8') as f:
        rows = [r for r in csv.DictReader((line for line in f if not line.startswith('#')), delimiter='\t')]
    for r in rows:
        r['re'] = re.compile(r['pattern'])
    return rows


def citations(root: ET.Element, vol: int, targets: set[str]):
    """Yields (osis, compare, quote, footnote, heads, version) for every target citation."""
    body = root.find(f'.//{NS}text/{NS}body')

    def walk(div: ET.Element, heads: list[str]):
        paras: list[tuple[str, int, int]] = []  # text, paragraph index in this div, paragraphs in div
        n_paras = sum(1 for c in div if c.tag in (NS + 'p', NS + 'lg'))
        for c in div:
            tag = c.tag[len(NS):]
            if tag == 'div':
                yield from walk(c, heads + [head_of(c)])
            elif tag in ('p', 'lg', 'quote'):
                paras.append((text_of(c), len(paras), n_paras))
                for n in c.iter(NS + 'note'):
                    yield from note(n, paras, heads)
            elif tag == 'note':
                yield from note(c, paras, heads)

    def note(n: ET.Element, paras, heads):
        t = re.sub(r'\s+', ' ', ''.join(n.itertext())).strip()
        m = re.match(r'(\d+)\s+(.*)', t)
        if not m:
            return
        num, body_text = m.group(1), m.group(2)
        refs = [r for r in parse_refs(body_text) if r[0] in targets]
        if not refs:
            return
        for back in range(1, min(4, len(paras)) + 1):
            text, idx, count = paras[-back]
            hits = list(re.finditer(rf'(?<=[^\s\d]){num}(?!\d)', text))
            if hits:
                quote = quote_before(text, hits[-1].start())
                version = ('shorter' if idx == 0 else 'longer') if count == 2 else 'unknown'
                for osis, compare in refs:
                    yield osis, compare, quote, body_text, [h for h in heads if h], version
                return

    yield from walk(body, [])


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--cache', type=Path, required=True, help='raw files (manifest paths below it)')
    ap.add_argument('--out', type=Path, required=True, help='output directory for studio-pack --open-data')
    ap.add_argument('--download', action='store_true', help='download missing sources')
    a = ap.parse_args()

    manifest = json.loads((HERE / 'fathers-manifest.json').read_text(encoding='utf-8'))
    data = {s['id']: fetch(s, a.cache, a.download) for s in manifest['sources']}
    kjv = {}
    for bi, book in enumerate(json.loads(data['kjv'].decode('utf-8'))['books']):
        for ch in book['chapters']:
            for v in ch['verses']:
                kjv[f"{OSIS[bi]}.{ch['chapter']}.{v['verse']}"] = v['text']
    missing = [t for t in TARGETS if t not in kjv]
    if missing:
        die(f'KJV lacks {missing}')
    rules = load_rules()
    targets = set(TARGETS)
    rows, seen, unmatched, dropped = [], set(), Counter(), Counter()
    for vol in range(1, 10):
        root = parse_xml(data[f'anf{vol:02d}'], f'anf{vol:02d}')
        for osis, compare, quote, footnote, heads, version in citations(root, vol, targets):
            path = f'anf{vol:02d} / ' + ' / '.join(heads) + (f' / #version={version}' if 'Shorter and Longer' in ' '.join(heads) else '')
            rule = next((r for r in rules if r['re'].search(path)), None)
            if rule is None:
                unmatched[path[:140]] += 1
                continue
            if rule['include'] != 'yes':
                dropped[rule['author'] or rule['pattern']] += 1
                continue
            if len(quote) < 6:
                dropped['(no quote at the marker)'] += 1
                continue
            m = rule['re'].search(path)
            work = m.expand(rule['work']) if '\\' in rule['work'] else rule['work']
            depth = int(rule['depth'] or 2)
            key = (osis, rule['author'], work, quote)
            if key in seen:
                continue
            seen.add(key)
            match, score = match_of(quote, kjv[osis], compare)
            b, c, v = osis.split('.')
            rows.append({
                'osis': osis, 'canon': (OSIS.index(b) + 1) * 1_000_000 + int(c) * 1000 + int(v),
                'author': rule['author'], 'author_dates': rule['author_dates'], 'year': int(rule['year']), 'work': work,
                'locus': locus_of(heads[depth:]), 'quote': quote, 'footnote': re.sub(r'\s+', ' ', footnote)[:160],
                'match': match, 'score': round(score, 2), 'work_note': rule['work_note'], 'volume': vol,
                'source': ANF_URL.format(vol), 'date_source': rule['date_source'],
            })
    rows.sort(key=lambda r: (r['canon'], r['year'], r['author'], r['work'], r['locus']))
    out = a.out / 'fathers'
    out.mkdir(parents=True, exist_ok=True)
    with open(out / 'ante-nicene.jsonl', 'w', encoding='utf-8') as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + '\n')
    manifest['counts'] = {'citations': len(rows), 'verses': len({r['osis'] for r in rows}), 'targets': len(TARGETS),
                          'by_match': dict(Counter(r['match'] for r in rows)), 'dropped': dict(dropped)}
    (out / 'manifest.json').write_text(json.dumps(manifest, indent=1, ensure_ascii=False), encoding='utf-8')
    print(f"  fathers: {len(rows)} citations of {manifest['counts']['verses']}/{len(TARGETS)} verses {manifest['counts']['by_match']}")
    for k, n in dropped.most_common():
        print(f'    dropped {n:3} {k}')
    for k, n in unmatched.most_common():
        print(f'    NO RULE {n:3} {k}', file=sys.stderr)
    if unmatched:
        die('works without a rule in fathers-works.tsv')


if __name__ == '__main__':
    main()
