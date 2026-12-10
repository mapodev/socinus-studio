#!/usr/bin/env python3
"""Normalises the open datasets for `studio-pack --open-data <out>` (open.sqlite, ADR 0006): the full
lexica and the study datasets of the atlas, the harmonies, Nave and the OT quotations.

Every raw file is pinned in `manifest.json` next to this script (URL at a fixed commit, SHA-256,
size). Downloads are untrusted data: they land in `--cache` under the manifest's relative path,
the checksum must match before anything is parsed, XML is read without DTDs or entities, and the
output HTML keeps only a small tag set that the app converts to its own rich text again.

Usage (stdlib only, run isolated):
    python3 -I scripts/open-data/build.py --cache <dir> --out <dir> [--download]

`--cache` may be an existing raw folder with the same layout (`step-lex/`, `abbott-smith/`,
`bdb-aquifer/`, `bdb-aquifer-aram/`, `bdb/`, `openbible-geo/`, `natural-earth/`, `nave/`, `robertson/`,
`toy/`).

Output (`<out>/lexika/`), one JSON object per line, Strong numbers without leading zeros:
    abbott-smith.jsonl  {strong, lemma, nt_occurrences, html}
    lsj.jsonl           {estrong, dstrong, ustrong, strong, lemma, translit, morph, gloss, html}
    bdb.jsonl           {bdb, lang, headword, strong, html}          (BibleAquifer, one root article)
    bdb-oshb.jsonl      {bdb, strong, lang, headword, type, status, html}  (abridged, Strong bridge)
    manifest.json       copy of the manifest with the verified checksums and entry counts

Study datasets (converters in `convert/`, run isolated; hand transcriptions in `handdata/`):
    atlas/orte.tsv, atlas/ort-verse.tsv   OpenBible.info places (points only, best identification)
    atlas/grundkarte.geojson              Natural Earth land, coast, lakes, rivers (clipped, 0.01°)
    atlas/socinian-places.tsv             21 Socinian places (copy of handdata/, Wikidata coordinates)
    nave/nave.jsonl, nave/nave-stellen.tsv   Nave's Topical Bible (SWORD module, zLD read directly)
    harmonie/robertson.tsv                Robertson, A Harmony of the Gospels (1922)
    parallelen/sam-kon-chr.tsv            Crockett, Samuel/Kings ↔ Chronicles (1897), hand transcription
    zitate/at-im-nt.tsv                   OT quotations in the NT: Swete (1900, hand transcription) + Toy (1884)
"""

from __future__ import annotations

import argparse
import hashlib
import html
import json
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.request
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

HERE = Path(__file__).resolve().parent


def die(msg: str) -> None:
    print(f'error: {msg}', file=sys.stderr)
    sys.exit(1)


def fetch(src: dict, cache: Path, download: bool) -> bytes:
    """The verified bytes of a manifest source."""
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
    return ET.fromstring(data)


def local(tag: str) -> str:
    return tag.rsplit('}', 1)[-1]


def strong_norm(s: str) -> str | None:
    m = re.fullmatch(r'([GH])0*(\d+)([A-Za-z]?)', s.strip())
    return f'{m.group(1)}{int(m.group(2))}{m.group(3)}' if m else None


def to_html(el: ET.Element, rules: dict) -> str:
    """XML element → small HTML: tags mapped by `rules` (tag name, callable, 'drop' or nothing)."""
    out: list[str] = []

    def walk(e: ET.Element) -> None:
        rule = rules.get(local(e.tag), '')
        if rule == 'drop':
            out.append(html.escape(e.tail or ''))
            return
        if callable(rule):
            o, c = rule(e)
        elif rule:
            o, c = f'<{rule}>', f'</{rule.split()[0]}>'
        else:
            o = c = ''
        out.append(o + html.escape(e.text or ''))
        for ch in e:
            walk(ch)
        out.append(c + html.escape(e.tail or ''))

    out.append(html.escape(el.text or ''))
    for ch in el:
        walk(ch)
    return re.sub(r'\s+', ' ', ''.join(out)).strip()


def ref_rule(attr: str):
    def r(e: ET.Element):
        osis = e.get(attr, '')
        if not re.fullmatch(r'[1-3A-Za-z]+\.\d+(\.\d+)?(-[1-3A-Za-z]+\.\d+(\.\d+)?)?', osis):
            return '', ''
        return f'<a data-osis="{html.escape(osis)}">', '</a>'
    return r


def lang_rule(e: ET.Element):
    lang = e.get('{http://www.w3.org/XML/1998/namespace}lang', '')
    return (f'<span lang="{html.escape(lang)}">', '</span>') if lang else ('', '')


def sense_rule(e: ET.Element):
    return f'<div data-n="{html.escape(e.get("n", ""))}">', '</div>'


def abbott_smith(data: dict[str, bytes]) -> list[dict]:
    root = parse_xml(data['abbott-smith'], 'abbott-smith')
    rules = {'orth': 'b', 'gloss': 'b', 'emph': 'i', 'foreign': lang_rule, 'ref': ref_rule('osisRef'), 'sense': sense_rule,
             'lb': 'drop', 'pb': 'drop', 'note': 'drop'}
    rows = []
    for e in root.iter():
        if local(e.tag) != 'entry':
            continue
        lemma, _, strongs = (e.get('n') or '').partition('|')
        occ = next((n.text for n in e.iter() if local(n.tag) == 'note' and n.get('type') == 'occurrencesNT'), None)
        rows.append({'strong': [s for s in (strong_norm(x) for x in strongs.split('|') if x) if s], 'lemma': lemma,
                     'nt_occurrences': int(occ) if occ and occ.isdigit() else None, 'html': to_html(e, rules)})
    return rows


def lsj(data: dict[str, bytes]) -> list[dict]:
    rows = []
    for sid in ('tflsj-main', 'tflsj-extra'):
        for line in data[sid].decode('utf-8-sig').splitlines():
            c = line.split('\t')
            if len(c) < 8 or not re.fullmatch(r'G\d+[A-Za-z]?', c[0]):
                continue
            body = re.sub(r'<a href="javascript:void\(0\)" title="([^"]*)">(.*?)</a>', r'<span class="lsj-ref" title="\1">\2</span>', c[7])
            body = re.sub(r'</?Level\d>', '', body)
            rows.append({'estrong': c[0], 'dstrong': c[1].strip(), 'ustrong': c[2].strip(),
                         'strong': [strong_norm(re.sub(r'[A-Za-z]$', '', c[0]))], 'lemma': c[3], 'translit': c[4],
                         'morph': c[5], 'gloss': c[6], 'html': body})
    return rows


def bdb_aquifer(data: dict[str, bytes], sources: list[dict]) -> list[dict]:
    rows = []
    for src in sources:
        if not src['id'].startswith('bdb-aquifer'):
            continue
        lang = 'arc' if src['id'].startswith('bdb-aquifer-aram') else 'heb'
        for a in json.loads(data[src['id']].decode('utf-8')):
            c = re.sub(r'<style>.*?</style>', '', a['content'], flags=re.S)
            c = re.sub(r'<script.*?</script>', '', c, flags=re.S | re.I).strip()
            strongs = sorted({f'H{int(x)}' for x in re.findall(r'class="strongs-number">(\d+)<', c)}, key=lambda s: int(s[1:]))
            rows.append({'bdb': a['content_id'], 'lang': lang, 'headword': a.get('title'), 'strong': strongs, 'html': c})
    return rows


def bdb_oshb(data: dict[str, bytes]) -> list[dict]:
    idx = parse_xml(data['oshb-lexicalindex'], 'LexicalIndex.xml')
    bdb2strong: dict[str, list[str]] = {}
    for e in idx.iter():
        if local(e.tag) == 'xref' and e.get('bdb') and e.get('strong'):
            bdb2strong.setdefault(e.get('bdb'), []).extend(f'H{s}' for s in e.get('strong').split())
    root = parse_xml(data['oshb-browndriverbriggs'], 'BrownDriverBriggs.xml')
    rules = {'w': lambda e: ('<span lang="he">', '</span>'), 'def': 'b', 'pos': 'i', 'em': 'i', 'ref': ref_rule('r'), 'sense': sense_rule,
             'status': 'drop', 'foreign': lang_rule, 'stem': 'b', 'asp': 'i'}
    rows = []
    for part in root:
        lang = part.get('{http://www.w3.org/XML/1998/namespace}lang', '')
        for e in part.iter():
            if local(e.tag) != 'entry':
                continue
            st = next((s for s in e if local(s.tag) == 'status'), None)
            head = next((w.text for w in e if local(w.tag) == 'w'), None)
            rows.append({'bdb': e.get('id'), 'strong': sorted(set(bdb2strong.get(e.get('id'), []))), 'lang': lang, 'headword': head,
                         'type': e.get('type'), 'status': st.text if st is not None else None, 'html': to_html(e, rules)})
    return rows


def run(script: str, *args: Path) -> None:
    """Runs a converter of `convert/` isolated (`-I`); its arguments are verified files or outputs."""
    r = subprocess.run([sys.executable, '-I', str(HERE / 'convert' / script), *map(str, args)], capture_output=True, text=True)
    if r.returncode != 0:
        die(f'{script}: {r.stderr.strip()[-2000:]}')
    for line in r.stdout.strip().splitlines():
        print(f'  {script}: {line}')


def unzip_safe(data: bytes, dest: Path) -> None:
    """Extracts a verified zip without leaving `dest` (no absolute paths, no `..`)."""
    import io
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        for info in z.infolist():
            target = (dest / info.filename).resolve()
            if not str(target).startswith(str(dest.resolve()) + '/') and target != dest.resolve():
                die(f'zip entry outside the target: {info.filename}')
        z.extractall(dest)


def study(data: dict[str, bytes], sources: list[dict], cache: Path, out: Path) -> None:
    """The study datasets: atlas, Nave, the two harmonies and the OT quotations."""
    path = {s['id']: cache / s['file'] for s in sources}
    run('atlas.py', cache, out / 'atlas')
    shutil.copyfile(HERE / 'handdata' / 'socinian-places.tsv', out / 'atlas' / 'socinian-places.tsv')
    with tempfile.TemporaryDirectory() as tmp:
        unzip_safe(data['nave-sword'], Path(tmp))
        run('nave.py', Path(tmp), out / 'nave')
    run('robertson.py', path['robertson-pg36264'], out / 'harmonie' / 'robertson.tsv')
    run('crockett.py', HERE / 'handdata' / 'crockett_transkription.tsv', out / 'parallelen' / 'sam-kon-chr.tsv')
    run('zitate.py', HERE / 'handdata' / 'swete_transkription.tsv', path['toy-quotations'], HERE / 'convert' / 'mt_kjv_diff.tsv',
        out / 'zitate' / 'at-im-nt.tsv')


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--cache', type=Path, required=True, help='raw files (manifest paths below it)')
    ap.add_argument('--out', type=Path, required=True, help='output directory for studio-pack --open-data')
    ap.add_argument('--download', action='store_true', help='download missing sources')
    a = ap.parse_args()

    manifest = json.loads((HERE / 'manifest.json').read_text(encoding='utf-8'))
    sources = manifest['sources']
    data = {s['id']: fetch(s, a.cache, a.download) for s in sources}
    out = a.out / 'lexika'
    out.mkdir(parents=True, exist_ok=True)
    counts = {}
    for name, rows in (('abbott-smith', abbott_smith(data)), ('lsj', lsj(data)), ('bdb', bdb_aquifer(data, sources)), ('bdb-oshb', bdb_oshb(data))):
        with open(out / f'{name}.jsonl', 'w', encoding='utf-8') as f:
            for r in rows:
                f.write(json.dumps(r, ensure_ascii=False) + '\n')
        counts[name] = len(rows)
        print(f'  {name}: {len(rows)} entries')
    study(data, sources, a.cache, a.out)
    manifest['counts'] = counts
    (a.out / 'manifest.json').write_text(json.dumps(manifest, indent=1, ensure_ascii=False), encoding='utf-8')


if __name__ == '__main__':
    main()
