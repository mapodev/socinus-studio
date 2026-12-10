"""Crockett, A Harmony of the Books of Samuel, Kings, and Chronicles (1897)
-> Sam/Kgs <-> Chr parallel table.

usage: python3 -I scripts/crockett.py scripts/crockett_transkription.tsv out/parallelen/sam-kon-chr.tsv

Input is a manual transcription (read from the archive.org page images, since the
djvu OCR scrambles the multi-column layout). References are kept in Crockett's
printed notation there; this script converts them to OSIS:
  * half-verse letters (14a, 20b, 11c) are dropped -> whole verse (noted per row)
  * [brackets] (= "passage repeated from another section") are dropped (noted)
  * Appendix rows (id "App ...") with the same id as an outline row are merged:
    their Sam/Kgs and Chr refs must agree with the outline row (second witness),
    their extra book (Psalms, Isaiah, Jeremiah, ...) goes to "other".
"""
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from osisref import book, osis_range, validate  # noqa: E402

# printed errors in the source, corrected (documented in the row notes)
FIX = {"Isaiah 39:1-9": ("Isaiah 39:1-8", "source prints Isa 39:1-9 (chapter has 8 verses)")}

NAME = re.compile(r"^((?:[1-3] )?[A-Z][a-z]+\.?)\s+(.*)$")


def to_osis(text, notes):
    out, cur = [], None
    if text in FIX:
        text, why = FIX[text]
        notes.add(why)
    if "[" in text:
        notes.add("bracketed (repeated) passage")
    if re.search(r"\d[a-d]\b", text):
        notes.add("half-verse letters dropped")
    for tok in filter(None, (t.strip() for t in text.split(";"))):
        tok = tok.replace("[", "").replace("]", "")
        m = NAME.match(tok)
        if m:
            cur = book(m.group(1))
            tok = m.group(2)
            if cur is None:
                raise ValueError(f"unknown book in {text!r}")
        chap = None
        for piece in (p.strip() for p in tok.split(",")):
            piece = re.sub(r"(?<=\d)[a-d]\b", "", piece)
            m = re.fullmatch(r"(?:(\d+):)?(\d+)(?:-(?:(\d+):)?(\d+))?", piece)
            if not m:
                raise ValueError(f"cannot parse {piece!r} in {text!r}")
            c1, a, c2, b = m.groups()
            if c1 is None and chap is None:
                raise ValueError(f"verse without chapter in {text!r}")
            chap = int(c1) if c1 else chap
            end_c = int(c2) if c2 else chap
            rng = [cur, chap, int(a), end_c, int(b) if b else int(a)]
            prev = out[-1] if out else None
            if prev and prev[0] == cur and prev[3] == chap and prev[4] + 1 == rng[2]:
                prev[3:] = rng[3:]                # 8:3, 4 -> 8:3-4 (keeps print order)
            elif not any(o[0] == cur and (o[1], o[2]) <= (rng[1], rng[2]) and
                         (rng[3], rng[4]) <= (o[3], o[4]) for o in out):
                out.append(rng)                   # skip 24b after 23-24a etc.
            chap = end_c
    return ";".join(osis_range(*r) for r in out)


def main(src, dst):
    rows, order, anomalies = {}, [], []
    with open(src, encoding="utf-8") as f:
        lines = [ln.rstrip("\n") for ln in f if not ln.startswith("#")]
    header = lines[0].split("\t")
    for ln in lines[1:]:
        r = dict(zip(header, ln.split("\t")))
        notes = set()
        for k in ("kings_sam", "chron", "other"):
            r[k] = to_osis(r[k], notes)
            for p in validate(r[k]):
                anomalies.append(f"{r['id']}: {p}")
        r["notes"] = notes
        app = r["id"].startswith("App ")
        key = r["id"][4:] if app else r["id"]
        if app and key in rows:                       # second witness
            base = rows[key]
            for k in ("kings_sam", "chron"):
                if not set(r[k].split(";")) <= set(base[k].split(";")):
                    anomalies.append(f"{key}: appendix {k} {r[k]} != outline {base[k]}")
            base["other"] = r["other"]
            base["source_page"] += f"; app. {r['source_page']}"
            base["notes"] |= notes | {"appendix agrees"}
            continue
        r["id"] = key
        if key in rows:
            anomalies.append(f"duplicate id {key}")
        rows[key] = r
        order.append(key)
    cols = ["id", "title", "kings_sam", "chron", "other", "source_page", "checked", "notes"]
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    with open(dst, "w", encoding="utf-8") as f:
        f.write("\t".join(cols) + "\n")
        for k in order:
            r = rows[k]
            r["checked"] = "yes"          # every row was read from the page image
            r["notes"] = "; ".join(sorted(r["notes"]))
            f.write("\t".join(r[c] for c in cols) + "\n")
    both = sum(1 for k in order if rows[k]["kings_sam"] and rows[k]["chron"])
    print(f"rows: {len(order)} (Sam/Kgs+Chr: {both}, with other: "
          f"{sum(1 for k in order if rows[k]['other'])})")
    print(f"anomalies: {len(anomalies)}")
    for a in anomalies:
        print("  " + a)


if __name__ == "__main__":
    main(*sys.argv[1:3])
