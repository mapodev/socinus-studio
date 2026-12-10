"""Nave's Topical Bible from the CrossWire SWORD module (zLD driver, TEI markup) to TSV/JSONL.

Usage: python3 -I scripts/nave.py <module-dir containing modules/lexdict/zld/nave> <out-dir>
Outputs:
- nave.jsonl: one topic per line {"topic", "see_also": [...], "html"} (html reduced to b/i/a data-osis)
- nave-stellen.tsv: topic, subtopic (text of the line before the references, trimmed), osis
"""
import html
import json
import re
import struct
import sys
import zlib
from pathlib import Path

SRC, OUT = Path(sys.argv[1]) / "modules/lexdict/zld/nave", Path(sys.argv[2])
OUT.mkdir(parents=True, exist_ok=True)


def read_zld(base):
    idx = (base / "dict.idx").read_bytes()
    dat = (base / "dict.dat").read_bytes()
    zdx = (base / "dict.zdx").read_bytes()
    zdt = (base / "dict.zdt").read_bytes()
    blocks = {}

    def block(n):
        if n not in blocks:
            off, size = struct.unpack_from("<II", zdx, n * 8)
            raw = zlib.decompress(zdt[off:off + size])
            count = struct.unpack_from("<I", raw, 0)[0]
            ents = [struct.unpack_from("<II", raw, 4 + i * 8) for i in range(count)]
            blocks[n] = [raw[o:o + s] for o, s in ents]
        return blocks[n]

    for i in range(len(idx) // 8):
        off, size = struct.unpack_from("<II", idx, i * 8)
        rec = dat[off:off + size]
        key, _, rest = rec.partition(b"\n")
        key = key.rstrip(b"\r").decode("utf-8", "replace")
        if len(rest) < 8:
            continue
        bnum, enum = struct.unpack_from("<II", rest, 0)
        text = block(bnum)[enum].rstrip(b"\0").decode("utf-8", "replace")
        yield key, text


OSIS = re.compile(r"^[1-4A-Za-z]+\.\d+(\.\d+)?(-[1-4A-Za-z]+\.\d+(\.\d+)?)?$")


def simplify(tei):
    t = re.sub(r'<ref[^>]*osisRef="([^"]+)"[^>]*>(.*?)</ref>',
               lambda m: f'<a data-osis="{html.escape(m.group(1))}">{m.group(2)}</a>'
               if all(OSIS.match(x) for x in m.group(1).split()) else m.group(2), tei, flags=re.S)
    t = re.sub(r'<ref[^>]*target="([^"]+)"[^>]*>(.*?)</ref>',
               lambda m: f'<a data-topic="{html.escape(m.group(1).split(":")[-1])}">{m.group(2)}</a>', t, flags=re.S)
    t = re.sub(r"<lb\s*/>", "<br>", t)
    t = re.sub(r"<(?!/?(?:b|i|br|a)\b)[^>]*>", "", t)
    return t.strip()


def main():
    topics, rows = [], []
    for key, tei in read_zld(SRC):
        h = simplify(tei)
        see = re.findall(r'data-topic="([^"]+)"', h)
        topics.append({"topic": key, "see_also": see, "html": h})
        for line in re.split(r"<br>|\n", h):
            refs = re.findall(r'data-osis="([^"]+)"', line)
            if not refs:
                continue
            label = re.sub(r"<[^>]+>", "", line.split("<a data-osis", 1)[0])
            label = re.sub(r"\s+", " ", html.unescape(label)).strip(" -,;:.→")
            for r in refs:
                for one in r.split():
                    rows.append((key, label[:200], one))
    with open(OUT / "nave.jsonl", "w", encoding="utf-8") as f:
        for t in topics:
            f.write(json.dumps(t, ensure_ascii=False) + "\n")
    with open(OUT / "nave-stellen.tsv", "w", encoding="utf-8") as f:
        f.write("topic\tsubtopic\tosis\n")
        for r in rows:
            f.write("\t".join(x.replace("\t", " ") for x in r) + "\n")
    print("topics", len(topics), "topic-ref rows", len(rows), "distinct topics with refs",
          len({r[0] for r in rows}))


if __name__ == "__main__":
    main()
