#!/usr/bin/env python3
"""Converts the original-language editions (Greek NT, Hebrew OT) into the per-chapter JSON that
`studio-pack --source-texts <out>` reads into `bibles.szdb` (`src-tauri/src/content/editions.rs`).

Every source is pinned in `manifest.json` next to this script: download URL (fixed commit or file),
SHA-256 of the downloaded file, licence and attribution. Downloads are untrusted data: each one goes
into its own empty directory under `--cache`, archives are read in memory (never extracted, never
executed), and the checksum must match before anything is parsed.

Usage (stdlib only, run isolated):
    python3 -I scripts/source-texts/build.py --cache <dir> --out <dir> [--download] [--only ID,ID]

Output (same layout as the website's Bible reader, `com/public/bibel-leser`):
    <out>/ausgaben.json              [{id, sprache, lizenz, buecher: [{code, kapitel}]}]
    <out>/<id>/<book>/<chapter>.json [{v, t}]
    <out>/<id>/versmap.json          deviations from the Hebrew (OT) / Elzevir = KJV (NT) numbering:
                                     {"book": {"c:v": ["c:v", ...]}}; [] = verse without counterpart
    <out>/manifest.json              copy of the manifest with the verified checksums and verse counts

Versification: the Greek editions are mapped onto the KJV/Elzevir numbering of the canon (BSB = KJV in
the NT). Critical texts (Nestle 1904, Westcott-Hort, Tischendorf) number 3 John 1:15, Rev 12:18 and
2 Cor 13:12-13 differently; the Robinson-Pierpont text has the doxology of Romans as 14:24-26. Verses
an edition omits (e.g. Acts 8:37 in the critical texts) are simply absent. The Hebrew text keeps the
Hebrew numbering (Mal 3:19 = canon Mal 4:1); the canon mapping lives in the package builder.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import re
import sys
import tarfile
import unicodedata
import urllib.request
import zipfile
from collections import defaultdict
from pathlib import Path
from xml.etree import ElementTree as ET

HERE = Path(__file__).resolve().parent

# Website/canon book codes in canonical order (book id = index + 1), as in `editions.rs`.
BOOK_CODES = [
    'gen', 'exo', 'lev', 'num', 'deu', 'jos', 'jdg', 'rut', '1sa', '2sa', '1ki', '2ki', '1ch', '2ch', 'ezr', 'neh', 'est',
    'job', 'psa', 'pro', 'ecc', 'sng', 'isa', 'jer', 'lam', 'ezk', 'dan', 'hos', 'jol', 'amo', 'oba', 'jon', 'mic', 'nam',
    'hab', 'zep', 'hag', 'zec', 'mal', 'mat', 'mrk', 'luk', 'jhn', 'act', 'rom', '1co', '2co', 'gal', 'eph', 'php', 'col',
    '1th', '2th', '1ti', '2ti', 'tit', 'phm', 'heb', 'jas', '1pe', '2pe', '1jn', '2jn', '3jn', 'jud', 'rev',
]
NT = BOOK_CODES[39:]

# OSIS book names (OSHB file names / osisID prefixes) → book code.
OSIS = [
    'Gen', 'Exod', 'Lev', 'Num', 'Deut', 'Josh', 'Judg', 'Ruth', '1Sam', '2Sam', '1Kgs', '2Kgs', '1Chr', '2Chr', 'Ezra', 'Neh',
    'Esth', 'Job', 'Ps', 'Prov', 'Eccl', 'Song', 'Isa', 'Jer', 'Lam', 'Ezek', 'Dan', 'Hos', 'Joel', 'Amos', 'Obad', 'Jonah',
    'Mic', 'Nah', 'Hab', 'Zeph', 'Hag', 'Zech', 'Mal', 'Matt', 'Mark', 'Luke', 'John', 'Acts', 'Rom', '1Cor', '2Cor', 'Gal',
    'Eph', 'Phil', 'Col', '1Thess', '2Thess', '1Tim', '2Tim', 'Titus', 'Phlm', 'Heb', 'Jas', '1Pet', '2Pet', '1John', '2John',
    '3John', 'Jude', 'Rev',
]
OSIS_TO_CODE = dict(zip(OSIS, BOOK_CODES))

Verses = dict  # {(book, chapter, verse): text}


def die(msg: str) -> None:
    print(f'error: {msg}', file=sys.stderr)
    sys.exit(1)


# ---------------------------------------------------------------------------------------------
# Download and verification


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def fetch(src: dict, cache: Path, download: bool) -> bytes:
    """The verified bytes of a manifest source (own directory per source under `cache`)."""
    d = cache / src['id']
    path = d / src['file']
    if not path.exists():
        if not download:
            die(f"{src['id']}: {path} missing (run with --download)")
        d.mkdir(parents=True, exist_ok=True)
        req = urllib.request.Request(src['url'], headers={'User-Agent': 'source-texts-build/1.0'})
        with urllib.request.urlopen(req, timeout=300) as r:  # noqa: S310 (fixed https URLs from the manifest)
            data = r.read()
        path.write_bytes(data)
    data = path.read_bytes()
    got = sha256(data)
    if src.get('sha256') and got != src['sha256']:
        die(f"{src['id']}: sha256 {got} ≠ manifest {src['sha256']}")
    src['sha256_verified'] = got
    return data


class Archive:
    """Read-only view of a zip or tar.gz in memory (members are never written to disk)."""

    def __init__(self, data: bytes):
        self.files: dict[str, bytes] = {}
        if data[:2] == b'PK':
            with zipfile.ZipFile(io.BytesIO(data)) as z:
                for info in z.infolist():
                    if not info.is_dir():
                        self.files[info.filename] = z.read(info)
        else:
            with tarfile.open(fileobj=io.BytesIO(data), mode='r:*') as t:
                for m in t.getmembers():
                    if m.isfile():
                        f = t.extractfile(m)
                        if f is not None:
                            self.files[m.name] = f.read()

    def find(self, pattern: str) -> list[str]:
        rx = re.compile(pattern)
        return sorted(n for n in self.files if rx.search(n))

    def text(self, name: str, encoding: str = 'utf-8') -> str:
        return self.files[name].decode(encoding)


# ---------------------------------------------------------------------------------------------
# Text normalisation


def nfc(s: str) -> str:
    return unicodedata.normalize('NFC', s)


def clean_spaces(s: str) -> str:
    s = re.sub(r'\s+', ' ', s).strip()
    # No space before punctuation.
    return re.sub(r' ([,.;:··;])', r'\1', s)


# ---------------------------------------------------------------------------------------------
# Output


def write_edition(out: Path, ed: dict, verses: Verses, versmap: dict) -> dict:
    """Writes the chapter files of one edition; returns its `ausgaben.json` entry."""
    base = out / ed['id']
    by_chapter: dict[tuple[str, int], list[tuple[int, str]]] = defaultdict(list)
    for (b, c, v), t in verses.items():
        if t.strip():
            by_chapter[(b, c)].append((v, t))
    books = []
    for code in BOOK_CODES:
        chapters = sorted(c for (b, c) in by_chapter if b == code)
        if not chapters:
            continue
        last = chapters[-1]
        for c in range(1, last + 1):
            rows = sorted(by_chapter.get((code, c), []))
            if not rows:
                die(f"{ed['id']}: {code} {c} empty")
            p = base / code / f'{c}.json'
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(json.dumps([{'v': v, 't': t} for v, t in rows], ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
        books.append({'code': code, 'kapitel': last})
    if versmap:
        (base / 'versmap.json').write_text(json.dumps(versmap, ensure_ascii=False, sort_keys=True, indent=0), encoding='utf-8')
    return {'id': ed['id'], 'sprache': ed['lang'], 'lizenz': ed['licence_short'], 'buecher': books}


# ---------------------------------------------------------------------------------------------
# Hebrew: Westminster Leningrad Codex from the OSHB OSIS files (text only, no morphology)

OSIS_NS = '{http://www.bibletechnologies.net/2003/OSIS/namespace}'


def wlc_verse(verse: ET.Element) -> str:
    """Readable text of one OSHB verse: words with points and accents, maqqef, paseq, sof pasuq.

    Ketiv (consonants) is followed by the pointed qere in brackets; textual notes, morpheme
    separators and the petuhah/setumah markers are left out (they are not part of the verse text).
    """
    parts: list[str] = []
    glue = False  # previous token ends in maqqef: no space

    def word(text: str) -> None:
        nonlocal glue
        text = text.replace('/', '').strip()
        if not text:
            return
        if parts and not glue:
            parts.append(' ')
        parts.append(text)
        glue = False

    for el in verse:
        tag = el.tag.replace(OSIS_NS, '')
        if tag == 'w':
            word(''.join(el.itertext()))
        elif tag == 'seg':
            kind = el.get('type')
            if kind == 'x-maqqef':
                parts.append('־')
                glue = True
            elif kind == 'x-sof-pasuq':
                parts.append('׃')
            elif kind == 'x-paseq':
                parts.append(' ׀')
            elif kind == 'x-reversednun':
                word('׆')
            # x-pe / x-samekh: paragraph markers, not verse text.
        elif tag == 'note' and el.get('type') == 'variant':
            qere = [''.join(w.itertext()).replace('/', '') for r in el.iter(f'{OSIS_NS}rdg') if r.get('type') == 'x-qere' for w in r.iter(f'{OSIS_NS}w')]
            if qere:
                if parts and not glue:
                    parts.append(' ')
                parts.append('[' + ' '.join(qere) + ']')
                glue = False
        # other notes (textual notes, alternatives): left out
    # Not NFC-normalised: OSHB asks to keep the mark order of the WLC.
    return ''.join(parts).strip()


def parse_wlc(arch: Archive) -> Verses:
    out: Verses = {}
    for name in arch.find(r'/wlc/[^/]+\.xml$'):
        osis_book = name.rsplit('/', 1)[1][:-4]
        if osis_book not in OSIS_TO_CODE:
            continue
        root = ET.fromstring(arch.files[name])
        for verse in root.iter(f'{OSIS_NS}verse'):
            _, c, v = verse.get('osisID').split('.')
            out[(OSIS_TO_CODE[osis_book], int(c), int(v))] = wlc_verse(verse)
    return out


# ---------------------------------------------------------------------------------------------
# Greek sources

# Robinson's book file names (byztxt, Tischendorf) → book code.
ROBINSON_BOOKS = dict(zip(
    ['MT', 'MR', 'LU', 'JOH', 'AC', 'RO', '1CO', '2CO', 'GA', 'EPH', 'PHP', 'COL', '1TH', '2TH', '1TI', '2TI', 'TIT', 'PHM',
     'HEB', 'JAS', '1PE', '2PE', '1JO', '2JO', '3JO', 'JUDE', 'RE'], NT))
# Robinson-Pierpont CSV file names → book code.
RP_BOOKS = dict(zip(
    ['MAT', 'MAR', 'LUK', 'JOH', 'ACT', 'ROM', '1CO', '2CO', 'GAL', 'EPH', 'PHP', 'COL', '1TH', '2TH', '1TI', '2TI', 'TIT', 'PHM',
     'HEB', 'JAM', '1PE', '2PE', '1JO', '2JO', '3JO', 'JUD', 'REV'], NT))
# Nestle 1904 book IDs (OSIS) → book code.
NESTLE_BOOKS = {o: OSIS_TO_CODE[o] for o in OSIS[39:]}

ELISION = '’'  # one apostrophe for all editions (RP uses ’, others ᾽ or ')


def norm_greek(s: str) -> str:
    s = nfc(s)
    for mark in ('᾽', 'ʼ', "'", '᾿'):
        s = s.replace(mark, ELISION)
    return s.replace(';', ';').replace('·', '·')  # Greek question mark / ano teleia → canonical


def parse_rp(arch: Archive, edition: str) -> Verses:
    """Robinson-Pierpont CSV (`chapter,verse,text`), accented; paragraph marks ¶ and empty rows dropped."""
    import csv
    out: Verses = {}
    names = arch.find(rf'/editions/{edition}/csv/accented/no-variants/[^/]+\.csv$')
    if not names:
        die(f'RP {edition}: no CSV files')
    for name in names:
        stem = name.rsplit('/', 1)[1][:-4]
        if stem not in RP_BOOKS:  # PA.csv / ACT24.csv are appendix texts
            continue
        rows = csv.reader(io.StringIO(arch.text(name).lstrip('﻿')))
        header = next(rows)
        if header[:3] != ['chapter', 'verse', 'text']:
            die(f'{name}: unexpected header {header}')
        for c, v, t in rows:
            t = t.replace('¶', '')
            # Parenthesis dashes are written as a hyphen-minus attached to the word.
            t = re.sub(r'(?<=\S)-(?=\s|$)', ' —', t)
            t = clean_spaces(norm_greek(t))
            if t:
                out[(RP_BOOKS[stem], int(c), int(v))] = t
    return out


def parse_nestle(arch: Archive) -> Verses:
    """Nestle 1904 (biblicalhumanities `morph/Nestle1904.csv`, one word per row; only the `text` column,
    which is the public-domain base text — the CC BY-SA XML markup is not used)."""
    words: dict = defaultdict(list)
    (name,) = arch.find(r'/morph/Nestle1904\.csv$')
    lines = arch.text(name).lstrip('﻿').splitlines()
    if not lines[0].startswith('BCV\ttext'):
        die(f'{name}: unexpected header')
    for line in lines[1:]:
        if not line.strip():
            continue
        bcv, text = line.split('\t')[:2]
        book, cv = bcv.rsplit(' ', 1)
        c, v = cv.split(':')
        words[(NESTLE_BOOKS[book], int(c), int(v))].append(text)
    return {k: clean_spaces(norm_greek(' '.join(w))) for k, w in words.items()}


def parse_tischendorf(arch: Archive) -> Verses:
    """Tischendorf 8th ed. 2.8 (word-per-line Unicode; corrected form, column 5). Where a verse occurs twice
    (John 7:53-8:11 is given unaccented, then accented), the later, accented form is kept."""
    out: Verses = {}
    names = [n for n in arch.find(r'/word-per-line/2\.8/Unicode/[^/]+\.txt$') if n.rsplit('/', 1)[1][:-4] in ROBINSON_BOOKS]
    if len(names) != 27:
        die(f'Tischendorf: {len(names)} books')
    for name in names:
        stem = name.rsplit('/', 1)[1][:-4]
        verses: dict = {}
        for line in arch.text(name).splitlines():
            f = line.split(' ')
            if len(f) < 5:
                continue
            cv, idx = f[1].split('.')
            c, v = (int(x) for x in cv.split(':'))
            if idx == '1':
                verses[(c, v)] = []
            verses[(c, v)].append(f[4])
        for (c, v), w in verses.items():
            t = clean_spaces(norm_greek(' '.join(w)))
            if t:
                out[(ROBINSON_BOOKS[stem], c, v)] = t
    return out


BETA = dict(zip('abgdezhyiklmnxoprstufcqw', 'αβγδεζηθικλμνξοπρστυφχψω'))
BETA['v'] = 'ς'


def beta_word(w: str) -> str:
    """Robinson's lowercase transliteration (y = θ, c = χ, x = ξ, q = ψ, v = final sigma) → Greek."""
    g = ''.join(BETA[ch] for ch in w)
    g = re.sub(r'ς(?=.)', 'σ', g)
    return re.sub(r'σ$', 'ς', g)


def parse_robinson_beta(arch: Archive, ext: str, keep_brackets: bool) -> Verses:
    """Robinson's unaccented transcriptions (byztxt `textonly/*.<ext>`): lowercase Beta code, verse lines
    `c:v text` with continuation lines. Book titles and subscriptions (bracketed) and alternative verse
    numbers like `[13:12]` are removed; Westcott-Hort keeps its own brackets `[ ]`, `[[ ]]`."""
    out: Verses = {}
    names = [n for n in arch.find(rf'/textonly/[^/]+\.{ext}$') if n.rsplit('/', 1)[1][: -len(ext) - 1] in ROBINSON_BOOKS]
    if len(names) != 27:
        die(f'{ext}: {len(names)} books')
    for name in names:
        stem = name.rsplit('/', 1)[1][: -len(ext) - 1]
        verses: dict = {}
        cur = None
        for line in arch.text(name, 'latin-1').splitlines():
            m = re.match(r'^\s*(\d+):(\d+)(?=\s|$)(.*)$', line)
            if m:
                cur = (int(m.group(1)), int(m.group(2)))
                verses.setdefault(cur, [])
                line = m.group(3)
            if cur is not None:
                verses[cur].append(line)
        for (c, v), lines in verses.items():
            t = ' '.join(lines)
            t = re.sub(r'\[\d+:\d+\]', ' ', t)
            t = re.sub(r'\[[^\]]*[A-Z][^\]]*\]', ' ', t)  # book titles in capitals
            t = t.replace('|', ' ')
            if not keep_brackets:
                t = re.sub(r'\[[^\]]*\]', ' ', t)  # subscriptions
            if re.search(r'[^a-z\s\[\]]', t):
                die(f'{name} {c}:{v}: unexpected characters in {t!r}')
            words = []
            for tok in t.split():
                m2 = re.match(r'^(\[*)([a-z]*)(\]*)$', tok)
                if not m2:
                    die(f'{name} {c}:{v}: token {tok!r}')
                words.append(m2.group(1) + beta_word(m2.group(2)) + m2.group(3))
            # Brackets standing alone attach to their neighbour word.
            text = re.sub(r'(\[+) ', r'\1', ' '.join(words))
            text = re.sub(r' (\]+)', r'\1', text)
            if re.search(r'[α-ω]', text):
                out[(ROBINSON_BOOKS[stem], c, v)] = text
    return out


# ---------------------------------------------------------------------------------------------
# Accents and punctuation for the unaccented transcriptions
#
# Robinson's transcriptions of Stephanus, Elzevir, Scrivener and Westcott-Hort are public domain but carry no
# accents, breathings, capitals or punctuation. A readable edition takes them over from public-domain accented
# texts of the same verse: the words of the verse are aligned with each donor in turn (longest matching
# blocks over the unaccented forms); a word that no donor has in this verse takes the most frequent accented
# form of the same letters anywhere in the donors; a word unknown to all donors stays unaccented. The letters
# of the edition are never changed: only marks, capitals and the punctuation after a word are added.

PUNCT_AFTER = set(',.·;:—')
WORD_RX = re.compile(r'^([^\ẁ-ͯ]*)([\ẁ-ͯ’]+)([^\ẁ-ͯ]*)$')


def gkey(word: str) -> str:
    s = unicodedata.normalize('NFD', word)
    s = re.sub(r'[̀-ͯ]', '', s).lower().replace('ς', 'σ')
    return re.sub(r'[^α-ω]', '', s)


def split_token(tok: str) -> tuple[str, str, str]:
    m = WORD_RX.match(tok)
    if not m:
        return tok, '', ''
    return m.group(1), m.group(2), m.group(3)


def pick(counter: dict) -> str:
    """Most frequent form, lower case preferred (capitals only for words never written in lower case)."""
    lower = {f: n for f, n in counter.items() if f[:1] == f[:1].lower()}
    return max((lower or counter).items(), key=lambda x: (x[1], x[0]))[0]


def to_canon(verses: Verses, versmap: dict) -> Verses:
    """Verses re-keyed to the KJV/Elzevir numbering of the canon (n:1 verses joined, 1:n on the first)."""
    out: dict = defaultdict(list)
    for (b, c, v), t in verses.items():
        target = versmap.get(b, {}).get(f'{c}:{v}', [f'{c}:{v}'])
        if target:
            tc, tv = map(int, target[0].split(':'))
            out[(b, tc, tv)].append(t)
    return {k: ' '.join(t) for k, t in out.items()}


class Donors:
    """Accented public-domain texts in canon numbering, plus the accented forms of every word, also in the
    context of the next/previous word (ἐν/ἕν, ἡ/ἤ, ὁ/ὅ and similar pairs depend on their neighbours)."""

    def __init__(self, texts: list[Verses]):
        self.texts = texts
        forms: dict = defaultdict(lambda: defaultdict(int))
        nxt: dict = defaultdict(lambda: defaultdict(int))
        prv: dict = defaultdict(lambda: defaultdict(int))
        for t in texts:
            for verse in t.values():
                cores = [c for _, c, _ in (split_token(tok) for tok in verse.split()) if c]
                ks = [gkey(c) for c in cores]
                for i, core in enumerate(cores):
                    forms[ks[i]][core] += 1
                    if i + 1 < len(cores):
                        nxt[(ks[i], ks[i + 1])][core] += 1
                    if i > 0:
                        prv[(ks[i - 1], ks[i])][core] += 1
        self.best = {k: pick(c) for k, c in forms.items()}
        self.next = {k: pick(c) for k, c in nxt.items()}
        self.prev = {k: pick(c) for k, c in prv.items()}

    def form(self, keys: list[str], i: int) -> str | None:
        k = keys[i]
        if i + 1 < len(keys) and (k, keys[i + 1]) in self.next:
            return self.next[(k, keys[i + 1])]
        if i > 0 and (keys[i - 1], k) in self.prev:
            return self.prev[(keys[i - 1], k)]
        return self.best.get(k)


def restore(target: Verses, donors: Donors, versmap: dict) -> tuple[Verses, dict]:
    """Accented text per verse of `target` (own numbering; `versmap` leads to the canon numbering of the donors)."""
    import difflib
    stats = {'aligned': 0, 'lexicon': 0, 'bare': 0}
    out: Verses = {}
    for ref, text in target.items():
        b, c, v = ref
        canon_ref = ref
        target_cv = versmap.get(b, {}).get(f'{c}:{v}')
        if target_cv:
            tc, tv = map(int, target_cv[0].split(':'))
            canon_ref = (b, tc, tv)
        toks = text.split()
        parts = [split_token(t) for t in toks]
        keys = [gkey(core) for _, core, _ in parts]
        result: list = [None] * len(toks)  # (core, punct_after)
        for d in donors.texts:
            dv = d.get(canon_ref)
            if not dv:
                continue
            dparts = [split_token(t) for t in dv.split()]
            dkeys = [gkey(core) for _, core, _ in dparts]
            sm = difflib.SequenceMatcher(None, keys, dkeys, autojunk=False)
            for blk in sm.get_matching_blocks():
                for i in range(blk.size):
                    a, b = blk.a + i, blk.b + i
                    if result[a] is None and keys[a]:
                        _, dcore, dtrail = dparts[b]
                        punct = ''.join(ch for ch in dtrail if ch in PUNCT_AFTER)
                        result[a] = (dcore, punct)
        words = []
        for i, (lead, core, trail) in enumerate(parts):
            if result[i] is not None:
                stats['aligned'] += 1
                acc, punct = result[i]
            elif donors.form(keys, i):
                stats['lexicon'] += 1
                acc, punct = donors.form(keys, i), ''
            else:
                stats['bare'] += 1
                acc, punct = core, ''
            if gkey(acc) != keys[i]:
                die(f'{ref}: restored form {acc!r} changes the letters of {core!r}')
            words.append(lead + acc + punct + trail)
        out[ref] = nfc(' '.join(words))
    return out, stats


# ---------------------------------------------------------------------------------------------
# Versification check against the canon (BSB = KJV numbering in the NT, Hebrew numbering in the OT
# after the website's BSB map)


def canon_verses(website: Path) -> tuple[set, dict]:
    """(book, c, v) of the BSB (canon) and its deviation map BSB → Hebrew, from the website checkout."""
    root = website / 'com/public/bibel-leser'
    cat = json.loads((root / 'ausgaben.json').read_text(encoding='utf-8'))
    bsb = next(e for e in cat if e['id'] == 'bsb')
    verses = set()
    for b in bsb['buecher']:
        for c in range(1, b['kapitel'] + 1):
            for row in json.loads((root / f"bsb/{b['code']}/{c}.json").read_text(encoding='utf-8')):
                verses.add((b['code'], c, row['v']))
    return verses, json.loads((root / 'bsb/versmap.json').read_text(encoding='utf-8'))


def check_versification(ed: dict, verses: Verses, versmap: dict, canon: set, bsb_map: dict) -> list[str]:
    """Verses whose number (after the edition's map) is neither a canon verse nor a Hebrew target of one."""
    hebrew_targets = {(b, *map(int, t.split(':'))) for b, m in bsb_map.items() for ts in m.values() for t in ts}
    remapped = {(b, *map(int, k.split(':'))) for b, m in bsb_map.items() for k in m}
    problems = []
    for (b, c, v) in sorted(verses, key=lambda k: (BOOK_CODES.index(k[0]), k[1], k[2])):
        targets = versmap.get(b, {}).get(f'{c}:{v}', [f'{c}:{v}'])
        for t in targets:
            tc, tv = map(int, t.split(':'))
            key = (b, tc, tv)
            if key in hebrew_targets or (key in canon and key not in remapped):
                continue
            problems.append(f'{b} {c}:{v}' + (f' → {t}' if t != f'{c}:{v}' else ''))
    return problems


# ---------------------------------------------------------------------------------------------
# Main

PARSERS = {
    'wlc': lambda arch, ed: parse_wlc(arch),
    'rp': lambda arch, ed: parse_rp(arch, ed['rp_edition']),
    'nestle': lambda arch, ed: parse_nestle(arch),
    'tischendorf': lambda arch, ed: parse_tischendorf(arch),
    'robinson-beta': lambda arch, ed: parse_robinson_beta(arch, ed['beta_ext'], ed.get('keep_brackets', False)),
}


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--cache', type=Path, required=True, help='download directory (one subdirectory per source)')
    ap.add_argument('--out', type=Path, required=True, help='output directory for studio-pack --source-texts')
    ap.add_argument('--download', action='store_true', help='download missing sources')
    ap.add_argument('--website', type=Path, help='website checkout: checks the versification against the canon (BSB)')
    ap.add_argument('--only', help='comma-separated edition ids')
    a = ap.parse_args()

    manifest = json.loads((HERE / 'manifest.json').read_text(encoding='utf-8'))
    sources = {s['id']: s for s in manifest['sources']}
    editions = manifest['editions']
    if a.only:
        wanted = set(a.only.split(','))
        editions = [e for e in editions if e['id'] in wanted or any(e['id'] in x.get('donors', []) for x in editions if x['id'] in wanted)]

    archives: dict[str, Archive] = {}

    def archive(sid: str) -> Archive:
        if sid not in archives:
            archives[sid] = Archive(fetch(sources[sid], a.cache, a.download))
        return archives[sid]

    texts: dict[str, Verses] = {}
    for ed in editions:
        verses = PARSERS[ed['parser']](archive(ed['source']), ed)
        # Verses an edition prints apart that belong to another verse (Nestle's shorter ending of Mark, 16:99).
        for src_ref, dst_ref in ed.get('merge', {}).items():
            sb, scv = src_ref.split(' ')
            db, dcv = dst_ref.split(' ')
            s = (sb, *map(int, scv.split(':')))
            d = (db, *map(int, dcv.split(':')))
            if s in verses:
                verses[d] = verses[d] + ' ' + verses.pop(s)
        texts[ed['id']] = verses
    by_id = {e['id']: e for e in editions}
    for ed in editions:
        if ed.get('donors'):
            donors = Donors([to_canon(texts[d], by_id[d].get('versmap', {})) for d in ed['donors']])
            texts[ed['id']], ed['restored'] = restore(texts[ed['id']], donors, ed.get('versmap', {}))
            s = ed['restored']
            total = sum(s.values())
            print(f"  {ed['id']}: accents from aligned donors {s['aligned'] / total:.2%}, from donor forms {s['lexicon'] / total:.2%}, bare {s['bare']}")

    canon = bsb_map = None
    if a.website:
        canon, bsb_map = canon_verses(a.website)

    a.out.mkdir(parents=True, exist_ok=True)
    catalogue = []
    failed = False
    for ed in editions:
        if a.only and ed['id'] not in a.only.split(','):
            continue
        verses = texts[ed['id']]
        versmap = ed.get('versmap', {})
        if canon is not None:
            problems = check_versification(ed, verses, versmap, canon, bsb_map)
            if problems:
                print(f"  {ed['id']}: {len(problems)} verses outside the canon: {', '.join(problems[:12])}")
                failed |= len(problems) > ed.get('allow_outside_canon', 0)
        catalogue.append(write_edition(a.out, ed, verses, versmap))
        ed['verses'] = len([t for t in verses.values() if t.strip()])
        print(f"  ✓ {ed['id']}: {ed['verses']} verses, {sum(b['kapitel'] for b in catalogue[-1]['buecher'])} chapters")
    if failed:
        die('versification check failed')
    (a.out / 'ausgaben.json').write_text(json.dumps(catalogue, ensure_ascii=False, indent=1), encoding='utf-8')
    record = {'sources': list(sources.values()), 'editions': editions}
    (a.out / 'manifest.json').write_text(json.dumps(record, ensure_ascii=False, indent=1), encoding='utf-8')
    print(f'→ {a.out}')


if __name__ == '__main__':
    main()
