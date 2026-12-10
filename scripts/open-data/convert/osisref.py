"""Shared helpers: OSIS book codes, abbreviation lookup, roman numerals,
range formatting and validation against KJV chapter/verse counts.
Imported by the three converter scripts (path added explicitly, since -I)."""
import os
import re

HERE = os.path.dirname(os.path.abspath(__file__))

OSIS = ("Gen Exod Lev Num Deut Josh Judg Ruth 1Sam 2Sam 1Kgs 2Kgs 1Chr 2Chr Ezra Neh "
        "Esth Job Ps Prov Eccl Song Isa Jer Lam Ezek Dan Hos Joel Amos Obad Jonah Mic "
        "Nah Hab Zeph Hag Zech Mal Matt Mark Luke John Acts Rom 1Cor 2Cor Gal Eph Phil "
        "Col 1Thess 2Thess 1Tim 2Tim Titus Phlm Heb Jas 1Pet 2Pet 1John 2John 3John "
        "Jude Rev").split()

# lower-case abbreviation (no dot, no space) -> OSIS
ABBR = {b.lower(): b for b in OSIS}
ABBR.update({
    "genesis": "Gen", "ex": "Exod", "exo": "Exod", "exodus": "Exod", "levit": "Lev",
    "numb": "Num", "deuter": "Deut", "jos": "Josh", "joshua": "Josh", "judges": "Judg",
    "1sa": "1Sam", "2sa": "2Sam", "1samuel": "1Sam", "2samuel": "2Sam",
    "1ki": "1Kgs", "2ki": "2Kgs", "1kings": "1Kgs", "2kings": "2Kgs", "1kgs": "1Kgs",
    "1ch": "1Chr", "2ch": "2Chr", "1chron": "1Chr", "2chron": "2Chr",
    "1chronicles": "1Chr", "2chronicles": "2Chr", "nehem": "Neh",
    "psalm": "Ps", "psalms": "Ps", "pss": "Ps", "pr": "Prov", "eccles": "Eccl",
    "cant": "Song", "isaiah": "Isa", "is": "Isa", "jerem": "Jer", "jeremiah": "Jer",
    "ezek": "Ezek", "ezekiel": "Ezek", "daniel": "Dan", "hosea": "Hos", "jon": "Jonah",
    "micah": "Mic", "nahum": "Nah", "habak": "Hab", "zeph": "Zeph", "zechariah": "Zech",
    "malachi": "Mal",
    "mt": "Matt", "matthew": "Matt", "mc": "Mark", "mk": "Mark", "lc": "Luke",
    "lk": "Luke", "jo": "John", "jn": "John", "romans": "Rom", "1cor": "1Cor",
    "2cor": "2Cor", "galatians": "Gal", "ephes": "Eph", "philipp": "Phil",
    "coloss": "Col", "1thess": "1Thess", "2thess": "2Thess", "1tim": "1Tim",
    "2tim": "2Tim", "tit": "Titus", "philem": "Phlm", "hebrews": "Heb",
    "james": "Jas", "jam": "Jas", "1pet": "1Pet", "2pet": "2Pet", "1jn": "1John",
    "apoc": "Rev", "revelation": "Rev", "nehemiah": "Neh", "ezra": "Ezra", "ruth": "Ruth",
    "luke": "Luke", "joshua": "Josh", "matthew": "Matt", "mark": "Mark",
})


def book(name):
    """'1 Cor.' / 'I Cor' / 'Mt.' -> OSIS or None."""
    k = name.strip().rstrip(".").replace(" ", "").lower()
    k = re.sub(r"^ii(?=[a-z])", "2", k)
    k = re.sub(r"^i(?=(sam|kgs|ki|chr|ch|cor|thess|tim|pet|jn|john))", "1", k)
    return ABBR.get(k)


ROMAN = {"i": 1, "v": 5, "x": 10, "l": 50, "c": 100}


def roman(s):
    s = s.lower().strip(".")
    if not s or any(ch not in ROMAN for ch in s):
        return None
    total = 0
    for a, b in zip(s, s[1:] + " "):
        v = ROMAN[a]
        total += -v if b in ROMAN and ROMAN[b] > v else v
    return total


def _load_counts():
    counts = {}
    with open(os.path.join(HERE, "kjv_verse_counts.tsv"), encoding="utf-8") as f:
        next(f)
        for line in f:
            b, c, v = line.rstrip("\n").split("\t")
            counts[(b, int(c))] = int(v)
    return counts


COUNTS = _load_counts()


def osis_range(b, c1, v1, c2=None, v2=None):
    """Format; v1 None = whole chapter."""
    if v1 is None:
        return f"{b}.{c1}" if c2 in (None, c1) else f"{b}.{c1}-{b}.{c2}"
    if c2 is None:
        c2 = c1
    if v2 is None or (c2 == c1 and v2 == v1):
        return f"{b}.{c1}.{v1}"
    return f"{b}.{c1}.{v1}-{b}.{c2}.{v2}"


_PT = re.compile(r"^([1-3]?[A-Za-z]+)\.(\d+)(?:\.(\d+))?$")


def validate(ref):
    """Return list of problems for an OSIS ref list 'A;B' (empty = ok)."""
    probs = []
    for part in filter(None, ref.split(";")):
        pts = part.split("-")
        if len(pts) > 2:
            probs.append(f"bad range {part}")
            continue
        parsed = []
        for p in pts:
            m = _PT.match(p)
            if not m or m.group(1) not in OSIS:
                probs.append(f"bad ref {p}")
                break
            b, c, v = m.group(1), int(m.group(2)), m.group(3)
            if (b, c) not in COUNTS:
                probs.append(f"no chapter {p}")
                break
            if v is not None and not 1 <= int(v) <= COUNTS[(b, c)]:
                probs.append(f"no verse {p} (max {COUNTS[(b, c)]})")
                break
            parsed.append((OSIS.index(b), c, int(v) if v else 0))
        else:
            if len(parsed) == 2 and parsed[1] < parsed[0]:
                probs.append(f"reversed range {part}")
    return probs
