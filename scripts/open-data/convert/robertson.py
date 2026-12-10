"""Robertson, A Harmony of the Gospels (1922), PG #36264 -> pericope table.

usage: python3 -I scripts/robertson.py raw/robertson/pg36264.txt out/harmonie/robertson.tsv

Source of rows: the book's "ANALYTICAL OUTLINE OF THE HARMONY".
Cross-check: the book's "TABLE FOR FINDING ANY PASSAGE IN THE HARMONY"
(verse sets per gospel and section are compared; differences reported).
"""
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from osisref import COUNTS, book, osis_range, validate  # noqa: E402

GOSPEL_COL = {"Matt": "mt", "Mark": "mk", "Luke": "lk", "John": "jn"}
REF_START = re.compile(r"^\s*(?:[1-3] )?(Matt|Mark|Luke|John|Acts|Cor)\.? \d")


def parse_refs(text):
    """'Mark 1:14; Matt. 4:12; Luke 3:19-20; 4:14' -> [(osis_book,c1,v1,c2,v2)]"""
    out, cur = [], None
    for tok in text.rstrip(". ").split(";"):
        tok = tok.strip().rstrip(".")
        m = re.match(r"^((?:[1-3] )?[A-Z][a-z]+\.?)\s+(.*)$", tok)
        if m:
            cur = book(m.group(1))
            tok = m.group(2)
        if cur is None:
            raise ValueError(f"no book in {text!r}")
        chap = None
        for piece in tok.split(","):
            piece = piece.strip()
            m = re.fullmatch(r"(?:(\d+):)?(\d+)(?:-(?:(\d+):)?(\d+))?", piece)
            if not m:
                raise ValueError(f"cannot parse {piece!r} in {text!r}")
            c1, a, c2, b = m.groups()
            if c1 is None and chap is None:          # "John 21", "Matt. 5-7"
                last = int(b) if b else int(a)
                out.append((cur, int(a), 1, last, COUNTS[(cur, last)]))
                continue
            chap = int(c1) if c1 else chap
            end_c = int(c2) if c2 else chap
            out.append((cur, chap, int(a), end_c, int(b) if b else int(a)))
            chap = end_c
    return out


def verses(r):
    b, c1, v1, c2, v2 = r
    s, c, v = set(), c1, v1
    while (c, v) <= (c2, v2):
        s.add((b, c, v))
        v += 1
        if v > COUNTS[(b, c)]:
            c, v = c + 1, 1
    return s


def merge(ranges):
    """Merge contiguous/overlapping ranges of one book, keep order of first use."""
    out = []
    for r in ranges:
        if r in out:
            continue
        if out:
            b, c1, v1, c2, v2 = out[-1]
            nxt = (c2, v2 + 1) if v2 < COUNTS[(b, c2)] else (c2 + 1, 1)
            if (r[1], r[2]) == nxt or (c1, v1) <= (r[1], r[2]) <= (c2, v2):
                out[-1] = (b, c1, v1, *max((c2, v2), (r[3], r[4])))
                continue
        out.append(r)
    return out


def fmt(ranges):
    """Whole chapters are written as chapter refs (John.21, Matt.24-Matt.25)."""
    out = []
    for b, c1, v1, c2, v2 in ranges:
        whole = v1 == 1 and v2 == COUNTS[(b, c2)]
        out.append(osis_range(b, c1, None, c2) if whole else osis_range(b, c1, v1, c2, v2))
    return ";".join(out)


def main(src, dst):
    lines = open(src, encoding="utf-8").read().splitlines()
    a = lines.index("ANALYTICAL OUTLINE OF THE HARMONY")
    t = lines.index("TABLE FOR FINDING ANY PASSAGE IN THE HARMONY", a)
    sections, part, sec = [], "", None
    in_title, buf = False, ""
    for ln in lines[a + 1:t]:
        s = ln.strip()
        if s.startswith("PART "):
            part, sec, in_title = s, None, "part"
            continue
        if in_title == "part" and s and s.isupper() and not s.startswith("SECTIONS"):
            part += " " + s                      # wrapped PART heading
            continue
        m = re.match(r"^Sect\. (\d+[ab]?): (.*)$", s)
        if m:
            sec = {"no": m.group(1), "part": part, "title": m.group(2), "refs": []}
            sections.append(sec)
            in_title = "sect"
            continue
        if sec is None or not s:
            in_title = False if in_title == "sect" else in_title
            continue
        if in_title == "sect" and s.isupper() and not REF_START.match(ln):
            sec["title"] += " " + s
            continue
        in_title = False
        if buf or REF_START.match(ln) or re.match(r"^\s*\d+:\d", ln):
            buf += " " + s                       # ref lines may wrap
            if buf.endswith("."):
                sec["refs"].extend(parse_refs(buf.strip()))
                buf = ""
    # ---- finding table (cross-check) ----
    table, gospel = {}, None
    end = next(i for i in range(t, len(lines)) if lines[i].startswith("NOTE:--"))
    for ln in lines[t:end]:
        if ln.strip() in ("MARK", "MATTHEW", "LUKE", "JOHN"):
            gospel = book(ln.strip().title())
            continue
        for cell in ln.split("||"):
            f = [x.strip() for x in cell.split("|")]
            if len(f) == 3 and re.fullmatch(r"\d+(, \d+)*", f[0]) and \
                    re.fullmatch(r"\d+[ab]?", f[2]):
                if f[1] == "...":                # whole chapter(s), e.g. "24, 25"
                    rs = [r for c in f[0].split(", ") for r in parse_refs(f"{gospel} {c}")]
                else:
                    first, *rest = f[1].split(",")
                    rs = parse_refs(f"{gospel} {f[0]}:{first.strip()}" +
                                    "".join("," + x for x in rest))
                for r in rs:
                    table.setdefault((gospel, f[2]), set()).update(verses(r))
    # ---- write + validate ----
    cols = ["section_no", "part", "section_title", "mt", "mk", "lk", "jn", "other"]
    rows, anomalies = [], []
    outline_sets = {}
    for s in sections:
        by = {k: [] for k in ("mt", "mk", "lk", "jn", "other")}
        for r in s["refs"]:
            by[GOSPEL_COL.get(r[0], "other")].append(r)
            if r[0] in GOSPEL_COL:
                outline_sets.setdefault((r[0], s["no"]), set()).update(verses(r))
        row = {"section_no": s["no"], "part": s["part"], "section_title": s["title"]}
        for k, rs in by.items():
            row[k] = fmt(merge(rs) if k != "other" else rs)
            for p in validate(row[k]):
                anomalies.append(f"sect {s['no']}: {p}")
        if not s["refs"]:
            anomalies.append(f"sect {s['no']}: no references")
        rows.append(row)
    for key in sorted(set(table) | set(outline_sets), key=str):
        x, y = outline_sets.get(key, set()), table.get(key, set())
        if x != y:
            anomalies.append(f"finding-table differs {key[0]} sect {key[1]}: "
                             f"outline-only {len(x - y)} v, table-only {len(y - x)} v "
                             f"e.g. {sorted(x ^ y)[:2]}")
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    with open(dst, "w", encoding="utf-8") as f:
        f.write("\t".join(cols) + "\n")
        for r in rows:
            f.write("\t".join(r[c] for c in cols) + "\n")
    print(f"sections: {len(rows)}")
    print(f"anomalies: {len(anomalies)}")
    for x in anomalies:
        print("  " + x)


if __name__ == "__main__":
    main(*sys.argv[1:3])
