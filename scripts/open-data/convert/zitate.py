"""OT quotations in the NT: Swete (1900) table, cross-checked with Toy (1884).

usage: python3 -I scripts/zitate.py scripts/swete_transkription.tsv \
           raw/toy/quotationsinnewt00toycuoft_djvu.txt scripts/mt_kjv_diff.tsv \
           out/zitate/at-im-nt.tsv

Swete: manual transcription of his "Table of O.T. passages quoted in the N.T."
(pp. 382-386). Swete cites the OT by LXX name and numbering (Regn., LXX Psalter,
LXX Jeremiah). One output row per (NT passage, OT passage).
Toy: the section headers of his book ("MATT. ii. 15: Hos. xi. 1."), taken from
the archive.org OCR; Toy cites the OT in Hebrew (MT) numbering, A.V. in parens.

Versification of the output:
  ot_osis    English/KJV versification (Swete LXX -> MT -> KJV; Toy MT -> KJV)
  ot_mt_osis MT (Hebrew) numbering, only where it differs from ot_osis
  lxx_osis   LXX (Rahlfs-style) numbering, only where it differs from ot_osis
LXX Psalter -> MT: 1-8 same; 9 = 9+10 (9:22-39 = 10:1-18); 10-112 = +1;
113 = 114+115 (113:9-26 = 115:1-18); 114 = 116:1-9; 115 = 116:10-19;
116-145 = +1; 146 = 147:1-11; 147 = 147:12-20; 148-150 same.
Swete's Psalm verse numbers count the superscription (= MT verse numbers),
except a few cases listed in PS_FIX (checked against Toy and the NT wording).
MT -> KJV uses mt_kjv_diff.tsv (exported from the app's Hebrew versification map).
"""
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from osisref import COUNTS, book, osis_range, roman, validate  # noqa: E402

LXX_BOOK = {"1regn": "1Sam", "2regn": "2Sam", "3regn": "1Kgs", "4regn": "2Kgs",
            "2esdr": "Neh", "jos": "Josh"}
# (LXX ch, first v, last v) as printed by Swete -> (MT ch, first v, last v)
PS_FIX = {(8, 2, 2): (8, 3, 3), (8, 7, 9): (8, 5, 7), (43, 22, 22): (44, 23, 23),
          (33, 20, 20): (34, 21, 21)}
# Swete cites these by LXX numbering, the English/MT reference differs
OT_FIX = {("Exod", 21, 16): ("Exod", 21, 17)}


def obook(name):
    k = name.strip().rstrip(".").replace(" ", "").lower()
    return LXX_BOOK.get(k) or book(name)


def lxx_ps_to_mt(c, v):
    if c <= 8 or c >= 148:
        return c, v
    if c == 9:
        return (9, v) if v <= 21 else (10, v - 21)
    if 10 <= c <= 112 or 116 <= c <= 145:
        return c + 1, v
    if c == 113:
        return (114, v) if v <= 8 else (115, v - 8)
    if c == 114:
        return 116, v
    if c == 115:
        return 116, v + 9
    if c == 146:
        return 147, v
    return 147, v + 11                      # 147


def load_diff(path):
    m = {}
    with open(path, encoding="utf-8") as f:
        next(f)
        for ln in f:
            hb, hc, hv, kb, kc, kv, _ = ln.rstrip("\n").split("\t")
            m.setdefault((hb, int(hc), int(hv)), (kb, int(kc), int(kv)))
    return m


DIFF, INV = {}, {}


def mt_to_kjv(b, c, v):
    kb, kc, kv = DIFF.get((b, c, v), (b, c, v))
    if kv == 0:                              # superscription -> verse 1
        kv = 1
    return kb, kc, kv


# ---------- reference parsing (roman chapter, arabic verse) ----------
ITEM = re.compile(r"^(?:(?P<book>(?:[1-4] )?[A-Z][A-Za-z]+\.?) +)?"
                  r"(?:(?P<ch>[ivxlc]+)\. *)?(?P<v>\d+)[a-d]?"
                  r"(?:\s*(?:—|-)\s*(?P<v2>\d+))?(?P<f>\s*ff?\.)?"
                  r"(?P<q>\s*\(\?\))?$")


def parse_list(text, bookfn, cur_book=None, cur_ch=None):
    """'Mt. v. 21, 27, xv. 4—6, Mc. vii. 10' -> [(book, ch, v1, v2, flags)]"""
    out = []
    for item in (x.strip() for x in text.split(",")):
        if not item:
            continue
        m = ITEM.match(item)
        if not m:
            raise ValueError(f"cannot parse {item!r} in {text!r}")
        if m.group("book"):
            cur_book = bookfn(m.group("book"))
            if cur_book is None:
                raise ValueError(f"unknown book {m.group('book')!r}")
            cur_ch = None
        if m.group("ch"):
            cur_ch = roman(m.group("ch"))
        if cur_ch is None:
            if cur_book in ("Jude", "Obad", "Phlm", "2John", "3John"):
                cur_ch = 1
            else:
                raise ValueError(f"no chapter in {item!r}")
        v1 = int(m.group("v"))
        v2 = int(m.group("v2")) if m.group("v2") else v1
        flags = []
        f = (m.group("f") or "").strip()
        if f == "f.":
            v2 = v1 + 1
        elif f == "ff.":
            flags.append("ff.")
        if m.group("q"):
            flags.append("queried (?) by Swete")
        out.append((cur_book, cur_ch, v1, v2, flags))
    return out, cur_book, cur_ch


def fmt(b, c, v1, v2):
    v2 = min(v2, COUNTS.get((b, c), v2))
    return osis_range(b, c, v1, c, v2)


def kjv_to_mt(b, c, v):
    return INV.get((b, c, v), (b, c, v))


def ot_versions(b, c, v1, v2, src):
    """-> (kjv, mt, lxx) OSIS; mt/lxx empty when equal to kjv.
    src 'swete': Psalms/Jer 38 in LXX numbering, everything else English numbering.
    src 'toy': Hebrew (MT) numbering throughout."""
    lxx_ref = ""
    if src == "toy":
        m1, m2 = (b, c, v1), (b, c, v2)
        k1, k2 = mt_to_kjv(*m1), mt_to_kjv(*m2)
    elif b == "Ps":
        fix = PS_FIX.get((c, v1, v2))
        if fix:
            m1, m2 = ("Ps", fix[0], fix[1]), ("Ps", fix[0], fix[2])
        else:
            m1, m2 = ("Ps", *lxx_ps_to_mt(c, v1)), ("Ps", *lxx_ps_to_mt(c, v2))
        lxx_ref = osis_range("Ps", c, m1[2], c, m2[2])   # LXX psalm, MT verse numbers
        k1, k2 = mt_to_kjv(*m1), mt_to_kjv(*m2)
    elif b == "Jer" and c == 38:                         # LXX Jer 38 = MT/Eng Jer 31
        m1, m2 = ("Jer", 31, v1), ("Jer", 31, v2)
        lxx_ref = osis_range("Jer", 38, v1, 38, v2)
        k1, k2 = mt_to_kjv(*m1), mt_to_kjv(*m2)
    elif (b, c, v1) in OT_FIX:
        nb, nc, nv = OT_FIX[(b, c, v1)]
        lxx_ref = osis_range(b, c, v1, c, v2)
        k1 = k2 = m1 = m2 = (nb, nc, nv)
    else:                                                # English numbering
        k1, k2 = (b, c, v1), (b, c, v2)
        m1, m2 = kjv_to_mt(*k1), kjv_to_mt(*k2)
    kjv = osis_range(b, k1[1], k1[2], k2[1], k2[2])
    mt = osis_range(b, m1[1], m1[2], m2[1], m2[2])
    return kjv, ("" if mt == kjv else mt), ("" if lxx_ref == kjv else lxx_ref)


# ---------- Swete ----------
def swete_rows(path):
    rows = []
    with open(path, encoding="utf-8") as f:
        lines = [ln.rstrip("\n") for ln in f if not ln.startswith("#")]
    hdr = lines[0].split("\t")
    for ln in lines[1:]:
        r = dict(zip(hdr, ln.split("\t")))
        b = obook(r["ot_book"])
        ots, _, _ = parse_list(r["ot_ref"], obook, b)
        notes = [f"Swete: {r['ot_book']} {r['ot_ref']}"
                 + (f" ({r['ot_paren']})" if r["ot_paren"] else "")]
        if r["ot_paren"]:
            alts = []
            paren = r["ot_paren"]
            if paren.isdigit():               # 'xxi. 16 (17)': Hebrew/English verse
                pass
            else:
                pl, _, _ = parse_list(paren, obook, b, ots[0][1])
                for pb, pc, p1, p2, _ in pl:
                    alts.append(ot_versions(pb, pc, p1, p2, "swete")[0])
                notes.append("also cited by Swete: " + ";".join(alts))
        kjv_parts, mt_parts, lxx_parts, ot_flags = [], [], [], []
        for ob, oc, o1, o2, fl in ots:
            k, m, l = ot_versions(ob, oc, o1, o2, "swete")
            kjv_parts.append(k)
            mt_parts.append(m or k)
            lxx_parts.append(l or k)
            ot_flags += fl
        kjv = ";".join(kjv_parts)
        mt = ";".join(mt_parts)
        lxx = ";".join(lxx_parts)
        main_nt, _, paren_nt = r["nt"].partition(" (")
        nts, nb, nc = parse_list(main_nt, book)
        extra = []
        if paren_nt and paren_nt.strip() != "?)":
            if paren_nt.strip().startswith("?"):
                nts[-1][4].append("queried (?) by Swete")
            else:
                extra, _, _ = parse_list(paren_nt.rstrip(")"), book, nb, nc)
        for i, (b2, c2, v1, v2, fl) in enumerate(nts + extra):
            n = list(notes) + [x for x in fl if x != "ff."] + \
                (["NT 'ff.' (following verses) in Swete"] if "ff." in fl else []) + \
                (["OT 'ff.' in Swete"] if "ff." in ot_flags else []) + \
                (["parenthesised NT ref in Swete"] if i >= len(nts) else [])
            if paren_nt.strip() == "?)" and i == len(nts) - 1:
                n.append("queried (?) by Swete")
            rows.append({"nt_osis": fmt(b2, c2, v1, v2), "ot_osis": kjv,
                         "ot_mt_osis": mt if mt != kjv else "",
                         "lxx_osis": lxx if lxx != kjv else "",
                         "source": "swete", "swete_page": f"p. {r['page']}",
                         "intro_formula_flag": "", "notes": n})
    return rows


# ---------- Toy ----------
NT_HEAD = re.compile(r"^(?:[1-3I] )?(MATT|MARK|LUKE|JOHN|JOUN|ACTS|AcTs|Rom|ROM|COR|Cor|GAL|EPH|EpH|"
                     r"PHIL|COL|THESS|TIM|Tim|HEB|HER|JAS|JAMES|PET|JUDE|REV)[A-Za-z]*[.,]? ")
OCR = [(r"\bJOUN\b|\bJoun\b", "JOHN"), (r"\bHER\b", "HEB"), (r"\bExon\b|\bEXxob\b|\bExoD\b|\bExop\b", "Exod"),
       (r"\bIsA\b", "Isa"), (r"\bAcTs\b", "Acts"), (r"\bEpH\b", "Eph"), (r"\bHos,", "Hos."),
       (r"(^|; )I (?=[A-Z])", r"\g<1>1 "), (r"\b353 1 Cor", "35; 1 Cor"), (r"\bACTS vi\. I1", "ACTS iv. 11"),
       (r"(?<= )I(?=—|-)", "1"), (r"(?<= )II(?=[,. ])", "11"), (r"\bvil\b", "vii"), (r"\bvili\b", "viii"),
       (r"\bili\b", "iii"), (r"\bIx", "lx"), (r"\bIo\b", "10"), (r"\bIT\b|\bI1\b", "11"),
       (r"(?<= )I(?=[,. ]|$)", "1"), (r"(?<=\d),(?=\d)", ", "),
       (r"\b([A-Za-z]+),(?= [ivxlc]+\.)", r"\1."), (r"\b([ivxlc]+),(?= ?\d)", r"\1."),
       (r",\.", "."), (r"\.,", "."), (r"\bA\. V\. ", ""), (r"-", "—"), (r"\b353\b", "35")]


def toy_book(name):
    return book(name.title()) or book(name)


def toy_headers(path):
    lines = open(path, encoding="utf-8").read().splitlines()
    heads, i = [], 3000
    while i < min(len(lines), 18400):
        ln = lines[i].strip()
        if NT_HEAD.match(ln) and re.search(r"[ivxl]+[.,] ?\d", ln):
            j = i
            while ":" not in ln and "  " not in ln and j < i + 2 and lines[j + 1].strip():
                j += 1
                ln += " " + lines[j].strip()
            heads.append((i + 1, ln))
        i += 1
    out, fails = [], []
    for lineno, h in heads:
        s = h
        for a, b in OCR:
            s = re.sub(a, b, s)
        nt_part, sep, ot_part = s.partition(":")
        if not sep:
            nt_part, sep, ot_part = s.partition("  ")
        if not sep or not ot_part.strip():
            continue                          # header without OT source (e.g. 'MATT. ii. 23.')
        try:
            nts = []
            for seg in nt_part.split(";"):
                seg = seg.strip(" .-—")
                if seg:
                    nts += parse_list(seg, toy_book)[0]
            ots = []
            ot_part = re.sub(r"\(([^)]*)\)", "", ot_part)          # drop A.V. numbers
            ot_part = re.sub(r"\bov\b|\bor\b", "", ot_part)
            for seg in ot_part.split(";"):
                seg = seg.strip(" .:,'")
                if seg and re.search(r"\d", seg):
                    ots += parse_list(seg, toy_book)[0]
            if not nts or not ots:
                raise ValueError("empty side")
            out.append((lineno, nts, ots))
        except ValueError as e:
            if "ENOCH" in h:
                continue                      # Jude 14 f. from 1 Enoch: not an OT book
            fails.append(f"toy line {lineno}: {h!r} ({e})")
    return out, fails


def overlaps(ref_a, ref_b):
    """OSIS single ranges (same book) overlap?"""
    def span(r):
        p = r.split("-")
        a = p[0].split(".")
        b = p[-1].split(".")
        return a[0], (int(a[1]), int(a[2]) if len(a) > 2 else 0), (int(b[1]), int(b[2]) if len(b) > 2 else 999)
    for x in ref_a.split(";"):
        for y in ref_b.split(";"):
            bx, x1, x2 = span(x)
            by, y1, y2 = span(y)
            if bx == by and x1 <= y2 and y1 <= x2:
                return True
    return False


def main(swete_path, toy_path, diff_path, dst):
    DIFF.update(load_diff(diff_path))
    for h, k in DIFF.items():
        INV.setdefault(k, h)
    rows = swete_rows(swete_path)
    toy, fails = toy_headers(toy_path)
    toy_pairs = []
    for lineno, nts, ots in toy:
        conv = [ot_versions(ob, oc, o1, o2, "toy") for ob, oc, o1, o2, _ in ots]
        chaps = sorted({(ob, oc) for ob, oc, *_ in ots})
        # one OT passage = one book, one chapter or two consecutive chapters
        single = len({b for b, _ in chaps}) == 1 and chaps[-1][1] - chaps[0][1] <= 1
        kjv = ";".join(k for k, _, _ in conv)
        mt = ";".join(m or k for k, m, _ in conv)
        for nb, nc, n1, n2, _ in nts:
            toy_pairs.append((fmt(nb, nc, n1, n2), kjv, "" if mt == kjv else mt, lineno, single))
    matched = set()
    for r in rows:
        for idx, (nt, ot, _, lineno, _) in enumerate(toy_pairs):
            if overlaps(r["nt_osis"], nt) and overlaps(r["ot_osis"], ot):
                r["source"] = "both"
                r["notes"].append(f"Toy: {nt} <- {ot} (djvu line {lineno})")
                matched.add(idx)
                break
    seen, skipped = set(), 0
    for idx, (nt, ot, mt, lineno, single) in enumerate(toy_pairs):
        if idx in matched or (nt, ot) in seen:
            continue
        if any(overlaps(r["nt_osis"], nt) and overlaps(r["ot_osis"], ot) for r in rows):
            continue
        if not single:                        # NT x OT pairing would be ambiguous
            skipped += 1
            continue
        seen.add((nt, ot))
        rows.append({"nt_osis": nt, "ot_osis": ot, "ot_mt_osis": mt, "lxx_osis": "",
                     "source": "toy", "swete_page": "", "intro_formula_flag": "",
                     "notes": [f"Toy header only (archive.org OCR, djvu line {lineno}); "
                               "not in Swete's table of formal quotations"]})
    print(f"toy-only pairs skipped (header cites several OT passages): {skipped}")
    anomalies = list(fails)
    for r in rows:
        for k in ("nt_osis", "ot_osis", "ot_mt_osis"):
            for p in validate(r[k]) if r[k] else []:
                if k == "ot_mt_osis":
                    continue                  # MT numbering is checked against KJV counts only loosely
                anomalies.append(f"{r['nt_osis']} / {r['ot_osis']}: {k} {p}")
    cols = ["nt_osis", "ot_osis", "ot_mt_osis", "lxx_osis", "source", "swete_page",
            "intro_formula_flag", "notes"]
    key = lambda r: [(int(x) if x.isdigit() else x) for x in re.split(r"[.\-]", r["nt_osis"])]
    nt_order = {b: i for i, b in enumerate(__import__("osisref").OSIS)}
    rows.sort(key=lambda r: (nt_order[r["nt_osis"].split(".")[0]], key(r)[1:3]))
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    with open(dst, "w", encoding="utf-8") as f:
        f.write("\t".join(cols) + "\n")
        for r in rows:
            r = dict(r, notes=" | ".join(r["notes"]))
            f.write("\t".join(r[c] for c in cols) + "\n")
    from collections import Counter
    print(f"rows: {len(rows)} {dict(Counter(r['source'] for r in rows))}")
    print(f"toy headers parsed: {len(toy)}, toy NT/OT pairs: {len(toy_pairs)}")
    print(f"anomalies: {len(anomalies)}")
    for a in anomalies:
        print("  " + a)


if __name__ == "__main__":
    main(*sys.argv[1:5])
